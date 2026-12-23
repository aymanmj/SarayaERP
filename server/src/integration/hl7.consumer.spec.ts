import { AnalyzerMessageProcessorService } from './analyzer-message-processor.service';
import type { PrismaService } from '../prisma/prisma.service';
import type { CDSSService } from '../cdss/cdss.service';

describe('AnalyzerMessageProcessorService (HL7 + ASTM + Barcode + CDSS)', () => {
  it('matches ASTM result by LabSpecimen.barcode, scopes TestMapping by deviceId, skips verified orders, and triggers CDSS critical alert', async () => {
    const labOrderResultCreate = jest.fn().mockResolvedValue({ id: 1 });
    const labOrderUpdate = jest.fn().mockResolvedValue({});
    const orderUpdate = jest.fn().mockResolvedValue({});
    const logUpdate = jest.fn().mockResolvedValue({});
    const testMappingFindMany = jest.fn().mockResolvedValue([]);

    const prismaMock = {
      integrationLog: {
        update: logUpdate,
        findUnique: jest.fn().mockResolvedValue({
          id: 100,
          device: { id: 7, hospitalId: 1 },
        }),
      },
      labSpecimen: {
        findFirst: jest.fn().mockResolvedValue({
          labOrderId: 50,
          barcode: 'SP-2026-77',
          labOrder: { orderId: 12 },
        }),
      },
      order: {
        findFirst: jest.fn().mockResolvedValue({
          id: 12,
          type: 'LAB',
          status: 'NEW',
          encounterId: 9,
          encounter: { patientId: 33 },
          labOrders: [
            {
              id: 50,
              testId: 5,
              isVerified: false,
              test: {
                code: 'CBC',
                parameters: [
                  {
                    id: 21,
                    code: 'K',
                    name: 'Potassium',
                    unit: 'mmol/L',
                    refRange: '3.5-5.1',
                  },
                ],
              },
            },
            {
              id: 51,
              testId: 6,
              isVerified: true,
              test: {
                code: 'GLU',
                parameters: [],
              },
            },
          ],
        }),
        update: orderUpdate,
      },
      testMapping: { findMany: testMappingFindMany },
      labOrderResult: {
        findFirst: jest.fn().mockResolvedValue(null),
        create: labOrderResultCreate,
        update: jest.fn(),
      },
      labOrder: {
        update: labOrderUpdate,
      },
    };

    const cdssMock = {
      checkLabResultAndAlert: jest
        .fn()
        .mockResolvedValue({ alert: { severity: 'CRITICAL' }, saved: true }),
    };

    const service = new AnalyzerMessageProcessorService(
      prismaMock as unknown as PrismaService,
      cdssMock as unknown as CDSSService,
    );

    const astmRaw = [
      'H|\\^&|||COBAS|||||SARAYA||P|1|20261223130000',
      'P|1|MRN-1|||Patient',
      'O|1|SP-2026-77|12|^^^K\\^^^GLU|R',
      'R|1|^^^K|6.8|mmol/L|3.5-5.1|HH||F',
      'R|2|^^^GLU|99|mg/dL|70-110|N||F',
      'L|1|N',
    ].join('\r');

    const summary = await service.processMessageLog(100, astmRaw, 'ASTM');

    expect(testMappingFindMany).toHaveBeenCalledWith({
      where: {
        deviceId: 7,
        labTestId: { in: [5] },
      },
    });
    expect(labOrderResultCreate).toHaveBeenCalledWith({
      data: {
        labOrderId: 50,
        parameterId: 21,
        parameterName: 'Potassium',
        value: '6.8',
        unit: 'mmol/L',
        range: '3.5-5.1',
        flag: 'HH',
      },
    });
    expect(cdssMock.checkLabResultAndAlert).toHaveBeenCalledWith({
      hospitalId: 1,
      patientId: 33,
      encounterId: 9,
      testCode: 'K',
      value: 6.8,
      unit: 'mmol/L',
    });
    expect(orderUpdate).toHaveBeenCalledWith({
      where: { id: 12 },
      data: { status: 'IN_PROGRESS' },
    });
    expect(summary).toEqual({
      protocol: 'ASTM',
      matchedOrderId: 12,
      matchedOrderIds: [12],
      matchedSpecimenBarcode: 'SP-2026-77',
      matchedSpecimenBarcodes: ['SP-2026-77'],
      stagedCount: 1,
      skippedVerifiedCount: 0,
      criticalAlertsCount: 1,
    });
  });

  it('matches HL7 ORU^R01 by LabSpecimen.barcode in OBR-2 and never overwrites verified LabOrder', async () => {
    const labOrderUpdate = jest.fn();
    const logUpdate = jest.fn().mockResolvedValue({});

    const prismaMock = {
      integrationLog: {
        update: logUpdate,
        findUnique: jest.fn().mockResolvedValue({
          id: 200,
          device: { id: 3, hospitalId: 1 },
        }),
      },
      labSpecimen: {
        findFirst: jest.fn().mockResolvedValue({
          labOrderId: 80,
          barcode: 'SP-VERIFIED',
          labOrder: { orderId: 20 },
        }),
      },
      order: {
        findFirst: jest.fn().mockResolvedValue({
          id: 20,
          type: 'LAB',
          status: 'IN_PROGRESS',
          encounterId: 11,
          encounter: { patientId: 44 },
          labOrders: [
            {
              id: 80,
              testId: 9,
              isVerified: true,
              test: { code: 'GLU', parameters: [] },
            },
          ],
        }),
        update: jest.fn(),
      },
      testMapping: { findMany: jest.fn().mockResolvedValue([]) },
      labOrder: { update: labOrderUpdate },
    };

    const service = new AnalyzerMessageProcessorService(
      prismaMock as unknown as PrismaService,
    );

    const hl7 = [
      'MSH|^~\\&|MINDRAY|LAB|SARAYA|LIS|20261223130000||ORU^R01|MSG1|P|2.4',
      'OBR|1|SP-VERIFIED|80|GLU^Glucose',
      'OBX|1|NM|GLU^Glucose||140|mg/dL|70-110|H|||F',
    ].join('\r');

    const summary = await service.processMessageLog(200, hl7, 'HL7');
    expect(labOrderUpdate).not.toHaveBeenCalled();
    expect(summary.matchedSpecimenBarcode).toBe('SP-VERIFIED');
    expect(summary.stagedCount).toBe(0);
    expect(summary.skippedVerifiedCount).toBe(1);
  });
});
