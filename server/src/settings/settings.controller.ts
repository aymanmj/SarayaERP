// src/settings/settings.controller.ts

import {
  Body,
  Controller,
  Get,
  Put,
  UseGuards,
  NotFoundException,
  Req,
} from '@nestjs/common';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { PermissionsGuard } from '../auth/permissions.guard';
import { Permissions } from '../auth/permissions.decorator';
import { CurrentUser } from '../auth/current-user.decorator';
import type { JwtPayload } from '../auth/jwt-payload.type';
import { PrismaService } from '../prisma/prisma.service';
import { AuditInTransaction } from '../audit/audit.decorator';
import { appendChainedAuditInTransaction } from '../audit/audit-chain';
import { publishCommittedCriticalAudit } from '../audit/siem.logger';
import { UpdateOrganizationSettingsDto } from './dto/update-organization-settings.dto';

@UseGuards(JwtAuthGuard, PermissionsGuard)
@Controller('settings')
export class SettingsController {
  constructor(private prisma: PrismaService) {}

  @Permissions('admin:view')
  @Get('organization')
  async getOrganization(@CurrentUser() user: JwtPayload) {
    const hospital = await this.prisma.hospital.findUnique({
      where: { id: user.hospitalId },
      select: {
        id: true,
        name: true,
        nameAr: true,
        nameEn: true,
        displayName: true,
        displayNameAr: true,
        displayNameEn: true,
        legalName: true,
        legalNameAr: true,
        legalNameEn: true,
        addressLine1: true,
        addressLine1Ar: true,
        addressLine1En: true,
        addressLine2: true,
        city: true,
        phone: true,
        email: true,
        website: true,
        logoUrl: true,
        printHeaderFooter: true,
        organizationId: true,
        organization: {
          include: {
            hospitals: {
              select: {
                id: true,
                code: true,
                name: true,
                displayName: true,
                city: true,
                isActive: true,
                _count: { select: { patients: true } },
              },
            },
          },
        },
      },
    });

    if (!hospital) throw new NotFoundException('المؤسسة غير موجودة.');

    let mpiEnableFederation = false;
    let mpiRequirePatientOTP = true; // default to true

    if (hospital.organizationId) {
      const settings = await this.prisma.orgSetting.findMany({
        where: {
          organizationId: hospital.organizationId,
          key: {
            in: ['mpi.enableFederation', 'mpi.requirePatientOTP'],
          },
        },
      });
      const enableSetting = settings.find(
        (s) => s.key === 'mpi.enableFederation',
      );
      if (enableSetting) mpiEnableFederation = enableSetting.value === 'true';

      const otpSetting = settings.find(
        (s) => s.key === 'mpi.requirePatientOTP',
      );
      if (otpSetting) mpiRequirePatientOTP = otpSetting.value === 'true';
    } else {
      const settings = await this.prisma.systemSetting.findMany({
        where: {
          hospitalId: hospital.id,
          key: {
            in: ['mpi.enableFederation', 'mpi.requirePatientOTP'],
          },
        },
      });
      const enableSetting = settings.find(
        (s) => s.key === 'mpi.enableFederation',
      );
      if (enableSetting) mpiEnableFederation = enableSetting.value === 'true';

      const otpSetting = settings.find(
        (s) => s.key === 'mpi.requirePatientOTP',
      );
      if (otpSetting) mpiRequirePatientOTP = otpSetting.value === 'true';
    }

    return {
      id: hospital.id,
      displayName: hospital.displayName ?? hospital.name,
      displayNameAr:
        hospital.displayNameAr ??
        hospital.nameAr ??
        hospital.displayName ??
        hospital.name,
      displayNameEn:
        hospital.displayNameEn ??
        hospital.nameEn ??
        hospital.displayName ??
        hospital.name,
      legalName: hospital.legalName ?? hospital.name,
      legalNameAr:
        hospital.legalNameAr ??
        hospital.legalName ??
        hospital.nameAr ??
        hospital.name,
      legalNameEn:
        hospital.legalNameEn ??
        hospital.legalName ??
        hospital.nameEn ??
        hospital.name,
      address: [
        hospital.addressLine1Ar ?? hospital.addressLine1,
        hospital.addressLine2,
        hospital.city,
      ]
        .filter(Boolean)
        .join(' - '),
      phone: hospital.phone ?? '',
      email: hospital.email ?? '',
      website: hospital.website ?? '',
      logoUrl: hospital.logoUrl ?? null,
      printHeaderFooter: hospital.printHeaderFooter,
      mpiEnableFederation,
      mpiRequirePatientOTP,
    };
  }

