import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import * as net from 'net';
import * as QRCode from 'qrcode';
import { PrismaService } from '../prisma/prisma.service';
import { resolveHospitalDisplayName } from '../common/utils/hospital-identity.util';
import { normalizeClientIp } from '../attendance/biometric-adms.util';
import {
  buildCryoStrawLabelZpl,
  buildPatientWristbandZpl,
  buildPharmacyLabelZpl,
  buildSpecimenLabelZpl,
} from './zpl-label.util';

export interface ThermalLabelResponse {
  kind: 'SPECIMEN' | 'WRISTBAND' | 'PHARMACY' | 'CRYO_STRAW';
  sizeMm: { width: number; height: number };
  title: string;
  zpl: string;
  qrDataUrl: string;
  barcodeValue: string;
  fields: Record<string, string | number | null>;
}

export interface SendRawZplResult {
  sent: boolean;
  printerIp: string;
  port: number;
  bytesSent: number;
}

const HOSPITAL_SELECT = {
  name: true,
  nameAr: true,
  displayName: true,
  displayNameAr: true,
} as const;

const MAX_ZPL_BYTES = 65_536;
const MIN_THERMAL_PRINTER_PORT = 9100;
const MAX_THERMAL_PRINTER_PORT = 9109;

function parseThermalPrinterAllowlist(): Set<string> {
  const raw = process.env.THERMAL_PRINTER_ALLOWLIST || '';
  return new Set(
    raw
      .split(',')
      .map((entry) => normalizeClientIp(entry))
      .filter(Boolean),
  );
}

function isAllowedThermalPrinterIp(cleanIp: string): boolean {
  if (!net.isIPv4(cleanIp)) return false;
  const [a, b] = cleanIp.split('.').map(Number);

  // Never allow loopback, unspecified, metadata/link-local, or multicast even if allowlisted
  if (a === 127 || a === 0 || (a === 169 && b === 254) || a >= 224) {
    return false;
  }

  const allowlist = parseThermalPrinterAllowlist();
  if (allowlist.has(cleanIp)) {
    return true;
  }

  // Block Docker bridge (172.16.0.0/12) and CGNAT (100.64.0.0/10) unless explicitly allowlisted
  if (a === 172 && b >= 16 && b <= 31) return false;
  if (a === 100 && b >= 64 && b <= 127) return false;

  // Standard hospital LAN printer subnets
  if (a === 192 && b === 168) return true;
  if (a === 10) return true;
  return false;
}

@Injectable()
export class ThermalLabelsService {
  constructor(private readonly prisma: PrismaService) {}

  private async toQrDataUrl(value: string): Promise<string> {
    return QRCode.toDataURL(value, {
      width: 180,
      margin: 1,
      errorCorrectionLevel: 'M',
    });
  }

  async getSpecimenLabel(
    hospitalId: number,
    specimenId: number,
  ): Promise<ThermalLabelResponse> {
    const specimen = await this.prisma.labSpecimen.findFirst({
      where: { id: specimenId, hospitalId },
      include: {
        hospital: { select: HOSPITAL_SELECT },
        labOrder: {
          include: {
            test: { select: { name: true, code: true } },
            order: {
              include: {
                encounter: {
                  include: {
                    patient: {
                      select: { fullName: true, mrn: true },
                    },
                  },
                },
              },
            },
          },
        },
      },
    });

    if (!specimen) {
      throw new NotFoundException('العينة المخبرية غير موجودة في هذه المؤسسة.');
    }

    const hospitalName =
      resolveHospitalDisplayName(specimen.hospital, 'ar') ||
      'مستشفى السرايا الطبي';
    const patient = specimen.labOrder.order.encounter.patient;
    const collectedAt = specimen.collectedAt
      .toISOString()
      .replace('T', ' ')
      .slice(0, 16);
    const testName = specimen.labOrder.test.name;

    const zpl = buildSpecimenLabelZpl({
      hospitalName,
      patientName: patient.fullName,
      mrn: patient.mrn,
      barcode: specimen.barcode,
      specimenType: specimen.specimenType,
      testName,
      collectedAt,
    });
    const qrDataUrl = await this.toQrDataUrl(specimen.barcode);

    return {
      kind: 'SPECIMEN',
      sizeMm: { width: 50, height: 25 },
      title: `ملصق عينة مخبرية — ${specimen.barcode}`,
      zpl,
      qrDataUrl,
      barcodeValue: specimen.barcode,
      fields: {
        hospitalName,
        patientName: patient.fullName,
        mrn: patient.mrn,
        barcode: specimen.barcode,
        specimenType: specimen.specimenType,
        testName,
        collectedAt,
      },
    };
  }

