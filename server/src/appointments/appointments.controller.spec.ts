import { PermissionsGuard } from '../auth/permissions.guard';
import { Test, TestingModule } from '@nestjs/testing';
import { BadRequestException } from '@nestjs/common';
import { AppointmentStatus, AppointmentType } from '@prisma/client';
import type { Response } from 'express';
import type { JwtPayload } from '../auth/jwt-payload.type';
import { AppointmentsController } from './appointments.controller';
import { AppointmentsService } from './appointments.service';
import { PdfService } from '../pdf/pdf.service';
import { PrismaService } from '../prisma/prisma.service';

type MockAppointmentsService = {
  createAppointment: jest.Mock;
  listAppointmentsForDay: jest.Mock;
  getQueueStatus: jest.Mock;
  getOne: jest.Mock;
  updateStatus: jest.Mock;
  listDoctorSchedules: jest.Mock;
  getDoctorSchedule: jest.Mock;
  upsertDoctorSchedule: jest.Mock;
  getBookingReceiptData: jest.Mock;
};

type MockPdfService = {
  generatePdf: jest.Mock;
};

type MockPrismaService = {
  hospital: {
    findUnique: jest.Mock;
  };
};

describe('AppointmentsController', () => {
  let controller: AppointmentsController;
  let appointmentsService: MockAppointmentsService;
  let pdfService: MockPdfService;
  let prisma: MockPrismaService;

  const adminUser: JwtPayload = {
    sub: 10,
    username: 'admin',
    hospitalId: 1,
    roles: ['ADMIN'],
    permissions: [],
  };
  const doctorUser: JwtPayload = {
    sub: 22,
    username: 'doctor',
    hospitalId: 1,
    roles: ['DOCTOR'],
    permissions: [],
  };

  beforeEach(async () => {
    appointmentsService = {
      createAppointment: jest.fn(),
      listAppointmentsForDay: jest.fn(),
      getQueueStatus: jest.fn(),
      getOne: jest.fn(),
      updateStatus: jest.fn(),
      listDoctorSchedules: jest.fn(),
      getDoctorSchedule: jest.fn(),
      upsertDoctorSchedule: jest.fn(),
      getBookingReceiptData: jest.fn(),
    };

    pdfService = {
      generatePdf: jest.fn(),
    };

    prisma = {
      hospital: {
        findUnique: jest.fn(),
      },
    };

    const module: TestingModule = await Test.createTestingModule({
      controllers: [AppointmentsController],
      providers: [
        { provide: AppointmentsService, useValue: appointmentsService },
        { provide: PdfService, useValue: pdfService },
        { provide: PrismaService, useValue: prisma },
      ],
    })
      .overrideGuard(PermissionsGuard)
      .useValue({ canActivate: () => true })
      .compile();

    controller = module.get<AppointmentsController>(AppointmentsController);
  });

  it('should be defined', () => {
    expect(controller).toBeDefined();
  });

  it('creates appointment after parsing dates and current user context', async () => {
    appointmentsService.createAppointment.mockResolvedValue({ id: 1 });

    const result = await controller.create(
      {
        patientId: 5,
        doctorId: 7,
        departmentId: 3,
        scheduledStart: '2026-04-21T09:00:00.000Z',
        scheduledEnd: '2026-04-21T09:30:00.000Z',
        reason: 'Follow up',
        notes: 'Portal booking',
        type: AppointmentType.ONLINE,
        isEmergency: true,
        isSpecial: false,
        queueNumber: 9,
      },
      adminUser,
    );

    expect(result).toEqual({ id: 1 });
    expect(appointmentsService.createAppointment).toHaveBeenCalledWith({
      hospitalId: 1,
      patientId: 5,
      doctorId: 7,
      departmentId: 3,
      scheduledStart: new Date('2026-04-21T09:00:00.000Z'),
      scheduledEnd: new Date('2026-04-21T09:30:00.000Z'),
      reason: 'Follow up',
      notes: 'Portal booking',
      createdByUserId: 10,
      type: 'ONLINE',
      isEmergency: true,
      isSpecial: false,
      queueNumber: 9,
    });
  });

  it('rejects invalid appointment dates', async () => {
    await expect(
      controller.create(
        {
          patientId: 5,
          scheduledStart: 'invalid-date',
          scheduledEnd: '2026-04-21T09:30:00.000Z',
        },
        adminUser,
      ),
    ).rejects.toThrow(BadRequestException);
  });

  it('forces doctor listing to their own queue when not admin/reception', async () => {
    appointmentsService.listAppointmentsForDay.mockResolvedValue([{ id: 1 }]);

    await controller.list(
      {
        date: '2026-04-21T00:00:00.000Z',
        doctorId: 99,
      },
      doctorUser,
    );

    expect(appointmentsService.listAppointmentsForDay).toHaveBeenCalledWith(
      1,
      new Date('2026-04-21T00:00:00.000Z'),
      expect.objectContaining({ doctorId: 22 }),
    );
  });

  it('blocks doctor status updates for another doctor appointment', async () => {
    appointmentsService.getOne.mockResolvedValue({ id: 5, doctorId: 99 });

    await expect(
      controller.updateStatus(
        '5',
        { status: AppointmentStatus.CHECKED_IN },
        doctorUser,
      ),
    ).rejects.toThrow(BadRequestException);
  });

  it('downloads booking receipt pdf using hospital display settings', async () => {
    appointmentsService.getBookingReceiptData.mockResolvedValue({
      appointmentId: 7,
      patientName: 'Ahmed',
    });
    prisma.hospital.findUnique.mockResolvedValue({
      id: 1,
      displayName: 'Saraya International',
      addressLine1: 'Tripoli',
      city: 'Tripoli',
      printHeaderFooter: true,
    });
    pdfService.generatePdf.mockResolvedValue(Buffer.from('pdf'));

    const res = {
      set: jest.fn(),
      end: jest.fn(),
    };

    await controller.downloadReceipt(
      '7',
      adminUser,
      res as unknown as Response,
    );

    expect(pdfService.generatePdf).toHaveBeenCalledWith(
      'booking-receipt',
      expect.objectContaining({
        hospitalName: 'Saraya International',
        address: 'Tripoli - Tripoli',
        printHeaderFooter: true,
      }),
    );
    expect(res.set).toHaveBeenCalled();
    expect(res.end).toHaveBeenCalledWith(Buffer.from('pdf'));
  });

  it('prefers localized hospital display name and does not fall back to Saraya Hospital', async () => {
    const getBookingReceiptDataMock = jest.fn().mockResolvedValue({
      appointmentId: 8,
      patientName: 'Omar',
    });
    const findUniqueHospitalMock = jest
      .fn()
      .mockResolvedValueOnce({
        id: 2,
        displayName: 'Benghazi Specialty',
        displayNameAr: 'مستشفى بنغازي التخصصي',
        addressLine1Ar: 'شارع جمال عبد الناصر',
        city: 'بنغازي',
        printHeaderFooter: false,
      })
      .mockResolvedValueOnce(null);
    const generatePdfMock = jest
      .fn<Promise<Buffer>, [string, Record<string, unknown>]>()
      .mockResolvedValue(Buffer.from('pdf'));

    const localModule: TestingModule = await Test.createTestingModule({
      controllers: [AppointmentsController],
      providers: [
        {
          provide: AppointmentsService,
          useValue: { getBookingReceiptData: getBookingReceiptDataMock },
        },
        { provide: PdfService, useValue: { generatePdf: generatePdfMock } },
        {
          provide: PrismaService,
          useValue: { hospital: { findUnique: findUniqueHospitalMock } },
        },
      ],
    })
      .overrideGuard(PermissionsGuard)
      .useValue({ canActivate: () => true })
      .compile();

    const localController = localModule.get<AppointmentsController>(
      AppointmentsController,
    );

    const res = {
      set: jest.fn(),
      end: jest.fn(),
    };

    await localController.downloadReceipt(
      '8',
      adminUser as never,
      res as never,
    );
    expect(generatePdfMock.mock.calls[0]?.[0]).toBe('booking-receipt');
    expect(generatePdfMock.mock.calls[0]?.[1]).toMatchObject({
      hospitalName: 'مستشفى بنغازي التخصصي',
      address: 'شارع جمال عبد الناصر - بنغازي',
      printHeaderFooter: false,
    });

    await localController.downloadReceipt(
      '8',
      adminUser as never,
      res as never,
    );
    expect(generatePdfMock.mock.calls[1]?.[0]).toBe('booking-receipt');
    expect(generatePdfMock.mock.calls[1]?.[1]).toMatchObject({
      hospitalName: '',
      address: '',
    });
  });
});
