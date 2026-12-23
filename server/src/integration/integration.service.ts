// src/integration/integration.service.ts

import {
  BadRequestException,
  Injectable,
  Logger,
  NotFoundException,
  OnModuleDestroy,
  OnModuleInit,
} from '@nestjs/common';
import * as net from 'net';
import { IntegrationDirection, IntegrationProtocol } from '@prisma/client';
import { InjectQueue } from '@nestjs/bullmq';
import { Queue } from 'bullmq';
import { PrismaService } from '../prisma/prisma.service';
import {
  CR,
  createACK,
  extractMessagesFromBuffer,
  getHL7Date,
  wrapInMLLP,
} from './hl7.utils';
import {
  ASTM_ACK,
  ASTM_ENQ,
  ASTM_EOT,
  ASTM_LF,
  ASTM_NAK,
  ASTM_STX,
  buildAstmFrames,
  buildAstmOrderMessage,
  parseAstmMessage,
  verifyAstmFrame,
} from './astm.utils';
import { AnalyzerMessageProcessorService } from './analyzer-message-processor.service';

export interface ListenerStatus {
  hl7Port: number;
  hl7Listening: boolean;
  astmPort: number;
  astmListening: boolean;
}

export interface DeviceConnectionTestResult {
  deviceId: number;
  deviceName: string;
  protocol: IntegrationProtocol;
  ipAddress: string;
  port: number;
  reachable: boolean;
  latencyMs: number;
  error?: string;
}