  // MPI Network Dashboard: Organization hierarchy + branches + stats
  @Permissions('admin:view')
  @Get('organization/network')
  async getOrganizationNetwork(@CurrentUser() user: JwtPayload) {
    const hospital = await this.prisma.hospital.findUnique({
      where: { id: user.hospitalId },
      include: {
        organization: {
          include: {
            children: { select: { id: true, name: true, type: true } },
            hospitals: {
              select: {
                id: true,
                code: true,
                name: true,
                displayName: true,
                city: true,
                isActive: true,
                _count: { select: { patients: true } },
              },
            },
          },
        },
      },
    });

    if (!hospital) throw new NotFoundException('المؤسسة غير موجودة.');

    // MPI Stats
    const [globalPatientCount, localPatientCount, linkedPatientCount] =
      await Promise.all([
        this.prisma.globalPatient.count({ where: { isDeleted: false } }),
        this.prisma.patient.count({
          where: { hospitalId: user.hospitalId, isDeleted: false },
        }),
        this.prisma.patient.count({
          where: {
            hospitalId: user.hospitalId,
            isDeleted: false,
            globalPatientId: { not: null },
          },
        }),
      ]);

    return {
      currentHospital: {
        id: hospital.id,
        code: hospital.code,
        name: hospital.displayName || hospital.name,
      },
      organization: hospital.organization
        ? {
            id: hospital.organization.id,
            code: hospital.organization.code,
            name: hospital.organization.name,
            type: hospital.organization.type,
            country: hospital.organization.country,
            currency: hospital.organization.currency,
          }
        : null,
      branches:
        hospital.organization?.hospitals.map((h) => ({
          id: h.id,
          code: h.code,
          name: h.displayName || h.name,
          city: h.city,
          isActive: h.isActive,
          patientCount: h._count.patients,
          isCurrent: h.id === user.hospitalId,
        })) || [],
      mpiStats: {
        globalPatientCount,
        localPatientCount,
        linkedPatientCount,
        linkPercentage:
          localPatientCount > 0
            ? Math.round((linkedPatientCount / localPatientCount) * 100)
            : 0,
      },
    };
  }

