import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../../prisma/prisma.service';
import { CreateObstetricHistoryDto } from '../dto/create-obstetric-history.dto';
import { UpdateObstetricHistoryDto } from '../dto/update-obstetric-history.dto';

interface ObstetricHistoryRawInput {
  patientId?: unknown;
  gravida?: unknown;
  para?: unknown;
  abortion?: unknown;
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

  async create(dto: CreateObstetricHistoryDto) {
    const raw = dto as unknown as ObstetricHistoryRawInput;
    const patientId = Number(raw.patientId);

    // Check if history already exists for this patient
    const existing = await this.prisma.obstetricHistory.findUnique({
      where: { patientId },
    });

    if (existing) {
      return this.updateByPatientId(patientId, dto);
    }

    // Sanitize input
    const data: Prisma.ObstetricHistoryUncheckedCreateInput = {
      patientId,
      gravida: Number(raw.gravida || 0),
      para: Number(raw.para || 0),
      abortion: Number(raw.abortion || 0),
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

  async findOneByPatientId(patientId: number) {
    const history = await this.prisma.obstetricHistory.findUnique({
      where: { patientId },
      include: { patient: true },
    });
    return history;
  }

  async updateByPatientId(patientId: number, dto: UpdateObstetricHistoryDto) {
    const raw = dto as unknown as ObstetricHistoryRawInput;
    // Upsert logic: create if not exists
    // Sanitize input for update as well
    const updateData: Prisma.ObstetricHistoryUncheckedUpdateInput = {};
    if (raw.gravida !== undefined) updateData.gravida = Number(raw.gravida);
    if (raw.para !== undefined) updateData.para = Number(raw.para);
    if (raw.abortion !== undefined) updateData.abortion = Number(raw.abortion);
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
        abortion: Number(raw.abortion || 0),
        prevCSCount: Number(raw.prevCSCount || 0),
        lastDeliveryDate: toOptionalIsoDate(raw.lastDeliveryDate),
        bloodGroup: toOptionalString(raw.bloodGroup),
        riskFactors: toOptionalString(raw.riskFactors),
        notes: toOptionalString(raw.notes),
      },
    });
  }
}
