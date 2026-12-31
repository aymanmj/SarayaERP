import {
  BadRequestException,
  ExecutionContext,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { BatchSubmissionService } from './batch-submission.service';
import { ClearinghouseHmacGuard } from './clearinghouse-hmac.guard';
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

  it('acquires OAuth2 token without forwarding certificate assertions and dispatches signed FHIR Bundle via fetch', async () => {
    process.env.CLEARINGHOUSE_BASE_URL = 'https://clh.example.ly/api/v1';
    process.env.CLEARINGHOUSE_CLIENT_ID = 'saraya-hosp-01-client';
    process.env.CLEARINGHOUSE_CLIENT_SECRET = 'sec-123';
    process.env.CLEARINGHOUSE_HMAC_SECRET = 'hmac-123';
    delete process.env.CLEARINGHOUSE_MTLS_SUBJECT_DN;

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
    expect(fetchSpy.mock.calls[0][1]?.headers).not.toHaveProperty(
      'X-SSL-Client-Verify',
    );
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
    expect(adjudicateMock).toHaveBeenCalledWith(
      1,
      5,
      10,
      expect.objectContaining({
        requestId: deliveryId,
      }),
    );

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

  it('signs minimal settlement results and retries until the platform acknowledges the exact request', async () => {
    Object.assign(process.env, {
      CLEARINGHOUSE_BASE_URL: 'https://test.invalid/api/v1',
      CLEARINGHOUSE_CLIENT_ID: 'client',
      CLEARINGHOUSE_CLIENT_SECRET: 'secret',
      CLEARINGHOUSE_HMAC_SECRET: 'test-key',
    });
    delete process.env.CLEARINGHOUSE_MTLS_CERT_FILE;
    delete process.env.CLEARINGHOUSE_MTLS_KEY_FILE;
    delete process.env.CLEARINGHOUSE_MTLS_CA_FILE;
    delete process.env.CLEARINGHOUSE_MTLS_SUBJECT_DN;
    const review = {
      id: 91,
      action: 'POST_CLOSING',
      requestId: 'a2b34fd7-3c6c-4bf7-8b12-de71fa98a220',
      note: 'confidential',
      correction: {
        deliveryId: 'cd720e32-849b-4e7b-9cab-a863208fdcc6',
        correctionNumber: '5e2815ef-d478-425a-868a-b5177e59c065',
      },
    };
    const queue = {
      findMany: jest.fn().mockResolvedValue([{ review, attempts: 0 }]),
      updateMany: jest
        .fn<Promise<{ count: number }>, [unknown]>()
        .mockResolvedValue({ count: 1 }),
    };
    const service = new NationalClearinghouseConnectorService(
      { settlementResultDelivery: queue } as unknown as PrismaService,
      {} as BatchSubmissionService,
    );
    const send = jest
      .spyOn(global, 'fetch')
      .mockResolvedValueOnce(Response.json({ access_token: 'test' }))
      .mockResolvedValueOnce(
        Response.json({ acknowledged: true, requestId: 'other' }),
      )
      .mockResolvedValueOnce(Response.json({ access_token: 'test' }))
      .mockResolvedValueOnce(
        Response.json({ acknowledged: true, requestId: review.requestId }),
      );
    await service.deliverSettlementResults();
    expect(queue.updateMany).toHaveBeenCalledTimes(1);
    await service.deliverSettlementResults();
    expect(queue.updateMany).toHaveBeenCalledTimes(3);
    const [url, init] = send.mock.calls[3];
    expect(url).toBe('https://test.invalid/api/v1/provider/settlement-results');
    const headers = new Headers(init?.headers);
    const body = JSON.stringify({
      correctionNumber: review.correction.correctionNumber,
      noticeDeliveryId: review.correction.deliveryId,
      reviewId: review.id,
      decision: review.action,
      requestId: review.requestId,
    });
    expect(init?.body).toBe(body);
    expect(headers.get('X-Saraya-Signature')).toBe(
      computePayerWebhookHmac(
        'test-key',
        headers.get('X-Saraya-Timestamp')!,
        review.requestId,
        sha256Hex(body),
      ),
    );
    expect(queue.updateMany.mock.calls[2][0]).toHaveProperty(
      'data.deliveredAt',
      expect.any(Date),
    );
  });

  it.each([200, 401])(
    'refreshes OAuth once and preserves the signed result request when retry returns %i',
    async (status) => {
      Object.assign(process.env, {
        CLEARINGHOUSE_BASE_URL: 'https://test.invalid/api/v1',
        CLEARINGHOUSE_CLIENT_ID: 'provider',
        CLEARINGHOUSE_CLIENT_SECRET: 'test-secret',
        CLEARINGHOUSE_HMAC_SECRET: 'test-signing',
      });
      for (const key of ['CERT_FILE', 'KEY_FILE', 'CA_FILE', 'SUBJECT_DN'])
        delete process.env['CLEARINGHOUSE_MTLS_' + key];
      const review = {
        id: 19,
        requestId: 'f93a75af-a63d-421a-ac78-e03d8a543fb1',
        action: 'RETURN',
        correction: { deliveryId: 'notice-id', correctionNumber: 'ref' },
      };
      const queue = {
        findMany: jest.fn().mockResolvedValue([{ review, attempts: 4 }]),
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      };
      const service = new NationalClearinghouseConnectorService(
        { settlementResultDelivery: queue } as unknown as PrismaService,
        {} as BatchSubmissionService,
      );
      const send = jest
        .spyOn(global, 'fetch')
        .mockResolvedValueOnce(
          Response.json({ access_token: 'expired', expires_in: 3600 }),
        )
        .mockResolvedValueOnce(new Response(null, { status: 401 }))
        .mockResolvedValueOnce(
          Response.json({ access_token: 'renewed', expires_in: 3600 }),
        )
        .mockResolvedValueOnce(
          Response.json(
            { acknowledged: true, requestId: review.requestId },
            { status },
          ),
        );
      await service.deliverSettlementResults();
      expect(send).toHaveBeenCalledTimes(4);
      const first = send.mock.calls[1][1],
        second = send.mock.calls[3][1];
      expect(first?.body).toBe(second?.body);
      const headers = new Headers(second?.headers);
      expect(headers.get('Authorization')).toBe('Bearer renewed');
      expect(headers.get('X-Saraya-Delivery-Id')).toBe(review.requestId);
      expect(queue.updateMany).toHaveBeenCalledTimes(status === 200 ? 2 : 1);
      if (status === 200)
        expect(queue.updateMany).toHaveBeenLastCalledWith({
          where: {
            reviewId: 19,
            attempts: 5,
            deliveredAt: null,
            nextAttemptAt: expect.any(Date) as unknown,
          },
          data: { deliveredAt: expect.any(Date) as unknown },
        });
    },
  );

  it('reports redacted National Clearinghouse connector status without exposing secrets', () => {
    delete process.env.CLEARINGHOUSE_BASE_URL;
    delete process.env.CLEARINGHOUSE_CLIENT_ID;
    delete process.env.CLEARINGHOUSE_CLIENT_SECRET;
    delete process.env.CLEARINGHOUSE_HMAC_SECRET;
    delete process.env.CLEARINGHOUSE_MTLS_CERT_FILE;
    delete process.env.CLEARINGHOUSE_MTLS_KEY_FILE;
    delete process.env.CLEARINGHOUSE_MTLS_CA_FILE;
    delete process.env.CLEARINGHOUSE_MTLS_SUBJECT_DN;

    const service = new NationalClearinghouseConnectorService(
      {} as PrismaService,
      {} as BatchSubmissionService,
    );

    expect(service.getConnectorStatus()).toEqual({
      configured: false,
      baseUrl: null,
      clientId: null,
      hasClientSecret: false,
      hasHmacSecret: false,
      mtlsSubjectDn: null,
      mtlsConfigured: false,
      mtlsFilesPresent: false,
      webhookPath: '/api/webhooks/clearinghouse/inbound',
    });

    process.env.CLEARINGHOUSE_BASE_URL =
      'https://clearinghouse.alsarayatech.ly/api/v1/';
    process.env.CLEARINGHOUSE_CLIENT_ID = 'saraya-hosp-01-client';
    process.env.CLEARINGHOUSE_CLIENT_SECRET = 'super-secret-value';
    process.env.CLEARINGHOUSE_HMAC_SECRET = 'super-hmac-value';

    const status = service.getConnectorStatus();
    expect(status).toEqual({
      configured: true,
      baseUrl: 'https://clearinghouse.alsarayatech.ly/api/v1',
      clientId: 'saraya-hosp-01-client',
      hasClientSecret: true,
      hasHmacSecret: true,
      mtlsSubjectDn: null,
      mtlsConfigured: false,
      mtlsFilesPresent: false,
      webhookPath: '/api/webhooks/clearinghouse/inbound',
    });
    expect(JSON.stringify(status)).not.toContain('super-secret-value');
    expect(JSON.stringify(status)).not.toContain('super-hmac-value');
  });

  it('ClearinghouseHmacGuard verifies rawBody SHA-256 + HMAC signature and fails closed when secret is absent or invalid', () => {
    const guard = new ClearinghouseHmacGuard();
    const buildCtx = (
      headers: Record<string, string>,
      body: Record<string, unknown>,
      rawBody?: string,
    ): ExecutionContext =>
      ({
        switchToHttp: () => ({
          getRequest: () => ({ headers, body, rawBody }),
        }),
      }) as unknown as ExecutionContext;

    delete process.env.CLEARINGHOUSE_HMAC_SECRET;
    expect(() => guard.canActivate(buildCtx({}, {}))).toThrow(
      UnauthorizedException,
    );

    process.env.CLEARINGHOUSE_HMAC_SECRET = 'guard-hmac-secret';
    const rawBody = JSON.stringify({
      eventType: 'PING_HEALTHCHECK',
      orgCode: 'HOSP-SARAYA-01',
    });
    const deliveryId = '33333333-3333-4333-8333-333333333333';
    const timestamp = new Date().toISOString();
    const payloadSha = sha256Hex(rawBody);
    const sig = computePayerWebhookHmac(
      'guard-hmac-secret',
      timestamp,
      deliveryId,
      payloadSha,
    );

    expect(
      guard.canActivate(
        buildCtx(
          {
            'x-saraya-delivery-id': deliveryId,
            'x-saraya-timestamp': timestamp,
            'x-saraya-payload-sha256': payloadSha,
            'x-saraya-signature': sig,
          },
          { eventType: 'PING_HEALTHCHECK' },
          rawBody,
        ),
      ),
    ).toBe(true);

    expect(() =>
      guard.canActivate(
        buildCtx(
          {
            'x-saraya-delivery-id': deliveryId,
            'x-saraya-timestamp': timestamp,
            'x-saraya-payload-sha256': payloadSha,
            'x-saraya-signature': `sha256=${'f'.repeat(64)}`,
          },
          { eventType: 'PING_HEALTHCHECK' },
          rawBody,
        ),
      ),
    ).toThrow(UnauthorizedException);

    expect(() =>
      guard.canActivate(
        buildCtx(
          {
            'x-saraya-delivery-id': deliveryId,
            'x-saraya-timestamp': '2020-01-01T00:00:00.000Z',
            'x-saraya-signature': sig,
          },
          { eventType: 'PING_HEALTHCHECK' },
          rawBody,
        ),
      ),
    ).toThrow(UnauthorizedException);
  });

  it('ingestMachineWebhookEvent handles PING_HEALTHCHECK and DB-derived hospital routing + idempotency for CLAIM_BATCH_ADJUDICATED', async () => {
    const adjudicateMock = jest
      .fn()
      .mockResolvedValue({ success: true, batchId: 10 });
    const txMock = {
      $executeRaw: jest.fn(),
      auditLog: {
        findFirst: jest.fn().mockResolvedValue(null),
        create: jest.fn().mockResolvedValue({ id: 5 }),
      },
    };
    const userFindFirst = jest
      .fn()
      .mockRejectedValue(
        new Error('Automated webhooks must not pick an arbitrary user'),
      );
    const prismaMock = {
      claimBatch: {
        findMany: jest
          .fn()
          .mockResolvedValueOnce([
            {
              id: 10,
              hospitalId: 7,
              batchNumber: 'BTH-2026-001',
              status: 'SUBMITTED',
              claims: [
                { id: 55, claimNumber: 'CLM-55', claimedAmount: '80.000' },
              ],
            },
          ])
          .mockResolvedValueOnce([
            {
              id: 10,
              hospitalId: 7,
              batchNumber: 'BTH-2026-001',
              status: 'CLOSED',
              claims: [
                { id: 55, claimNumber: 'CLM-55', claimedAmount: '80.000' },
              ],
            },
          ]),
      },
      user: {
        findFirst: userFindFirst,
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

    const pingRes = await service.ingestMachineWebhookEvent(
      'PING_HEALTHCHECK',
      {
        deliveryId: '44444444-4444-4444-8444-444444444444',
        timestamp: new Date().toISOString(),
        signature: `sha256=${'a'.repeat(64)}`,
      },
      { eventType: 'PING_HEALTHCHECK', orgCode: 'HOSP-SARAYA-01' },
    );
    expect(pingRes).toMatchObject({
      ok: true,
      service: 'saraya-erp',
      eventType: 'PING_HEALTHCHECK',
      orgCode: 'HOSP-SARAYA-01',
    });

    const deliveryId = '55555555-5555-4555-8555-555555555555';
    const adjPayload = {
      resourceType: 'ClaimResponse',
      batchNumber: 'CLH-2026-009',
      externalBatchId: 'BTH-2026-001',
      decisions: [
        {
          externalClaimId: 'CLM-55',
          status: 'APPROVED',
          approvedAmount: '80.000',
          reason: null,
          denialCode: null,
        },
      ],
    };

    const firstRes = await service.ingestMachineWebhookEvent(
      'CLAIM_BATCH_ADJUDICATED',
      {
        deliveryId,
        timestamp: new Date().toISOString(),
        signature: `sha256=${'b'.repeat(64)}`,
      },
      adjPayload,
    );
    expect(firstRes).toMatchObject({ ok: true, verified: true });
    expect(adjudicateMock).toHaveBeenCalledWith(
      7,
      null,
      10,
      expect.objectContaining({
        requestId: deliveryId,
        decisions: [
          expect.objectContaining({
            claimId: 55,
            approvedAmount: '80.000',
            denialCode: undefined,
            denialReason: undefined,
            adjustmentReason: undefined,
          }),
        ],
      }),
    );
    expect(txMock.auditLog.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          action: 'INGEST_CLEARINGHOUSE_ADJUDICATION_WEBHOOK',
          userId: null,
          clientName: 'NCHIC',
        }) as unknown,
      }),
    );
    expect(userFindFirst).not.toHaveBeenCalled();

    // Retry when batch is already CLOSED returns alreadyProcessed cleanly
    const retryRes = await service.ingestMachineWebhookEvent(
      'CLAIM_BATCH_ADJUDICATED',
      {
        deliveryId,
        timestamp: new Date().toISOString(),
        signature: `sha256=${'b'.repeat(64)}`,
      },
      adjPayload,
    );
    expect(retryRes).toMatchObject({
      ok: true,
      verified: true,
      alreadyProcessed: true,
    });
  });

  it('checks national eligibility, dispatches PreAuth to NCHIC, and applies inbound PREAUTH_DECISION webhook', async () => {
    process.env.CLEARINGHOUSE_BASE_URL = 'https://clh.example.ly/api/v1';
    process.env.CLEARINGHOUSE_CLIENT_ID = 'saraya-hosp-01-client';
    process.env.CLEARINGHOUSE_CLIENT_SECRET = 'sec-123';
    process.env.CLEARINGHOUSE_HMAC_SECRET = 'hmac-123';

    const txMock = {
      $executeRaw: jest.fn(),
      auditLog: {
        findFirst: jest.fn().mockResolvedValue(null),
        create: jest.fn().mockResolvedValue({ id: 9 }),
      },
      preAuthorization: {
        update: jest
          .fn<
            Promise<{ id: number; authCode: string; status: string }>,
            [
              {
                where: { id: number };
                data: {
                  authCode?: string;
                  status?: string;
                  approvedAmount?: string | null;
                  decisionReason?: string;
                };
              },
            ]
          >()
          .mockResolvedValue({
            id: 31,
            authCode: 'PA-NAT-2026-009',
            status: 'PENDING',
          }),
      },
    };

    const userFindFirst = jest
      .fn()
      .mockRejectedValue(
        new Error('Automated webhooks must not pick an arbitrary user'),
      );
    const prismaMock = {
      preAuthorization: {
        findFirst: jest.fn().mockResolvedValue({
          id: 31,
          hospitalId: 4,
          status: 'PENDING',
          requestedAmount: '450.000',
          notes: 'MRI Lumbar Spine',
          patient: {
            id: 19,
            mrn: 'MRN-19',
            fullName: 'Salma Test',
            insuranceMemberId: 'MEM-LY-9001',
          },
          policy: {
            id: 5,
            policyNumber: 'PHIF-2026-9001',
            insuranceProviderId: 2,
            provider: { id: 2, code: 'LY-PHIF', name: 'PHIF' },
          },
          serviceItem: {
            id: 8,
            code: 'RAD-MRI',
            cptCode: '72148',
            name: 'Lumbar MRI',
          },
        }),
        findMany: jest
          .fn()
          .mockResolvedValueOnce([
            {
              id: 31,
              hospitalId: 4,
              authCode: 'PA-NAT-2026-009',
              status: 'PENDING',
              requestedAmount: '450.000',
            },
          ])
          .mockResolvedValueOnce([
            {
              id: 31,
              hospitalId: 4,
              authCode: 'PA-NAT-2026-009',
              status: 'APPROVED',
              requestedAmount: '450.000',
            },
          ])
          .mockResolvedValueOnce([]),
      },
      user: {
        findFirst: userFindFirst,
      },
      $transaction: jest
        .fn()
        .mockImplementation((fn: (tx: typeof txMock) => Promise<unknown>) =>
          fn(txMock),
        ),
    } as unknown as PrismaService;

    const fetchSpy = jest
      .spyOn(globalThis, 'fetch')
      // Eligibility OAuth + call
      .mockResolvedValueOnce({
        ok: true,
        status: 201,
        json: () => Promise.resolve({ access_token: 'tok-1' }),
      } as Response)
      .mockResolvedValueOnce({
        ok: true,
        status: 201,
        json: () =>
          Promise.resolve({
            eligible: true,
            coverage: { remainingAmount: '4550.000' },
          }),
      } as Response)
      // PreAuth dispatch OAuth + call
      .mockResolvedValueOnce({
        ok: true,
        status: 201,
        json: () => Promise.resolve({ access_token: 'tok-2' }),
      } as Response)
      .mockResolvedValueOnce({
        ok: true,
        status: 201,
        json: () =>
          Promise.resolve({
            id: 901,
            caseNumber: 'PA-NAT-2026-009',
            status: 'PENDING',
          }),
      } as Response);

    const service = new NationalClearinghouseConnectorService(
      prismaMock,
      {} as BatchSubmissionService,
    );

    const elig = await service.checkNationalEligibility(4, 99, {
      payerCode: 'LY-PHIF',
      policyNumber: 'PHIF-2026-9001',
      memberNumber: 'MEM-LY-9001',
    });
    expect(elig).toMatchObject({ eligible: true });
    expect(fetchSpy.mock.calls[1][0]).toBe(
      'https://clh.example.ly/api/v1/provider/eligibility/check',
    );

    const dispatchRes = await service.dispatchPreAuthToClearinghouse(
      4,
      99,
      31,
      {
        payerCode: 'LY-PHIF',
        requestId: '66666666-6666-4666-8666-666666666666',
        icd10Code: 'M54.5',
      },
    );
    expect(dispatchRes.caseNumber).toBe('PA-NAT-2026-009');
    expect(fetchSpy.mock.calls[3][0]).toBe(
      'https://clh.example.ly/api/v1/provider/pre-auths',
    );
    expect(txMock.preAuthorization.update).toHaveBeenCalledWith({
      where: { id: 31, status: 'PENDING' },
      data: { authCode: 'PA-NAT-2026-009' },
    });

    const webhookHeaders = {
      deliveryId: '77777777-7777-4777-8777-777777777777',
      timestamp: new Date().toISOString(),
      signature: `sha256=${'c'.repeat(64)}`,
    };
    const decRes = await service.ingestMachineWebhookEvent(
      'PREAUTH_DECISION',
      webhookHeaders,
      {
        caseNumber: 'PA-NAT-2026-009',
        status: 'PARTIALLY_APPROVED',
        approvedAmount: '400.000',
        decisionReason: 'Approved within ceiling',
      },
    );
    expect(decRes).toMatchObject({
      ok: true,
      matched: true,
      status: 'APPROVED',
    });
    expect(txMock.preAuthorization.update).toHaveBeenCalledTimes(2);
    const secondUpdateArg = txMock.preAuthorization.update.mock.calls[1][0];
    expect(secondUpdateArg.where).toEqual({
      id: 31,
      status: 'PENDING',
      authCode: 'PA-NAT-2026-009',
    });
    expect(secondUpdateArg.data).toMatchObject({
      status: 'APPROVED',
      approvedAmount: '400.000',
      decisionReason: 'Approved within ceiling',
      reviewedById: null,
    });
    expect(txMock.auditLog.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          action: 'INGEST_CLEARINGHOUSE_PREAUTH_DECISION_WEBHOOK',
          userId: null,
          clientName: 'NCHIC',
        }) as unknown,
      }),
    );
    expect(userFindFirst).not.toHaveBeenCalled();

    // Idempotent duplicate delivery + unmatched graceful ack
    const dupRes = await service.ingestMachineWebhookEvent(
      'PREAUTH_DECISION',
      webhookHeaders,
      { caseNumber: 'PA-NAT-2026-009', status: 'APPROVED' },
    );
    expect(dupRes).toMatchObject({
      ok: true,
      matched: true,
      alreadyProcessed: true,
    });

    const unmatchedRes = await service.ingestMachineWebhookEvent(
      'PREAUTH_DECISION',
      webhookHeaders,
      { caseNumber: 'PA-EXTERNAL-ONLY', status: 'APPROVED' },
    );
    expect(unmatchedRes).toMatchObject({ ok: true, matched: false });
  });

  it('dispatches claim appeal to NCHIC and processes CLAIM_APPEAL_DECIDED, CLAIM_BATCH_SETTLED, and PREAUTH_EXPIRED machine webhooks', async () => {
    process.env.CLEARINGHOUSE_BASE_URL = 'https://clh.example.ly/api/v1';
    process.env.CLEARINGHOUSE_CLIENT_ID = 'saraya-hosp-01-client';
    process.env.CLEARINGHOUSE_CLIENT_SECRET = 'secret-value-1';
    process.env.CLEARINGHOUSE_HMAC_SECRET = 'hmac-secret-1';

    let reservation: Record<string, unknown> | null = null;
    const txMock = {
      $executeRaw: jest.fn().mockResolvedValue(1),
      claim: {
        findFirst: jest.fn(),
        findFirstOrThrow: jest.fn(),
        update: jest.fn().mockResolvedValue({ id: 77 }),
      },
      nationalClaimAppeal: {
        findFirst: jest.fn().mockResolvedValue(null),
        findUnique: jest.fn(() => reservation),
        findUniqueOrThrow: jest.fn(() => reservation),
        create: jest.fn(
          ({ data }: { data: Record<string, unknown> }) =>
            (reservation = { ...data, status: 'SENDING' }),
        ),
        update: jest.fn(
          ({ data }: { data: Record<string, unknown> }) =>
            (reservation = { ...reservation, ...data }),
        ),
      },
      invoice: { update: jest.fn() },
      eRALineItem: { update: jest.fn() },
      claimHistory: { create: jest.fn().mockResolvedValue({ id: 1 }) },
      $queryRaw: jest.fn(),
      gatewayClearingFeeEntry: {
        findUnique: jest.fn().mockResolvedValue(null),
      },
      nationalSettlementReceipt: {
        createMany: jest.fn().mockResolvedValue({ count: 1 }),
        findUnique: jest.fn(),
        update: jest.fn(),
      },
      eRATransaction: {
        findFirstOrThrow: jest.fn().mockResolvedValue({
          id: 19,
          hospitalId: 4,
          totalPaid: '1000.000',
          status: 'PROCESSING',
        }),
        update: jest.fn().mockResolvedValue({ id: 19 }),
      },
      preAuthorization: { update: jest.fn().mockResolvedValue({ id: 31 }) },
      auditLog: {
        findFirst: jest.fn().mockResolvedValue(null),
        create: jest.fn().mockResolvedValue({ id: 202 }),
      },
    };

    const claimRecord = {
      id: 77,
      hospitalId: 4,
      claimNumber: 'CLM-2026-0077',
      status: 'REJECTED',
      claimedAmount: '250.000',
      paidAmount: '0.000',
      appealNotes: null as string | null,
      invoiceId: 18,
      batchId: 10,
      invoice: { status: 'UNPAID', claimStatus: 'REJECTED' },
      batch: {
        id: 10,
        hospitalId: 4,
        status: 'CLOSED',
        batchNumber: 'CLH-2026-010',
        eraTransaction: {
          id: 19,
          hospitalId: 4,
          status: 'PROCESSING',
          totalPaid: '850.000',
          totalAdjustments: '250.000',
          rawPayload: {
            source: 'NCHIC',
            batchNumber: 'N-77',
            payerCode: 'P-01',
          },
          lineItems: [
            {
              id: 13,
              claimId: 77,
              billedAmount: '250.000',
              paidAmount: '0.000',
              allowedAmount: '0.000',
              adjustmentAmount: '250.000',
              status: 'DENIED',
            },
          ],
        },
      },
    };
    txMock.claim.findFirst.mockResolvedValue(claimRecord);
    txMock.claim.findFirstOrThrow
      .mockResolvedValueOnce(claimRecord)
      .mockResolvedValue({ ...claimRecord, status: 'APPEALED' });

    const preAuthRecord = {
      id: 31,
      hospitalId: 4,
      authCode: 'PA-NAT-2026-009',
      status: 'APPROVED',
      decisionReason: 'Approved earlier',
    };

    const userFindFirst = jest
      .fn()
      .mockRejectedValue(
        new Error('Automated webhooks must not pick an arbitrary user'),
      );
    const prismaMock = {
      nationalClaimAppeal: {
        updateMany: jest.fn(({ data }: { data: Record<string, unknown> }) => {
          reservation = { ...reservation, ...data };
          return { count: 1 };
        }),
      },
      claim: {
        findUnique: jest.fn().mockResolvedValue(claimRecord),
      },
      preAuthorization: {
        findMany: jest.fn().mockResolvedValue([preAuthRecord]),
      },
      user: {
        findFirst: userFindFirst,
      },
      $transaction: jest
        .fn()
        .mockImplementation(
          async (cb: (tx: typeof txMock) => Promise<unknown>) => cb(txMock),
        ),
    } as unknown as PrismaService;

    const fetchSpy = jest
      .spyOn(global, 'fetch')
      .mockResolvedValueOnce({
        ok: true,
        status: 201,
        json: () =>
          Promise.resolve({ access_token: 'tok-appeal', expires_in: 3600 }),
      } as Response)
      .mockRejectedValueOnce(new Error('Lost provider acknowledgement'))
      .mockResolvedValueOnce({
        ok: true,
        status: 201,
        json: () =>
          Promise.resolve({
            id: 501,
            appealNumber: 'APL-LY-1',
            status: 'SUBMITTED',
          }),
      } as Response);

    const service = new NationalClearinghouseConnectorService(
      prismaMock,
      {} as BatchSubmissionService,
    );

    const dispatch = () =>
      service.dispatchClaimAppealToClearinghouse(4, 99, 77, {
        requestId: '88888888-8888-4888-8888-888888888888',
        justification: 'Attach radiology confirmation for procedure necessity',
      });
    await expect(dispatch()).rejects.toThrow('Lost provider acknowledgement');
    expect(reservation).toMatchObject({ status: 'SENDING' });
    const dispatchRes = await dispatch();
    expect(fetchSpy).toHaveBeenCalledTimes(3);
    expect(fetchSpy.mock.calls[2][1]?.body).toBe(
      fetchSpy.mock.calls[1][1]?.body,
    );
    expect(dispatchRes.appealNumber).toBe('APL-LY-1');
    expect(fetchSpy.mock.calls[1][0]).toBe(
      'https://clh.example.ly/api/v1/provider/appeals',
    );
    expect(txMock.claim.update).toHaveBeenCalledWith({
      where: { id: 77 },
      data: { status: 'APPEALED' },
    });
    expect(txMock.claim.update).toHaveBeenCalledWith({
      where: { id: 77 },
      data: {
        appealNotes:
          'Attach radiology confirmation for procedure necessity [NCHIC:APL-LY-1]',
      },
    });

    const headers = {
      deliveryId: '99999999-9999-4999-8999-999999999999',
      timestamp: new Date().toISOString(),
      signature: `sha256=${'d'.repeat(64)}`,
    };

    const decision = {
      appealNumber: 'APL-LY-1',
      externalAppealId: 'SARAYA-APL-4-88888888-8888-4888-8888-888888888888',
      externalBatchId: 'CLH-2026-010',
      batchNumber: 'N-77',
      payerCode: 'P-01',
      externalClaimId: 'CLM-2026-0077',
      status: 'PARTIALLY_APPROVED',
      approvedDeltaAmount: '150.000',
      newClaimApprovedAmount: '150.000',
      decisionReason: 'Approved after chart review',
    };
    const receive = (changes = {}) =>
      service.ingestMachineWebhookEvent('CLAIM_APPEAL_DECIDED', headers, {
        ...decision,
        ...changes,
      });
    for (const invalid of [
      { externalBatchId: 'OTHER' },
      { externalAppealId: 'OTHER' },
      { payerCode: 'OTHER' },
      { batchNumber: 'OTHER' },
      { approvedDeltaAmount: '150.0001' },
      { newClaimApprovedAmount: '150.001' },
      { status: 'REJECTED' },
      { status: 'APPROVED' },
    ])
      await expect(receive(invalid)).rejects.toThrow();
    expect(txMock.eRALineItem.update).not.toHaveBeenCalled();
    const appealDecisionRes = await receive();
    expect(appealDecisionRes).toMatchObject({
      ok: true,
      matched: true,
      status: 'APPEAL_ACCEPTED',
    });
    expect(txMock.eRATransaction.update).toHaveBeenCalledWith({
      where: { id: 19 },
      data: { totalPaid: '1000.000', totalAdjustments: '100.000' },
    });
    await expect(receive()).resolves.toMatchObject({ alreadyProcessed: true });
    await expect(
      receive({ decisionReason: 'Changed decision' }),
    ).rejects.toThrow();
    expect(txMock.eRALineItem.update).toHaveBeenCalledTimes(1);
    txMock.eRATransaction.update.mockClear();

    const settlement = {
      externalBatchId: 'CLH-2026-010',
      disbursementNumber: 'STL-LY-77',
      bankTransferRef: 'RTGS-LY-2026-991',
      paymentChannel: 'RTGS',
      grossApprovedAmount: '1000.000',
      clearingFeeAmount: '15.000',
      netPayableAmount: '985.000',
      valueDate: '2026-12-03T00:00:00.000Z',
    };
    txMock.$queryRaw
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([
        { id: 10, hospitalId: 4, providerId: 1, eraTransactionId: 19 },
      ]);
    txMock.nationalSettlementReceipt.findUnique.mockResolvedValue({
      batchId: 10,
      deliveryId: headers.deliveryId,
      status: 'PENDING_ERA',
      disbursementNumber: settlement.disbursementNumber,
      paymentChannel: 'RTGS',
      bankReference: settlement.bankTransferRef,
      valueDate: new Date(settlement.valueDate),
      grossAmount: settlement.grossApprovedAmount,
      feeAmount: settlement.clearingFeeAmount,
      netAmount: settlement.netPayableAmount,
      receivedAt: new Date(),
    });
    const deliver = () =>
      service.ingestMachineWebhookEvent(
        'CLAIM_BATCH_SETTLED',
        headers,
        settlement,
      );
    await expect(deliver()).rejects.toBeInstanceOf(ServiceUnavailableException);
    expect(txMock.eRATransaction.update).not.toHaveBeenCalled();
    const settledRes = await deliver();
    expect(settledRes).toMatchObject({
      ok: true,
      matched: true,
      eraUpdated: true,
      bankTransferRef: 'RTGS-LY-2026-991',
    });
    expect(txMock.eRATransaction.update).toHaveBeenCalledTimes(1);
    const eraUpdateCall = txMock.eRATransaction.update.mock.calls[0] as [
      {
        where: { id: number };
        data: { bankReference: string; checkNumber: string };
      },
    ];
    expect(eraUpdateCall[0].where).toEqual({ id: 19 });
    expect(eraUpdateCall[0].data.bankReference).toBe('RTGS-LY-2026-991');
    expect(eraUpdateCall[0].data.checkNumber).toBe('STL-LY-77');

    for (const fee of [
      { status: 'SETTLED', totalFeeAmount: '15.000' },
      { status: 'ACCRUED', totalFeeAmount: '15.001' },
    ]) {
      txMock.$queryRaw.mockResolvedValueOnce([
        { id: 10, hospitalId: 4, providerId: 1, eraTransactionId: 19 },
      ]);
      txMock.gatewayClearingFeeEntry.findUnique.mockResolvedValueOnce(fee);
      await expect(deliver()).resolves.toMatchObject({
        status: 'DISCREPANCY',
        eraUpdated: false,
      });
    }
    expect(txMock.eRATransaction.update).toHaveBeenCalledTimes(1);

    const expiredRes = await service.ingestMachineWebhookEvent(
      'PREAUTH_EXPIRED',
      headers,
      {
        caseNumber: 'PA-NAT-2026-009',
      },
    );
    expect(expiredRes).toMatchObject({
      ok: true,
      matched: true,
      status: 'EXPIRED',
    });
    expect(txMock.preAuthorization.update).toHaveBeenCalledTimes(1);
    const preAuthExpiredCall = txMock.preAuthorization.update.mock.calls[0] as [
      { where: { id: number }; data: { status: string } },
    ];
    expect(preAuthExpiredCall[0].where).toEqual({ id: 31 });
    expect(preAuthExpiredCall[0].data.status).toBe('EXPIRED');
    expect(txMock.auditLog.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          action: 'INGEST_CLEARINGHOUSE_PREAUTH_EXPIRED_WEBHOOK',
          userId: null,
          clientName: 'NCHIC',
        }) as unknown,
      }),
    );
    expect(userFindFirst).not.toHaveBeenCalled();
  });

  it('builds rich multi-service & multi-diagnosis FHIR R4 Claim payload for NCHIC pre-auth dispatch using Money precision', async () => {
    process.env.CLEARINGHOUSE_BASE_URL = 'https://clh.example.ly/api/v1';
    process.env.CLEARINGHOUSE_CLIENT_ID = 'saraya-hosp-01-client';
    process.env.CLEARINGHOUSE_CLIENT_SECRET = 'sec-123';
    process.env.CLEARINGHOUSE_HMAC_SECRET = 'hmac-123';
    delete process.env.CLEARINGHOUSE_MTLS_CERT_FILE;
    delete process.env.CLEARINGHOUSE_MTLS_KEY_FILE;
    delete process.env.CLEARINGHOUSE_MTLS_CA_FILE;
    delete process.env.CLEARINGHOUSE_MTLS_SUBJECT_DN;

    const txMock = {
      preAuthorization: {
        update: jest.fn().mockResolvedValue({
          id: 41,
          authCode: 'PA-LY-RICH-001',
        }),
      },
      $executeRaw: jest.fn(),
      auditLog: {
        findFirst: jest.fn().mockResolvedValue(null),
        create: jest.fn().mockResolvedValue({ id: 10 }),
      },
    };

    const prismaMock = {
      preAuthorization: {
        findFirst: jest.fn().mockResolvedValue({
          id: 41,
          hospitalId: 1,
          status: 'PENDING',
          requestedAmount: '324.000',
          notes: 'تحاليل معملية واستشارة باطنية',
          hospital: { id: 1, code: 'HOSP-SARAYA-01', name: 'Al-Saraya' },
          patient: {
            id: 14,
            mrn: 'MRN-2026-1004',
            fullName: 'خالد الغرياني',
            globalPatientId: 'GPI-1004',
            insuranceMemberId: 'LIC-774501',
          },
          policy: {
            id: 9,
            policyNumber: 'POL-GOLD-01',
            insuranceProviderId: 3,
            provider: {
              id: 3,
              code: 'LY-LIBYA-INS',
              name: 'شركة ليبيا للتأمين',
            },
          },
          serviceItem: {
            id: 22,
            code: 'LAB-CBC',
            cptCode: '85025',
            name: 'CBC Panel',
          },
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
        status: 201,
        json: () => Promise.resolve({ access_token: 'tok-rich' }),
      } as Response)
      .mockResolvedValueOnce({
        ok: true,
        status: 201,
        json: () =>
          Promise.resolve({
            id: 950,
            caseNumber: 'PA-LY-RICH-001',
            status: 'PENDING',
            serviceLines: [
              { sequence: 1, serviceCode: '85025', requestedAmount: '91' },
              { sequence: 2, serviceCode: '80053', requestedAmount: '125.01' },
            ],
          }),
      } as Response);

    const service = new NationalClearinghouseConnectorService(
      prismaMock,
      {} as BatchSubmissionService,
    );

    const result = await service.dispatchPreAuthToClearinghouse(1, 5, 41, {
      payerCode: 'LY-LIBYA-INS',
      requestId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
      priority: 'stat',
      clinicalJustification:
        'المريض يعاني من أعراض حادة تستلزم التحاليل المرفقة',
      services: [
        {
          code: '85025',
          name: 'تحليل دم شامل CBC',
          quantity: 2,
          unitPrice: '45.500',
        },
        {
          code: '80053',
          name: 'لوحة وظائف الأعضاء CMP',
          quantity: 300,
          unitPrice: '0.4167',
        },
      ],
      diagnoses: [
        {
          code: 'J06.9',
          display: 'Acute upper respiratory infection',
          isPrimary: false,
        },
        { code: 'E11.9', display: 'Type 2 diabetes mellitus', isPrimary: true },
      ],
    });

    expect(result.caseNumber).toBe('PA-LY-RICH-001');
    const dispatchInit = fetchSpy.mock.calls[1][1] as { body: string };
    const sentBody = JSON.parse(dispatchInit.body) as {
      payerCode: string;
      icd10Code: string;
      serviceCode: string;
      requestedAmount: string;
      priority: string;
      fhirClaim: {
        resourceType: string;
        use: string;
        priority: { coding: Array<{ code: string }> };
        diagnosis: Array<{
          sequence: number;
          diagnosisCodeableConcept: { coding: Array<{ code: string }> };
        }>;
        item: Array<{
          sequence: number;
          quantity: { value: number };
          net: { value: number };
        }>;
        total: { value: number; currency: string };
      };
    };

    expect(sentBody.requestedAmount).toBe('216.010');
    expect(sentBody.icd10Code).toBe('E11.9');
    expect(sentBody.priority).toBe('stat');
    expect(sentBody.fhirClaim.resourceType).toBe('Claim');
    expect(sentBody.fhirClaim.use).toBe('preauthorization');
    expect(sentBody.fhirClaim.priority.coding[0].code).toBe('stat');
    expect(
      sentBody.fhirClaim.diagnosis[0].diagnosisCodeableConcept.coding[0].code,
    ).toBe('E11.9');
    expect(
      sentBody.fhirClaim.diagnosis[1].diagnosisCodeableConcept.coding[0].code,
    ).toBe('J06.9');
    expect(txMock.preAuthorization.update).toHaveBeenCalledWith({
      where: { id: 41, status: 'PENDING' },
      data: {
        authCode: 'PA-LY-RICH-001',
        requestedAmount: '216.010',
        nationalLines: {
          createMany: {
            skipDuplicates: true,
            data: [
              {
                sequence: 1,
                serviceCode: '85025',
                requestedAmount: '91.000',
              },
              {
                sequence: 2,
                serviceCode: '80053',
                requestedAmount: '125.010',
              },
            ],
          },
        },
      },
    });
    expect(sentBody.fhirClaim.item).toHaveLength(2);
    expect(sentBody.fhirClaim.item[0].net.value).toBe(91);
    expect(sentBody.fhirClaim.item[1]).toMatchObject({
      quantity: { value: 300 },
      unitPrice: { value: 0.4167 },
      net: { value: 125.01 },
    });
    expect(sentBody.fhirClaim.total).toEqual({
      value: 216.01,
      currency: 'LYD',
    });
  });

  it('throws a clear localized diagnostic BadRequestException when mTLS cert files are missing and reports mtlsFilesPresent=false', async () => {
    process.env.CLEARINGHOUSE_BASE_URL =
      'https://nchic-partner.demo.internal:8443/api/v1';
    process.env.CLEARINGHOUSE_CLIENT_ID = 'saraya-hosp-01-client';
    process.env.CLEARINGHOUSE_CLIENT_SECRET = 'sec-123';
    process.env.CLEARINGHOUSE_MTLS_CERT_FILE =
      '/run/saraya-partner-tls/missing-client.pem';
    process.env.CLEARINGHOUSE_MTLS_KEY_FILE =
      '/run/saraya-partner-tls/missing-client.key';

    const service = new NationalClearinghouseConnectorService(
      {} as PrismaService,
      {} as BatchSubmissionService,
    );

    expect(service.getConnectorStatus()).toMatchObject({
      configured: true,
      mtlsConfigured: true,
      mtlsFilesPresent: false,
    });

    await expect(
      service.checkNationalEligibility(1, 5, {
        payerCode: 'LY-PHIF',
        policyNumber: 'POL-1',
        memberNumber: 'MEM-1',
      }),
    ).rejects.toThrow(BadRequestException);

    await expect(
      service.checkNationalEligibility(1, 5, {
        payerCode: 'LY-PHIF',
        policyNumber: 'POL-1',
        memberNumber: 'MEM-1',
      }),
    ).rejects.toThrow(/missing-client\.pem/);
  });

  it('transitions OPEN ClaimBatch, claims, and invoices to SUBMITTED when dispatching to NCHIC', async () => {
    process.env.CLEARINGHOUSE_BASE_URL = 'https://clh.example.ly/api/v1';
    process.env.CLEARINGHOUSE_CLIENT_ID = 'saraya-hosp-01-client';
    process.env.CLEARINGHOUSE_CLIENT_SECRET = 'sec-123';
    process.env.CLEARINGHOUSE_HMAC_SECRET = 'hmac-123';
    delete process.env.CLEARINGHOUSE_MTLS_CERT_FILE;
    delete process.env.CLEARINGHOUSE_MTLS_KEY_FILE;
    delete process.env.CLEARINGHOUSE_MTLS_CA_FILE;
    delete process.env.CLEARINGHOUSE_MTLS_SUBJECT_DN;

    const txMock = {
      claimBatch: { update: jest.fn().mockResolvedValue({ id: 10 }) },
      claim: { updateMany: jest.fn().mockResolvedValue({ count: 1 }) },
      invoice: { updateMany: jest.fn().mockResolvedValue({ count: 1 }) },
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
          batchNumber: 'BATCH-1-2-100',
          status: 'OPEN',
          hospital: { id: 1, name: 'Al-Saraya', code: 'HOSP-SARAYA-01' },
          provider: { id: 2, name: 'Libya Ins', code: 'LY-LIBYA-INS' },
          claims: [
            {
              id: 55,
              claimNumber: 'CLM-202612-00001',
              claimedAmount: '324.000',
              createdAt: new Date('2026-12-11T08:00:00Z'),
              invoice: {
                id: 7,
                currency: 'LYD',
                patient: {
                  id: 14,
                  mrn: 'MRN-7',
                  fullName: 'Khaled',
                  globalPatientId: 'GPI-7',
                  insuranceMemberId: 'LIC-774501',
                  insurancePolicy: {
                    id: 3,
                    policyNumber: 'POL-GOLD',
                    name: 'Gold',
                  },
                },
                coveragePolicy: null,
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

    jest
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: () => Promise.resolve({ access_token: 'tok-open' }),
      } as Response)
      .mockResolvedValueOnce({
        ok: true,
        status: 201,
        json: () => Promise.resolve({ batchNumber: 'CLH-2026-10' }),
      } as Response);

    const service = new NationalClearinghouseConnectorService(
      prismaMock,
      {} as BatchSubmissionService,
    );

    const res = await service.submitBatchToClearinghouse(1, 5, 10, {
      payerCode: 'LY-LIBYA-INS',
      requestId: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
    });

    expect(res.success).toBe(true);
    expect(txMock.claimBatch.update).toHaveBeenCalledWith({
      where: { id: 10 },
      data: expect.objectContaining({
        status: 'SUBMITTED',
        clearingChannel: 'LOCAL_CLEARINGHOUSE',
      }) as unknown,
    });
    expect(txMock.claim.updateMany).toHaveBeenCalledTimes(1);
    expect(txMock.invoice.updateMany).toHaveBeenCalledWith({
      where: {
        hospitalId: 1,
        id: { in: [7] },
        OR: [
          { claimStatus: null },
          { claimStatus: { notIn: ['PAID', 'PARTIALLY_PAID', 'WITHDRAWN'] } },
        ],
      },
      data: { claimStatus: 'SUBMITTED' },
    });
  });

  it('auto-promotes a stale OPEN batch to SUBMITTED before adjudicating inbound CLAIM_BATCH_ADJUDICATED webhook', async () => {
    process.env.CLEARINGHOUSE_HMAC_SECRET = 'shared-hmac-secret';
    const adjudicateMock = jest
      .fn()
      .mockResolvedValue({ success: true, batchId: 10 });

    const txMock = {
      claimBatch: { update: jest.fn().mockResolvedValue({ id: 10 }) },
      claim: { updateMany: jest.fn().mockResolvedValue({ count: 1 }) },
      $executeRaw: jest.fn(),
      auditLog: {
        findFirst: jest.fn().mockResolvedValue(null),
        create: jest.fn().mockResolvedValue({ id: 2 }),
      },
    };

    const userFindFirst = jest
      .fn()
      .mockRejectedValue(
        new Error('Automated webhooks must not pick an arbitrary user'),
      );
    const prismaMock = {
      claimBatch: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: 10,
            hospitalId: 1,
            batchNumber: 'BATCH-OPEN-10',
            status: 'OPEN',
            claims: [
              {
                id: 55,
                claimNumber: 'CLM-202612-00001',
                claimedAmount: '324.000',
              },
            ],
          },
        ]),
      },
      user: {
        findFirst: userFindFirst,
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

    const deliveryId = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
    const timestamp = new Date().toISOString();
    const res = await service.ingestMachineWebhookEvent(
      'CLAIM_BATCH_ADJUDICATED',
      {
        deliveryId,
        timestamp,
        signature: `sha256=${'a'.repeat(64)}`,
      },
      {
        externalBatchId: 'BATCH-OPEN-10',
        decisions: [
          {
            externalClaimId: 'CLM-202612-00001',
            status: 'APPROVED',
            approvedAmount: '324.000',
          },
        ],
      },
    );

    expect(res).toMatchObject({ ok: true, verified: true });
    expect(txMock.claimBatch.update).toHaveBeenCalledWith({
      where: { id: 10 },
      data: expect.objectContaining({ status: 'SUBMITTED' }) as unknown,
    });
    expect(adjudicateMock).toHaveBeenCalledTimes(1);
    expect(adjudicateMock).toHaveBeenCalledWith(
      1,
      null,
      10,
      expect.objectContaining({
        requestId: deliveryId,
      }),
    );
    expect(txMock.auditLog.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          action: 'INGEST_CLEARINGHOUSE_ADJUDICATION_WEBHOOK',
          userId: null,
          clientName: 'NCHIC',
        }) as unknown,
      }),
    );
    expect(userFindFirst).not.toHaveBeenCalled();
  });

  it('forwards active PreAuth attachment references and SHA-256 digests in dispatch payload and FHIR supportingInfo, rejecting foreign IDs', async () => {
    process.env.CLEARINGHOUSE_BASE_URL = 'https://clh.example.ly/api/v1';
    process.env.CLEARINGHOUSE_CLIENT_ID = 'client-1';
    process.env.CLEARINGHOUSE_CLIENT_SECRET = 'secret-1';
    process.env.CLEARINGHOUSE_HMAC_SECRET = 'hmac-secret-1';

    const sampleSha = 'a'.repeat(64);
    const attFindMany = jest.fn().mockResolvedValue([
      {
        id: 71,
        category: 'MEDICAL_REPORT',
        originalFileName: 'mri-report.pdf',
        contentType: 'application/pdf',
        sizeBytes: 24576,
        sha256: sampleSha,
      },
    ]);

    const txMock = {
      preAuthorization: {
        update: jest.fn().mockResolvedValue({
          id: 50,
          status: 'PENDING',
          authCode: 'PA-2026-0050',
        }),
      },
      auditLog: {
        findFirst: jest.fn().mockResolvedValue(null),
        create: jest.fn().mockResolvedValue({ id: 1 }),
      },
      $executeRaw: jest.fn().mockResolvedValue(1),
    };

    const prismaMock = {
      preAuthorization: {
        findFirst: jest.fn().mockResolvedValue({
          id: 50,
          hospitalId: 1,
          status: 'PENDING',
          requestedAmount: '250.000',
          notes: 'MRI justification',
          hospital: { id: 1, code: 'HOSP-01', name: 'Saraya Hospital' },
          patient: {
            id: 9,
            mrn: 'MRN-9',
            fullName: 'Omar Patient',
            globalPatientId: 'GPI-9',
            insuranceMemberId: 'MEM-9',
          },
          policy: {
            id: 3,
            policyNumber: 'POL-3',
            insuranceProviderId: 2,
            provider: { id: 2, code: 'LY-PHIF', name: 'PHIF' },
          },
          serviceItem: {
            id: 12,
            code: 'RAD-MRI',
            cptCode: '70551',
            name: 'Brain MRI',
          },
        }),
      },
      preAuthorizationAttachment: {
        findMany: attFindMany,
      },
      $transaction: jest.fn((fn: (tx: typeof txMock) => Promise<unknown>) =>
        fn(txMock),
      ),
    } as unknown as PrismaService;

    let capturedPreAuthBody: Record<string, unknown> | null = null;
    jest.spyOn(global, 'fetch').mockImplementation((input, init) => {
      const url =
        typeof input === 'string'
          ? input
          : input instanceof URL
            ? input.toString()
            : input.url;
      if (url.endsWith('/oauth/token')) {
        return Promise.resolve({
          ok: true,
          status: 200,
          json: () => Promise.resolve({ access_token: 'tok-123' }),
          text: () => Promise.resolve(''),
        } as Response);
      }
      if (url.endsWith('/provider/pre-auths')) {
        const rawBody = typeof init?.body === 'string' ? init.body : '{}';
        capturedPreAuthBody = JSON.parse(rawBody) as Record<string, unknown>;
        return Promise.resolve({
          ok: true,
          status: 201,
          json: () =>
            Promise.resolve({
              id: 800,
              caseNumber: 'PA-2026-0050',
              status: 'PENDING',
            }),
          text: () => Promise.resolve(''),
        } as Response);
      }
      return Promise.reject(new Error(`Unexpected fetch URL: ${url}`));
    });

    const service = new NationalClearinghouseConnectorService(
      prismaMock,
      {} as BatchSubmissionService,
    );

    await service.dispatchPreAuthToClearinghouse(1, 5, 50, {
      payerCode: 'LY-PHIF',
      requestId: '11111111-1111-4111-8111-111111111111',
      icd10Code: 'R51',
      attachmentIds: [71],
    });

    expect(attFindMany).toHaveBeenCalledTimes(1);
    const body = capturedPreAuthBody as unknown as {
      attachments?: Array<{ attachmentId: number; sha256: string }>;
      fhirClaim?: {
        supportingInfo?: Array<{
          valueAttachment?: { hash?: string; title?: string };
          extension?: Array<{ valueString?: string }>;
        }>;
      };
    };
    expect(body.attachments).toEqual([
      {
        attachmentId: 71,
        category: 'MEDICAL_REPORT',
        filename: 'mri-report.pdf',
        contentType: 'application/pdf',
        sizeBytes: 24576,
        sha256: sampleSha,
      },
    ]);
    expect(body.fhirClaim?.supportingInfo?.[0]?.valueAttachment?.title).toBe(
      'mri-report.pdf',
    );
    expect(body.fhirClaim?.supportingInfo?.[0]?.valueAttachment?.hash).toBe(
      Buffer.from(sampleSha, 'hex').toString('base64'),
    );
    expect(
      body.fhirClaim?.supportingInfo?.[0]?.extension?.[0]?.valueString,
    ).toBe(sampleSha);

    // Reject foreign / retired attachmentIds (DB returns empty array)
    attFindMany.mockResolvedValueOnce([]);
    await expect(
      service.dispatchPreAuthToClearinghouse(1, 5, 50, {
        payerCode: 'LY-PHIF',
        requestId: '22222222-2222-4222-8222-222222222222',
        icd10Code: 'R51',
        attachmentIds: [999],
      }),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('handles COMMUNICATION_REQUESTED webhook with system audit when matched and acknowledges cleanly when unmatched', async () => {
    const auditCreate = jest.fn().mockResolvedValue({ id: 77 });
    const txMock = {
      auditLog: {
        findFirst: jest.fn().mockResolvedValue(null),
        create: auditCreate,
      },
      $executeRaw: jest.fn().mockResolvedValue(1),
    };
    const preAuthFindFirst = jest
      .fn()
      .mockResolvedValueOnce({ id: 50, hospitalId: 1 })
      .mockResolvedValueOnce(null);

    const prismaMock = {
      preAuthorization: { findFirst: preAuthFindFirst },
      claim: { findFirst: jest.fn().mockResolvedValue(null) },
      $transaction: jest.fn((fn: (tx: typeof txMock) => Promise<unknown>) =>
        fn(txMock),
      ),
    } as unknown as PrismaService;

    const service = new NationalClearinghouseConnectorService(
      prismaMock,
      {} as BatchSubmissionService,
    );
    const deliveryId = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
    const headers = {
      deliveryId,
      timestamp: new Date().toISOString(),
      signature: `sha256=${'b'.repeat(64)}`,
    };

    const matched = await service.ingestMachineWebhookEvent(
      'COMMUNICATION_REQUESTED',
      headers,
      {
        communicationId: 12,
        communicationNumber: 'COM-2026-0012',
        caseNumber: 'PA-2026-0050',
        payerCode: 'LY-PHIF',
        category: 'CLINICAL_CLARIFICATION',
        questionText: 'Please attach signed radiology impression.',
      },
    );

    expect(matched).toMatchObject({
      ok: true,
      acknowledged: true,
      matched: true,
      eventType: 'COMMUNICATION_REQUESTED',
      communicationNumber: 'COM-2026-0012',
      entity: 'PreAuthorization',
      entityId: 50,
    });
    const auditArg = auditCreate.mock.calls[0] as [
      {
        data: {
          hospitalId: number;
          userId: null;
          clientName: string;
          action: string;
        };
      },
    ];
    expect(auditArg[0].data.hospitalId).toBe(1);
    expect(auditArg[0].data.userId).toBeNull();
    expect(auditArg[0].data.clientName).toBe('NCHIC');
    expect(auditArg[0].data.action).toBe(
      'INGEST_CLEARINGHOUSE_COMMUNICATION_REQUESTED',
    );

    // Unmatched request must return 200-equivalent ack (never 400 -> DEAD_LETTER)
    const unmatched = await service.ingestMachineWebhookEvent(
      'COMMUNICATION_REQUESTED',
      headers,
      {
        communicationNumber: 'COM-2026-9999',
        caseNumber: 'PA-UNKNOWN',
        questionText: 'Follow-up inquiry.',
      },
    );
    expect(unmatched).toMatchObject({
      ok: true,
      acknowledged: true,
      matched: false,
      eventType: 'COMMUNICATION_REQUESTED',
      communicationNumber: 'COM-2026-9999',
    });
  });

  it('lists NCHIC communications with tenant-scoped localMatch and falls back cleanly when unconfigured', async () => {
    delete process.env.CLEARINGHOUSE_BASE_URL;
    delete process.env.CLEARINGHOUSE_CLIENT_ID;
    delete process.env.CLEARINGHOUSE_CLIENT_SECRET;

    const unconfiguredSvc = new NationalClearinghouseConnectorService(
      {} as PrismaService,
      {} as BatchSubmissionService,
    );
    await expect(
      unconfiguredSvc.listClearinghouseCommunications(1, 'OPEN'),
    ).resolves.toEqual({ configured: false, items: [] });

    process.env.CLEARINGHOUSE_BASE_URL = 'https://clh.example.ly/api/v1';
    process.env.CLEARINGHOUSE_CLIENT_ID = 'saraya-hosp-01-client';
    process.env.CLEARINGHOUSE_CLIENT_SECRET = 'sec-123';

    const paFindMany = jest
      .fn()
      .mockResolvedValue([{ id: 50, authCode: 'PA-2026-0050' }]);
    const claimFindMany = jest
      .fn()
      .mockResolvedValue([{ id: 77, claimNumber: 'CLM-2026-0077' }]);

    const fetchSpy = jest
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: () => Promise.resolve({ access_token: 'tok-comm' }),
      } as Response)
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: () =>
          Promise.resolve([
            {
              id: 12,
              communicationNumber: 'COM-2026-0012',
              status: 'OPEN',
              targetType: 'PRE_AUTH',
              category: 'CLINICAL_CLARIFICATION',
              questionText: 'Attach lab sheet',
              createdAt: '2026-12-30T10:00:00.000Z',
              preAuthCase: { id: 5, caseNumber: 'PA-2026-0050' },
            },
            {
              id: 13,
              communicationNumber: 'COM-2026-0013',
              status: 'OPEN',
              targetType: 'CLAIM',
              category: 'BILLING_CLARIFICATION',
              questionText: 'Clarify item qty',
              createdAt: '2026-12-30T11:00:00.000Z',
              claimEnvelope: { id: 8, claimNumber: 'CLM-2026-0077' },
            },
          ]),
      } as Response);

    const prismaMock = {
      preAuthorization: { findMany: paFindMany },
      claim: { findMany: claimFindMany },
    } as unknown as PrismaService;

    const svc = new NationalClearinghouseConnectorService(
      prismaMock,
      {} as BatchSubmissionService,
    );

    const res = await svc.listClearinghouseCommunications(1, 'OPEN');
    expect(res.configured).toBe(true);
    expect(res.items[0].localMatch).toEqual({
      entity: 'PreAuthorization',
      entityId: 50,
      reference: 'PA-2026-0050',
    });
    expect(res.items[1].localMatch).toEqual({
      entity: 'Claim',
      entityId: 77,
      reference: 'CLM-2026-0077',
    });
    expect(paFindMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { hospitalId: 1, authCode: { in: ['PA-2026-0050'] } },
      }),
    );
    expect(claimFindMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { hospitalId: 1, claimNumber: { in: ['CLM-2026-0077'] } },
      }),
    );
    expect(fetchSpy.mock.calls[1][0] as string).toContain(
      '/provider/communications?status=OPEN',
    );
  });

  it('responds to NCHIC communication with server-computed SHA-256 attachment & chained AuditLog, rejecting oversized or invalid MIME files', async () => {
    process.env.CLEARINGHOUSE_BASE_URL = 'https://clh.example.ly/api/v1';
    process.env.CLEARINGHOUSE_CLIENT_ID = 'saraya-hosp-01-client';
    process.env.CLEARINGHOUSE_CLIENT_SECRET = 'sec-123';
    process.env.CLEARINGHOUSE_HMAC_SECRET = 'hmac-123';

    const auditCreate = jest.fn().mockResolvedValue({ id: 1 });
    const txMock = {
      $executeRaw: jest.fn(),
      auditLog: {
        findFirst: jest.fn().mockResolvedValue(null),
        create: auditCreate,
      },
    };
    const prismaMock = {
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
        json: () => Promise.resolve({ access_token: 'tok-resp' }),
      } as Response)
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: () =>
          Promise.resolve({
            id: 12,
            communicationNumber: 'COM-2026-0012',
            status: 'RESPONDED',
          }),
      } as Response);

    const svc = new NationalClearinghouseConnectorService(
      prismaMock,
      {} as BatchSubmissionService,
    );

    const pdfBytes = Buffer.from('%PDF-1.4 synthetic lab report');
    const res = await svc.respondToClearinghouseCommunication(1, 9, 12, {
      responseText: 'Attached signed lab report for review.',
      attachments: [
        {
          filename: 'lab-report.pdf',
          contentType: 'application/pdf',
          contentBase64: pdfBytes.toString('base64'),
        },
      ],
    });

    expect(res.ok).toBe(true);
    expect(res.communication.status).toBe('RESPONDED');

    const sentRaw = (fetchSpy.mock.calls[1][1] as { body: string }).body;
    const sent = JSON.parse(sentRaw) as {
      responseText: string;
      attachments: Array<{
        filename: string;
        contentType: string;
        sizeBytes: number;
        sha256: string;
      }>;
    };
    expect(sent.attachments[0].sizeBytes).toBe(pdfBytes.length);
    expect(sent.attachments[0].sha256).toMatch(/^[0-9a-f]{64}$/);
    const auditArg = auditCreate.mock.calls[0] as [
      {
        data: {
          hospitalId: number;
          userId: number;
          action: string;
        };
      },
    ];
    expect(auditArg[0].data.hospitalId).toBe(1);
    expect(auditArg[0].data.userId).toBe(9);
    expect(auditArg[0].data.action).toBe('RESPOND_CLEARINGHOUSE_COMMUNICATION');

    // Invalid MIME & >2MB rejected fail-closed before any fetch call
    const callsBefore = fetchSpy.mock.calls.length;
    await expect(
      svc.respondToClearinghouseCommunication(1, 9, 12, {
        responseText: 'Invalid attachment test',
        attachments: [
          {
            filename: 'script.exe',
            contentType: 'application/x-msdownload' as 'application/pdf',
            contentBase64: Buffer.from('MZ').toString('base64'),
          },
        ],
      }),
    ).rejects.toThrow(BadRequestException);

    const oversized = Buffer.alloc(2_097_153, 0x41).toString('base64');
    await expect(
      svc.respondToClearinghouseCommunication(1, 9, 12, {
        responseText: 'Oversized attachment test',
        attachments: [
          {
            filename: 'huge.pdf',
            contentType: 'application/pdf',
            contentBase64: oversized,
          },
        ],
      }),
    ).rejects.toThrow(BadRequestException);
    expect(fetchSpy.mock.calls.length).toBe(callsBefore);
  });
});
