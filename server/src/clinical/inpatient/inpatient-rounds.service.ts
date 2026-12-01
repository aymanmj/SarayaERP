import { Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';
import {
  NoteType,
  EncounterType,
  EncounterStatus,
  CarePlanStatus,
  CarePlanType,
} from '@prisma/client';

@Injectable()
export class InpatientRoundsService {
  constructor(private prisma: PrismaService) {}

  private async assertEncounterInHospital(
    hospitalId: number,
    encounterId: number,
  ) {
    const encounter = await this.prisma.encounter.findFirst({
      where: { id: encounterId, hospitalId, isDeleted: false },
      select: { id: true },
    });
    if (!encounter) {
      throw new NotFoundException('الحالة غير موجودة في هذه المنشأة');
    }
    return encounter;
  }

  private async assertCarePlanItemInHospital(
    hospitalId: number,
    itemId: number,
  ) {
    const item = await this.prisma.carePlanItem.findFirst({
      where: {
        id: itemId,
        encounter: { hospitalId, isDeleted: false },
      },
      select: { id: true },
    });
    if (!item) {
      throw new NotFoundException('بند خطة الرعاية غير موجود في هذه المنشأة');
    }
    return item;
  }

  // --- Doctor Rotation / Rounds ---

  async getMyPatients(
    hospitalId: number,
    doctorId: number,
    page: number = 1,
    limit: number = 20,
  ) {
    const skip = (page - 1) * limit;

    const [items, totalCount] = await this.prisma.$transaction([
      this.prisma.encounter.findMany({
        where: {
          hospitalId,
          isDeleted: false,
          type: EncounterType.IPD,
          status: EncounterStatus.OPEN,
          doctorId: doctorId,
        },
        include: {
          patient: true,
          admission: true, // [NEW] Added for mobile rounds
          bedAssignments: {
            where: { to: null },
            include: {
              bed: {
                include: { ward: true },
              },
            },
          },
          clinicalNotes: {
            orderBy: { createdAt: 'desc' },
            take: 1,
            where: { type: NoteType.DOCTOR_ROUND },
          },

          carePlanItems: {
            where: { status: CarePlanStatus.ACTIVE },
            include: {
              executions: { orderBy: { executedAt: 'desc' }, take: 1 },
            },
          },
          vitalSigns: {
            orderBy: { createdAt: 'desc' },
            take: 1,
          },
        },
        skip,
        take: limit,
        orderBy: { createdAt: 'desc' },
      }),
      this.prisma.encounter.count({
        where: {
          hospitalId,
          isDeleted: false,
          type: EncounterType.IPD,
          status: EncounterStatus.OPEN,
          doctorId: doctorId,
        },
      }),
    ]);

    return {
      data: items,
      meta: {
        totalCount,
        page,
        limit,
        totalPages: Math.ceil(totalCount / limit),
      },
    };
  }

  // --- All Inpatients for Nursing ---

  async getAllInpatients(
    hospitalId: number,
    requestingUserId?: number,
    page: number = 1,
    limit: number = 20,
  ) {
    const skip = (page - 1) * limit;
    let departmentIdFilter: number | undefined = undefined;

    // If a specific user is requesting, check their department
    if (requestingUserId) {
      const user = await this.prisma.user.findUnique({
        where: { id: requestingUserId },
        select: { departmentId: true, isDoctor: true },
      });

      // Only filter if user has a department and is NOT a doctor (Doctors see their own rotation)
      // Although doctors use a different endpoint, this is a safe fallback.
      // We focus on Nurses here.
      if (user && user.departmentId && !user.isDoctor) {
        departmentIdFilter = user.departmentId;
      }
    }

    const [items, totalCount] = await this.prisma.$transaction([
      this.prisma.encounter.findMany({
        where: {
          type: EncounterType.IPD,
          status: EncounterStatus.OPEN,
          patient: { hospitalId },
          // ✅ [NEW] Filter by assigned department if applicable
          ...(departmentIdFilter ? { departmentId: departmentIdFilter } : {}),
        },
        include: {
          patient: true,
          doctor: { select: { id: true, fullName: true } },
          bedAssignments: {
            where: { to: null },
            include: {
              bed: {
                include: { ward: true },
              },
            },
          },
          carePlanItems: {
            where: { status: CarePlanStatus.ACTIVE },
            include: {
              createdBy: true,
              executions: {
                orderBy: { executedAt: 'desc' },
                take: 1,
                include: { executedBy: true },
              },
            },
            orderBy: { createdAt: 'desc' },
          },
          vitalSigns: {
            orderBy: { createdAt: 'desc' },
            take: 1,
          },
        },
        skip,
        take: limit,
        orderBy: { createdAt: 'desc' },
      }),
      this.prisma.encounter.count({
        where: {
          type: EncounterType.IPD,
          status: EncounterStatus.OPEN,
          patient: { hospitalId },
          ...(departmentIdFilter ? { departmentId: departmentIdFilter } : {}),
        },
      }),
    ]);

    return {
      data: items,
      meta: {
        totalCount,
        page,
        limit,
        totalPages: Math.ceil(totalCount / limit),
      },
    };
  }

  async addRoundNote(
    hospitalId: number,
    encounterId: number,
    doctorId: number,
    content: string,
    type: NoteType = NoteType.DOCTOR_ROUND,
  ) {
    await this.assertEncounterInHospital(hospitalId, encounterId);
    return this.prisma.clinicalNote.create({
      data: {
        encounterId,
        createdById: doctorId,
        content,
        type,
      },
    });
  }

  async getNotes(hospitalId: number, encounterId: number) {
    await this.assertEncounterInHospital(hospitalId, encounterId);
    return this.prisma.clinicalNote.findMany({
      where: {
        encounterId,
        encounter: { hospitalId, isDeleted: false },
      },
      include: {
        createdBy: true,
      },
      orderBy: { createdAt: 'desc' },
    });
  }

  // --- Care Plan (Orders/Instructions) ---

  async addCarePlanItem(
    hospitalId: number,
    encounterId: number,
    doctorId: number,
    instruction: string,
    type: CarePlanType = CarePlanType.OTHER,
    frequency?: string,
  ) {
    await this.assertEncounterInHospital(hospitalId, encounterId);
    return this.prisma.carePlanItem.create({
      data: {
        encounterId,
        createdById: doctorId,
        instruction,
        type,
        frequency,
      },
    });
  }

  async getCarePlan(hospitalId: number, encounterId: number) {
    await this.assertEncounterInHospital(hospitalId, encounterId);
    return this.prisma.carePlanItem.findMany({
      where: {
        encounterId,
        encounter: { hospitalId, isDeleted: false },
        status: CarePlanStatus.ACTIVE,
      },
      orderBy: { createdAt: 'desc' },
      include: {
        createdBy: true,
        executions: {
          orderBy: { executedAt: 'desc' },
          include: { executedBy: true },
        },
      },
    });
  }

  async completeCarePlanItem(hospitalId: number, itemId: number) {
    await this.assertCarePlanItemInHospital(hospitalId, itemId);
    return this.prisma.carePlanItem.update({
      where: { id: itemId },
      data: { status: CarePlanStatus.COMPLETED },
    });
  }

  // --- Nursing Execution (New) ---

  async executeCarePlanItem(
    hospitalId: number,
    carePlanItemId: number,
    nurseId: number,
    resultValue?: string,
    note?: string,
  ) {
    await this.assertCarePlanItemInHospital(hospitalId, carePlanItemId);
    return this.prisma.carePlanExecution.create({
      data: {
        carePlanItemId,
        executedById: nurseId,
        resultValue,
        note,
      },
    });
  }

  async getExecutionHistory(hospitalId: number, carePlanItemId: number) {
    await this.assertCarePlanItemInHospital(hospitalId, carePlanItemId);
    return this.prisma.carePlanExecution.findMany({
      where: {
        carePlanItemId,
        carePlanItem: {
          encounter: { hospitalId, isDeleted: false },
        },
      },
      orderBy: { executedAt: 'desc' },
      include: { executedBy: true },
    });
  }

  // --- Utility / Data Fixes ---

  async fixDepartmentIds(hospitalId: number) {
    // Find all OPEN IPD encounters with missing departmentId in this hospital
    const encounters = await this.prisma.encounter.findMany({
      where: {
        hospitalId,
        isDeleted: false,
        type: EncounterType.IPD,
        status: EncounterStatus.OPEN,
        departmentId: null,
        doctorId: { not: null },
      },
      include: {
        doctor: { select: { id: true, departmentId: true } },
      },
    });

    const results: string[] = [];
    for (const enc of encounters) {
      if (enc.doctor && enc.doctor.departmentId) {
        await this.prisma.encounter.updateMany({
          where: { id: enc.id, hospitalId },
          data: { departmentId: enc.doctor.departmentId },
        });
        results.push(
          `Fixed Encounter #${enc.id}: Assigned Dept #${enc.doctor.departmentId}`,
        );
      } else {
        results.push(
          `Skipped Encounter #${enc.id}: Doctor #${enc.doctorId} has no department.`,
        );
      }
    }
    return { fixedCount: results.length, details: results };
  }
}
