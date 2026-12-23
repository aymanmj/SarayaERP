import { Injectable, Logger, Optional } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { CDSSService } from '../cdss/cdss.service';
import { lockRadiologyExecution } from '../radiology/radiology-release';
import { parseAstmMessage } from './astm.utils';

export type AnalyzerProtocol = 'HL7' | 'ASTM';

export interface AnalyzerResultItem {
  code: string;
  value: string;
  unit: string;
  range: string;
  flag: string;
}

export interface LabOrderTarget {
  orderId: number;
  targetLabOrderId?: number;
  matchedSpecimenBarcode?: string;
}

export interface AnalyzerParsedSummary {
  protocol: AnalyzerProtocol;
  matchedOrderId: number | null;
  matchedOrderIds: number[];
  matchedSpecimenBarcode: string | null;
  matchedSpecimenBarcodes: string[];
  stagedCount: number;
  skippedVerifiedCount: number;
  criticalAlertsCount: number;
}

@Injectable()
export class AnalyzerMessageProcessorService {
  private readonly logger = new Logger(AnalyzerMessageProcessorService.name);

  constructor(
    private readonly prisma: PrismaService,
    @Optional() private readonly cdssService?: CDSSService,
  ) {}

  async processMessageLog(
    logId: number,
    rawMessage: string,
    protocol: AnalyzerProtocol,
  ): Promise<AnalyzerParsedSummary> {
    this.logger.log(`⚙️ Processing ${protocol} Message for Log ID: ${logId}`);

    try {
      await this.prisma.integrationLog.update({
        where: { id: logId },
        data: { status: 'PROCESSING' },
      });

      const integrationLog = await this.prisma.integrationLog.findUnique({
        where: { id: logId },
        include: {
          device: {
            select: {
              id: true,
              hospitalId: true,
            },
          },
        },
      });

      if (!integrationLog) {
        throw new Error(`Integration log #${logId} not found.`);
      }

      const hospitalId = integrationLog.device.hospitalId;
      const deviceId = integrationLog.device.id;

      let summary: AnalyzerParsedSummary = {
        protocol,
        matchedOrderId: null,
        matchedOrderIds: [],
        matchedSpecimenBarcode: null,
        matchedSpecimenBarcodes: [],
        stagedCount: 0,
        skippedVerifiedCount: 0,
        criticalAlertsCount: 0,
      };

      if (protocol === 'ASTM') {
        summary = await this.handleASTM(rawMessage, hospitalId, deviceId);
      } else {
        const segments = rawMessage.split(/[\r\n]+/).filter(Boolean);
        const msh = (segments[0] ?? '').split('|');
        const msgType = msh[8] ?? '';

        if (msgType.includes('ORU')) {
          summary = await this.handleORU(segments, hospitalId, deviceId);
        } else if (msgType.includes('ADT')) {
          await this.handleADT(segments, hospitalId);
        } else {
          this.logger.warn(`⚠️ Unhandled HL7 Message Type: ${msgType}`);
        }
      }

      await this.prisma.integrationLog.update({
        where: { id: logId },
        data: {
          status: 'SUCCESS',
          errorMessage: null,
          parsedData: summary as unknown as Prisma.InputJsonValue,
        },
      });

      this.logger.log(`✅ Successfully processed Log ID: ${logId}`);
      return summary;
    } catch (error: unknown) {
      const msg = error instanceof Error ? error.message : String(error);
      const stack = error instanceof Error ? error.stack : undefined;
      this.logger.error(`❌ Failed to process Log ID: ${logId}`, stack);

      await this.prisma.integrationLog.update({
        where: { id: logId },
        data: { status: 'ERROR', errorMessage: msg },
      });

      throw error;
    }
  }

