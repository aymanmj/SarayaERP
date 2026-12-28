import { Injectable, Logger, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';
import { Cron, CronExpression } from '@nestjs/schedule';
import { UpsertRegistryDto } from './dto/upsert-registry.dto';

@Injectable()
export class RegistriesService {
  private readonly logger = new Logger(RegistriesService.name);

  constructor(private prisma: PrismaService) {}

  async listRegistries(hospitalId: number) {
    return this.prisma.patientRegistry.findMany({
      where: { hospitalId },
      include: {
        criteria: true,
        careGapRules: {
          orderBy: [{ isActive: 'desc' }, { createdAt: 'asc' }],
        },
        _count: {
          select: {
            members: true,
            careGapRules: true,
          },
        },
      },
      orderBy: { name: 'asc' },
    });
  }

  async getRegistry(hospitalId: number, registryId: number) {
    const registry = await this.prisma.patientRegistry.findFirst({
      where: { id: registryId, hospitalId },
      include: {
        criteria: true,
        careGapRules: {
          orderBy: [{ isActive: 'desc' }, { createdAt: 'asc' }],
        },
      },
    });

    if (!registry) {
      throw new NotFoundException('السجل المطلوب غير موجود');
    }

    return registry;
  }

  async createRegistry(hospitalId: number, dto: UpsertRegistryDto) {
    return this.prisma.patientRegistry.create({
      data: {
        hospitalId,
        name: dto.name,
        description: dto.description,
        isActive: dto.isActive ?? true,
        criteria: {
          create: dto.criteria.map((criteria) => ({
            type: criteria.type,
            operator: criteria.operator,
            value: criteria.value,
          })),
        },
        careGapRules: {
          create: dto.careGapRules.map((rule) => ({
            name: rule.name,
            description: rule.description,
            targetType: rule.targetType,
            targetValue: rule.targetValue,
            frequencyDays: rule.frequencyDays,
            isActive: rule.isActive ?? true,
          })),
        },
      },
      include: {
        criteria: true,
        careGapRules: true,
      },
    });
  }

  async updateRegistry(
    hospitalId: number,
    registryId: number,
    dto: UpsertRegistryDto,
  ) {
    const existing = await this.getRegistry(hospitalId, registryId);

    return this.prisma.$transaction(async (tx) => {
      await tx.patientRegistry.update({
        where: { id: registryId },
        data: {
          name: dto.name,
          description: dto.description,
          isActive: dto.isActive ?? existing.isActive,
        },
      });

      await tx.registryCriteria.deleteMany({
        where: { registryId },
      });

      if (dto.criteria.length > 0) {
        await tx.registryCriteria.createMany({
          data: dto.criteria.map((criteria) => ({
            registryId,
            type: criteria.type,
            operator: criteria.operator,
            value: criteria.value,
          })),
        });
      }

      const incomingRuleIds = dto.careGapRules
        .map((rule) => rule.id)
        .filter((id): id is number => typeof id === 'number');

      const existingRuleIds = existing.careGapRules.map((rule) => rule.id);
      const missingRuleIds = existingRuleIds.filter(
        (id) => !incomingRuleIds.includes(id),
      );

      if (missingRuleIds.length > 0) {
        await tx.careGapRule.updateMany({
          where: { id: { in: missingRuleIds } },
          data: { isActive: false },
        });
      }

      for (const rule of dto.careGapRules) {
        if (rule.id && existingRuleIds.includes(rule.id)) {
          await tx.careGapRule.update({
            where: { id: rule.id },
            data: {
              name: rule.name,
              description: rule.description,
              targetType: rule.targetType,
              targetValue: rule.targetValue,
              frequencyDays: rule.frequencyDays,
              isActive: rule.isActive ?? true,
            },
          });
        } else {
          await tx.careGapRule.create({
            data: {
              registryId,
              name: rule.name,
              description: rule.description,
              targetType: rule.targetType,
              targetValue: rule.targetValue,
              frequencyDays: rule.frequencyDays,
              isActive: rule.isActive ?? true,
            },
          });
        }
      }

      return tx.patientRegistry.findUnique({
        where: { id: registryId },
        include: {
          criteria: true,
          careGapRules: {
            orderBy: [{ isActive: 'desc' }, { createdAt: 'asc' }],
          },
        },
      });
    });
  }

  /**
   * Evaluates all patients against Registry Criteria and automatically enrolls them.
   * Runs daily at 1 AM.
   */
  @Cron(CronExpression.EVERY_DAY_AT_1AM)
  async evaluateRegistryMemberships() {
    this.logger.log('Starting daily Registry Membership evaluation...');
    const registries = await this.prisma.patientRegistry.findMany({
      include: { criteria: true },
    });
    const evaluatedPatients = new Set<number>();
    let added = 0;

    for (const registry of registries) {
      // Find patients matching the criteria
      // Note: In a real advanced system, this would be a dynamic query builder.
      // For this implementation, we evaluate simple rules.
      const enrolledPatients = await this.evaluateCriteria(registry.criteria);

      for (const patientId of enrolledPatients) {
        evaluatedPatients.add(patientId);
        const existingMembership =
          await this.prisma.patientRegistryMembership.findUnique({
            where: {
              registryId_patientId: { registryId: registry.id, patientId },
            },
          });

        if (!existingMembership || existingMembership.status !== 'ACTIVE') {
          added += 1;
        }

        await this.prisma.patientRegistryMembership.upsert({
          where: {
            registryId_patientId: { registryId: registry.id, patientId },
          },
          update: { status: 'ACTIVE' },
          create: {
            registryId: registry.id,
            patientId,
            status: 'ACTIVE',
          },
        });
      }
    }
    this.logger.log('Registry Membership evaluation completed.');
    return { evaluated: evaluatedPatients.size, added };
  }

  /**
   * Evaluates Care Gap Rules for all active members in all registries.
   * Runs daily at 2 AM.
   */
  @Cron(CronExpression.EVERY_DAY_AT_2AM)
  async evaluateCareGaps() {
    this.logger.log('Starting daily Care Gaps evaluation...');
    const activeRules = await this.prisma.careGapRule.findMany({
      where: { isActive: true },
      include: { registry: true },
    });
    let evaluated = 0;
    let opened = 0;
    let closed = 0;

    for (const rule of activeRules) {
      const memberships = await this.prisma.patientRegistryMembership.findMany({
        where: { registryId: rule.registryId, status: 'ACTIVE' },
      });

      for (const member of memberships) {
        evaluated += 1;
        const hasGap = await this.checkPatientGap(member.patientId, rule);

        if (hasGap) {
          // Check if an OPEN gap already exists for this rule and patient
          const existingGap = await this.prisma.careGap.findFirst({
            where: {
              ruleId: rule.id,
              patientId: member.patientId,
              status: 'OPEN',
            },
          });

          if (!existingGap) {
            await this.prisma.careGap.create({
              data: {
                ruleId: rule.id,
                patientId: member.patientId,
                status: 'OPEN',
                dueDate: new Date(), // Immediate due date
              },
            });
            opened += 1;
            this.logger.log(
              `Created Care Gap for Patient ${member.patientId} - Rule: ${rule.name}`,
            );
          }
        } else {
          // If the patient fulfilled the requirement, close any OPEN gaps
          const closedResult = await this.prisma.careGap.updateMany({
            where: {
              ruleId: rule.id,
              patientId: member.patientId,
              status: 'OPEN',
            },
            data: {
              status: 'CLOSED',
              closedAt: new Date(),
              closureReason: 'System auto-closure: Requirement met',
            },
          });
          closed += closedResult.count;
        }
      }
    }
    this.logger.log('Care Gaps evaluation completed.');
    return { evaluated, opened, closed };
  }

  // --- Helper Methods ---

  private async evaluateCriteria(
    criteriaList: { type?: string; value?: string }[],
  ): Promise<number[]> {
    if (!criteriaList || criteriaList.length === 0) return [];

    const matchingPatientIds = new Set<number>();

    // Simplistic evaluation: Get all patients that have the diagnosis if criteria is DIAGNOSIS
    for (const criteria of criteriaList) {
      if (criteria.type === 'DIAGNOSIS' && criteria.value) {
        const encounterDiagnoses =
          await this.prisma.encounterDiagnosis.findMany({
            where: { diagnosisCode: { code: criteria.value } },
            select: { encounter: { select: { patientId: true } } },
          });
        encounterDiagnoses.forEach((ed) =>
          matchingPatientIds.add(ed.encounter.patientId),
        );
      }
    }

    return Array.from(matchingPatientIds);
  }

  private async checkPatientGap(
    patientId: number,
    rule: {
      frequencyDays: number;
      targetType: string;
      targetValue: string;
    },
  ): Promise<boolean> {
    const cutoffDate = new Date();
    cutoffDate.setDate(cutoffDate.getDate() - rule.frequencyDays);

    if (rule.targetType === 'LAB_TEST') {
      const recentTest = await this.prisma.labOrder.findFirst({
        where: {
          order: {
            encounter: { patientId },
            createdAt: { gte: cutoffDate },
          },
          test: { code: rule.targetValue },
          resultStatus: 'COMPLETED',
        },
      });
      return !recentTest; // If no recent test, there IS a gap
    }

    // Default to true (gap exists) if rule type is unknown
    return true;
  }

  // --- Public APIs ---

  async getPatientGaps(patientId: number) {
    return this.prisma.careGap.findMany({
      where: { patientId, status: 'OPEN' },
      include: { rule: true },
    });
  }

  async closeGap(gapId: number, reason: string) {
    return this.prisma.careGap.update({
      where: { id: gapId },
      data: {
        status: 'CLOSED',
        closedAt: new Date(),
        closureReason: reason,
      },
    });
  }

  async getRegistryAnalytics(registryId: number) {
    const totalMembers = await this.prisma.patientRegistryMembership.count({
      where: { registryId, status: 'ACTIVE' },
    });

    const openGaps = await this.prisma.careGap.count({
      where: {
        rule: { registryId },
        status: 'OPEN',
      },
    });

    return { totalMembers, openGaps };
  }
}