  async getPatientWristband(
    hospitalId: number,
    patientId: number,
  ): Promise<ThermalLabelResponse> {
    const patient = await this.prisma.patient.findFirst({
      where: { id: patientId, hospitalId, isDeleted: false },
      include: {
        hospital: { select: HOSPITAL_SELECT },
        allergies: {
          select: { allergen: true, severity: true },
          take: 5,
        },
      },
    });

    if (!patient) {
      throw new NotFoundException('المريض غير موجود في هذه المؤسسة.');
    }

    const hospitalName =
      resolveHospitalDisplayName(patient.hospital, 'ar') ||
      'مستشفى السرايا الطبي';
    const dob = patient.dateOfBirth
      ? patient.dateOfBirth.toISOString().slice(0, 10)
      : null;
    const allergyAlert =
      patient.allergies.length > 0
        ? patient.allergies
            .map((a) => `${a.allergen}${a.severity ? ` (${a.severity})` : ''}`)
            .join(', ')
        : null;

    const zpl = buildPatientWristbandZpl({
      hospitalName,
      patientName: patient.fullName,
      mrn: patient.mrn,
      dob,
      gender: patient.gender,
      allergyAlert,
    });
    const qrDataUrl = await this.toQrDataUrl(patient.mrn);

    return {
      kind: 'WRISTBAND',
      sizeMm: { width: 100, height: 25 },
      title: `سوار تعريف المريض — ${patient.mrn}`,
      zpl,
      qrDataUrl,
      barcodeValue: patient.mrn,
      fields: {
        hospitalName,
        patientName: patient.fullName,
        mrn: patient.mrn,
        dob,
        gender: patient.gender,
        allergyAlert,
      },
    };
  }

  async getPharmacyLabel(
    hospitalId: number,
    prescriptionItemId: number,
  ): Promise<ThermalLabelResponse> {
    const item = await this.prisma.prescriptionItem.findFirst({
      where: {
        id: prescriptionItemId,
        prescription: { hospitalId },
      },
      include: {
        product: {
          select: { name: true, strength: true, form: true, code: true },
        },
        prescription: {
          include: {
            hospital: { select: HOSPITAL_SELECT },
            patient: { select: { fullName: true, mrn: true } },
          },
        },
      },
    });

    if (!item) {
      throw new NotFoundException(
        'بند الوصفة الطبية غير موجود في هذه المؤسسة.',
      );
    }

    const hospitalName =
      resolveHospitalDisplayName(item.prescription.hospital, 'ar') ||
      'مستشفى السرايا الطبي';
    const patient = item.prescription.patient;
    const rxCode = `RX-${item.prescriptionId}-${item.id}`;
    const issuedDate = item.prescription.createdAt.toISOString().slice(0, 10);

    const zpl = buildPharmacyLabelZpl({
      hospitalName,
      patientName: patient.fullName,
      mrn: patient.mrn,
      drugName: item.product.name,
      strength: item.product.strength,
      dose: item.dose,
      route: item.route,
      frequency: item.frequency,
      durationDays: item.durationDays,
      quantity: item.quantity,
      notes: item.notes,
      rxCode,
      issuedDate,
    });
    const qrDataUrl = await this.toQrDataUrl(rxCode);

    return {
      kind: 'PHARMACY',
      sizeMm: { width: 60, height: 40 },
      title: `ملصق دواء — ${item.product.name}`,
      zpl,
      qrDataUrl,
      barcodeValue: rxCode,
      fields: {
        hospitalName,
        patientName: patient.fullName,
        mrn: patient.mrn,
        drugName: item.product.name,
        strength: item.product.strength,
        dose: item.dose,
        route: item.route,
        frequency: item.frequency,
        durationDays: item.durationDays,
        quantity: item.quantity,
        notes: item.notes,
        rxCode,
        issuedDate,
      },
    };
  }