  /**
   * Resolves a target order using specimen-barcode-first strategy:
   * 1. LabSpecimen.barcode (scoped to hospitalId)
   * 2. Order.id (numeric, scoped to hospitalId)
   * 3. LabOrder.id (numeric, scoped to hospitalId)
   */
  async resolveLabOrderTarget(
    hospitalId: number,
    identifiers: string[],
  ): Promise<LabOrderTarget | null> {
    const cleanIds = identifiers
      .map((id) => id.trim())
      .filter((id) => id.length > 0);

    for (const candidate of cleanIds) {
      if (this.prisma.labSpecimen?.findFirst) {
        const specimen = await this.prisma.labSpecimen.findFirst({
          where: { hospitalId, barcode: candidate },
          select: {
            labOrderId: true,
            barcode: true,
            labOrder: { select: { orderId: true } },
          },
        });
        if (specimen) {
          return {
            orderId: specimen.labOrder.orderId,
            targetLabOrderId: specimen.labOrderId,
            matchedSpecimenBarcode: specimen.barcode,
          };
        }
      }

      if (/^\d+$/.test(candidate)) {
        const numId = Number(candidate);
        const order = await this.prisma.order.findFirst({
          where: { id: numId, hospitalId, isDeleted: false },
          select: { id: true },
        });
        if (order) {
          return { orderId: order.id };
        }

        if (this.prisma.labOrder?.findFirst) {
          const labOrder = await this.prisma.labOrder.findFirst({
            where: {
              id: numId,
              order: { hospitalId, isDeleted: false },
            },
            select: { id: true, orderId: true },
          });
          if (labOrder) {
            return {
              orderId: labOrder.orderId,
              targetLabOrderId: labOrder.id,
            };
          }
        }
      }
    }

    return null;
  }

  private async ingestLabAnalyzerResults(params: {
    hospitalId: number;
    deviceId: number;
    order: {
      id: number;
      encounterId: number;
      status: string;
      encounter?: { patientId: number } | null;
      labOrders: Array<{
        id: number;
        testId: number;
        isVerified: boolean;
        test: {
          code: string;
          parameters: Array<{
            id: number;
            code: string;
            name: string;
            unit: string | null;
            refRange: string | null;
          }>;
        };
      }>;
    };
    targetLabOrderId?: number;
    results: AnalyzerResultItem[];
  }): Promise<{
    stagedCount: number;
    skippedVerifiedCount: number;
    criticalAlertsCount: number;
  }> {
    const { hospitalId, deviceId, order, targetLabOrderId, results } = params;
    const candidateLabOrders = targetLabOrderId
      ? order.labOrders.filter((lo) => lo.id === targetLabOrderId)
      : order.labOrders;
    const labOrdersToSearch =
      candidateLabOrders.length > 0 ? candidateLabOrders : order.labOrders;

    const testMappings = await this.prisma.testMapping.findMany({
      where: {
        deviceId,
        labTestId: { in: labOrdersToSearch.map((lo) => lo.testId) },
      },
    });
    const deviceCodeToLabTestId = new Map<string, number>();
    for (const m of testMappings) {
      if (m.labTestId !== null) {
        deviceCodeToLabTestId.set(m.deviceTestCode.toUpperCase(), m.labTestId);
      }
    }

    let stagedCount = 0;
    let skippedVerifiedCount = 0;
    let criticalAlertsCount = 0;
    const patientId = order.encounter?.patientId;

    for (const res of results) {
      const resCodeUpper = res.code.toUpperCase();
      if (!resCodeUpper) continue;

      for (const labOrder of labOrdersToSearch) {
        if (labOrder.isVerified) {
          skippedVerifiedCount += 1;
          continue;
        }

        const param = labOrder.test.parameters.find(
          (p) => p.code.toUpperCase() === resCodeUpper,
        );
        if (param) {
          const existingParam = await this.prisma.labOrderResult.findFirst({
            where: { labOrderId: labOrder.id, parameterId: param.id },
          });
          const resolvedUnit = res.unit || param.unit || '';
          if (existingParam) {
            await this.prisma.labOrderResult.update({
              where: { id: existingParam.id },
              data: {
                value: res.value,
                unit: resolvedUnit || null,
                range: res.range || param.refRange,
                flag: res.flag,
              },
            });
          } else {
            await this.prisma.labOrderResult.create({
              data: {
                labOrderId: labOrder.id,
                parameterId: param.id,
                parameterName: param.name,
                value: res.value,
                unit: resolvedUnit || null,
                range: res.range || param.refRange,
                flag: res.flag,
              },
            });
          }
          await this.prisma.labOrder.update({
            where: { id: labOrder.id },
            data: { resultStatus: 'IN_PROGRESS', resultDate: new Date() },
          });
          stagedCount += 1;

          criticalAlertsCount += await this.runCdssCheck({
            hospitalId,
            patientId,
            encounterId: order.encounterId,
            testCode: param.code,
            rawValue: res.value,
            unit: resolvedUnit,
          });
          continue;
        }

        const mappedTestId = deviceCodeToLabTestId.get(resCodeUpper);
        if (
          labOrder.test.code.toUpperCase() === resCodeUpper ||
          mappedTestId === labOrder.testId
        ) {
          await this.prisma.labOrder.update({
            where: { id: labOrder.id },
            data: {
              resultValue: res.value,
              resultUnit: res.unit,
              referenceRange: res.range,
              resultStatus: 'IN_PROGRESS',
              resultDate: new Date(),
            },
          });
          stagedCount += 1;

          criticalAlertsCount += await this.runCdssCheck({
            hospitalId,
            patientId,
            encounterId: order.encounterId,
            testCode: labOrder.test.code,
            rawValue: res.value,
            unit: res.unit || '',
          });
        }
      }
    }

    if (order.status === 'NEW' && stagedCount > 0) {
      await this.prisma.order.update({
        where: { id: order.id },
        data: { status: 'IN_PROGRESS' },
      });
    }

    return { stagedCount, skippedVerifiedCount, criticalAlertsCount };
  }

