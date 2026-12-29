import { BadRequestException, NotFoundException } from '@nestjs/common';
import { ThermalLabelsService } from './thermal-labels.service';
import type { PrismaService } from '../prisma/prisma.service';

describe('ThermalLabelsService (ZPL + QR + Tenant Isolation + SSRF Guard)', () => {
  it('generates specimen, wristband (with allergy alert), and pharmacy labels with QR data URLs', async () => {
    const prismaMock = {
      labSpecimen: {
        findFirst: jest.fn().mockResolvedValue({
          id: 5,
          barcode: 'SP-2026-005',
          specimenType: 'BLOOD_EDTA',
          collectedAt: new Date('2026-12-23T12:00:00.000Z'),
          hospital: { displayNameAr: 'مستشفى السرايا' },
          labOrder: {
            test: { name: 'CBC', code: 'CBC' },
            order: {
              encounter: {
                patient: { fullName: 'سالم محمد', mrn: 'MRN-100' },
              },
            },
          },
        }),
      },
      patient: {
        findFirst: jest.fn().mockResolvedValue({
          id: 12,
          mrn: 'MRN-100',
          fullName: 'سالم محمد',
          dateOfBirth: new Date('1990-05-01T00:00:00.000Z'),
          gender: 'MALE',
          hospital: { displayNameAr: 'مستشفى السرايا' },
          allergies: [{ allergen: 'Penicillin', severity: 'SEVERE' }],
        }),
      },
      prescriptionItem: {
        findFirst: jest.fn().mockResolvedValue({
          id: 44,
          prescriptionId: 12,
          dose: '1 tab',
          route: 'ORAL',
          frequency: 'BID',
          durationDays: 5,
          quantity: 10,
          notes: 'After food',
          product: {
            name: 'Amoxicillin',
            strength: '500mg',
            form: 'CAP',
            code: 'DRG-1',
          },
          prescription: {
            createdAt: new Date('2026-12-23T10:00:00.000Z'),
            hospital: { displayNameAr: 'مستشفى السرايا' },
            patient: { fullName: 'سالم محمد', mrn: 'MRN-100' },
          },
        }),
      },
    };

    const service = new ThermalLabelsService(
      prismaMock as unknown as PrismaService,
    );

    const spec = await service.getSpecimenLabel(1, 5);
    expect(spec.kind).toBe('SPECIMEN');
    expect(spec.zpl).toContain('^FDSP-2026-005^FS');
    expect(spec.qrDataUrl).toMatch(/^data:image\/png;base64,/);

    const wb = await service.getPatientWristband(1, 12);
    expect(wb.kind).toBe('WRISTBAND');
    expect(wb.zpl).toContain('ALLERGY: Penicillin (SEVERE)');
    expect(wb.qrDataUrl).toMatch(/^data:image\/png;base64,/);

    const rx = await service.getPharmacyLabel(1, 44);
    expect(rx.kind).toBe('PHARMACY');
    expect(rx.zpl).toContain('^FDRX-12-44^FS');
    expect(rx.qrDataUrl).toMatch(/^data:image\/png;base64,/);
  });

  it('throws NotFoundException on cross-hospital label requests', async () => {
    const prismaMock = {
      labSpecimen: { findFirst: jest.fn().mockResolvedValue(null) },
      patient: { findFirst: jest.fn().mockResolvedValue(null) },
      prescriptionItem: { findFirst: jest.fn().mockResolvedValue(null) },
    };
    const service = new ThermalLabelsService(
      prismaMock as unknown as PrismaService,
    );

    await expect(service.getSpecimenLabel(2, 5)).rejects.toThrow(
      NotFoundException,
    );
    await expect(service.getPatientWristband(2, 12)).rejects.toThrow(
      NotFoundException,
    );
    await expect(service.getPharmacyLabel(2, 44)).rejects.toThrow(
      NotFoundException,
    );
  });

  it('blocks public IPs, loopback, Docker bridge, non-printer ports, and invalid ZPL frames', async () => {
    const prevAllowlist = process.env.THERMAL_PRINTER_ALLOWLIST;
    delete process.env.THERMAL_PRINTER_ALLOWLIST;
    const service = new ThermalLabelsService({} as PrismaService);

    try {
      for (const blockedIp of [
        '8.8.8.8',
        '127.0.0.1',
        '::1',
        'localhost',
        '172.17.0.2',
        '169.254.169.254',
      ]) {
        await expect(
          service.sendRawZplToNetworkPrinter(1, {
            printerIp: blockedIp,
            port: 9100,
            zpl: '^XA^XZ',
          }),
        ).rejects.toThrow(BadRequestException);
      }

      for (const blockedPort of [6379, 5432, 6661, 6662, 8200, 80, 9110]) {
        await expect(
          service.sendRawZplToNetworkPrinter(1, {
            printerIp: '192.168.1.50',
            port: blockedPort,
            zpl: '^XA^XZ',
          }),
        ).rejects.toThrow(BadRequestException);
      }

      // Loopback remains blocked even if erroneously added to THERMAL_PRINTER_ALLOWLIST
      process.env.THERMAL_PRINTER_ALLOWLIST = '127.0.0.1,172.20.1.10';
      await expect(
        service.sendRawZplToNetworkPrinter(1, {
          printerIp: '127.0.0.1',
          port: 9100,
          zpl: '^XA^XZ',
        }),
      ).rejects.toThrow(BadRequestException);

      // Allowlisted non-standard IP passes IP check and fails at ZPL validation instead of IP guard
      await expect(
        service.sendRawZplToNetworkPrinter(1, {
          printerIp: '172.20.1.10',
          port: 9100,
          zpl: 'NOT_ZPL',
        }),
      ).rejects.toThrow(/صيغة أوامر ZPL غير صالحة/);

      await expect(
        service.sendRawZplToNetworkPrinter(1, {
          printerIp: '192.168.1.50',
          port: 9100,
          zpl: 'NOT_ZPL',
        }),
      ).rejects.toThrow(BadRequestException);
    } finally {
      if (prevAllowlist === undefined) {
        delete process.env.THERMAL_PRINTER_ALLOWLIST;
      } else {
        process.env.THERMAL_PRINTER_ALLOWLIST = prevAllowlist;
      }
    }
  });
});
