import { PermissionsGuard } from '../auth/permissions.guard';
import { Test, TestingModule } from '@nestjs/testing';
import { Reflector } from '@nestjs/core';
import { PatientsController } from './patients.controller';
import { PatientsService } from './patients.service';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { RolesGuard } from '../auth/roles.guard';
import { ClinicalABACGuard } from '../auth/guards/clinical-abac.guard';
import { PrismaService } from '../prisma/prisma.service';
import { AuditService } from '../audit/audit.service';

describe('PatientsController', () => {
  let controller: PatientsController;
  let patientsService: { create: jest.Mock };

  beforeEach(async () => {
    const createMock = jest.fn();
    const module: TestingModule = await Test.createTestingModule({
      controllers: [PatientsController],
      providers: [
        {
          provide: PatientsService,
          useValue: {
            findOne: jest.fn(),
            findAll: jest.fn(),
            create: createMock,
            update: jest.fn(),
          },
        },
        { provide: Reflector, useValue: { getAllAndOverride: jest.fn() } },
        {
          provide: PrismaService,
          useValue: {
            encounter: { findFirst: jest.fn() },
            appointment: { findFirst: jest.fn() },
          },
        },
        { provide: AuditService, useValue: { log: jest.fn() } },
        {
          provide: JwtAuthGuard,
          useValue: { canActivate: jest.fn().mockReturnValue(true) },
        },
        {
          provide: RolesGuard,
          useValue: { canActivate: jest.fn().mockReturnValue(true) },
        },
        {
          provide: ClinicalABACGuard,
          useValue: { canActivate: jest.fn().mockResolvedValue(true) },
        },
      ],
    })
      .overrideGuard(PermissionsGuard)
      .useValue({ canActivate: () => true })
      .compile();

    controller = module.get<PatientsController>(PatientsController);
    patientsService = module.get(PatientsService);
  });

  it('should be defined', () => {
    expect(controller).toBeDefined();
  });

  it('forwards hospitalId and scalar insurancePolicyId on create without checked relation connect', async () => {
    let capturedPayload: Record<string, unknown> = {};
    patientsService.create.mockImplementation(
      (_hospitalId: number, dto: Record<string, unknown>) => {
        capturedPayload = dto;
        return Promise.resolve({ id: 10 });
      },
    );

    await controller.create(
      {
        fullName: 'فاطمة سالم',
        insurancePolicyId: '12',
        insuranceMemberId: 'MEM-100',
      },
      {
        sub: 1,
        hospitalId: 5,
        username: 'admin',
        isSuperAdmin: true,
        roles: ['ADMIN', 'SUPER_ADMIN'],
        permissions: ['patients:manage'],
      },
    );

    expect(patientsService.create).toHaveBeenCalledWith(
      5,
      expect.objectContaining({
        fullName: 'فاطمة سالم',
        insurancePolicyId: 12,
        insuranceMemberId: 'MEM-100',
      }),
    );
    expect(capturedPayload).not.toHaveProperty('insurancePolicy');
  });
});