  private async runCdssCheck(input: {
    hospitalId: number;
    patientId?: number;
    encounterId: number;
    testCode: string;
    rawValue: string;
    unit: string;
  }): Promise<number> {
    if (!this.cdssService || !input.patientId) return 0;
    const trimmed = input.rawValue.trim();
    if (!trimmed) return 0;
    const numericValue = Number(trimmed);
    if (!Number.isFinite(numericValue)) return 0;

    try {
      const check = await this.cdssService.checkLabResultAndAlert({
        hospitalId: input.hospitalId,
        patientId: input.patientId,
        encounterId: input.encounterId,
        testCode: input.testCode,
        value: numericValue,
        unit: input.unit,
      });
      return check.saved ? 1 : 0;
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      this.logger.warn(
        `CDSS critical check skipped for ${input.testCode}=${trimmed}: ${msg}`,
      );
      return 0;
    }
  }

  private async handleASTM(
    rawMessage: string,
    hospitalId: number,
    deviceId: number,
  ): Promise<AnalyzerParsedSummary> {
    const parsed = parseAstmMessage(rawMessage);
    if (parsed.orders.length === 0) {
      throw new Error('No ASTM order (O) records found in message.');
    }

    const matchedOrderIds = new Set<number>();
    const matchedSpecimenBarcodes = new Set<string>();
    let stagedCount = 0;
    let skippedVerifiedCount = 0;
    let criticalAlertsCount = 0;

    for (const astmOrder of parsed.orders) {
      const target = await this.resolveLabOrderTarget(hospitalId, [
        astmOrder.specimenId,
        astmOrder.fillerOrderId,
      ]);
      if (!target) {
        throw new Error(
          `No matching order or specimen barcode found for ASTM order (specimenId=${astmOrder.specimenId || '—'}, fillerOrderId=${astmOrder.fillerOrderId || '—'}).`,
        );
      }

      const order = await this.prisma.order.findFirst({
        where: { id: target.orderId, hospitalId, isDeleted: false },
        include: {
          encounter: { select: { patientId: true } },
          labOrders: { include: { test: { include: { parameters: true } } } },
        },
      });
      if (!order || order.type !== 'LAB') {
        throw new Error(`LAB order #${target.orderId} not found.`);
      }

      matchedOrderIds.add(order.id);
      if (target.matchedSpecimenBarcode) {
        matchedSpecimenBarcodes.add(target.matchedSpecimenBarcode);
      }

      const stats = await this.ingestLabAnalyzerResults({
        hospitalId,
        deviceId,
        order,
        targetLabOrderId: target.targetLabOrderId,
        results: astmOrder.results,
      });
      stagedCount += stats.stagedCount;
      skippedVerifiedCount += stats.skippedVerifiedCount;
      criticalAlertsCount += stats.criticalAlertsCount;
    }

    const orderIdList = [...matchedOrderIds];
    const barcodeList = [...matchedSpecimenBarcodes];
    return {
      protocol: 'ASTM',
      matchedOrderId: orderIdList[0] ?? null,
      matchedOrderIds: orderIdList,
      matchedSpecimenBarcode: barcodeList[0] ?? null,
      matchedSpecimenBarcodes: barcodeList,
      stagedCount,
      skippedVerifiedCount,
      criticalAlertsCount,
    };
  }

