import { Test, TestingModule } from '@nestjs/testing';
import { BadRequestException, NotFoundException } from '@nestjs/common';
import { AppointmentsService } from './appointments.service';
import { PrismaService } from '../prisma/prisma.service';
import { PriceListsService } from '../price-lists/price-lists.service';
import { AccountingService } from '../accounting/accounting.service';
import { createPrismaMock, mockAccountingService } from '../test-utils';
import {
  AppointmentStatus,
  AppointmentType,
  EncounterStatus,
} from '@prisma/client';

type CancelPrismaMock = ReturnType<typeof createPrismaMock> & {
  invoice: ReturnType<typeof createPrismaMock>['invoice'] & {
    count: jest.Mock;
    updateMany: jest.Mock;
  };
};

type BookingPrismaMock = {
  patient: {
    findFirst: jest.Mock;
    findUnique: jest.Mock;
  };
  user: {
    findFirst: jest.Mock;
    findUnique: jest.Mock;
  };
  doctorSchedule: {
    findUnique: jest.Mock;
  };
  appointment: {
    findMany: jest.Mock;
    count: jest.Mock;
    findFirst: jest.Mock;
    create: jest.Mock;
    update: jest.Mock;
    findUnique: jest.Mock;
    updateMany: jest.Mock;
  };
  serviceItem: {
    findFirst: jest.Mock;
  };
  encounter: {
    create: jest.Mock;
    findUnique: jest.Mock;
    update: jest.Mock;
  };
  encounterCharge: {
    create: jest.Mock;
    update: jest.Mock;
  };
  invoice: {
    create: jest.Mock;
    updateMany: jest.Mock;
    count: jest.Mock;
  };
  $transaction: jest.Mock;
};