  @Permissions('admin:manage')
  @Put('organization')
  @AuditInTransaction()
  async updateOrganization(
    @CurrentUser() user: JwtPayload,
    @Body() dto: UpdateOrganizationSettingsDto,
    @Req() req: { body?: Record<string, unknown> }, // Extract from raw request to bypass ValidationPipe stripping
  ) {
    // نفكك العنوان الكامل ونخزّنه في addressLine1 مؤقتًا
    const addressLine1 = dto.address?.trim() || null;

    // By-pass ValidationPipe stripping in case production DTO isn't fully updated
    const rawPrintHeaderFooter = req?.body?.printHeaderFooter;
    const rawMpiEnable = req?.body?.mpiEnableFederation;
    const rawMpiRequireOTP = req?.body?.mpiRequirePatientOTP;

    const printHeaderFooter =
      rawPrintHeaderFooter !== undefined
        ? rawPrintHeaderFooter === true || rawPrintHeaderFooter === 'true'
        : (dto.printHeaderFooter ?? true);

    // Parse booleans strictly, supporting both boolean and string "true" / "false"
    const parseBool = (val: unknown, defaultVal?: boolean) => {
      if (val === undefined || val === null) return defaultVal;
      if (typeof val === 'boolean') return val;
      if (typeof val === 'string') return val.toLowerCase() === 'true';
      return defaultVal ?? false;
    };

    const mpiEnableFederation = parseBool(
      rawMpiEnable !== undefined ? rawMpiEnable : dto.mpiEnableFederation,
    );
    const mpiRequirePatientOTP = parseBool(
      rawMpiRequireOTP !== undefined
        ? rawMpiRequireOTP
        : dto.mpiRequirePatientOTP,
    );

    let committedAudit: Record<string, unknown> | null = null;
    await this.prisma.$transaction(async (tx) => {
      const hospital = await tx.hospital.update({
        where: { id: user.hospitalId },
        data: {
          displayName: dto.displayName?.trim() || null,
          legalName: dto.legalName?.trim() || null,
          addressLine1,
          phone: dto.phone?.trim() || null,
          email: dto.email?.trim() || null,
          website: dto.website?.trim() || null,
          logoUrl: dto.logoUrl?.trim() || null,
          printHeaderFooter: printHeaderFooter,
        },
        select: {
          id: true,
          name: true,
          displayName: true,
          legalName: true,
          addressLine1: true,
          addressLine2: true,
          city: true,
          phone: true,
          email: true,
          website: true,
          logoUrl: true,
          printHeaderFooter: true,
          organizationId: true,
        },
      });

      if (hospital.organizationId) {
        if (mpiEnableFederation !== undefined) {
          await tx.orgSetting.upsert({
            where: {
              organizationId_key: {
                organizationId: hospital.organizationId,
                key: 'mpi.enableFederation',
              },
            },
            update: { value: mpiEnableFederation ? 'true' : 'false' },
            create: {
              organizationId: hospital.organizationId,
              key: 'mpi.enableFederation',
              value: mpiEnableFederation ? 'true' : 'false',
              description: 'Enable MPI Federation',
            },
          });
        }
        if (mpiRequirePatientOTP !== undefined) {
          await tx.orgSetting.upsert({
            where: {
              organizationId_key: {
                organizationId: hospital.organizationId,
                key: 'mpi.requirePatientOTP',
              },
            },
            update: { value: mpiRequirePatientOTP ? 'true' : 'false' },
            create: {
              organizationId: hospital.organizationId,
              key: 'mpi.requirePatientOTP',
              value: mpiRequirePatientOTP ? 'true' : 'false',
              description: 'Require OTP for Federation',
            },
          });
        }
      } else {
        if (mpiEnableFederation !== undefined) {
          await tx.systemSetting.upsert({
            where: {
              hospitalId_key: {
                hospitalId: hospital.id,
                key: 'mpi.enableFederation',
              },
            },
            update: { value: mpiEnableFederation ? 'true' : 'false' },
            create: {
              hospitalId: hospital.id,
              key: 'mpi.enableFederation',
              value: mpiEnableFederation ? 'true' : 'false',
              description: 'Enable MPI Federation',
            },
          });
        }
        if (mpiRequirePatientOTP !== undefined) {
          await tx.systemSetting.upsert({
            where: {
              hospitalId_key: {
                hospitalId: hospital.id,
                key: 'mpi.requirePatientOTP',
              },
            },
            update: { value: mpiRequirePatientOTP ? 'true' : 'false' },
            create: {
              hospitalId: hospital.id,
              key: 'mpi.requirePatientOTP',
              value: mpiRequirePatientOTP ? 'true' : 'false',
              description: 'Require OTP for Federation',
            },
          });
        }
      }

      committedAudit = await appendChainedAuditInTransaction(tx, {
        hospitalId: user.hospitalId,
        userId: user.sub,
        action: 'UPDATE_ORGANIZATION_SETTINGS',
        entity: 'Hospital',
        entityId: hospital.id,
        details: {
          displayName: hospital.displayName,
          printHeaderFooter,
          mpiEnableFederation: mpiEnableFederation ?? null,
          mpiRequirePatientOTP: mpiRequirePatientOTP ?? null,
        },
      });
    });

    if (committedAudit) publishCommittedCriticalAudit(committedAudit);

    return this.getOrganization(user);
  }
}