  private async handleORU(
    segments: string[],
    hospitalId: number,
    deviceId: number,
  ): Promise<AnalyzerParsedSummary> {
    const orderIdentifiers: string[] = [];
    let pacsLink: string | null = null;
    const labResults: AnalyzerResultItem[] = [];
    const radiologyReportLines: string[] = [];

    for (const seg of segments) {
      const fields = seg.split('|');
      const segmentType = fields[0];

      if (segmentType === 'OBR') {
        const placerOrder = (fields[2] ?? '').split('^')[0]?.trim();
        const fillerOrder = (fields[3] ?? '').split('^')[0]?.trim();
        if (placerOrder) orderIdentifiers.push(placerOrder);
        if (fillerOrder) orderIdentifiers.push(fillerOrder);
      }

      if (segmentType === 'OBX') {
        const valueType = fields[2] ?? '';
        const observationId = fields[3] ?? '';
        const observationVal = fields[5] ?? '';
        const units = fields[6] ?? '';
        const references = fields[7] ?? '';
        const flag = fields[8] ?? '';

        const testCode = observationId
          ? observationId.split('^')[0].trim()
          : '';

        if (
          valueType === 'RP' ||
          (observationVal && observationVal.startsWith('http'))
        ) {
          pacsLink = observationVal;
        } else {
          labResults.push({
            code: testCode,
            value: observationVal,
            unit: units,
            range: references,
            flag,
          });
          if (observationVal) radiologyReportLines.push(observationVal);
        }
      }
    }

    if (orderIdentifiers.length === 0) {
      throw new Error(
        'No valid Order ID or specimen barcode found in HL7 message.',
      );
    }

    const target = await this.resolveLabOrderTarget(
      hospitalId,
      orderIdentifiers,
    );
    if (!target) {
      throw new Error(
        `No matching order or specimen barcode found for HL7 OBR (${orderIdentifiers.join(', ')}).`,
      );
    }

    const order = await this.prisma.order.findFirst({
      where: { id: target.orderId, hospitalId, isDeleted: false },
      include: {
        encounter: { select: { patientId: true } },
        labOrders: { include: { test: { include: { parameters: true } } } },
        radiologyOrder: true,
      },
    });

    if (!order) {
      throw new Error(`Order #${target.orderId} not found in database.`);
    }

    if (order.type === 'LAB') {
      const stats = await this.ingestLabAnalyzerResults({
        hospitalId,
        deviceId,
        order,
        targetLabOrderId: target.targetLabOrderId,
        results: labResults,
      });
      return {
        protocol: 'HL7',
        matchedOrderId: order.id,
        matchedOrderIds: [order.id],
        matchedSpecimenBarcode: target.matchedSpecimenBarcode ?? null,
        matchedSpecimenBarcodes: target.matchedSpecimenBarcode
          ? [target.matchedSpecimenBarcode]
          : [],
        ...stats,
      };
    }

    if (order.type === 'RADIOLOGY' && order.radiologyOrder) {
      const radiologyOrderId = order.radiologyOrder.id;
      await this.prisma.$transaction(async (tx) => {
        await lockRadiologyExecution(
          tx,
          hospitalId,
          radiologyOrderId,
          'legacy-report',
        );
        const reportText = radiologyReportLines.join('\n');
        await tx.radiologyOrder.update({
          where: { id: radiologyOrderId },
          data: {
            status: 'COMPLETED',
            reportedAt: new Date(),
            reportText: reportText || 'Attached Image',
            pacsUrl: pacsLink,
          },
        });
        await tx.order.update({
          where: { id: order.id },
          data: { status: 'COMPLETED', completedAt: new Date() },
        });
      });
      return {
        protocol: 'HL7',
        matchedOrderId: order.id,
        matchedOrderIds: [order.id],
        matchedSpecimenBarcode: null,
        matchedSpecimenBarcodes: [],
        stagedCount: 1,
        skippedVerifiedCount: 0,
        criticalAlertsCount: 0,
      };
    }

    return {
      protocol: 'HL7',
      matchedOrderId: order.id,
      matchedOrderIds: [order.id],
      matchedSpecimenBarcode: null,
      matchedSpecimenBarcodes: [],
      stagedCount: 0,
      skippedVerifiedCount: 0,
      criticalAlertsCount: 0,
    };
  }