describe('AppointmentsService', () => {
  let service: AppointmentsService;

  beforeEach(async () => {
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        AppointmentsService,
        { provide: PrismaService, useValue: createPrismaMock() },
        { provide: AccountingService, useValue: mockAccountingService },
        {
          provide: PriceListsService,
          useValue: {
            getPriceForService: jest.fn(),
            getPriceForProduct: jest.fn(),
            createPriceList: jest.fn(),
          },
        },
      ],
    }).compile();

    service = module.get<AppointmentsService>(AppointmentsService);
  });

  it('should be defined', () => {
    expect(service).toBeDefined();
  });

  describe('cancelPatientAppointmentWithBillingCleanup', () => {
    let cancelService: AppointmentsService;
    let prisma: CancelPrismaMock;

    beforeEach(async () => {
      const basePrisma = createPrismaMock();
      prisma = Object.assign(basePrisma, {
        invoice: {
          ...basePrisma.invoice,
          count: jest.fn(),
          updateMany: jest.fn(),
        },
      });
      prisma.appointment.findUnique = jest.fn();
      prisma.encounter.findUnique = jest.fn();
      prisma.$transaction = jest.fn((cb: (tx: CancelPrismaMock) => unknown) =>
        Promise.resolve(cb(prisma)),
      );

      const module: TestingModule = await Test.createTestingModule({
        providers: [
          AppointmentsService,
          { provide: PrismaService, useValue: prisma },
          { provide: AccountingService, useValue: mockAccountingService },
          {
            provide: PriceListsService,
            useValue: {
              getPriceForService: jest.fn(),
              getPriceForProduct: jest.fn(),
              createPriceList: jest.fn(),
            },
          },
        ],
      }).compile();

      cancelService = module.get<AppointmentsService>(AppointmentsService);
    });

    it('throws NotFound when appointment does not exist', async () => {
      prisma.appointment.findUnique.mockResolvedValue(null);

      await expect(
        cancelService.cancelPatientAppointmentWithBillingCleanup(1, 99),
      ).rejects.toThrow(NotFoundException);
    });

    it('throws NotFound when patientId does not match', async () => {
      prisma.appointment.findUnique.mockResolvedValue({
        id: 1,
        patientId: 2,
        encounterId: null,
      });

      await expect(
        cancelService.cancelPatientAppointmentWithBillingCleanup(1, 1),
      ).rejects.toThrow(NotFoundException);
    });

    it('cancels appointment when there is no encounter', async () => {
      prisma.appointment.findUnique.mockResolvedValue({
        id: 1,
        patientId: 1,
        encounterId: null,
      });
      prisma.appointment.update = jest
        .fn()
        .mockResolvedValue({ id: 1, status: 'CANCELLED' });

      const result =
        await cancelService.cancelPatientAppointmentWithBillingCleanup(1, 1);

      expect(result.status).toBe('CANCELLED');
      expect(prisma.invoice.count).not.toHaveBeenCalled();
    });

    it('throws when linked encounter is not OPEN', async () => {
      prisma.appointment.findUnique.mockResolvedValue({
        id: 1,
        patientId: 1,
        encounterId: 10,
      });
      prisma.encounter.findUnique.mockResolvedValue({
        id: 10,
        status: 'CLOSED',
      });

      await expect(
        cancelService.cancelPatientAppointmentWithBillingCleanup(1, 1),
      ).rejects.toThrow(BadRequestException);
    });

    it('throws when encounter has paid invoices', async () => {
      prisma.appointment.findUnique.mockResolvedValue({
        id: 1,
        patientId: 1,
        encounterId: 10,
      });
      prisma.encounter.findUnique.mockResolvedValue({
        id: 10,
        status: 'OPEN',
      });
      prisma.invoice.count.mockResolvedValue(1);

      await expect(
        cancelService.cancelPatientAppointmentWithBillingCleanup(1, 1),
      ).rejects.toThrow(BadRequestException);
    });

    it('cancels OPEN encounter and unpaid invoices in transaction', async () => {
      prisma.appointment.findUnique.mockResolvedValue({
        id: 1,
        patientId: 1,
        encounterId: 10,
      });
      prisma.encounter.findUnique.mockResolvedValue({
        id: 10,
        status: 'OPEN',
      });
      prisma.invoice.count.mockResolvedValue(0);
      prisma.encounter.update = jest.fn();
      prisma.appointment.update = jest
        .fn()
        .mockResolvedValue({ id: 1, status: 'CANCELLED' });

      await cancelService.cancelPatientAppointmentWithBillingCleanup(1, 1);

      expect(prisma.encounter.update).toHaveBeenCalled();
      expect(prisma.invoice.updateMany).toHaveBeenCalled();
    });
  });

  describe('queue and booking hardening', () => {
    let bookingService: AppointmentsService;
    let prisma: BookingPrismaMock;
    let priceService: { getServicePrice: jest.Mock };
    let accountingService: { validateDateInOpenPeriod: jest.Mock };

    beforeEach(async () => {
      prisma = {
        patient: {
          findFirst: jest.fn(),
          findUnique: jest.fn(),
        },
        user: {
          findFirst: jest.fn(),
          findUnique: jest.fn(),
        },
        doctorSchedule: {
          findUnique: jest.fn(),
        },
        appointment: {
          findMany: jest.fn(),
          count: jest.fn(),
          findFirst: jest.fn(),
          create: jest.fn(),
          update: jest.fn(),
          findUnique: jest.fn(),
          updateMany: jest.fn(),
        },
        serviceItem: {
          findFirst: jest.fn(),
        },
        encounter: {
          create: jest.fn(),
          findUnique: jest.fn(),
          update: jest.fn(),
        },
        encounterCharge: {
          create: jest.fn(),
          update: jest.fn(),
        },
        invoice: {
          create: jest.fn(),
          updateMany: jest.fn(),
          count: jest.fn(),
        },
        $transaction: jest.fn((fn: (tx: BookingPrismaMock) => unknown) =>
          Promise.resolve(fn(prisma)),
        ),
      };

      priceService = {
        getServicePrice: jest.fn().mockResolvedValue(120),
      };

      accountingService = {
        validateDateInOpenPeriod: jest.fn().mockResolvedValue({
          financialYear: { id: 1 },
          period: { id: 2 },
        }),
      };

      const module: TestingModule = await Test.createTestingModule({
        providers: [
          AppointmentsService,
          { provide: PrismaService, useValue: prisma },
          { provide: PriceListsService, useValue: priceService },
          { provide: AccountingService, useValue: accountingService },
        ],
      }).compile();

      bookingService = module.get<AppointmentsService>(AppointmentsService);
    });

    it('allocates normal queue numbers away from reserved and used slots', async () => {
      prisma.doctorSchedule.findUnique.mockResolvedValue({
        doctorId: 9,
        reservedNumbers: '1,3,5',
      });
      prisma.appointment.findMany.mockResolvedValue([
        { queueNumber: 2 },
        { queueNumber: 4 },
      ]);

      const result = await bookingService.getNextQueueNumber(
        1,
        9,
        new Date('2026-04-20T09:00:00Z'),
      );

      expect(result).toBe(6);
    });

    it('allocates emergency queue numbers from reserved slots then extends odd numbers', async () => {
      prisma.doctorSchedule.findUnique.mockResolvedValue({
        doctorId: 9,
        reservedNumbers: '1,3,5,7,9',
      });
      prisma.appointment.findMany.mockResolvedValue([
        { queueNumber: 1 },
        { queueNumber: 3 },
        { queueNumber: 5 },
        { queueNumber: 7 },
        { queueNumber: 9 },
      ]);

      const result = await bookingService.getNextQueueNumber(
        1,
        9,
        new Date('2026-04-20T09:00:00Z'),
        true,
      );

      expect(result).toBe(11);
    });

    it('rejects normal bookings when non-emergency capacity is exhausted', async () => {
      prisma.doctorSchedule.findUnique.mockResolvedValue({
        doctorId: 5,
        maxPerDay: 5,
        reservedNumbers: '1,3,5',
        allowOverbook: false,
      });
      prisma.appointment.count
        .mockResolvedValueOnce(2)
        .mockResolvedValueOnce(2);

      const result = await bookingService.checkDailyLimit(
        1,
        5,
        new Date('2026-04-20T09:00:00Z'),
      );

      expect(result.allowed).toBe(false);
      expect(result.max).toBe(2);
    });

    it('creates insured online appointment with encounter, charge, and invoice', async () => {
      const scheduledStart = new Date('2026-04-20T09:00:00Z');
      const scheduledEnd = new Date('2026-04-20T09:30:00Z');

      prisma.patient.findFirst.mockResolvedValue({ id: 1, hospitalId: 1 });
      prisma.user.findFirst.mockResolvedValue({ id: 5, isDoctor: true });
      prisma.doctorSchedule.findUnique.mockResolvedValue({
        doctorId: 5,
        workDays: '0,1,2,3,4,5,6',
        maxPerDay: 20,
        reservedNumbers: '1,3,5',
        allowOverbook: false,
      });
      prisma.appointment.count
        .mockResolvedValueOnce(0)
        .mockResolvedValueOnce(0);
      prisma.appointment.findMany.mockResolvedValue([]);
      prisma.appointment.create.mockResolvedValue({ id: 50 });
      prisma.user.findUnique.mockResolvedValue({
        id: 5,
        jobRank: 'CONSULTANT',
      });
      prisma.serviceItem.findFirst.mockResolvedValue({
        id: 81,
        code: 'CONSULT-CONS',
      });
      prisma.encounter.create.mockResolvedValue({ id: 90 });
      prisma.patient.findUnique.mockResolvedValue({
        id: 1,
        insurancePolicy: {
          id: 12,
          isActive: true,
          patientCopayRate: 20,
          insuranceProviderId: 7,
        },
      });
      prisma.encounterCharge.create.mockResolvedValue({ id: 100 });
      prisma.invoice.create.mockResolvedValue({ id: 200 });
      prisma.appointment.findUnique.mockResolvedValue({
        id: 50,
        meetingLink: 'placeholder',
        encounter: { id: 90 },
      });

      const result = await bookingService.createAppointment({
        hospitalId: 1,
        patientId: 1,
        doctorId: 5,
        scheduledStart,
        scheduledEnd,
        createdByUserId: 9,
        type: AppointmentType.ONLINE,
        reason: 'Follow up',
      });

      const apptCreateCall = prisma.appointment.create.mock.calls[0] as [
        {
          data: {
            queueNumber: number;
            type: AppointmentType;
            meetingLink: string;
          };
        },
      ];
      expect(apptCreateCall[0].data).toMatchObject({
        queueNumber: 2,
        type: AppointmentType.ONLINE,
      });
      expect(apptCreateCall[0].data.meetingLink).toContain(
        'https://meet.jit.si/Saraya-',
      );
      expect(priceService.getServicePrice).toHaveBeenCalledWith(1, 81, 12);
      const invoiceCreateCall = prisma.invoice.create.mock.calls[0] as [
        { data: Record<string, unknown> },
      ];
      expect(invoiceCreateCall[0].data).toMatchObject({
        totalAmount: '120.000',
        patientShare: '24.000',
        insuranceShare: '96.000',
        insuranceProviderId: 7,
      });
      expect(prisma.encounterCharge.update).toHaveBeenCalledWith({
        where: { id: 100 },
        data: { invoiceId: 200 },
      });
      expect(result).not.toBeNull();
      expect(result?.id).toBe(50);
    });

    it('rejects manually assigned queue number when already reserved for the day', async () => {
      prisma.patient.findFirst.mockResolvedValue({ id: 1, hospitalId: 1 });
      prisma.user.findFirst.mockResolvedValue({ id: 5, isDoctor: true });
      prisma.doctorSchedule.findUnique.mockResolvedValue({
        doctorId: 5,
        workDays: '0,1,2,3,4,5,6',
        maxPerDay: 20,
        reservedNumbers: '1,3,5',
        allowOverbook: false,
      });
      prisma.appointment.count
        .mockResolvedValueOnce(0)
        .mockResolvedValueOnce(0);
      prisma.appointment.findFirst.mockResolvedValue({
        id: 999,
        queueNumber: 6,
      });

      await expect(
        bookingService.createAppointment({
          hospitalId: 1,
          patientId: 1,
          doctorId: 5,
          scheduledStart: new Date('2026-04-20T09:00:00Z'),
          scheduledEnd: new Date('2026-04-20T09:30:00Z'),
          createdByUserId: 9,
          queueNumber: 6,
        }),
      ).rejects.toThrow(BadRequestException);
    });

    it('syncs appointment cancellation when billing cancellation event arrives', async () => {
      prisma.encounter.findUnique.mockResolvedValue({
        id: 90,
        status: EncounterStatus.OPEN,
        appointments: [{ id: 50 }, { id: 51 }],
        invoices: [{ id: 200, status: 'CANCELLED', type: 'REGULAR' }],
      });
      prisma.encounter.update.mockResolvedValue({
        id: 90,
        status: EncounterStatus.CANCELLED,
      });
      prisma.appointment.updateMany.mockResolvedValue({ count: 2 });

      await bookingService.handleInvoiceCancellation({
        encounterId: 90,
        hospitalId: 1,
      });

      expect(prisma.encounter.update).toHaveBeenCalledWith({
        where: { id: 90 },
        data: { status: EncounterStatus.CANCELLED },
      });
      expect(prisma.appointment.updateMany).toHaveBeenCalledWith({
        where: { id: { in: [50, 51] } },
        data: { status: AppointmentStatus.CANCELLED },
      });
    });

    it('normalizes decimal consultationPrice with 4dp Money precision in upsertDoctorSchedule', async () => {
      const upsertMock = jest.fn().mockResolvedValue({ id: 7 });
      const localModule: TestingModule = await Test.createTestingModule({
        providers: [
          AppointmentsService,
          {
            provide: PrismaService,
            useValue: { doctorSchedule: { upsert: upsertMock } },
          },
          { provide: PriceListsService, useValue: priceService },
          { provide: AccountingService, useValue: accountingService },
        ],
      }).compile();
      const localService =
        localModule.get<AppointmentsService>(AppointmentsService);

      await localService.upsertDoctorSchedule(1, 5, {
        consultationPrice: '45.500',
      });

      expect(upsertMock).toHaveBeenCalledWith({
        where: { doctorId: 5 },
        create: {
          hospitalId: 1,
          doctorId: 5,
          consultationPrice: '45.5000',
        },
        update: {
          consultationPrice: '45.5000',
        },
      });

      await localService.upsertDoctorSchedule(1, 5, {});
      expect(upsertMock).toHaveBeenLastCalledWith({
        where: { doctorId: 5 },
        create: { hospitalId: 1, doctorId: 5 },
        update: {},
      });

      await expect(
        localService.upsertDoctorSchedule(1, 5, {
          consultationPrice: '-10',
        }),
      ).rejects.toThrow(BadRequestException);

      await expect(
        localService.upsertDoctorSchedule(1, 5, {
          consultationPrice: 'invalid',
        }),
      ).rejects.toThrow(BadRequestException);
    });
  });
});
