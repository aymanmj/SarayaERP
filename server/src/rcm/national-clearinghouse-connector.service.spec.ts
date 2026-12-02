import { BadRequestException, UnauthorizedException } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { BatchSubmissionService } from './batch-submission.service';
import { NationalClearinghouseConnectorService } from './national-clearinghouse-connector.service';
import {
  computePayerWebhookHmac,
  sha256Hex,
} from './payer-fhir-gateway.service';

interface FhirClaimTestShape {
  priority: { coding: Array<{ code: string }> };
  insurance: Array<{
    sequence: number;
    focal: boolean;
    coverage: { reference: string };
  }>;
  diagnosis: Array<{
    diagnosisCodeableConcept: { coding: Array<{ code: string }> };
  }>;
  total: { value: number; currency: string };
}

describe('NationalClearinghouseConnectorService', () => {
  const originalEnv = { ...process.env };

  afterEach(() => {
    process.env = { ...originalEnv };
    jest.restoreAllMocks();
  });

  it('builds compliant HL7 FHIR R4 Bundle with Coverage, Claim.priority, focal insurance, ICD-10 diagnosis, and numeric Money values', async () => {
    const prismaMock = {
      claimBatch: {
        findFirst: jest.fn().mockResolvedValue({
          id: 10,
          hospitalId: 1,
          providerId: 2,
          batchNumber: 'CLH-SARAYA-10',
          hospital: { id: 1, name: 'Al-Saraya', code: 'HOSP-SARAYA-01' },
          provider: { id: 2, name: 'PHIF', code: 'LY-PHIF' },
          claims: [
            {
              id: 55,
              claimNumber: 'CLM-55',
              claimedAmount: '80.000',
              createdAt: new Date('2026-12-01T10:00:00Z'),
              invoice: {
                currency: 'LYD',
                patient: {
                  id: 9,
                  mrn: 'MRN-9',
                  fullName: 'Omar Patient',
                  globalPatientId: 'GPI-9',
                  insuranceMemberId: 'MEM-9',
                },
                coveragePolicy: {
                  id: 3,
                  policyNumber: 'PHIF-2026-9001',
                  name: 'Gold',
                },
                charges: [
                  {
                    quantity: 1,
                    unitPrice: '80.0000',
                    totalAmount: '80.000',
                    serviceItem: {
                      id: 7,
                      code: 'LAB-A1C',
                      cptCode: '83036',
                      name: 'HbA1c Test',
                    },
                  },
                ],
                encounter: {
                  id: 4,
                  encounterDiagnoses: [
                    { diagnosisCode: { code: 'E11.9', icd10Code: 'E11.9' } },
                  ],
                },
              },
            },
          ],
        }),
      },
    } as unknown as PrismaService;

    const service = new NationalClearinghouseConnectorService(
      prismaMock,
      {} as BatchSubmissionService,
    );

    const { bundle, fhirClaims } = await service.buildCompliantFhirBatchBundle(
      1,
      10,
    );

    expect(bundle.resourceType).toBe('Bundle');
    expect(fhirClaims).toHaveLength(1);
    const claim = fhirClaims[0] as unknown as FhirClaimTestShape;
    expect(claim.priority.coding[0].code).toBe('normal');
    expect(claim.insurance[0]).toEqual({
      sequence: 1,
      focal: true,
      coverage: { reference: 'Coverage/PHIF-2026-9001' },
    });
    expect(claim.diagnosis[0].diagnosisCodeableConcept.coding[0].code).toBe(
      'E11.9',
    );
    expect(typeof claim.total.value).toBe('number');
    expect(claim.total.value).toBe(80);
  });

  it('acquires OAuth2 token with mTLS headers and dispatches signed FHIR Bundle via fetch', async () => {
    process.env.CLEARINGHOUSE_BASE_URL = 'https://clh.example.ly/api/v1';
    process.env.CLEARINGHOUSE_CLIENT_ID = 'saraya-hosp-01-client';
    process.env.CLEARINGHOUSE_CLIENT_SECRET = 'sec-123';
    process.env.CLEARINGHOUSE_HMAC_SECRET = 'hmac-123';
    process.env.CLEARINGHOUSE_MTLS_SUBJECT_DN = 'CN=saraya-hosp-01';

    const txMock = {
      payerIntegrationProfile: { findFirst: jest.fn().mockResolvedValue(null) },
      $executeRaw: jest.fn(),
      auditLog: {
        findFirst: jest.fn().mockResolvedValue(null),
        create: jest.fn().mockResolvedValue({ id: 1 }),
      },
    };

    const prismaMock = {
      claimBatch: {
        findFirst: jest.fn().mockResolvedValue({
          id: 10,
          hospitalId: 1,
          providerId: 2,
          batchNumber: 'CLH-SARAYA-10',
          hospital: { id: 1, name: 'Al-Saraya', code: 'HOSP-SARAYA-01' },
          provider: { id: 2, name: 'PHIF', code: 'LY-PHIF' },
          claims: [
            {
              id: 55,
              claimNumber: 'CLM-55',
              claimedAmount: '80.000',
              createdAt: new Date('2026-12-01T10:00:00Z'),
              invoice: {
                currency: 'LYD',
                patient: {
                  id: 9,
                  mrn: 'MRN-9',
                  fullName: 'Omar',
                  globalPatientId: 'GPI-9',
                  insuranceMemberId: 'MEM-9',
                },
                coveragePolicy: { id: 3, policyNumber: 'POL-1', name: 'Gold' },
                charges: [],
                encounter: { id: 4, encounterDiagnoses: [] },
              },
            },
          ],
        }),
      },
      $transaction: jest
        .fn()
        .mockImplementation((fn: (tx: typeof txMock) => Promise<unknown>) =>
          fn(txMock),
        ),
    } as unknown as PrismaService;

    const fetchSpy = jest
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: () => Promise.resolve({ access_token: 'jwt-token-xyz' }),
      } as Response)
      .mockResolvedValueOnce({
        ok: true,
        status: 201,
        json: () => Promise.resolve({ batchNumber: 'CLH-BTH-999' }),
      } as Response);

    const service = new NationalClearinghouseConnectorService(
      prismaMock,
      {} as BatchSubmissionService,
    );

    const res = await service.submitBatchToClearinghouse(1, 5, 10, {
      payerCode: 'LY-PHIF',
      requestId: '11111111-1111-4111-8111-111111111111',
    });

    expect(res.success).toBe(true);
    expect(fetchSpy).toHaveBeenCalledTimes(2);
    expect(fetchSpy.mock.calls[0][0]).toBe(
      'https://clh.example.ly/api/v1/oauth/token',
    );
    expect(fetchSpy.mock.calls[1][0]).toBe(
      'https://clh.example.ly/api/v1/provider/claim-batches',
    );
  });

  it('verifies HMAC-SHA256 on inbound Clearinghouse callback and rejects tampered payload', async () => {
    process.env.CLEARINGHOUSE_HMAC_SECRET = 'shared-hmac-secret';
    const adjudicateMock = jest
      .fn()
      .mockResolvedValue({ success: true, batchId: 10 });

    const txMock = {
      $executeRaw: jest.fn(),
      auditLog: {
        findFirst: jest.fn().mockResolvedValue(null),
        create: jest.fn().mockResolvedValue({ id: 2 }),
      },
    };

    const prismaMock = {
      claimBatch: {
        findFirst: jest.fn().mockResolvedValue({
          id: 10,
          batchNumber: 'CLH-SARAYA-10',
          claims: [{ id: 55, claimNumber: 'CLM-55', claimedAmount: '80.000' }],
        }),
      },
      $transaction: jest
        .fn()
        .mockImplementation((fn: (tx: typeof txMock) => Promise<unknown>) =>
          fn(txMock),
        ),
    } as unknown as PrismaService;

    const service = new NationalClearinghouseConnectorService(prismaMock, {
      adjudicateBatchInClearinghouse: adjudicateMock,
    } as unknown as BatchSubmissionService);

    const payload = {
      resourceType: 'ClaimResponse' as const,
      externalBatchId: 'CLH-SARAYA-10',
      decisions: [
        {
          externalClaimId: 'CLM-55',
          status: 'APPROVED' as const,
          approvedAmount: '80.000',
          reason: 'Approved by PHIF',
        },
      ],
    };
    const deliveryId = '22222222-2222-4222-8222-222222222222';
    const timestamp = new Date().toISOString();
    const signature = computePayerWebhookHmac(
      'shared-hmac-secret',
      timestamp,
      deliveryId,
      sha256Hex(JSON.stringify(payload)),
    );

    const okRes = await service.ingestClearinghouseAdjudicationCallback(
      1,
      5,
      { deliveryId, timestamp, signature },
      payload,
    );
    expect(okRes.verified).toBe(true);
    expect(adjudicateMock).toHaveBeenCalledTimes(1);

    await expect(
      service.ingestClearinghouseAdjudicationCallback(
        1,
        5,
        { deliveryId, timestamp, signature: 'sha256=' + '0'.repeat(64) },
        payload,
      ),
    ).rejects.toThrow(UnauthorizedException);

    await expect(
      service.ingestClearinghouseAdjudicationCallback(
        1,
        5,
        {
          deliveryId,
          timestamp: '2020-01-01T00:00:00.000Z',
          signature,
        },
        payload,
      ),
    ).rejects.toThrow(BadRequestException);
  });
});