  private async handleADT(segments: string[], hospitalId: number) {
    let pidFields: string[] = [];

    for (const seg of segments) {
      if (seg.startsWith('PID|')) {
        pidFields = seg.split('|');
        break;
      }
    }

    if (pidFields.length === 0) {
      this.logger.warn('Received ADT message without PID segment.');
      return;
    }

    const mrnList = pidFields[3];
    const mrn = mrnList ? mrnList.split('^')[0] : null;

    const nameList = pidFields[5];
    const fullName = nameList
      ? nameList.split('^').filter(Boolean).reverse().join(' ')
      : 'Unknown Patient';

    const dobString = pidFields[7];
    let dob: Date | undefined;
    if (dobString && dobString.length >= 8) {
      const year = parseInt(dobString.substring(0, 4), 10);
      const month = parseInt(dobString.substring(4, 6), 10) - 1;
      const day = parseInt(dobString.substring(6, 8), 10);
      dob = new Date(year, month, day);
    }

    const genderCode = pidFields[8];
    const gender: 'MALE' | 'FEMALE' | 'OTHER' =
      genderCode === 'M' ? 'MALE' : genderCode === 'F' ? 'FEMALE' : 'OTHER';

    const phone = pidFields[13] ? pidFields[13].split('^')[0] : null;

    if (!mrn) {
      throw new Error('ADT Message rejected: No MRN provided.');
    }

    const patient = await this.prisma.patient.findFirst({
      where: { mrn, hospitalId },
    });

    if (patient) {
      this.logger.log(`🔄 ADT Sync: Updating existing patient MRN: ${mrn}`);
      await this.prisma.patient.update({
        where: { id: patient.id },
        data: {
          fullName: fullName !== 'Unknown Patient' ? fullName : undefined,
          dateOfBirth: dob ?? undefined,
          gender,
          phone: phone || undefined,
        },
      });
    } else {
      this.logger.log(`✨ ADT Sync: Creating new patient MRN: ${mrn}`);
      await this.prisma.patient.create({
        data: {
          mrn,
          fullName,
          dateOfBirth: dob,
          gender,
          phone: phone || null,
          isActive: true,
          hospitalId,
        },
      });
    }
  }
}