  async getCryoStrawLabel(
    hospitalId: number,
    cryoItemId: number,
  ): Promise<ThermalLabelResponse> {
    const item = await this.prisma.cryoItem.findFirst({
      where: {
        id: cryoItemId,
        canister: { tank: { hospitalId } },
      },
      include: {
        patient: {
          select: {
            fullName: true,
            mrn: true,
            hospital: { select: HOSPITAL_SELECT },
          },
        },
        canister: {
          include: {
            tank: { select: { code: true, name: true } },
          },
        },
      },
    });
    if (!item) {
      throw new NotFoundException('عيّنة التجميد غير موجودة في هذه المؤسسة.');
    }

    const hospitalName =
      resolveHospitalDisplayName(item.patient.hospital, 'ar') ||
      'مستشفى السرايا الطبي';
    const barcodeCode = item.barcodeCode || `CRYO-${hospitalId}-${item.id}`;
    const freezeDate = item.freezeDate.toISOString().slice(0, 10);

    const zpl = buildCryoStrawLabelZpl({
      hospitalName,
      patientName: item.patient.fullName,
      mrn: item.patient.mrn,
      barcodeCode,
      itemType: item.itemType,
      tankCode: item.canister.tank.code,
      canisterCode: item.canister.code,
      caneCode: item.caneCode,
      gobletColor: item.gobletColor,
      freezeDate,
    });
    const qrDataUrl = await this.toQrDataUrl(barcodeCode);

    return {
      kind: 'CRYO_STRAW',
      sizeMm: { width: 40, height: 15 },
      title: `ملصق قصبة تجميد — ${barcodeCode}`,
      zpl,
      qrDataUrl,
      barcodeValue: barcodeCode,
      fields: {
        hospitalName,
        patientName: item.patient.fullName,
        mrn: item.patient.mrn,
        barcodeCode,
        itemType: item.itemType,
        tankCode: item.canister.tank.code,
        canisterCode: item.canister.code,
        caneCode: item.caneCode,
        gobletColor: item.gobletColor,
        freezeDate,
      },
    };
  }

  async sendRawZplToNetworkPrinter(
    _hospitalId: number,
    input: { printerIp: string; port?: number; zpl: string },
  ): Promise<SendRawZplResult> {
    const cleanIp = normalizeClientIp(input.printerIp);
    if (!isAllowedThermalPrinterIp(cleanIp)) {
      throw new BadRequestException(
        'عنوان IP للطابعة الحرارية غير مسموح به (يُقبل LAN 10.x / 192.168.x فقط دون Loopback أو جسر Docker).',
      );
    }

    const port = input.port ?? 9100;
    if (
      !Number.isInteger(port) ||
      port < MIN_THERMAL_PRINTER_PORT ||
      port > MAX_THERMAL_PRINTER_PORT
    ) {
      throw new BadRequestException(
        'منفذ الطابعة الحرارية يجب أن يكون ضمن النطاق المسموح (9100–9109).',
      );
    }

    const zpl = (input.zpl ?? '').trim();
    if (!zpl.startsWith('^XA') || !zpl.endsWith('^XZ')) {
      throw new BadRequestException(
        'صيغة أوامر ZPL غير صالحة (يجب أن تبدأ بـ ^XA وتنتهي بـ ^XZ).',
      );
    }

    const payload = Buffer.from(`${zpl}\n`, 'utf8');
    if (payload.byteLength > MAX_ZPL_BYTES) {
      throw new BadRequestException(
        'حجم أمر الطباعة يتجاوز الحد المسموح (64KB).',
      );
    }

    await new Promise<void>((resolve, reject) => {
      const socket = new net.Socket();
      let settled = false;
      const done = (err?: Error) => {
        if (settled) return;
        settled = true;
        socket.destroy();
        if (err) reject(err);
        else resolve();
      };

      socket.setTimeout(4000);
      socket.connect(port, cleanIp, () => {
        socket.write(payload, (writeErr) => {
          if (writeErr) done(writeErr);
          else socket.end(() => done());
        });
      });
      socket.on('timeout', () =>
        done(new Error('انتهت مهلة الاتصال بالطابعة الحرارية (4s).')),
      );
      socket.on('error', (err) => done(err));
    });

    return {
      sent: true,
      printerIp: cleanIp,
      port,
      bytesSent: payload.byteLength,
    };
  }
}