@Injectable()
export class IntegrationService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(IntegrationService.name);
  private hl7Server?: net.Server;
  private astmServer?: net.Server;
  private hl7Listening = false;
  private astmListening = false;
  private readonly hl7Port: number;
  private readonly astmPort: number;

  constructor(
    private readonly prisma: PrismaService,
    @InjectQueue('hl7-queue') private readonly hl7Queue: Queue,
    private readonly processor: AnalyzerMessageProcessorService,
  ) {
    this.hl7Port = this.parsePortEnv(process.env.HL7_LISTENER_PORT, 6661);
    this.astmPort = this.parsePortEnv(process.env.ASTM_LISTENER_PORT, 6662);
  }

  private parsePortEnv(raw: string | undefined, fallback: number): number {
    if (!raw) return fallback;
    const parsed = Number(raw);
    return Number.isInteger(parsed) && parsed > 0 && parsed <= 65535
      ? parsed
      : fallback;
  }

  onModuleInit() {
    if (process.env.DISABLE_DEVICE_LISTENERS === 'true') {
      this.logger.log(
        '⏸️ Device listeners disabled via DISABLE_DEVICE_LISTENERS.',
      );
      return;
    }
    if (
      process.env.NODE_ENV === 'test' &&
      process.env.ENABLE_DEVICE_LISTENERS !== 'true'
    ) {
      this.logger.log('⏸️ Skipping TCP device listeners in test environment.');
      return;
    }
    this.startHL7Listener(this.hl7Port);
    this.startAstmListener(this.astmPort);
  }

  onModuleDestroy() {
    if (this.hl7Server) {
      this.hl7Server.close();
      this.hl7Listening = false;
      this.logger.log('🛑 HL7 LIS Integration Server stopped.');
    }
    if (this.astmServer) {
      this.astmServer.close();
      this.astmListening = false;
      this.logger.log('🛑 ASTM LIS Integration Server stopped.');
    }
  }

  getListenerStatus(): ListenerStatus {
    return {
      hl7Port: this.hl7Port,
      hl7Listening: this.hl7Listening,
      astmPort: this.astmPort,
      astmListening: this.astmListening,
    };
  }

  // =================================================================
  // 1. Inbound Listeners: HL7 v2 (MLLP) & ASTM E1381/E1394
  // =================================================================

  private startHL7Listener(port: number) {
    this.hl7Server = net.createServer((socket) => {
      const clientAddr = socket.remoteAddress?.replace('::ffff:', '');
      this.logger.log(`🔌 HL7 Device connected: ${clientAddr}`);
      let buffer = '';
      socket.on('data', (data) => {
        buffer += data.toString('utf8');
        const { messages, remainingBuffer } = extractMessagesFromBuffer(buffer);
        buffer = remainingBuffer;
        void (async () => {
          for (const cleanMsg of messages) {
            try {
              const logEntry = await this.saveInboundHl7Message(
                cleanMsg,
                clientAddr,
              );
              await this.hl7Queue.add(
                'process-hl7',
                { logId: logEntry.id, rawMessage: cleanMsg },
                { attempts: 3, removeOnComplete: true },
              );
              const ack = createACK(cleanMsg, 'AA');
              socket.write(wrapInMLLP(ack));
            } catch (e) {
              this.logger.error('❌ HL7 Inbound Error', e);
              const nack = createACK(cleanMsg, 'AE', 'Internal Error');
              socket.write(wrapInMLLP(nack));
            }
          }
        })();
      });
      socket.on('error', (err) =>
        this.logger.error(`HL7 socket error: ${err.message}`),
      );
    });

    this.hl7Server.on('error', (err: NodeJS.ErrnoException) => {
      this.hl7Listening = false;
      this.logger.error(
        `❌ HL7 Listener error on port ${port}: ${err.message}`,
      );
    });

    this.hl7Server.listen(port, () => {
      this.hl7Listening = true;
      this.logger.log(`🏥 Async HL7 Listener running on port ${port}`);
    });
  }

  private startAstmListener(port: number) {
    this.astmServer = net.createServer((socket) => {
      const clientAddr = socket.remoteAddress?.replace('::ffff:', '');
      this.logger.log(`🔌 ASTM Device connected: ${clientAddr}`);

      let rxBuffer = Buffer.alloc(0);
      let assembledPayload = '';

      const flushSession = async () => {
        const message = assembledPayload.trim();
        assembledPayload = '';
        if (!message) return;

        try {
          const logEntry = await this.saveInboundAstmMessage(
            message,
            clientAddr,
          );
          await this.hl7Queue.add(
            'process-astm',
            { logId: logEntry.id, rawMessage: message },
            { attempts: 3, removeOnComplete: true },
          );
          this.logger.debug(`📨 Inbound ASTM Queued (Log #${logEntry.id})`);
        } catch (err) {
          this.logger.error('❌ ASTM Inbound Error', err);
        }
      };

      socket.on('data', (chunk) => {
        rxBuffer = Buffer.concat([rxBuffer, chunk]);

        while (rxBuffer.length > 0) {
          const first = rxBuffer[0];

          if (first === ASTM_ENQ) {
            assembledPayload = '';
            rxBuffer = rxBuffer.subarray(1);
            socket.write(Buffer.from([ASTM_ACK]));
            continue;
          }

          if (first === ASTM_EOT) {
            rxBuffer = rxBuffer.subarray(1);
            void flushSession();
            continue;
          }

          if (first === ASTM_ACK || first === ASTM_NAK) {
            rxBuffer = rxBuffer.subarray(1);
            continue;
          }

          if (first === ASTM_STX) {
            const lfIdx = rxBuffer.indexOf(ASTM_LF);
            if (lfIdx === -1) break; // wait for rest of frame
            const frame = rxBuffer.subarray(0, lfIdx + 1);
            rxBuffer = rxBuffer.subarray(lfIdx + 1);

            const check = verifyAstmFrame(frame);
            if (check.valid) {
              assembledPayload += check.payload;
              socket.write(Buffer.from([ASTM_ACK]));
            } else {
              this.logger.warn(
                `⚠️ ASTM invalid frame from ${clientAddr ?? 'unknown'}: ${check.error}`,
              );
              socket.write(Buffer.from([ASTM_NAK]));
            }
            continue;
          }

          // Discard unexpected noise byte
          rxBuffer = rxBuffer.subarray(1);
        }
      });

      socket.on('error', (err) =>
        this.logger.error(`ASTM socket error: ${err.message}`),
      );
    });

    this.astmServer.on('error', (err: NodeJS.ErrnoException) => {
      this.astmListening = false;
      this.logger.error(
        `❌ ASTM Listener error on port ${port}: ${err.message}`,
      );
    });

    this.astmServer.listen(port, () => {
      this.astmListening = true;
      this.logger.log(
        `🧪 Async ASTM E1381/E1394 Listener running on port ${port}`,
      );
    });
  }

  private async authenticateInboundDevice(senderName?: string, ip?: string) {
    const matchClauses: Array<Record<string, unknown>> = [];
    if (senderName) {
      matchClauses.push({
        name: { equals: senderName, mode: 'insensitive' },
      });
    }
    if (ip) {
      matchClauses.push({ ipAddress: ip });
    }
    if (matchClauses.length === 0) {
      throw new Error(
        'Analyzer Security Block: Missing both sender identifier and client IP',
      );
    }

    const device = await this.prisma.medicalDevice.findFirst({
      where: {
        isActive: true,
        OR: matchClauses,
      },
    });
    if (!device) {
      this.logger.warn(
        `🚫 Rejected unregistered device connection (ip=${ip ?? 'unknown'}, sender=${senderName ?? 'unknown'})`,
      );
      throw new Error(
        `Analyzer Security Block: Unregistered or inactive device (ip=${ip ?? 'unknown'}, sender=${senderName ?? 'unknown'})`,
      );
    }
    return device;
  }

  private async saveInboundHl7Message(rawMsg: string, ip?: string) {
    const segments = rawMsg.split(/[\r\n]+/);
    const msh = (segments[0] ?? '').split('|');
    const sendingApp = msh[2]?.trim();
    const msgType = msh[8] || 'HL7_MSG';
    const device = await this.authenticateInboundDevice(sendingApp, ip);

    return this.prisma.integrationLog.create({
      data: {
        deviceId: device.id,
        direction: IntegrationDirection.INBOUND,
        messageType: msgType,
        rawMessage: rawMsg,
        status: 'PENDING',
      },
    });
  }

  private async saveInboundAstmMessage(rawMsg: string, ip?: string) {
    const parsed = parseAstmMessage(rawMsg);
    const device = await this.authenticateInboundDevice(
      parsed.senderName || undefined,
      ip,
    );

    return this.prisma.integrationLog.create({
      data: {
        deviceId: device.id,
        direction: IntegrationDirection.INBOUND,
        messageType: 'ASTM_RESULT',
        rawMessage: rawMsg,
        status: 'PENDING',
      },
    });
  }

  // =================================================================
  // 2. Outbound Layer: Device-Mapped Multi-Analyzer Dispatch
  // =================================================================

  async sendOrderToDevice(orderId: number, hospitalId: number) {
    this.logger.log(`🚀 Starting Outbound LAB for Order #${orderId}`);

    const order = await this.prisma.order.findFirst({
      where: { id: orderId, hospitalId, isDeleted: false },
      include: {
        encounter: { include: { patient: true } },
        labOrders: {
          include: {
            test: true,
            specimens: {
              where: {
                status: {
                  notIn: ['REJECTED', 'RECOLLECT_REQUESTED', 'DISPOSED'],
                },
              },
              orderBy: { collectedAt: 'desc' },
              take: 1,
            },
          },
        },
      },
    });

    if (!order) {
      this.logger.error(
        `❌ Order #${orderId} not found in hospital #${hospitalId}`,
      );
      return;
    }

    const devices = await this.prisma.medicalDevice.findMany({
      where: { hospitalId, isActive: true, type: 'LAB' },
      include: { mappings: true },
      orderBy: { id: 'asc' },
    });

    if (devices.length === 0) {
      this.logger.error(
        `❌ No active LAB device found for Hospital #${hospitalId}`,
      );
      return;
    }

    // Group each lab order by the active device that has a mapping for its labTestId
    const testToDevice = new Map<
      number,
      { device: (typeof devices)[number]; code: string }
    >();
    for (const dev of devices) {
      for (const mapping of dev.mappings) {
        if (
          mapping.labTestId !== null &&
          !testToDevice.has(mapping.labTestId)
        ) {
          testToDevice.set(mapping.labTestId, {
            device: dev,
            code: mapping.deviceTestCode,
          });
        }
      }
    }

    const groups = new Map<
      number,
      {
        device: (typeof devices)[number];
        items: Array<{
          labOrder: (typeof order.labOrders)[number];
          testCode: string;
        }>;
      }
    >();

    for (const labOrder of order.labOrders) {
      const mapped = testToDevice.get(labOrder.testId);
      const targetDevice = mapped?.device ?? devices[0];
      const testCode = mapped?.code ?? labOrder.test.code;
      const existing = groups.get(targetDevice.id) ?? {
        device: targetDevice,
        items: [],
      };
      existing.items.push({ labOrder, testCode });
      groups.set(targetDevice.id, existing);
    }

    const patient = order.encounter.patient;
    const dob = patient.dateOfBirth
      ? getHL7Date(patient.dateOfBirth).slice(0, 8)
      : '';

    for (const { device, items } of groups.values()) {
      const specimenBarcode =
        items.find((it) => it.labOrder.specimens[0]?.barcode)?.labOrder
          .specimens[0]?.barcode ?? null;

      if (device.protocol === IntegrationProtocol.ASTM_E1394) {
        const astmMsg = buildAstmOrderMessage({
          receiverName: device.name,
          patientMrn: patient.mrn,
          patientName: patient.fullName,
          dobYyyyMmDd: dob,
          gender: patient.gender ?? undefined,
          specimenBarcode,
          orderId: order.id,
          tests: items.map((it) => ({
            code: it.testCode,
            name: it.labOrder.test.name,
          })),
        });
        const log = await this.logOutbound(device.id, 'ASTM_ORDER', astmMsg);
        try {
          await this.sendAstmToSocket(device, astmMsg, log.id);
          this.logger.log(`✅ ASTM Order #${orderId} sent to ${device.name}`);
        } catch (err: unknown) {
          const msg = err instanceof Error ? err.message : String(err);
          this.logger.error(
            `❌ Failed to send ASTM Order #${orderId} to ${device.name}: ${msg}`,
          );
        }
        continue;
      }

      const msgId = `MSG${Date.now()}`;
      const msh = `MSH|^~\\&|SARAYA|LIS|${device.name}|LAB|${getHL7Date()}||ORM^O01|${msgId}|P|2.4`;
      const pid = `PID|1||${patient.mrn}||${patient.fullName}||${dob}|${patient.gender === 'MALE' ? 'M' : 'F'}`;
      const pv1 = `PV1|1|O`;
      let hl7Message = `${msh}${CR}${pid}${CR}${pv1}${CR}`;

      for (let i = 0; i < items.length; i++) {
        const { labOrder, testCode } = items[i];
        const placerRef = labOrder.specimens[0]?.barcode || String(order.id);
        const obr = `OBR|${i + 1}|${placerRef}|${labOrder.id}|${testCode}^${labOrder.test.name}|||${getHL7Date()}`;
        hl7Message += `${obr}${CR}`;
      }

      const log = await this.logOutbound(device.id, 'ORM^O01', hl7Message);
      try {
        await this.sendToSocket(device, wrapInMLLP(hl7Message), log.id);
        this.logger.log(`✅ HL7 Order #${orderId} sent to ${device.name}`);
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : String(err);
        this.logger.error(
          `❌ Failed to send HL7 Order #${orderId} to ${device.name}: ${msg}`,
        );
      }
    }
  }

  async sendRadiologyOrder(orderId: number, hospitalId: number) {
    this.logger.log(`🚀 Starting Outbound RADIOLOGY for Order #${orderId}`);
    const order = await this.prisma.order.findFirst({
      where: { id: orderId, hospitalId, isDeleted: false },
      include: {
        encounter: { include: { patient: true } },
        radiologyOrder: { include: { study: true } },
      },
    });

    if (!order || !order.radiologyOrder) return;

    const device = await this.prisma.medicalDevice.findFirst({
      where: { hospitalId, isActive: true, type: 'RADIOLOGY' },
    });

    if (!device) {
      this.logger.error('❌ No active RADIOLOGY device found');
      return;
    }

    const msgId = `MSG${Date.now()}`;
    const msh = `MSH|^~\\&|SARAYA|RIS|${device.name}|MODALITY|${getHL7Date()}||ORM^O01|${msgId}|P|2.4`;
    const p = order.encounter.patient;
    const dob = p.dateOfBirth ? getHL7Date(p.dateOfBirth).slice(0, 8) : '';
    const pid = `PID|1||${p.mrn}||${p.fullName}||${dob}|${p.gender === 'MALE' ? 'M' : 'F'}`;
    const pv1 = `PV1|1|O`;
    const study = order.radiologyOrder.study;
    const obr = `OBR|1|${order.id}|${order.radiologyOrder.id}|${study.code}^${study.name}|||${getHL7Date()}|||||||||${study.modality}`;

    const hl7Message = `${msh}${CR}${pid}${CR}${pv1}${CR}${obr}${CR}`;
    const log = await this.logOutbound(device.id, 'ORM^O01', hl7Message);

    try {
      await this.sendToSocket(device, wrapInMLLP(hl7Message), log.id);
      this.logger.log(`✅ Success: Radiology Order #${orderId} sent`);
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      this.logger.error(`❌ Failed: ${msg}`);
    }
  }

  // =================================================================
  // 3. Operator Diagnostics, Simulation & Retry (Tenant-Scoped)
  // =================================================================

  async testDeviceConnection(
    hospitalId: number,
    deviceId: number,
  ): Promise<DeviceConnectionTestResult> {
    const device = await this.prisma.medicalDevice.findFirst({
      where: { id: deviceId, hospitalId },
    });
    if (!device) {
      throw new NotFoundException('الجهاز غير موجود في هذه المنشأة.');
    }

    const startedAt = Date.now();
    return new Promise((resolve) => {
      const client = new net.Socket();
      let settled = false;
      const done = (reachable: boolean, error?: string) => {
        if (settled) return;
        settled = true;
        client.destroy();
        resolve({
          deviceId: device.id,
          deviceName: device.name,
          protocol: device.protocol,
          ipAddress: device.ipAddress,
          port: device.port,
          reachable,
          latencyMs: Date.now() - startedAt,
          ...(error ? { error } : {}),
        });
      };

      client.setTimeout(3000);
      client.connect(device.port, device.ipAddress, () => done(true));
      client.on('timeout', () => done(false, 'انتهت مهلة الاتصال (3s)'));
      client.on('error', (err) => done(false, err.message));
    });
  }

  async simulateInboundMessage(
    hospitalId: number,
    deviceId: number,
    rawMessage: string,
    protocolOverride?: IntegrationProtocol,
  ) {
    if (!rawMessage?.trim()) {
      throw new BadRequestException('نص الرسالة مطلوب للمحاكاة.');
    }
    const device = await this.prisma.medicalDevice.findFirst({
      where: { id: deviceId, hospitalId },
    });
    if (!device) {
      throw new NotFoundException('الجهاز غير موجود في هذه المنشأة.');
    }

    const effectiveProtocol = protocolOverride ?? device.protocol;
    const isAstm = effectiveProtocol === IntegrationProtocol.ASTM_E1394;
    const firstLine = rawMessage.split(/[\r\n]+/)[0] ?? '';
    const messageType = isAstm
      ? 'ASTM_RESULT'
      : firstLine.split('|')[8]?.trim() || 'ORU^R01';

    const log = await this.prisma.integrationLog.create({
      data: {
        deviceId: device.id,
        direction: IntegrationDirection.INBOUND,
        messageType,
        rawMessage,
        status: 'PENDING',
      },
    });

    try {
      await this.processor.processMessageLog(
        log.id,
        rawMessage,
        isAstm ? 'ASTM' : 'HL7',
      );
    } catch {
      // Processor already persisted ERROR status and errorMessage on IntegrationLog
    }

    return this.prisma.integrationLog.findUnique({
      where: { id: log.id },
      include: { device: { select: { name: true, protocol: true } } },
    });
  }

  async retryInboundLog(hospitalId: number, logId: number) {
    const log = await this.prisma.integrationLog.findFirst({
      where: { id: logId, device: { hospitalId } },
      include: { device: { select: { protocol: true } } },
    });
    if (!log) {
      throw new NotFoundException('سجل التكامل غير موجود في هذه المنشأة.');
    }
    if (log.direction !== IntegrationDirection.INBOUND) {
      throw new BadRequestException(
        'يمكن إعادة معالجة الرسائل الواردة (INBOUND) فقط.',
      );
    }

    await this.prisma.integrationLog.update({
      where: { id: log.id },
      data: { status: 'PENDING', errorMessage: null },
    });

    const isAstm =
      log.messageType === 'ASTM_RESULT' ||
      log.device.protocol === IntegrationProtocol.ASTM_E1394;
    const jobName = isAstm ? 'process-astm' : 'process-hl7';
    await this.hl7Queue.add(
      jobName,
      { logId: log.id, rawMessage: log.rawMessage },
      { attempts: 3, removeOnComplete: true },
    );

    return { queued: true, logId: log.id, protocol: isAstm ? 'ASTM' : 'HL7' };
  }

  // --- Helpers ---

  private async logOutbound(deviceId: number, type: string, msg: string) {
    return this.prisma.integrationLog.create({
      data: {
        deviceId,
        direction: IntegrationDirection.OUTBOUND,
        messageType: type,
        rawMessage: msg,
        status: 'PENDING',
      },
    });
  }

  private sendAstmToSocket(
    device: { ipAddress: string; port: number; name: string },
    message: string,
    logId: number,
  ): Promise<void> {
    const records = message.split(/\r/).filter(Boolean);
    const frames = buildAstmFrames(records);

    return new Promise((resolve, reject) => {
      const client = new net.Socket();
      client.setTimeout(8000);
      let step: 'WAIT_ENQ_ACK' | 'SENDING_FRAMES' = 'WAIT_ENQ_ACK';
      let frameIdx = 0;
      let settled = false;

      const finish = (err?: Error) => {
        if (settled) return;
        settled = true;
        client.destroy();
        if (err) reject(err);
        else resolve();
      };

      client.connect(device.port, device.ipAddress, () => {
        client.write(Buffer.from([ASTM_ENQ]));
        void this.prisma.integrationLog.update({
          where: { id: logId },
          data: { status: 'SENT' },
        });
      });

      client.on('data', (data) => {
        void (async () => {
          const byte = data[0];
          if (byte === ASTM_ACK) {
            if (step === 'WAIT_ENQ_ACK') {
              step = 'SENDING_FRAMES';
            }
            if (frameIdx < frames.length) {
              client.write(frames[frameIdx]);
              frameIdx += 1;
            } else {
              client.write(Buffer.from([ASTM_EOT]));
              await this.prisma.integrationLog.update({
                where: { id: logId },
                data: {
                  status: 'SUCCESS',
                  parsedData: { ack: 'ASTM_ACK', framesSent: frames.length },
                },
              });
              finish();
            }
          } else if (byte === ASTM_NAK) {
            await this.prisma.integrationLog.update({
              where: { id: logId },
              data: { status: 'REJECTED', errorMessage: 'ASTM NAK received' },
            });
            finish(new Error('ASTM NAK received from analyzer'));
          }
        })().catch((err: unknown) =>
          finish(err instanceof Error ? err : new Error(String(err))),
        );
      });

      client.on('timeout', () => {
        void (async () => {
          const errMsg = `ASTM timeout connecting to ${device.ipAddress}:${device.port}`;
          await this.prisma.integrationLog.update({
            where: { id: logId },
            data: { status: 'TIMEOUT', errorMessage: errMsg },
          });
          finish(new Error(errMsg));
        })().catch((err: unknown) =>
          finish(err instanceof Error ? err : new Error(String(err))),
        );
      });

      client.on('error', (err) => {
        void (async () => {
          await this.prisma.integrationLog.update({
            where: { id: logId },
            data: { status: 'ERROR', errorMessage: err.message },
          });
          finish(err);
        })().catch((e: unknown) =>
          finish(e instanceof Error ? e : new Error(String(e))),
        );
      });
    });
  }

  private sendToSocket(
    device: { ipAddress: string; port: number; name: string },
    message: string,
    logId: number,
  ): Promise<void> {
    return new Promise((resolve, reject) => {
      const client = new net.Socket();
      client.setTimeout(5000);

      client.connect(device.port, device.ipAddress, () => {
        void (async () => {
          client.write(message);
          await this.prisma.integrationLog.update({
            where: { id: logId },
            data: { status: 'SENT' },
          });
        })().catch(reject);
      });

      client.on('data', (data) => {
        void (async () => {
          const response = data.toString();
          if (response.includes('MSA|AA') || response.includes('MSA|CA')) {
            await this.prisma.integrationLog.update({
              where: { id: logId },
              data: { status: 'SUCCESS', parsedData: { ack: 'AA' } },
            });
          } else {
            await this.prisma.integrationLog.update({
              where: { id: logId },
              data: { status: 'REJECTED', errorMessage: 'Negative ACK' },
            });
          }
          client.destroy();
          resolve();
        })().catch(reject);
      });

      client.on('timeout', () => {
        void (async () => {
          const err = `Timeout connecting to ${device.ipAddress}:${device.port}`;
          await this.prisma.integrationLog.update({
            where: { id: logId },
            data: { status: 'TIMEOUT', errorMessage: err },
          });
          client.destroy();
          reject(new Error(err));
        })().catch(reject);
      });

      client.on('error', (err) => {
        void (async () => {
          await this.prisma.integrationLog.update({
            where: { id: logId },
            data: { status: 'ERROR', errorMessage: err.message },
          });
          client.destroy();
          reject(err);
        })().catch(reject);
      });
    });
  }
}
