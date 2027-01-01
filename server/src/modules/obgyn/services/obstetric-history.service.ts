import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Gender, Prisma } from '@prisma/client';
import { PrismaService } from '../../../prisma/prisma.service';
import { CreateObstetricHistoryDto } from '../dto/create-obstetric-history.dto';
import { UpdateObstetricHistoryDto } from '../dto/update-obstetric-history.dto';

interface ObstetricHistoryRawInput {
  patientId?: unknown;
  gravida?: unknown;
  para?: unknown;
  termDeliveries?: unknown;
  pretermDeliveries?: unknown;
  abortion?: unknown;
  livingChildren?: unknown;
  prevCSCount?: unknown;
  lastDeliveryDate?: unknown;
  bloodGroup?: unknown;
  riskFactors?: unknown;
  notes?: unknown;
}

function toOptionalString(value: unknown): string | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value === 'string') return value;
  if (typeof value === 'number' || typeof value === 'boolean') {
    return String(value);
  }
  return undefined;
}

function toOptionalIsoDate(value: unknown): string | null {
  if (!value) return null;
  if (
    value instanceof Date ||
    typeof value === 'string' ||
    typeof value === 'number'
  ) {
    return new Date(value).toISOString();
  }
  return null;
}

@Injectable()
export class ObstetricHistoryService {
  constructor(private prisma: PrismaService) {}

  private async assertHospitalFemalePatient(
    hospitalId: number,
    patientId: number,
    requireFemale: boolean,
  ) {
    if (!Number.isInteger(patientId) || patientId <= 0) {
      throw new BadRequestException('معرّف المريضة غير صالح.');
    }
    const patient = await this.prisma.patient.findFirst({
      where: { id: patientId, hospitalId, isDeleted: false },
      select: { id: true, gender: true },
    });
    if (!patient) {
      throw new NotFoundException('المريضة غير موجودة في هذه المؤسسة.');
    }
    if (requireFemale && patient.gender !== Gender.FEMALE) {
      throw new BadRequestException(
        'سجل التاريخ التوليدي مخصّص للمريضات الإناث فقط.',
      );
    }
    return patient;
  }

  async create(hospitalId: number, dto: CreateObstetricHistoryDto) {
    const raw = dto as unknown as ObstetricHistoryRawInput;
    const patientId = Number(raw.patientId);
    await this.assertHospitalFemalePatient(hospitalId, patientId, true);

    const existing = await this.prisma.obstetricHistory.findUnique({
      where: { patientId },
    });

    if (existing) {
      return this.updateByPatientId(hospitalId, patientId, dto);
    }

    const data: Prisma.ObstetricHistoryUncheckedCreateInput = {
      patientId,
      gravida: Number(raw.gravida || 0),
      para: Number(raw.para || 0),
      termDeliveries: Number(raw.termDeliveries || 0),
      pretermDeliveries: Number(raw.pretermDeliveries || 0),
      abortion: Number(raw.abortion || 0),
      livingChildren: Number(raw.livingChildren || 0),
      prevCSCount: Number(raw.prevCSCount || 0),
      lastDeliveryDate: toOptionalIsoDate(raw.lastDeliveryDate),
      bloodGroup: toOptionalString(raw.bloodGroup),
      riskFactors: toOptionalString(raw.riskFactors),
      notes: toOptionalString(raw.notes),
    };

    return this.prisma.obstetricHistory.create({
      data,
    });
  }

  async findOneByPatientId(hospitalId: number, patientId: number) {
    await this.assertHospitalFemalePatient(hospitalId, patientId, false);
    return this.prisma.obstetricHistory.findUnique({
      where: { patientId },
      include: {
        patient: {
          select: { id: true, fullName: true, mrn: true, gender: true },
        },
      },
    });
  }

  async updateByPatientId(
    hospitalId: number,
    patientId: number,
    dto: UpdateObstetricHistoryDto,
  ) {
    await this.assertHospitalFemalePatient(hospitalId, patientId, true);

    const raw = dto as unknown as ObstetricHistoryRawInput;
    const updateData: Prisma.ObstetricHistoryUncheckedUpdateInput = {};
    if (raw.gravida !== undefined) updateData.gravida = Number(raw.gravida);
    if (raw.para !== undefined) updateData.para = Number(raw.para);
    if (raw.termDeliveries !== undefined) {
      updateData.termDeliveries = Number(raw.termDeliveries);
    }
    if (raw.pretermDeliveries !== undefined) {
      updateData.pretermDeliveries = Number(raw.pretermDeliveries);
    }
    if (raw.abortion !== undefined) updateData.abortion = Number(raw.abortion);
    if (raw.livingChildren !== undefined) {
      updateData.livingChildren = Number(raw.livingChildren);
    }
    if (raw.prevCSCount !== undefined) {
      updateData.prevCSCount = Number(raw.prevCSCount);
    }
    if (raw.lastDeliveryDate !== undefined) {
      updateData.lastDeliveryDate = toOptionalIsoDate(raw.lastDeliveryDate);
    }
    if (raw.bloodGroup !== undefined) {
      updateData.bloodGroup = toOptionalString(raw.bloodGroup) ?? null;
    }
    if (raw.riskFactors !== undefined) {
      updateData.riskFactors = toOptionalString(raw.riskFactors) ?? null;
    }
    if (raw.notes !== undefined) {
      updateData.notes = toOptionalString(raw.notes) ?? null;
    }

    return this.prisma.obstetricHistory.upsert({
      where: { patientId },
      update: updateData,
      create: {
        patientId,
        gravida: Number(raw.gravida || 0),
        para: Number(raw.para || 0),
        termDeliveries: Number(raw.termDeliveries || 0),
        pretermDeliveries: Number(raw.pretermDeliveries || 0),
        abortion: Number(raw.abortion || 0),
        livingChildren: Number(raw.livingChildren || 0),
        prevCSCount: Number(raw.prevCSCount || 0),
        lastDeliveryDate: toOptionalIsoDate(raw.lastDeliveryDate),
        bloodGroup: toOptionalString(raw.bloodGroup),
        riskFactors: toOptionalString(raw.riskFactors),
        notes: toOptionalString(raw.notes),
      },
    });
  }
}
