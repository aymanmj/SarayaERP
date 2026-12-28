import { PermissionsGuard } from '../auth/permissions.guard';
import { Test, TestingModule } from '@nestjs/testing';
import { BadRequestException } from '@nestjs/common';
import type { JwtPayload } from '../auth/jwt-payload.type';
import { VisitsController } from './visits.controller';
import { VisitsService } from './visits.service';

describe('VisitsController', () => {
  let controller: VisitsController;
  let visitsService: {
    createVisit: jest.Mock;
    listForEncounter: jest.Mock;
  };

  const user: JwtPayload = {
    sub: 18,
    hospitalId: 2,
    roles: ['DOCTOR'],
    username: 'synthetic',
    permissions: ['visits:view'],
  };

  beforeEach(async () => {
    visitsService = {
      createVisit: jest.fn(),
      listForEncounter: jest.fn(),
    };

    const module: TestingModule = await Test.createTestingModule({
      controllers: [VisitsController],
      providers: [{ provide: VisitsService, useValue: visitsService }],
    })
      .overrideGuard(PermissionsGuard)
      .useValue({ canActivate: () => true })
      .compile();

    controller = module.get<VisitsController>(VisitsController);
  });

  it('should be defined', () => {
    expect(controller).toBeDefined();
  });

  it('creates a visit using the authenticated doctor id', async () => {
    visitsService.createVisit.mockResolvedValue({ id: 70 });

    const dto: Parameters<VisitsController['create']>[0] = {
      encounterId: 10,
      notes: 'Patient stable',
      diagnosisText: 'Viral syndrome',
    };
    const result = await controller.create(dto, user);

    expect(result).toEqual({ id: 70 });
    expect(visitsService.createVisit).toHaveBeenCalledWith({
      encounterId: 10,
      doctorId: 18,
      hospitalId: 2,
      notes: 'Patient stable',
      diagnosisText: 'Viral syndrome',
    });
  });

  it('rejects invalid encounter ids when listing visits', () => {
    expect(() => controller.listForEncounter('NaN', user)).toThrow(
      BadRequestException,
    );
  });

  it('lists visits for a valid encounter id', async () => {
    visitsService.listForEncounter.mockResolvedValue([{ id: 1 }]);

    const result = await controller.listForEncounter('10', user);

    expect(result).toEqual([{ id: 1 }]);
    expect(visitsService.listForEncounter).toHaveBeenCalledWith(10, 2);
  });
});
