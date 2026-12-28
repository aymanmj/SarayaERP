import { configureCommunicationBody } from '../src/common/communication-body';
import { INestApplication, ValidationPipe } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import {
  ActorType,
  ContractStatus,
  HisVendor,
  OutboxStatus,
  PayerType,
  PolicyStatus,
  UserRole,
} from '@prisma/client';
import * as bcrypt from 'bcrypt';
import * as http from 'node:http';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { sha256Hex, verifyHmacSignature, computeHmacSignature } from '../src/common/utils/crypto.util';
import { ClearinghouseRateLimits } from '../src/common/rate-limit';
import { createHash, randomInt, randomUUID } from 'node:crypto';
import { Money } from '../src/common/utils/money.util';
import { OutboxService } from '../src/outbox/outbox.service';
import { PrismaService } from '../src/prisma/prisma.service';

describe('National Health Insurance Clearinghouse (E2E Acceptance)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let outboxService: OutboxService;

  let webhookServer: http.Server;
  let webhookBaseUrl: string;
  let webhookMode: 'OK' | 'FAIL' = 'OK';
  const capturedWebhooks: Array<{
    path: string;
    headers: http.IncomingHttpHeaders;
    rawBody: string;
    parsed: any;
  }> = [];

  let sarayaProvToken: string;
  let extProvToken: string;
  let phifToken: string;
  let libyaToken: string;
  let operatorToken: string;
  let regulatorToken: string;

  let sarayaOrgId: number;
  let extOrgId: number;
  let phifOrgId: number;
  let libyaOrgId: number;
  let phifPolicyId: number;

  const phifHmacSecret = 'phif_webhook_hmac_secret_2026_only';
  const sarayaHmacSecret = 'saraya_provider_hmac_secret_2026_only';
  const sarayaMtlsDn = 'CN=saraya-hosp-01.alsarayatech.ly,O=SarayaHealth';
  const sarayaClientSecret = 'saraya_client_secret_e2e_2026';

  beforeAll(async () => {
    webhookServer = http.createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on('data', (chunk) => chunks.push(chunk as Buffer));
      req.on('end', () => {
        const rawBody = Buffer.concat(chunks).toString('utf8');
        if (webhookMode === 'FAIL') {
          res.statusCode = 503;
          res.end('Upstream Unavailable');
          return;
        }
        capturedWebhooks.push({
          path: req.url || '/',
          headers: req.headers,
          rawBody,
          parsed: JSON.parse(rawBody),
        });
        res.statusCode = 200;
        res.setHeader('Content-Type', 'application/json');
        res.end(JSON.stringify({ received: true }));
      });
    });

    await new Promise<void>((resolve) => {
      webhookServer.listen(0, '127.0.0.1', () => {
        const addr = webhookServer.address();
        if (addr && typeof addr === 'object') {
          webhookBaseUrl = `http://127.0.0.1:${addr.port}`;
        }
        resolve();
      });
    });

    const moduleRef = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();

    process.env.CLEARINGHOUSE_ATTACHMENT_KEY = '12'.repeat(32);
    app = moduleRef.createNestApplication();
    configureCommunicationBody(app);
    app.setGlobalPrefix('api/v1');
    app.useGlobalPipes(
      new ValidationPipe({
        whitelist: true,
        transform: true,
        forbidNonWhitelisted: true,
      }),
    );
    await app.init();

    prisma = app.get(PrismaService);
    outboxService = app.get(OutboxService);

    const passwordHash = await bcrypt.hash('ClhTest@2026!', 10);

    const sarayaOrg = await prisma.providerOrganization.create({
      data: {
        code: 'HOSP-SARAYA-01',
        nameAr: 'مستشفى السرايا',
        nameEn: 'Al-Saraya Hospital',
        hisVendor: HisVendor.SARAYA_ERP,
        licenseNumber: 'MOH-001',
        webhookUrl: `${webhookBaseUrl}/provider/saraya`,
      },
    });
    sarayaOrgId = sarayaOrg.id;

    const extOrg = await prisma.providerOrganization.create({
      data: {
        code: 'HOSP-EXT-02',
        nameAr: 'مستشفى طرابلس الخارجي',
        nameEn: 'External HIS Hospital',
        hisVendor: HisVendor.EXTERNAL_HIS,
        licenseNumber: 'MOH-002',
        webhookUrl: `${webhookBaseUrl}/provider/external`,
      },
    });
    extOrgId = extOrg.id;

    const phifOrg = await prisma.payerOrganization.create({
      data: {
        code: 'LY-PHIF',
        nameAr: 'صندوق التأمين الصحي العام',
        nameEn: 'PHIF',
        payerType: PayerType.PUBLIC_FUND,
        licenseNumber: 'LISA-PUB-001',
        webhookUrl: `${webhookBaseUrl}/payer/phif`,
      },
    });
    phifOrgId = phifOrg.id;

    const libyaOrg = await prisma.payerOrganization.create({
      data: {
        code: 'LY-LIBYA-INS',
        nameAr: 'شركة ليبيا للتأمين',
        nameEn: 'Libya Insurance Co.',
        payerType: PayerType.PRIVATE_INSURER,
        licenseNumber: 'LISA-PRV-014',
        webhookUrl: `${webhookBaseUrl}/payer/libya`,
      },
    });
    libyaOrgId = libyaOrg.id;

    const start = new Date('2026-01-01T00:00:00.000Z');
    const end = new Date('2027-12-31T23:59:59.000Z');

    for (const [provId, payId, code] of [
      [sarayaOrgId, phifOrgId, 'CTR-SAR-PHIF'],
      [sarayaOrgId, libyaOrgId, 'CTR-SAR-LIB'],
      [extOrgId, phifOrgId, 'CTR-EXT-PHIF'],
      [extOrgId, libyaOrgId, 'CTR-EXT-LIB'],
    ] as const) {
      await prisma.networkContract.create({
        data: {
          providerOrgId: provId,
          payerOrgId: payId,
          contractCode: code,
          effectiveFrom: start,
          effectiveTo: end,
          clearingFeeRate: Money.toRateDbString('0.015000'),
          defaultCopayRate: Money.toRateDbString('10.000000'),
          status: ContractStatus.ACTIVE,
        },
      });
    }

    const phifPol = await prisma.nationalBeneficiaryPolicy.create({
      data: {
        payerOrgId: phifOrgId,
        nationalId: '119900112233',
        globalPatientId: 'GPI-NAT-01',
        memberNumber: 'MEM-PHIF-01',
        policyNumber: 'POL-PHIF-01',
        planCode: 'NAT-GOLD',
        beneficiaryName: 'عمر الفيتوري',
        annualLimit: Money.toDbString('100.000'),
        copayPercent: Money.toRateDbString('10.000000'),
        effectiveFrom: start,
        effectiveTo: end,
        status: PolicyStatus.ACTIVE,
        ledger: { create: {} },
      },
    });
    phifPolicyId = phifPol.id;

    await prisma.nationalBeneficiaryPolicy.create({
      data: {
        payerOrgId: libyaOrgId,
        nationalId: '119900445566',
        globalPatientId: 'GPI-LIB-02',
        memberNumber: 'MEM-LIB-02',
        policyNumber: 'POL-LIB-02',
        planCode: 'PRV-SILVER',
        beneficiaryName: 'سالم الصادق',
        annualLimit: Money.toDbString('500.000'),
        copayPercent: Money.toRateDbString('20.000000'),
        effectiveFrom: start,
        effectiveTo: end,
        status: PolicyStatus.ACTIVE,
        ledger: { create: {} },
      },
    });

    await prisma.integrationClient.create({
      data: {
        clientId: 'saraya-hosp-01-client',
        actorType: ActorType.PROVIDER,
        providerOrgId: sarayaOrgId,
        clientSecretHash: sha256Hex(sarayaClientSecret),
        hmacSigningSecret: sarayaHmacSecret,
        mtlsSubjectDn: sarayaMtlsDn,
        allowedScopes: 'Eligibility.read PreAuth.write ClaimBatch.write',
        isActive: true,
      },
    });

    await prisma.integrationClient.create({
      data: {
        clientId: 'phif-payer-client',
        actorType: ActorType.PAYER,
        payerOrgId: phifOrgId,
        clientSecretHash: sha256Hex('phif_secret'),
        hmacSigningSecret: phifHmacSecret,
        allowedScopes: 'PreAuth.decide ClaimBatch.adjudicate',
        isActive: true,
      },
    });

    await prisma.clearinghouseUser.createMany({
      data: [
        {
          username: 'saraya_biller',
          email: 'saraya@test.ly',
          passwordHash,
          fullName: 'Saraya Biller',
          actorType: ActorType.PROVIDER,
          role: UserRole.PROVIDER_ADMIN,
          providerOrgId: sarayaOrgId,
        },
        {
          username: 'ext_biller',
          email: 'ext@test.ly',
          passwordHash,
          fullName: 'External HIS Biller',
          actorType: ActorType.PROVIDER,
          role: UserRole.PROVIDER_ADMIN,
          providerOrgId: extOrgId,
        },
        {
          username: 'phif_rev',
          email: 'phif@test.ly',
          passwordHash,
          fullName: 'PHIF Reviewer',
          actorType: ActorType.PAYER,
          role: UserRole.PAYER_REVIEWER,
          payerOrgId: phifOrgId,
        },
        {
          username: 'libya_rev',
          email: 'libya@test.ly',
          passwordHash,
          fullName: 'Libya Ins Reviewer',
          actorType: ActorType.PAYER,
          role: UserRole.PAYER_REVIEWER,
          payerOrgId: libyaOrgId,
        },
        {
          username: 'op_admin',
          email: 'op@test.ly',
          passwordHash,
          fullName: 'Operator Admin',
          actorType: ActorType.CLEARINGHOUSE_OPERATOR,
          role: UserRole.OPERATOR_ADMIN,
        },
        {
          username: 'lisa_auditor',
          email: 'lisa@test.ly',
          passwordHash,
          fullName: 'LISA Auditor',
          actorType: ActorType.REGULATOR,
          role: UserRole.REGULATOR_AUDITOR,
        },
      ],
    });

    const login = async (username: string) => {
      const res = await request(app.getHttpServer())
        .post('/api/v1/auth/login')
        .send({ username, password: 'ClhTest@2026!' })
        .expect(201);
      return res.body.accessToken as string;
    };

    sarayaProvToken = await login('saraya_biller');
    extProvToken = await login('ext_biller');
    phifToken = await login('phif_rev');
    libyaToken = await login('libya_rev');
    operatorToken = await login('op_admin');
    regulatorToken = await login('lisa_auditor');
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => webhookServer.close(() => resolve()));
    await app.close();
  });

  it('1) enforces OAuth2 client_credentials + edge mTLS subject DN verification', async () => {
    await request(app.getHttpServer())
      .post('/api/v1/oauth/token')
      .send({
        client_id: 'saraya-hosp-01-client',
        client_secret: sarayaClientSecret,
      })
      .expect(403);

    const tokenRes = await request(app.getHttpServer())
      .post('/api/v1/oauth/token')
      .set('x-ssl-client-verify', 'SUCCESS')
      .set('x-ssl-client-s-dn', sarayaMtlsDn)
      .send({
        client_id: 'saraya-hosp-01-client',
        client_secret: sarayaClientSecret,
      })
      .expect(201);

    expect(tokenRes.body.access_token).toBeTruthy();
    expect(tokenRes.body.actorType).toBe('PROVIDER');
    expect(tokenRes.body.providerOrgId).toBe(sarayaOrgId);
  });

  it('2) isolates payers (PHIF vs Libya Ins) across 2 heterogeneous hospitals and enforces concurrent 80/80 LYD national ceiling lock against 100 LYD cap', async () => {
    // Reject invalid FHIR R4 PreAuth Claim with 422 OperationOutcome
    const badFhirRes = await request(app.getHttpServer())
      .post('/api/v1/provider/pre-auths')
      .set('Authorization', `Bearer ${sarayaProvToken}`)
      .send({
        externalRequestId: 'REQ-BAD-FHIR-1',
        payerCode: 'LY-PHIF',
        policyNumber: 'POL-PHIF-01',
        memberNumber: 'MEM-PHIF-01',
        serviceCode: 'MRI-01',
        serviceDescription: 'Brain MRI',
        icd10Code: 'G43.9',
        clinicalJustification: 'Severe chronic migraine evaluation',
        requestedAmount: '80.000',
        fhirClaim: { resourceType: 'Claim', status: 'active' },
      })
      .expect(422);

    expect(badFhirRes.body.resourceType).toBe('OperationOutcome');

    // Submit 2 concurrent-competing PreAuths (80 LYD each) from Saraya ERP and External HIS to PHIF
    const paSaraya = await request(app.getHttpServer())
      .post('/api/v1/provider/pre-auths')
      .set('Authorization', `Bearer ${sarayaProvToken}`)
      .send({
        externalRequestId: 'REQ-SARAYA-PHIF-80',
        payerCode: 'LY-PHIF',
        policyNumber: 'POL-PHIF-01',
        memberNumber: 'MEM-PHIF-01',
        serviceCode: 'MRI-BRAIN',
        serviceDescription: 'Brain MRI',
        icd10Code: 'G43.9',
        clinicalJustification: 'Persistent migraine rule-out',
        requestedAmount: '80.000',
      })
      .expect(201);

    const paExt = await request(app.getHttpServer())
      .post('/api/v1/provider/pre-auths')
      .set('Authorization', `Bearer ${extProvToken}`)
      .send({
        externalRequestId: 'REQ-EXT-PHIF-80',
        payerCode: 'LY-PHIF',
        policyNumber: 'POL-PHIF-01',
        memberNumber: 'MEM-PHIF-01',
        serviceCode: 'CT-CHEST',
        serviceDescription: 'Chest CT',
        icd10Code: 'J18.9',
        clinicalJustification: 'Suspected complicated pneumonia',
        requestedAmount: '80.000',
      })
      .expect(201);

    // Submit 1 PreAuth from Saraya ERP to Libya Insurance (Private Insurer)
    const paLibya = await request(app.getHttpServer())
      .post('/api/v1/provider/pre-auths')
      .set('Authorization', `Bearer ${sarayaProvToken}`)
      .send({
        externalRequestId: 'REQ-SARAYA-LIBYA-150',
        payerCode: 'LY-LIBYA-INS',
        policyNumber: 'POL-LIB-02',
        memberNumber: 'MEM-LIB-02',
        serviceCode: 'LAB-PANEL',
        serviceDescription: 'Comprehensive metabolic panel',
        icd10Code: 'E11.9',
        clinicalJustification: 'Diabetes mellitus follow-up',
        requestedAmount: '150.000',
      })
      .expect(201);

    // Zero-Trust Cross-Payer Isolation: PHIF sees BOTH Saraya + Ext PHIF requests, ZERO Libya Ins requests
    const phifInbox = await request(app.getHttpServer())
      .get('/api/v1/payer/pre-auths')
      .set('Authorization', `Bearer ${phifToken}`)
      .expect(200);

    const phifIds = (phifInbox.body as Array<{ id: number }>).map((x) => x.id);
    expect(phifIds).toContain(paSaraya.body.id);
    expect(phifIds).toContain(paExt.body.id);
    expect(phifIds).not.toContain(paLibya.body.id);

    // Direct ID access by PHIF to Libya Ins PreAuth MUST fail with 403 Forbidden
    await request(app.getHttpServer())
      .get(`/api/v1/payer/pre-auths/${paLibya.body.id}`)
      .set('Authorization', `Bearer ${phifToken}`)
      .expect(403);

    // Libya Ins reviewer sees only Libya Ins PreAuth and gets 403 on PHIF PreAuth
    const libyaInbox = await request(app.getHttpServer())
      .get('/api/v1/payer/pre-auths')
      .set('Authorization', `Bearer ${libyaToken}`)
      .expect(200);
    expect(libyaInbox.body.map((x: { id: number }) => x.id)).toEqual([
      paLibya.body.id,
    ]);
    await request(app.getHttpServer())
      .post(`/api/v1/payer/pre-auths/${paSaraya.body.id}/decision`)
      .set('Authorization', `Bearer ${libyaToken}`)
      .send({
        decision: 'APPROVED',
        approvedAmount: '80.000',
        decisionReason: 'Unauthorized cross-payer attempt',
      })
      .expect(403);

    // Concurrent PHIF decision race on both 80.000 LYD PreAuths sharing 100.000 LYD national cap
    const [decA, decB] = await Promise.all([
      request(app.getHttpServer())
        .post(`/api/v1/payer/pre-auths/${paSaraya.body.id}/decision`)
        .set('Authorization', `Bearer ${phifToken}`)
        .send({
          decision: 'APPROVED',
          approvedAmount: '80.000',
          decisionReason: 'Medically indicated imaging covered under PHIF cap',
        }),
      request(app.getHttpServer())
        .post(`/api/v1/payer/pre-auths/${paExt.body.id}/decision`)
        .set('Authorization', `Bearer ${phifToken}`)
        .send({
          decision: 'APPROVED',
          approvedAmount: '80.000',
          decisionReason: 'Medically indicated imaging covered under PHIF cap',
        }),
    ]);

    const sortedStatuses = [decA.status, decB.status].sort((x, y) => x - y);
    expect(sortedStatuses).toEqual([201, 400]);

    const ledgerAfterRace = await prisma.nationalCoverageLedger.findUniqueOrThrow({
      where: { policyId: phifPolicyId },
    });
    expect(Money.toDbString(ledgerAfterRace.reservedAmount)).toBe('80.000');
    expect(Money.toDbString(ledgerAfterRace.usedAmount)).toBe('0.000');
  });

  it('3) handles full Claim Batch submission, HL7 FHIR R4 adjudication, reservation consumption, Outbox retry/DLQ/replay, and LISA read-only audit governance', async () => {
    // Identify the approved PreAuth & owning provider token
    const approvedPreAuth = await prisma.preAuthCase.findFirstOrThrow({
      where: { payerOrgId: phifOrgId, status: 'APPROVED' },
    });
    const winningProviderToken =
      approvedPreAuth.providerOrgId === sarayaOrgId
        ? sarayaProvToken
        : extProvToken;

    // Submit claim batch consuming the approved PreAuth
    const submitBatch = (batch = 'BTH-NAT-2026-01', claim = 'CLM-NAT-01',
      serviceCode = approvedPreAuth.serviceCode) => request(app.getHttpServer())
      .post('/api/v1/provider/claim-batches')
      .set('Authorization', `Bearer ${winningProviderToken}`)
      .send({
        externalBatchId: batch,
        payerCode: 'LY-PHIF',
        claims: [
          {
            externalClaimId: claim,
            policyNumber: 'POL-PHIF-01',
            memberNumber: 'MEM-PHIF-01',
            preAuthCaseId: approvedPreAuth.id,
            icd10Code: approvedPreAuth.icd10Code,
            serviceCodes: [serviceCode],
            claimedAmount: '80.000',
          },
        ],
      });

    await submitBatch('BTH-MISMATCH', 'CLM-MISMATCH', 'NOT-APPROVED').expect(400);
    const admission = jest.spyOn(app.get(ClearinghouseRateLimits), 'claims');
    const [batchRes, replayedBatch] = await Promise.all([submitBatch().expect(201), submitBatch().expect(201)]);
    expect(replayedBatch.body.id).toBe(batchRes.body.id);
    expect(admission).toHaveBeenCalledTimes(1);
    admission.mockRestore();
    await submitBatch('BTH-OTHER', 'CLM-OTHER').expect(400);
    expect(await prisma.claimEnvelope.count({ where: { preAuthCaseId: approvedPreAuth.id } })).toBe(1);

    expect(batchRes.body.status).toBe('ROUTED_TO_PAYER');
    expect(Money.toDbString(batchRes.body.clearingFeeAmount)).toBe('1.200');
    const fhirEntryClaim = (batchRes.body.fhirBundlePayload.entry as any[]).find(
      (e) => e.resource?.resourceType === 'Claim',
    ).resource;
    expect(fhirEntryClaim.priority.coding[0].code).toBe('normal');
    expect(fhirEntryClaim.insurance[0].focal).toBe(true);
    expect(typeof fhirEntryClaim.total.value).toBe('number');

    // PHIF adjudicates the claim batch -> reservation moves to usedAmount & settledAmount
    const adjRes = await request(app.getHttpServer())
      .post(`/api/v1/payer/claim-batches/${batchRes.body.id}/adjudicate`)
      .set('Authorization', `Bearer ${phifToken}`)
      .send({
        decisions: [
          {
            externalClaimId: 'CLM-NAT-01',
            status: 'APPROVED',
            approvedAmount: '80.000',
            reason: 'Pre-authorized imaging claim verified and settled',
          },
        ],
      })
      .expect(201);

    expect(adjRes.body.status).toBe('ADJUDICATED');
    expect(Money.toDbString(adjRes.body.totalApprovedAmount)).toBe('80.000');

    const ledgerSettled = await prisma.nationalCoverageLedger.findUniqueOrThrow({
      where: { policyId: phifPolicyId },
    });
    expect(Money.toDbString(ledgerSettled.reservedAmount)).toBe('0.000');
    expect(Money.toDbString(ledgerSettled.usedAmount)).toBe('80.000');
    expect(Money.toDbString(ledgerSettled.settledAmount)).toBe('80.000');

    // Outbox HTTP Delivery + HMAC verification + Failure -> DEAD_LETTER -> Replay -> DELIVERED
    webhookMode = 'OK';
    const firstDispatch = await outboxService.dispatchDueDeliveries({
      limit: 20,
      baseRetryDelayMs: 50,
    });
    expect(firstDispatch.delivered).toBeGreaterThanOrEqual(2);

    const phifWebhook = capturedWebhooks.find((w) =>
      w.path.startsWith('/payer/phif'),
    );
    expect(phifWebhook).toBeDefined();
    expect(
      verifyHmacSignature({
        signingSecret: phifHmacSecret,
        timestampIso: String(phifWebhook!.headers['x-saraya-timestamp']),
        deliveryId: String(phifWebhook!.headers['x-saraya-delivery-id']),
        rawPayload: phifWebhook!.rawBody,
        signature: String(phifWebhook!.headers['x-saraya-signature']),
      }).ok,
    ).toBe(true);

    // Enqueue a synthetic OutboxDelivery with maxAttempts=2 and failing endpoint -> DEAD_LETTER
    webhookMode = 'FAIL';
    const dlqTarget = await prisma.outboxDelivery.create({
      data: {
        deliveryId: '99999999-9999-4999-8999-999999999999',
        targetActorType: ActorType.PROVIDER,
        targetOrgId: sarayaOrgId,
        eventType: 'CLAIM_BATCH_ADJUDICATED',
        entityType: 'ClaimBatchEnvelope',
        entityId: batchRes.body.id,
        targetUrl: `${webhookBaseUrl}/provider/saraya`,
        hmacSignature: 'sha256=' + '0'.repeat(64),
        payloadSha256: sha256Hex('{"ping":"dlq"}'),
        payload: { ping: 'dlq' },
        status: OutboxStatus.PENDING,
        maxAttempts: 2,
        nextAttemptAt: new Date(Date.now() - 1000),
      },
    });

    await outboxService.dispatchDueDeliveries({
      limit: 10,
      baseRetryDelayMs: 1,
    });
    await new Promise((r) => setTimeout(r, 25));
    await outboxService.dispatchDueDeliveries({
      limit: 10,
      baseRetryDelayMs: 1,
    });

    const dlqRow = await prisma.outboxDelivery.findUniqueOrThrow({
      where: { id: dlqTarget.id },
    });
    expect(dlqRow.status).toBe(OutboxStatus.DEAD_LETTER);

    // Restore receiver and replay via Operator endpoint
    webhookMode = 'OK';
    const replayRes = await request(app.getHttpServer())
      .post(`/api/v1/operator/outbox/${dlqTarget.id}/replay`)
      .set('Authorization', `Bearer ${operatorToken}`)
      .expect(201);
    expect(replayRes.body.replayed.status).toBe(OutboxStatus.DELIVERED);
    await request(app.getHttpServer())
      .post(`/api/v1/operator/outbox/${dlqTarget.id}/replay`)
      .set('Authorization', `Bearer ${operatorToken}`)
      .expect(409);

    // Simulate a worker stopping after it acquired a lease, before sending.
    const interrupted = await prisma.outboxDelivery.create({
      data: {
        deliveryId: '99999999-9999-4999-8999-999999999998',
        targetActorType: ActorType.PROVIDER,
        targetOrgId: sarayaOrgId,
        eventType: 'PING_HEALTHCHECK',
        entityType: 'ProviderOrganization',
        entityId: sarayaOrgId,
        targetUrl: `${webhookBaseUrl}/provider/saraya`,
        hmacSignature: dlqTarget.hmacSignature,
        payloadSha256: sha256Hex('{}'),
        payload: {},
        status: OutboxStatus.PROCESSING,
        nextAttemptAt: new Date(Date.now() + 60_000),
      },
    });
    const attempts = () => capturedWebhooks.filter(
      (hook) => hook.headers['x-saraya-delivery-id'] === interrupted.deliveryId,
    );
    await outboxService.dispatchDueDeliveries();
    expect(attempts()).toHaveLength(0);
    await prisma.outboxDelivery.update({
      where: { id: interrupted.id },
      data: { nextAttemptAt: new Date(Date.now() - 1000) },
    });
    await Promise.all([
      outboxService.dispatchDueDeliveries(),
      outboxService.dispatchDueDeliveries(),
    ]);
    expect(attempts()).toHaveLength(1);
    expect(await prisma.outboxDelivery.findUniqueOrThrow({
      where: { id: interrupted.id },
    })).toMatchObject({ status: OutboxStatus.DELIVERED, attemptCount: 1 });

    // LISA Supervisory Regulator Read-Only Governance & Strict Write Rejection
    const overviewRes = await request(app.getHttpServer())
      .get('/api/v1/regulator/overview')
      .set('Authorization', `Bearer ${regulatorToken}`)
      .expect(200);

    expect(overviewRes.body.auditIntegrity.valid).toBe(true);
    expect(overviewRes.body.financialTotals.claimsTotalApprovedAmount).toBe(
      '80.000',
    );
    expect(overviewRes.body.networkCounts.providers).toBe(2);
    expect(overviewRes.body.networkCounts.payers).toBe(2);

    // Regulator cannot mutate or access Provider / Payer / Operator routes
    await request(app.getHttpServer())
      .post('/api/v1/operator/outbox/dispatch')
      .set('Authorization', `Bearer ${regulatorToken}`)
      .expect(403);
    await request(app.getHttpServer())
      .get('/api/v1/payer/pre-auths')
      .set('Authorization', `Bearer ${regulatorToken}`)
      .expect(403);
    await request(app.getHttpServer())
      .get('/api/v1/provider/pre-auths')
      .set('Authorization', `Bearer ${regulatorToken}`)
      .expect(403);

    // Operator Self-Service Onboarding & Key Rotation
    const opDash = await request(app.getHttpServer())
      .get('/api/v1/operator/dashboard')
      .set('Authorization', `Bearer ${operatorToken}`)
      .expect(200);
    expect(opDash.body.counts.providers).toBe(2);
    expect(opDash.body.auditIntegrity.valid).toBe(true);

    const clientsList = await request(app.getHttpServer())
      .get('/api/v1/operator/clients')
      .set('Authorization', `Bearer ${operatorToken}`)
      .expect(200);
    expect(clientsList.body.length).toBeGreaterThanOrEqual(2);

    const rotated = await request(app.getHttpServer())
      .post(`/api/v1/operator/clients/${clientsList.body[0].id}/rotate`)
      .set('Authorization', `Bearer ${operatorToken}`)
      .expect(201);
    expect(rotated.body.clientSecret).toMatch(/^clh_sec_/);

    const newUser = await request(app.getHttpServer())
      .post('/api/v1/operator/users')
      .set('Authorization', `Bearer ${operatorToken}`)
      .send({
        fullName: 'New Insurer Reviewer',
        username: 'new_ins_rev',
        email: 'newrev@test.ly',
        password: 'NewPassword@2026!',
        actorType: ActorType.PAYER,
        role: UserRole.PAYER_REVIEWER,
        orgCode: 'LY-LIBYA-INS',
      })
      .expect(201);
    expect(newUser.body.username).toBe('new_ins_rev');

    // Incremental claim-by-claim review: submit 2 claims -> review 1 -> verify premature finalize fails -> review 2nd -> finalize cleanly
    const twoClaimBatch = await request(app.getHttpServer())
      .post('/api/v1/provider/claim-batches')
      .set('Authorization', `Bearer ${winningProviderToken}`)
      .send({
        externalBatchId: 'BTH-INC-2026-02',
        payerCode: 'LY-PHIF',
        claims: [
          {
            externalClaimId: 'CLM-INC-01',
            policyNumber: 'POL-PHIF-01',
            memberNumber: 'MEM-PHIF-01',
            icd10Code: 'E11.9',
            serviceCodes: ['LAB-A1C'],
            claimedAmount: '10.000',
          },
          {
            externalClaimId: 'CLM-INC-02',
            policyNumber: 'POL-PHIF-01',
            memberNumber: 'MEM-PHIF-01',
            icd10Code: 'J06.9',
            serviceCodes: ['CONSULT-OPD'],
            claimedAmount: '10.000',
          },
        ],
      })
      .expect(201);

    const firstClaimId = twoClaimBatch.body.claims[0].id;
    const secondClaimId = twoClaimBatch.body.claims[1].id;

    const rev1 = await request(app.getHttpServer())
      .post(
        `/api/v1/payer/claim-batches/${twoClaimBatch.body.id}/claims/${firstClaimId}/review`,
      )
      .set('Authorization', `Bearer ${phifToken}`)
      .send({
        status: 'APPROVED',
        approvedAmount: '10.000',
        reason: 'Approved first claim only',
      })
      .expect(201);
    expect(rev1.body.progress.reviewedClaims).toBe(1);
    expect(rev1.body.progress.pendingClaims).toBe(1);
    expect(rev1.body.progress.readyToFinalize).toBe(false);

    // Batch cannot finalize with empty decisions while 2nd claim is still pending
    await request(app.getHttpServer())
      .post(
        `/api/v1/payer/claim-batches/${twoClaimBatch.body.id}/adjudicate`,
      )
      .set('Authorization', `Bearer ${phifToken}`)
      .send({})
      .expect(400);

    // Review second claim as REJECTED, then finalize without needing to re-send decisions
    const rev2 = await request(app.getHttpServer())
      .post(
        `/api/v1/payer/claim-batches/${twoClaimBatch.body.id}/claims/${secondClaimId}/review`,
      )
      .set('Authorization', `Bearer ${phifToken}`)
      .send({
        status: 'REJECTED',
        reason: 'Duplicate outpatient visit rejected',
        denialCode: 'DUP_VISIT',
      })
      .expect(201);
    expect(rev2.body.progress.readyToFinalize).toBe(true);

    const finalizedInc = await request(app.getHttpServer())
      .post(
        `/api/v1/payer/claim-batches/${twoClaimBatch.body.id}/adjudicate`,
      )
      .set('Authorization', `Bearer ${phifToken}`)
      .send({})
      .expect(201);
    expect(finalizedInc.body.status).toBe('ADJUDICATED');
    expect(Money.toDbString(finalizedInc.body.totalApprovedAmount)).toBe(
      '10.000',
    );
    expect(Money.toDbString(finalizedInc.body.totalRejectedAmount)).toBe(
      '10.000',
    );
  });

  it('4) NCHIC Phase 2: executes dry-run claim scrubbing, appeal adjudication, bank PaymentReconciliation settlement, reservation expiry sweeper, and LISA KPIs', async () => {
    // Seed an active policy for PHIF if needed (or use POL-PHIF-01 created in beforeAll)
    // A. Dry-run scrubbing: catch invalid ICD-10 and detect 24h duplicate warning
    const invalidScrub = await request(app.getHttpServer())
      .post('/api/v1/provider/claim-batches/validate')
      .set('Authorization', `Bearer ${sarayaProvToken}`)
      .send({
        externalBatchId: 'BTH-PH2-SCRUB-BAD',
        payerCode: 'LY-PHIF',
        claims: [
          {
            externalClaimId: 'CLM-PH2-BAD-ICD',
            policyNumber: 'POL-PHIF-01',
            memberNumber: 'MEM-PHIF-01',
            icd10Code: 'BADICD',
            serviceCodes: ['LAB-A1C'],
            claimedAmount: '15.000',
          },
        ],
      })
      .expect(201);

    expect(invalidScrub.body.valid).toBe(false);
    expect(invalidScrub.body.errorCount).toBeGreaterThanOrEqual(1);
    expect(invalidScrub.body.findings[0].code).toBe('INVALID_ICD10_CODE');

    // Verify submitClaimBatch blocks invalid ICD-10
    await request(app.getHttpServer())
      .post('/api/v1/provider/claim-batches')
      .set('Authorization', `Bearer ${sarayaProvToken}`)
      .send({
        externalBatchId: 'BTH-PH2-SCRUB-BAD',
        payerCode: 'LY-PHIF',
        claims: [
          {
            externalClaimId: 'CLM-PH2-BAD-ICD',
            policyNumber: 'POL-PHIF-01',
            memberNumber: 'MEM-PHIF-01',
            icd10Code: 'BADICD',
            serviceCodes: ['LAB-A1C'],
            claimedAmount: '15.000',
          },
        ],
      })
      .expect(400);

    // Dry-run duplicate check against CLM-INC-01 (E11.9, 10.000, LAB-A1C)
    const dupScrub = await request(app.getHttpServer())
      .post('/api/v1/provider/claim-batches/validate')
      .set('Authorization', `Bearer ${sarayaProvToken}`)
      .send({
        externalBatchId: 'BTH-PH2-SCRUB-DUP',
        payerCode: 'LY-PHIF',
        claims: [
          {
            externalClaimId: 'CLM-PH2-DUP-CHECK',
            policyNumber: 'POL-PHIF-01',
            memberNumber: 'MEM-PHIF-01',
            icd10Code: 'E11.9',
            serviceCodes: ['LAB-A1C'],
            claimedAmount: '10.000',
          },
        ],
      })
      .expect(201);

    expect(dupScrub.body.valid).toBe(true);
    expect(dupScrub.body.warningCount).toBeGreaterThanOrEqual(1);
    expect(
      dupScrub.body.findings.some(
        (f: any) => f.code === 'DUPLICATE_SERVICE_24H',
      ),
    ).toBe(true);

    // Create dedicated Phase 2 beneficiary policy (1000.000 LYD ceiling) via Operator console
    await request(app.getHttpServer())
      .post('/api/v1/operator/policies')
      .set('Authorization', `Bearer ${operatorToken}`)
      .send({
        payerCode: 'LY-PHIF',
        nationalId: '119900778899',
        globalPatientId: 'GPI-NAT-PH2',
        memberNumber: 'MEM-PHIF-PH2',
        policyNumber: 'POL-PHIF-PH2',
        planCode: 'NAT-PLATINUM',
        beneficiaryName: 'سالم الزليتني',
        annualLimit: '1000.000',
        copayPercent: '10.000000',
        effectiveFrom: '2026-01-01T00:00:00.000Z',
        effectiveTo: '2027-12-31T23:59:59.000Z',
      })
      .expect(201);

    // B. Submit clean batch, reject 1 claim & approve 1 claim -> adjudicate -> appeal rejected claim -> approve appeal delta
    const ph2Batch = await request(app.getHttpServer())
      .post('/api/v1/provider/claim-batches')
      .set('Authorization', `Bearer ${sarayaProvToken}`)
      .send({
        externalBatchId: 'BTH-PH2-2026-01',
        payerCode: 'LY-PHIF',
        claims: [
          {
            externalClaimId: 'CLM-PH2-APP-01',
            policyNumber: 'POL-PHIF-PH2',
            memberNumber: 'MEM-PHIF-PH2',
            icd10Code: 'I10',
            serviceCodes: ['ECHO-CARD'],
            claimedAmount: '100.000',
          },
          {
            externalClaimId: 'CLM-PH2-REJ-02',
            policyNumber: 'POL-PHIF-PH2',
            memberNumber: 'MEM-PHIF-PH2',
            icd10Code: 'M54.5',
            serviceCodes: ['PT-SESSION'],
            claimedAmount: '20.000',
          },
        ],
      })
      .expect(201);

    const claimAppId = ph2Batch.body.claims[0].id;
    const claimRejId = ph2Batch.body.claims[1].id;

    const adjudicate = () => request(app.getHttpServer())
      .post(`/api/v1/payer/claim-batches/${ph2Batch.body.id}/adjudicate`)
      .set('Authorization', `Bearer ${phifToken}`)
      .send({
        decisions: [
          {
            claimId: claimAppId,
            status: 'APPROVED',
            approvedAmount: '100.000',
            reason: 'Cardiology study medically indicated',
          },
          {
            claimId: claimRejId,
            status: 'REJECTED',
            reason: 'Missing physiotherapy session sheet',
            denialCode: 'MISSING_DOC',
          },
        ],
      });
    const decisions = await Promise.all([adjudicate(), adjudicate()]);
    expect(decisions.map((r) => r.status).sort()).toEqual([201, 409]);

    // Check remaining national ceiling before appeal decision
    const eligBeforeAppeal = await request(app.getHttpServer())
      .post('/api/v1/provider/eligibility/check')
      .set('Authorization', `Bearer ${sarayaProvToken}`)
      .send({
        payerCode: 'LY-PHIF',
        policyNumber: 'POL-PHIF-PH2',
        memberNumber: 'MEM-PHIF-PH2',
      })
      .expect(201);

    // Submit Claim Appeal for rejected claim
    const registerAppeal = (changes = {}) => request(app.getHttpServer())
      .post('/api/v1/provider/appeals')
      .set('Authorization', `Bearer ${sarayaProvToken}`)
      .send({
        externalAppealId: 'APL-PH2-EXT-01',
        claimEnvelopeId: claimRejId,
        disputedAmount: '20.000',
        justification: 'Attached signed physiotherapy attendance log',
        supportingDocRefs: ['DOC-PT-001.pdf'],
        ...changes,
      });
    const [appealRes, retryAppeal] = await Promise.all([
      registerAppeal().expect(201), registerAppeal().expect(201),
    ]);
    expect(retryAppeal.body.id).toBe(appealRes.body.id);
    await registerAppeal({ disputedAmount: '19.999' }).expect(409);
    await registerAppeal({ externalAppealId: 'APL-PH2-CONCURRENT' }).expect(409);

    expect(appealRes.body.status).toBe('SUBMITTED');
    const appealId = appealRes.body.id;

    // Cross-payer isolation: Libya Insurer cannot decide PHIF's appeal
    await request(app.getHttpServer())
      .post(`/api/v1/payer/appeals/${appealId}/decision`)
      .set('Authorization', `Bearer ${libyaToken}`)
      .send({
        decision: 'APPROVED',
        approvedDeltaAmount: '15.000',
        decisionReason: 'Cross-payer attempt',
      })
      .expect(403);

    // PHIF approves partial delta 15.000 LYD on the appeal
    capturedWebhooks.length = 0;
    const decideAppeal = () => request(app.getHttpServer())
      .post(`/api/v1/payer/appeals/${appealId}/decision`)
      .set('Authorization', `Bearer ${phifToken}`)
      .send({
        decision: 'PARTIALLY_APPROVED',
        approvedDeltaAmount: '15.000',
        decisionReason: 'Approved 3 of 4 PT sessions after doc review',
      });
    const results = await Promise.all([decideAppeal(), decideAppeal()]);
    expect(results.map((r) => r.status).sort()).toEqual([201, 409]);
    const appealDecision = results.find((r) => r.status === 201)!;

    expect(appealDecision.body.status).toBe('PARTIALLY_APPROVED');
    expect(appealDecision.body.claimEnvelope.denialCode).toBeNull();
    expect(Money.toDbString(appealDecision.body.approvedDeltaAmount)).toBe(
      '15.000',
    );

    // Ledger remaining amount decreased by exactly 15.000
    const eligAfterAppeal = await request(app.getHttpServer())
      .post('/api/v1/provider/eligibility/check')
      .set('Authorization', `Bearer ${sarayaProvToken}`)
      .send({
        payerCode: 'LY-PHIF',
        policyNumber: 'POL-PHIF-PH2',
        memberNumber: 'MEM-PHIF-PH2',
      })
      .expect(201);

    expect(
      Money.toDbString(
        Money.subtractDecimal(
          eligBeforeAppeal.body.coverage.remainingAmount,
          eligAfterAppeal.body.coverage.remainingAmount,
        ),
      ),
    ).toBe('15.000');

    // C. Bank Settlement Disbursement (RTGS + PaymentReconciliation) + Cross-Payer 403 + Double Settle 409
    await request(app.getHttpServer())
      .post(`/api/v1/payer/claim-batches/${ph2Batch.body.id}/settle`)
      .set('Authorization', `Bearer ${libyaToken}`)
      .send({
        bankTransferRef: 'RTGS-CROSS-403',
        paymentChannel: 'RTGS',
        valueDate: '2026-12-03',
      })
      .expect(403);

    const settleRes = await request(app.getHttpServer())
      .post(`/api/v1/payer/claim-batches/${ph2Batch.body.id}/settle`)
      .set('Authorization', `Bearer ${phifToken}`)
      .send({
        bankTransferRef: 'RTGS-LY-2026-8899',
        paymentChannel: 'RTGS',
        valueDate: '2026-12-03',
        notes: 'Central bank RTGS disbursement',
      })
      .expect(201);

    // Gross approved after appeal = 100.000 + 15.000 = 115.000; clearing fee on 120.000 at 1.5% = 1.800; net = 113.200
    expect(Money.toDbString(settleRes.body.grossApprovedAmount)).toBe('115.000');
    expect(Money.toDbString(settleRes.body.clearingFeeAmount)).toBe('1.800');
    expect(Money.toDbString(settleRes.body.netPayableAmount)).toBe('113.200');
    await registerAppeal({ externalAppealId: 'APL-PH2-LATE', disputedAmount: '5.000' }).expect(409);
    expect((await registerAppeal().expect(201)).body.id).toBe(appealId);
    expect(settleRes.body.fhirPaymentReconciliation.resourceType).toBe(
      'PaymentReconciliation',
    );
    expect(settleRes.body.fhirPaymentReconciliation.paymentAmount.value).toBe(
      113.2,
    );

    const correction = {
      correctionNumber: randomUUID(),
      reason: 'Revised fee advice',
      evidenceRef: 'RTGS-ADVICE-8899',
      clearingFeeAmount: '1.799',
      netPayableAmount: '113.201',
    };
    const issue = (token: string, changes = {}) =>
      request(app.getHttpServer())
        .post(
          `/api/v1/payer/claim-batches/${ph2Batch.body.id}/settlement-corrections`,
        )
        .set('Authorization', `Bearer ${token}`)
        .send({ ...correction, ...changes });
    await issue(libyaToken).expect(403);
    await issue(phifToken, { netPayableAmount: '113.202' }).expect(400);
    await issue(phifToken, { netPayableAmount: '113.2011' }).expect(400);
    const [a, b] = await Promise.all([
      issue(phifToken).expect(201),
      issue(phifToken).expect(201),
    ]);
    expect(a.body.deliveryId).toBe(b.body.deliveryId);
    expect([a.body.alreadyProcessed, b.body.alreadyProcessed].sort()).toEqual([
      false,
      true,
    ]);
    await issue(phifToken, { reason: 'Changed reason for same ID' }).expect(
      409,
    );

    const inbox = await request(app.getHttpServer()).get('/api/v1/payer/claim-batches')
      .set('Authorization', `Bearer ${phifToken}`).expect(200);
    const notified = inbox.body.find((item: { id: number }) => item.id === ph2Batch.body.id);
    expect(notified.correction).toMatchObject({
      correctionNumber: correction.correctionNumber, netPayableAmount: '113.201',
    });
    expect(Money.toDbString(notified.settlement.netPayableAmount)).toBe('113.200');

    await expect(prisma.outboxDelivery.update({
      where: { deliveryId: a.body.deliveryId },
      data: { payload: { netPayableAmount: '113.202' } },
    })).rejects.toThrow();

    const next = { previousCorrectionNumber: correction.correctionNumber,
      correctionNumber: randomUUID(), clearingFeeAmount: '1.801', netPayableAmount: '113.199' };
    await issue(phifToken, next).expect(409);
    const machine = await request(app.getHttpServer()).post('/api/v1/oauth/token')
      .set('x-ssl-client-verify', 'SUCCESS').set('x-ssl-client-s-dn', sarayaMtlsDn)
      .send({ client_id: 'saraya-hosp-01-client', client_secret: sarayaClientSecret }).expect(201);
    const result = { correctionNumber: correction.correctionNumber, noticeDeliveryId: a.body.deliveryId,
      reviewId: 71, decision: 'POST_CLOSING', requestId: randomUUID() };
    const sendResult = (token: string, data = result, key = sarayaHmacSecret) => {
      const stamp = new Date().toISOString();
      return request(app.getHttpServer()).post('/api/v1/provider/settlement-results')
        .set('Authorization', `Bearer ${token}`).set('x-saraya-timestamp', stamp)
        .set('x-saraya-delivery-id', data.requestId)
        .set('x-saraya-signature', computeHmacSignature(key, stamp, data.requestId, sha256Hex(JSON.stringify(data))))
        .send(data);
    };
    const token = machine.body.access_token;
    await sendResult(sarayaProvToken).expect(403);
    await sendResult(token, result, 'invalid').expect(403);
    await sendResult(token, { ...result, noticeDeliveryId: randomUUID() }).expect(404);
    await Promise.all([sendResult(token).expect(201), sendResult(token).expect(201)]);
    await sendResult(token, { ...result, decision: 'RETURN' }).expect(409);
    expect(await prisma.outboxDelivery.count({ where: { eventType: 'SETTLEMENT_REVIEW_RESULT',
      targetOrgId: phifOrgId, payload: { path: ['requestId'], equals: result.requestId } } })).toBe(1);
    await issue(phifToken, next).expect(201);
    await issue(phifToken, { ...next, correctionNumber: randomUUID() }).expect(409);
    const revisedInbox = await request(app.getHttpServer()).get('/api/v1/payer/claim-batches')
      .set('Authorization', `Bearer ${phifToken}`).expect(200);
    expect(revisedInbox.body.find((item: { id: number }) => item.id === ph2Batch.body.id).correction.history)
      .toMatchObject([{ decision: 'POST_CLOSING' }, { correctionNumber: next.correctionNumber, decision: null }]);

    // Double settlement rejected with 409
    await request(app.getHttpServer())
      .post(`/api/v1/payer/claim-batches/${ph2Batch.body.id}/settle`)
      .set('Authorization', `Bearer ${phifToken}`)
      .send({
        bankTransferRef: 'RTGS-LY-2026-DUP',
        paymentChannel: 'RTGS',
        valueDate: '2026-12-03',
      })
      .expect(409);

    // D. PreAuth Reservation Expiry Sweeper
    const paExpReq = await request(app.getHttpServer())
      .post('/api/v1/provider/pre-auths')
      .set('Authorization', `Bearer ${sarayaProvToken}`)
      .send({
        externalRequestId: 'REQ-PH2-EXP-01',
        payerCode: 'LY-PHIF',
        policyNumber: 'POL-PHIF-PH2',
        memberNumber: 'MEM-PHIF-PH2',
        serviceCode: 'CT-CHEST',
        serviceDescription: 'CT Chest Scan',
        icd10Code: 'J18.9',
        requestedAmount: '40.000',
        clinicalJustification: 'Suspected chest infiltrate',
      })
      .expect(201);

    await request(app.getHttpServer())
      .post(`/api/v1/payer/pre-auths/${paExpReq.body.id}/decision`)
      .set('Authorization', `Bearer ${phifToken}`)
      .send({
        decision: 'APPROVED',
        approvedAmount: '40.000',
        decisionReason: 'Approved with 30d expiry',
      })
      .expect(201);

    // Backdate reservation expiresAt into the past and sweep via Operator endpoint
    await prisma.coverageReservation.updateMany({
      where: { preAuthCaseId: paExpReq.body.id },
      data: { expiresAt: new Date(Date.now() - 60_000) },
    });

    const sweepRes = await request(app.getHttpServer())
      .post('/api/v1/operator/reservations/expire-stale')
      .set('Authorization', `Bearer ${operatorToken}`)
      .expect(201);

    expect(sweepRes.body.expiredCount).toBeGreaterThanOrEqual(1);
    expect(Money.isPositive(sweepRes.body.releasedAmountTotal)).toBe(true);

    const expiredPa = await prisma.preAuthCase.findUniqueOrThrow({
      where: { id: paExpReq.body.id },
    });
    expect(expiredPa.status).toBe('EXPIRED');

    // Verify all Phase 2 signed webhooks (CLAIM_APPEAL_DECIDED, CLAIM_BATCH_SETTLED, PREAUTH_EXPIRED)
    webhookMode = 'OK';
    await outboxService.dispatchDueDeliveries({ limit: 30, baseRetryDelayMs: 5 });

    const sarayaClient = await prisma.integrationClient.findFirstOrThrow({
      where: { providerOrgId: sarayaOrgId, isActive: true },
      orderBy: { id: 'desc' },
    });

    for (const evt of [
      'CLAIM_APPEAL_DECIDED',
      'CLAIM_BATCH_SETTLED',
      'CLAIM_BATCH_SETTLEMENT_CORRECTED',
      'PREAUTH_EXPIRED',
    ]) {
      const hook = capturedWebhooks.find(
        (w) =>
          w.path.startsWith('/provider/saraya') &&
          String(w.headers['x-saraya-event-type']) === evt,
      );
      expect(hook).toBeDefined();
      expect(
        verifyHmacSignature({
          signingSecret: sarayaClient.hmacSigningSecret,
          timestampIso: String(hook!.headers['x-saraya-timestamp']),
          deliveryId: String(hook!.headers['x-saraya-delivery-id']),
          rawPayload: hook!.rawBody,
          signature: String(hook!.headers['x-saraya-signature']),
        }).ok,
      ).toBe(true);
    }

    // E. Regulator LISA Phase 2 Overview & Chained Audit Integrity
    const regOverview = await request(app.getHttpServer())
      .get('/api/v1/regulator/overview')
      .set('Authorization', `Bearer ${regulatorToken}`)
      .expect(200);

    expect(regOverview.body.auditIntegrity.valid).toBe(true);
    expect(regOverview.body.financialTotals.claimsTotalSettledAmount).toBe(
      '115.000',
    );
    expect(regOverview.body.appealsMetrics.total).toBeGreaterThanOrEqual(1);
    expect(
      regOverview.body.appealsMetrics.partiallyApproved,
    ).toBeGreaterThanOrEqual(1);
    expect(regOverview.body.reservationMetrics.expiredCount).toBeGreaterThanOrEqual(
      1,
    );

    // The pre-settlement 15.000 appeal is already part of the 115.000 baseline.
    const originalDisbursementNumber = settleRes.body.disbursementNumber;
    const later = (key: string, amount: string) => registerAppeal({
      externalAppealId: 'APL-POST-' + key, originalDisbursementNumber, disputedAmount: amount,
    });
    const decideLate = (id: number, decision: string, approvedDeltaAmount: string) =>
      request(app.getHttpServer()).post('/api/v1/payer/appeals/' + id + '/decision')
        .auth(phifToken, { type: 'bearer' }).send({ decision, approvedDeltaAmount, decisionReason: 'Late clinical documentation' });
    const payLate = (id: number, ref: string, token = phifToken) =>
      request(app.getHttpServer()).post('/api/v1/payer/appeals/' + id + '/settle')
        .auth(token, { type: 'bearer' }).send({ bankTransferRef: ref, valueDate: '2026-12-04' });
    const overview = async () => (await request(app.getHttpServer()).get('/api/v1/regulator/overview')
      .auth(regulatorToken, { type: 'bearer' }).expect(200)).body.financialTotals;
    await later('excess', '5.001').expect(400);
    await registerAppeal({ externalAppealId: 'APL-POST-WRONG', originalDisbursementNumber: 'OTHER', disputedAmount:'1.000' }).expect(409);
    const deniedId = (await later('denied', '5.000').expect(201)).body.id;
    await decideLate(deniedId, 'REJECTED', '0').expect(201);
    await payLate(deniedId, 'NO-PAY').expect(409);
    const extraId = (await later('first', '5.000').expect(201)).body.id;
    await decideLate(extraId, 'PARTIALLY_APPROVED', '3.001').expect(201);
    await later('pending', '1.999').expect(409);
    expect(await overview()).toMatchObject({
      claimsTotalSettledAmount: '115.000', supplementalApprovedAmount: '3.001', supplementalSettledAmount: '0.000',
    });
    await payLate(extraId, 'POST-FIRST', libyaToken).expect(404);
    await payLate(extraId, 'RTGS-LY-2026-8899').expect(409);
    await payLate(extraId, 'POST-FIRST').expect(201);
    await later('excess-2', '2.000').expect(400);
    const lastId = (await later('second', '1.999').expect(201)).body.id;
    const final = await decideLate(lastId, 'APPROVED', '1.999').expect(201);
    expect(Money.toDbString(final.body.claimEnvelope.approvedAmount)).toBe('15.000');
    expect(Money.toDbString(final.body.batch.totalApprovedAmount)).toBe('115.000');
    await payLate(lastId, 'post-first').expect(409);
    const payment = await payLate(lastId, 'POST-LAST').expect(201);
    const notice = await prisma.outboxDelivery.findFirstOrThrow({
      where: { entityId: lastId, entityType: 'ClaimAppeal', eventType: 'CLAIM_APPEAL_SETTLED' },
    });
    const match = { disbursementNumber: payment.body.disbursementNumber, noticeDeliveryId: notice.deliveryId,
      sequence: 1, action: 'MATCHED', amount: '1.999', requestId: randomUUID() };
    const report = (data = match, key = sarayaHmacSecret) => {
      const stamp = new Date().toISOString();
      return request(app.getHttpServer()).post('/api/v1/provider/supplement-results')
        .auth(token, { type: 'bearer' }).set('x-saraya-timestamp', stamp)
        .set('x-saraya-delivery-id', data.requestId)
        .set('x-saraya-signature', computeHmacSignature(key, stamp, data.requestId, sha256Hex(JSON.stringify(data))))
        .send(data);
    };
    await report(match, 'incorrect').expect(403);
    await report({ ...match, noticeDeliveryId: randomUUID() }).expect(404);
    await report({ ...match, sequence: 2 }).expect(409);
    await report({ ...match, amount: '2.000' }).expect(409);
    await Promise.all([report().expect(201), report().expect(201)]);
    await report({ ...match, action: 'REVERSED' }).expect(409);
    const refund = { ...match, sequence: 2, action: 'REFUNDED', amount: '1.000', requestId: randomUUID() };
    await report(refund).expect(201);
    await report({ ...refund, sequence: 3, requestId: randomUUID() }).expect(409);
    await report({ ...match, sequence: 3, action: 'REVERSED', requestId: randomUUID() }).expect(409);
    await report({ ...refund, sequence: 3, amount: '0.999', requestId: randomUUID() }).expect(201);
    expect(await prisma.outboxDelivery.count({ where: { eventType: 'SUPPLEMENT_RECONCILIATION_RESULT',
      entityId: lastId, targetOrgId: phifOrgId } })).toBe(3);
    await expect(prisma.appealReconciliationResult.update({
      where: { id: match.requestId }, data: { amount: '2.000' },
    })).rejects.toThrow();
    await later('exhausted', '0.001').expect(400);
    expect(await overview()).toMatchObject({
      claimsTotalSettledAmount: '120.000', claimsTotalNetDisbursedAmount: '118.200',
      supplementalApprovedAmount: '5.000', supplementalSettledAmount: '5.000',
    });
    await expect(prisma.appealDisbursement.update({
      where: { appealId: lastId }, data: { amount: '1.998' },
    })).rejects.toThrow();

  });

  it('meters admission by claim count and isolates provider budgets', async () => {
    const limits = app.get(ClearinghouseRateLimits);
    const provider = randomInt(1000000, 1000000000);
    await expect(limits.claims(provider, 'submit', 101)).rejects.toMatchObject({status: 413});
    const results = await Promise.allSettled([1, 2, 3].map(() => limits.claims(provider, 'submit', 100)));
    expect(results.filter(r => r.status === 'fulfilled')).toHaveLength(2);
    expect(results.find(r => r.status === 'rejected')).toMatchObject({reason: {status: 429}});
    await expect(limits.claims(provider + 1, 'submit', 100)).resolves.toBeUndefined();
    await expect(limits.claims(provider, 'validate', 100)).resolves.toBeUndefined();
  });

  it('gives the client an HTTP retry deadline when an identity quota is full', async () => {
    const identifier = 'fixture-' + randomUUID();
    const limits = app.get(ClearinghouseRateLimits);
    for (let i = 0; i < 5; i++) await limits.auth('login-account', identifier, 5);
    const res = await request(app.getHttpServer()).post('/api/v1/auth/login')
      .send({username: identifier, password: 'fixture-only'}).expect(429);
    expect(Number(res.headers['retry-after'])).toBeGreaterThan(0);
  });

  it('7) Phase 3 Acceptance: enforces FHIR CapabilityStatement, Poll-only EXTERNAL_HIS delivery & ack isolation, CommunicationRequest/Respond with SHA-256 attachment verification, and Operator Billing Money ledger', async () => {
    // A. Public HL7 FHIR R4 CapabilityStatement
    const capRes = await request(app.getHttpServer())
      .get('/api/v1/fhir/metadata')
      .expect(200);
    expect(String(capRes.headers['content-type'])).toContain(
      'application/fhir+json',
    );
    expect(capRes.body.resourceType).toBe('CapabilityStatement');
    expect(capRes.body.fhirVersion).toBe('4.0.1');
    expect(capRes.body.rest[0]).not.toHaveProperty('resource');

    // B. Onboard a Poll-only EXTERNAL_HIS (webhookUrl: null) + Contract + Beneficiary + User
    const pollProvRes = await request(app.getHttpServer())
      .post('/api/v1/operator/providers')
      .set('Authorization', `Bearer ${operatorToken}`)
      .send({
        code: 'HOSP-POLL-03',
        nameAr: 'مصحة بدون ويب هوك',
        nameEn: 'Poll-Only Clinic',
        hisVendor: HisVendor.EXTERNAL_HIS,
        licenseNumber: 'MOH-003',
      })
      .expect(201);
    const pollProvId = pollProvRes.body.id;

    await request(app.getHttpServer())
      .post('/api/v1/operator/contracts')
      .set('Authorization', `Bearer ${operatorToken}`)
      .send({
        providerCode: 'HOSP-POLL-03',
        payerCode: 'LY-LIBYA-INS',
        contractCode: 'CTR-POLL-LIB',
        effectiveFrom: '2026-01-01T00:00:00.000Z',
        effectiveTo: '2027-12-31T23:59:59.000Z',
        clearingFeeRate: '0.020000',
        defaultCopayRate: '10.000000',
      })
      .expect(201);

    await request(app.getHttpServer())
      .post('/api/v1/operator/policies')
      .set('Authorization', `Bearer ${operatorToken}`)
      .send({
        payerCode: 'LY-LIBYA-INS',
        nationalId: '229988776655',
        globalPatientId: 'GPI-POLL-03',
        memberNumber: 'MEM-POLL-03',
        policyNumber: 'POL-POLL-03',
        planCode: 'PRV-SILVER',
        beneficiaryName: 'فاطمة المنصوري',
        annualLimit: '2000.000',
        copayPercent: '10.000000',
        effectiveFrom: '2026-01-01T00:00:00.000Z',
        effectiveTo: '2027-12-31T23:59:59.000Z',
      })
      .expect(201);

    await request(app.getHttpServer())
      .post('/api/v1/operator/users')
      .set('Authorization', `Bearer ${operatorToken}`)
      .send({
        username: 'poll_hosp_biller',
        email: 'poll3@clinic.ly',
        fullName: 'محصل مصحة السحب',
        password: 'PollUser@2026!',
        actorType: ActorType.PROVIDER,
        role: UserRole.PROVIDER_BILLER,
        orgCode: 'HOSP-POLL-03',
      })
      .expect(201);

    const pollLogin = await request(app.getHttpServer())
      .post('/api/v1/auth/login')
      .send({ username: 'poll_hosp_biller', password: 'PollUser@2026!' })
      .expect(201);
    const pollToken = pollLogin.body.accessToken as string;

    // C. PreAuth + Interactive Clarification Request (CommunicationRequest -> Respond + Attachment -> Close)
    const paReq = await request(app.getHttpServer())
      .post('/api/v1/provider/pre-auths')
      .set('Authorization', `Bearer ${pollToken}`)
      .send({
        externalRequestId: 'POLL-PA-REQ-01',
        payerCode: 'LY-LIBYA-INS',
        policyNumber: 'POL-POLL-03',
        memberNumber: 'MEM-POLL-03',
        serviceCode: 'CT-BRAIN',
        serviceDescription: 'أشعة مقطعية للرأس',
        icd10Code: 'R51',
        clinicalJustification: 'صداع حاد متكرر يتطلب تقييم مقطعي',
        requestedAmount: '250.000',
      })
      .expect(201);

    // Cross-payer PHIF cannot create communication request for Libya Ins case
    await request(app.getHttpServer())
      .post('/api/v1/payer/communications')
      .set('Authorization', `Bearer ${phifToken}`)
      .send({
        targetType: 'PRE_AUTH',
        preAuthCaseId: paReq.body.id,
        category: 'CLINICAL_CLARIFICATION',
        questionText: 'محاولة وصول غير مصرح به',
      })
      .expect(403);

    const commReq = await request(app.getHttpServer())
      .post('/api/v1/payer/communications')
      .set('Authorization', `Bearer ${libyaToken}`)
      .send({
        targetType: 'PRE_AUTH',
        preAuthCaseId: paReq.body.id,
        category: 'MISSING_ATTACHMENT',
        questionText: 'يرجى إرفاق تقرير الطبيب المحيل وصورة التحليل',
      })
      .expect(201);
    expect(commReq.body.status).toBe('OPEN');
    expect(commReq.body.fhirRequestResource.resourceType).toBe(
      'CommunicationRequest',
    );

    // Provider polls events: receives COMMUNICATION_REQUESTED in AWAITING_POLL
    const pollRes1 = await request(app.getHttpServer())
      .get('/api/v1/provider/events/poll')
      .set('Authorization', `Bearer ${pollToken}`)
      .expect(200);
    const commEvt = pollRes1.body.events.find(
      (e: any) => e.eventType === 'COMMUNICATION_REQUESTED',
    );
    expect(commEvt).toBeDefined();
    expect(commEvt.deliveryMode).toBe('POLL_ONLY');
    expect(commEvt.status).toBe('AWAITING_POLL');

    // Outbox HTTP dispatch must NOT fail or consume POLL_ONLY deliveries
    await outboxService.dispatchDueDeliveries({ limit: 20, baseRetryDelayMs: 5 });

    // Cross-provider Ack isolation -> 404
    await request(app.getHttpServer())
      .post(`/api/v1/provider/events/${commEvt.deliveryId}/ack`)
      .set('Authorization', `Bearer ${sarayaProvToken}`)
      .expect(404);

    // Owning provider Acks idempotently
    const ack1 = await request(app.getHttpServer())
      .post(`/api/v1/provider/events/${commEvt.deliveryId}/ack`)
      .set('Authorization', `Bearer ${pollToken}`)
      .expect(201);
    expect(ack1.body.alreadyAcknowledged).toBe(false);
    expect(ack1.body.delivery.status).toBe(OutboxStatus.ACKNOWLEDGED);

    const ack2 = await request(app.getHttpServer())
      .post(`/api/v1/provider/events/${commEvt.deliveryId}/ack`)
      .set('Authorization', `Bearer ${pollToken}`)
      .expect(201);
    expect(ack2.body.alreadyAcknowledged).toBe(true);

    // Poll no longer returns acknowledged event
    const pollResAfterAck = await request(app.getHttpServer())
      .get('/api/v1/provider/events/poll')
      .set('Authorization', `Bearer ${pollToken}`)
      .expect(200);
    expect(
      pollResAfterAck.body.events.some(
        (e: any) => e.deliveryId === commEvt.deliveryId,
      ),
    ).toBe(false);

    // Spoofed SHA-256 attachment hash is rejected with 400
    const attachmentBytes = Buffer.alloc(2_097_152, 0x20);
    attachmentBytes.write('%PDF-1.4 synthetic medical attachment');
    const validSha = createHash('sha256').update(attachmentBytes).digest('hex');

    await request(app.getHttpServer())
      .post(`/api/v1/provider/communications/${commReq.body.id}/respond`)
      .set('Authorization', `Bearer ${pollToken}`)
      .send({
        responseText: 'مرفق التقرير',
        attachments: [
          {
            filename: 'referral.pdf',
            contentType: 'application/pdf',
            sha256: '0'.repeat(64),
            sizeBytes: attachmentBytes.length,
            contentBase64: attachmentBytes.toString('base64'),
          },
        ],
      })
      .expect(400);

    // Cross-provider respond -> 403
    await request(app.getHttpServer())
      .post(`/api/v1/provider/communications/${commReq.body.id}/respond`)
      .set('Authorization', `Bearer ${sarayaProvToken}`)
      .send({
        responseText: 'محاولة رد من مستشفى آخر',
      })
      .expect(403);

    // Valid response with verified SHA-256 attachment
    const commResp = await request(app.getHttpServer())
      .post(`/api/v1/provider/communications/${commReq.body.id}/respond`)
      .set('Authorization', `Bearer ${pollToken}`)
      .send({
        responseText: 'تم إرفاق التقرير السريري الكامل للطبيب المحيل',
        attachments: [
          {
            filename: 'referral.pdf',
            contentType: 'application/pdf',
            sha256: validSha,
            sizeBytes: attachmentBytes.length,
            contentBase64: attachmentBytes.toString('base64'),
          },
        ],
      })
      .expect(201);
    expect(commResp.body.status).toBe('RESPONDED');
    expect(commResp.body.fhirResponseResource.resourceType).toBe(
      'Communication',
    );
    expect(commResp.body.attachments[0].sha256).toBe(validSha);

    const fileUrl = commResp.body.attachments[0].referenceUrl;
    const downloaded = await request(app.getHttpServer()).get(fileUrl)
      .set('Authorization', `Bearer ${libyaToken}`).expect(200);
    expect(Buffer.compare(downloaded.body, attachmentBytes)).toBe(0);
    expect(await prisma.chainedAuditLog.count({ where: {
      action: 'DOWNLOAD_COMMUNICATION_ATTACHMENT', entityId: commReq.body.id, payerOrgId: libyaOrgId,
    } })).toBe(1);
    await request(app.getHttpServer()).get(fileUrl)
      .set('Authorization', `Bearer ${phifToken}`).expect(404);
    await request(app.getHttpServer()).get(fileUrl)
      .set('Authorization', `Bearer ${pollToken}`).expect(403);

    // Once the close commits a concurrent reply must never reopen the communication.
    const [closedComm, racingReply] = await Promise.all([
      request(app.getHttpServer()).post(`/api/v1/payer/communications/${commReq.body.id}/close`)
        .set('Authorization', `Bearer ${libyaToken}`).expect(201),
      request(app.getHttpServer()).post(`/api/v1/provider/communications/${commReq.body.id}/respond`)
        .set('Authorization', `Bearer ${pollToken}`).send({ responseText: 'تحديث متزامن' }),
    ]);
    expect([201, 409]).toContain(racingReply.status);
    expect(closedComm.body.status).toBe('CLOSED');
    expect((await prisma.clinicalCommunication.findUniqueOrThrow({
      where: { id: commReq.body.id },
    })).status).toBe('CLOSED');

    // Replying after CLOSED -> 409
    await request(app.getHttpServer())
      .post(`/api/v1/provider/communications/${commReq.body.id}/respond`)
      .set('Authorization', `Bearer ${pollToken}`)
      .send({ responseText: 'رد متأخر بعد الإغلاق' })
      .expect(409);

    // D. Submit Claim Batch from HOSP-POLL-03 (clearingFee = 200.000 * 0.02 = 4.000 LYD)
    const pollBatch = await request(app.getHttpServer())
      .post('/api/v1/provider/claim-batches')
      .set('Authorization', `Bearer ${pollToken}`)
      .send({
        externalBatchId: 'POLL-BTH-01',
        payerCode: 'LY-LIBYA-INS',
        claims: [
          {
            externalClaimId: 'POLL-CLM-01',
            policyNumber: 'POL-POLL-03',
            memberNumber: 'MEM-POLL-03',
            icd10Code: 'R51',
            serviceCodes: ['CT-BRAIN'],
            claimedAmount: '200.000',
          },
        ],
      })
      .expect(201);
    expect(Money.toDbString(pollBatch.body.clearingFeeAmount)).toBe('4.000');

    // E. Operator Billing Invoice Generation & Collection (Money Precision)
    const invPeriodStart = '2026-01-01T00:00:00.000Z';
    const invPeriodEnd = '2028-01-01T00:00:00.000Z';
    const genInv = await request(app.getHttpServer())
      .post('/api/v1/operator/billing/invoices/generate')
      .set('Authorization', `Bearer ${operatorToken}`)
      .send({
        billToActorType: 'PROVIDER',
        providerOrgId: pollProvId,
        periodStart: invPeriodStart,
        periodEnd: invPeriodEnd,
        subscriptionFee: '1000.000',
        notes: 'فاتورة تشغيل ومقاصة تجريبية',
      })
      .expect(201);

    expect(Money.toDbString(genInv.body.subscriptionFee)).toBe('1000.000');
    expect(Money.toDbString(genInv.body.clearingFeeTotal)).toBe('4.000');
    expect(Money.toDbString(genInv.body.totalDue)).toBe('1004.000');
    expect(Money.toDbString(genInv.body.balanceAmount)).toBe('1004.000');
    expect(genInv.body.status).toBe('ISSUED');

    // Duplicate non-VOID invoice for same period -> 409
    await request(app.getHttpServer())
      .post('/api/v1/operator/billing/invoices/generate')
      .set('Authorization', `Bearer ${operatorToken}`)
      .send({
        billToActorType: 'PROVIDER',
        providerOrgId: pollProvId,
        periodStart: invPeriodStart,
        periodEnd: invPeriodEnd,
        subscriptionFee: '1000.000',
      })
      .expect(409);

    await request(app.getHttpServer())
      .post('/api/v1/operator/billing/invoices/generate')
      .set('Authorization', `Bearer ${operatorToken}`)
      .send({ billToActorType: 'PROVIDER', providerOrgId: pollProvId,
        periodStart: '2026-02-01T00:00:00Z', periodEnd: invPeriodEnd, subscriptionFee: '5.000' })
      .expect(409);

    // Overpayment rejected -> 400
    await request(app.getHttpServer())
      .post(`/api/v1/operator/billing/invoices/${genInv.body.id}/payments`)
      .set('Authorization', `Bearer ${operatorToken}`)
      .send({
        amount: '2000.000',
        paymentChannel: 'BANK_TRANSFER',
        paymentReference: 'OVERPAY-ERR',
      })
      .expect(400);

    // Partial payment -> PARTIALLY_PAID
    const payPart = await request(app.getHttpServer())
      .post(`/api/v1/operator/billing/invoices/${genInv.body.id}/payments`)
      .set('Authorization', `Bearer ${operatorToken}`)
      .send({
        amount: '500.000',
        paymentChannel: 'BANK_TRANSFER',
        paymentReference: 'TRF-POLL-01',
      })
      .expect(201);
    expect(Money.toDbString(payPart.body.paidAmount)).toBe('500.000');
    expect(Money.toDbString(payPart.body.balanceAmount)).toBe('504.000');
    expect(payPart.body.status).toBe('PARTIALLY_PAID');

    const submitPayment = (amount: string, paymentReference: string) => request(app.getHttpServer())
      .post(`/api/v1/operator/billing/invoices/${genInv.body.id}/payments`)
      .set('Authorization', `Bearer ${operatorToken}`)
      .send({ amount, paymentReference, paymentChannel: 'BANK_TRANSFER' });
    await submitPayment('501.000', 'TRF-POLL-01').expect(409);
    await Promise.all([
      submitPayment('50.000', 'TRF-CONCURRENT-A').expect(201),
      submitPayment('50.000', 'TRF-CONCURRENT-A').expect(201),
      submitPayment('50.000', 'TRF-CONCURRENT-B').expect(201),
    ]);
    expect(await prisma.platformInvoicePayment.count({ where: { invoiceId: genInv.body.id } })).toBe(3);
    // Remaining payment -> PAID
    const payFinal = await request(app.getHttpServer())
      .post(`/api/v1/operator/billing/invoices/${genInv.body.id}/payments`)
      .set('Authorization', `Bearer ${operatorToken}`)
      .send({
        amount: '404.000',
        paymentChannel: 'LOCAL_CLEARING',
        paymentReference: 'TRF-POLL-02',
      })
      .expect(201);
    expect(Money.toDbString(payFinal.body.paidAmount)).toBe('1004.000');
    expect(Money.toDbString(payFinal.body.balanceAmount)).toBe('0.000');
    expect(payFinal.body.status).toBe('PAID');

    // F. Regulator overview reflects communications & platform billing while blocking Regulator writes (403)
    await request(app.getHttpServer())
      .post('/api/v1/operator/billing/invoices/generate')
      .set('Authorization', `Bearer ${regulatorToken}`)
      .send({
        billToActorType: 'PROVIDER',
        providerOrgId: pollProvId,
        periodStart: invPeriodStart,
        periodEnd: invPeriodEnd,
        subscriptionFee: '100.000',
      })
      .expect(403);

    const finalOverview = await request(app.getHttpServer())
      .get('/api/v1/regulator/overview')
      .set('Authorization', `Bearer ${regulatorToken}`)
      .expect(200);
    expect(finalOverview.body.communicationsMetrics.closed).toBeGreaterThanOrEqual(
      1,
    );
    expect(
      finalOverview.body.platformBillingMetrics.totalCollectedAmount,
    ).toBe('1004.000');
    expect(finalOverview.body.auditIntegrity.valid).toBe(true);
  });

  it('binds a FHIR approval to one provider and one batch even under concurrent submission', async () => {
    const identity = { memberNumber: 'MEM-REF', policyNumber: 'POL-REF' };
    await prisma.nationalBeneficiaryPolicy.create({
      data: {
        ...identity, payerOrgId: phifOrgId, nationalId: '119900556677',
        globalPatientId: 'TEST-REF', planCode: 'TEST', beneficiaryName: 'Test',
        annualLimit: Money.toDbString('10.000'), ledger: { create: {} },
        effectiveFrom: new Date('2020-01-01'), effectiveTo: new Date('2099-12-31'),
      },
    });
    const api = request(app.getHttpServer());
    const approval = await api.post('/api/v1/provider/pre-auths').auth(sarayaProvToken, { type: 'bearer' })
      .send({ ...identity, payerCode: 'LY-PHIF', externalRequestId: 'REQ-REF',
        serviceCode: 'TEST-SVC', serviceDescription: 'Test service', icd10Code: 'I20.9',
        clinicalJustification: 'Synthetic partner test', requestedAmount: '10.000' }).expect(201);
    const { id, caseNumber } = approval.body as { id: number; caseNumber: string };
    await api.post(`/api/v1/payer/pre-auths/${id}/decision`).auth(phifToken, { type: 'bearer' })
      .send({ decision: 'APPROVED', approvedAmount: '10.000', decisionReason: 'Synthetic approval' }).expect(201);
    const send = (label: string, refs: string[], validate = false, token = sarayaProvToken, amount = '10.000') => {
      const money = Money.toFhirMoney(amount, 'LYD');
      const resource = {
        resourceType: 'Claim', status: 'active', use: 'claim',
        identifier: [{ value: 'REF-CLAIM-' + label }], priority: { coding: [{ code: 'normal' }] },
        patient: { identifier: { value: identity.memberNumber } },
        insurance: [{ focal: true, coverage: { reference: 'Coverage/' + identity.policyNumber }, preAuthRef: refs }],
        diagnosis: [{ diagnosisCodeableConcept: { coding: [{ code: 'I20.9' }] } }],
        item: [{ productOrService: { coding: [{ code: 'TEST-SVC' }] }, net: money }], total: money,
      };
      return api.post('/api/v1/provider/claim-batches' + (validate ? '/validate' : ''))
        .auth(token, { type: 'bearer' }).send({
          externalBatchId: 'REF-BATCH-' + label, payerCode: 'LY-PHIF',
          fhirBundle: { resourceType: 'Bundle', type: 'collection', entry: [{ resource }] },
        });
    };
    await send('ambiguous', [caseNumber, caseNumber]).expect(400);
    await send('wrong-org', [caseNumber], false, extProvToken).expect(400);
    await send('excess', [caseNumber], false, sarayaProvToken, '10.001').expect(400);
    const validation = await send('preview', [caseNumber], true).expect(201);
    expect(validation.body).toMatchObject({ valid: true, warningCount: 0 });
    const responses = await Promise.all([send('A', [caseNumber]), send('B', [caseNumber])]);
    expect(responses.map((r) => r.status).sort()).toEqual([201, 400]);
    const winner = responses[0].status === 201 ? 'A' : 'B';
    await send(winner, [caseNumber]).expect(201);
    await send(winner, [caseNumber], false, sarayaProvToken, '9.999').expect(409);
    expect(await prisma.claimEnvelope.count({ where: { preAuthCaseId: id } })).toBe(1);
  });

  it('reports all active invoice balances while bounding the display page', async () => {
    const rows = Array.from({ length: 102 }, (_, i) => {
      const start = new Date(Date.UTC(2040, 0, i + 1));
      return {
        invoiceNumber: `SUMMARY-${i}`, billToActorType: ActorType.PAYER, payerOrgId: phifOrgId,
        periodStart: start, periodEnd: new Date(start.getTime() + 1000),
        totalDue: '1.001', paidAmount: 0, balanceAmount: '1.001', lineBreakdown: {},
        status: i === 101 ? 'VOID' as const : 'ISSUED' as const,
      };
    });
    await prisma.platformBillingInvoice.createMany({ data: rows });
    const page = await request(app.getHttpServer()).get('/api/v1/operator/billing/invoices?status=ISSUED')
      .set('Authorization', `Bearer ${operatorToken}`).expect(200);
    expect(page.body.items).toHaveLength(100);
    expect(page.body.summary.invoiceCount).toBe(101);
    expect(page.body.summary.totalOutstanding).toBe('101.101');
  });

  it('accepts 50 services once, rejects 51, and closes the reservation after all 50 FHIR claims', async () => {
    const identity = { memberNumber: 'MEM-FIFTY', policyNumber: 'POL-FIFTY' };
    const policy = await prisma.nationalBeneficiaryPolicy.create({
      data: {
        ...identity, payerOrgId: phifOrgId, nationalId: '119900557799',
        globalPatientId: 'TEST-FIFTY', planCode: 'TEST', beneficiaryName: 'Test',
        annualLimit: '50.050', ledger: { create: {} },
        effectiveFrom: new Date('2020-01-01'), effectiveTo: new Date('2099-12-31'),
      },
    });
    const api = request(app.getHttpServer());
    const post = (route: string, token: string, body: object) =>
      api.post('/api/v1/' + route).auth(token, { type: 'bearer' }).send(body);
    const claimBase = {
      resourceType: 'Claim', status: 'active', priority: { coding: [{ code: 'normal' }] },
      patient: { identifier: { value: identity.memberNumber } },
      diagnosis: [{ diagnosisCodeableConcept: { coding: [{ code: 'I20.9' }] } }],
    };
    const insurance = { focal: true, coverage: { reference: 'Coverage/' + identity.policyNumber } };
    const net = Money.toFhirMoney('1.001');
    const items = Array.from({ length: 51 }, (_, index) => ({
      sequence: index + 1, productOrService: { coding: [{ code: 'SVC-' + index }] }, net,
    }));
    const submit = (externalRequestId: string, count = 50) => {
      const item = items.slice(0, count);
      const requestedAmount = Money.sumDecimal(...item.map(() => '1.001'));
      return post('provider/pre-auths', sarayaProvToken, {
        ...identity, externalRequestId, payerCode: 'LY-PHIF', requestedAmount: Money.toDbString(requestedAmount),
        serviceCode: 'SVC-0', serviceDescription: 'Test service', icd10Code: 'I20.9',
        clinicalJustification: 'Boundary verification',
        fhirClaim: { ...claimBase, use: 'preauthorization', insurance: [insurance], item,
          total: Money.toFhirMoney(requestedAmount) },
      });
    };
    const decide = (id: number, body: object) => post('payer/pre-auths/' + id + '/decision',
      phifToken, { ...body, decisionReason: 'Boundary test decision' });
    await submit('MAX-OVER', 51).expect(400);
    const denied = await submit('MAX-DENIED').expect(201);
    const rejection = await decide(denied.body.id, { decision: 'REJECTED' }).expect(201);
    expect(rejection.body.serviceLines).toHaveLength(50);
    expect(await prisma.preAuthServiceLine.count({
      where: { preAuthCaseId: denied.body.id, approvedAmount: '0' },
    })).toBe(50);
    expect(await prisma.coverageReservation.count({ where: { policyId: policy.id } })).toBe(0);

    const [a, b] = await Promise.all([submit('MAX-OK').expect(201), submit('MAX-OK').expect(201)]);
    const { id, caseNumber } = a.body as { id: number; caseNumber: string };
    expect(b.body.id).toBe(id);
    const services = items.slice(0, 50);
    const serviceDecisions = services.map(({ sequence }) => ({ sequence, approvedAmount: '1.001' }));
    await decide(id, { decision: 'APPROVED', serviceDecisions: [...serviceDecisions.slice(1), serviceDecisions[1]] }).expect(400);
    await decide(id, { decision: 'APPROVED', serviceDecisions }).expect(201);
    const replay = await submit('MAX-OK').expect(201);
    expect(replay.body).toMatchObject({ id, status: 'APPROVED' });
    expect(replay.body.serviceLines).toHaveLength(50);
    const entry = services.map(({ productOrService, sequence }) => ({ resource: {
      ...claimBase, use: 'claim', identifier: [{ value: 'MAX-CLAIM-' + sequence }],
      insurance: [{ ...insurance, preAuthRef: [caseNumber] }],
      item: [{ sequence: 1, productOrService, net }], total: net,
    } }));
    const send = () => post('provider/claim-batches', sarayaProvToken, {
      payerCode: 'LY-PHIF', externalBatchId: 'MAX-BATCH',
      fhirBundle: { resourceType: 'Bundle', type: 'collection', entry },
    });
    const batch = await send().expect(201);
    expect(batch.body.claims).toHaveLength(50);
    await post('payer/claim-batches/' + batch.body.id + '/adjudicate', phifToken, {
      decisions: batch.body.claims.map(({ id: claimId }: { id: number }) => ({
        claimId, status: 'APPROVED', reason: 'Service approved',
      })),
    }).expect(201);
    expect((await send().expect(201)).body.id).toBe(batch.body.id);
    const reservation = await prisma.coverageReservation.findUniqueOrThrow({ where: { preAuthCaseId: id } });
    expect(reservation.status).toBe('CONSUMED');
    expect(Money.toDbString(reservation.amount)).toBe('0.000');
    expect(await prisma.preAuthServiceLine.count({ where: { preAuthCaseId: id, allocatedAmount: '1.001' } })).toBe(50);
    const ledger = await prisma.nationalCoverageLedger.findUniqueOrThrow({ where: { policyId: policy.id } });
    expect(Money.toDbString(ledger.reservedAmount)).toBe('0.000');
    expect(Money.toDbString(ledger.usedAmount)).toBe('50.050');
  });

  it('reserves only approved services, serializes competing allocations and releases only the unused balance', async () => {
    const identity = { memberNumber: 'MEM-MULTI', policyNumber: 'POL-MULTI' };
    const policy = await prisma.nationalBeneficiaryPolicy.create({
      data: {
        ...identity, payerOrgId: phifOrgId, nationalId: '119900557788',
        globalPatientId: 'TEST-MULTI', planCode: 'TEST', beneficiaryName: 'Test',
        annualLimit: '20.000', ledger: { create: {} },
        effectiveFrom: new Date('2020-01-01'), effectiveTo: new Date('2099-12-31'),
      },
    });
    const api = request(app.getHttpServer());
    const post = (route: string, token: string, body: object) =>
      api.post('/api/v1/' + route).auth(token, { type: 'bearer' }).send(body);
    const items = ['8.111', '7.222', '3.333'].map((amount, index) => ({
      sequence: index + 1, productOrService: { coding: [{ code: 'LINE-' + index }] },
      net: Money.toFhirMoney(amount),
    }));
    const requestBody = {
      ...identity, payerCode: 'LY-PHIF', externalRequestId: 'REQ-MULTI',
      serviceCode: 'LINE-0', serviceDescription: 'Test service', icd10Code: 'I20.9',
      clinicalJustification: 'Synthetic service test', requestedAmount: '18.666',
      fhirClaim: {
        resourceType: 'Claim', status: 'active', use: 'preauthorization',
        priority: { coding: [{ code: 'normal' }] }, patient: { identifier: { value: identity.memberNumber } },
        insurance: [{ focal: true, coverage: { reference: 'Coverage/' + identity.policyNumber } }],
        diagnosis: [{ diagnosisCodeableConcept: { coding: [{ code: 'I20.9' }] } }],
        item: items, total: Money.toFhirMoney('18.666'),
      },
    };
    const submit = (body: object) => post('provider/pre-auths', sarayaProvToken, body);
    await submit({ ...requestBody, requestedAmount: '18.665' }).expect(400);
    const { id } = (await submit(requestBody).expect(201)).body as { id: number };
    await submit({ ...requestBody, fhirClaim: undefined }).expect(409);
    const decide = (amounts: string[], total = '13.116') =>
      post('payer/pre-auths/' + id + '/decision', phifToken, {
        decision: 'PARTIALLY_APPROVED', decisionReason: 'Synthetic allocation', approvedAmount: total,
        serviceDecisions: amounts.map((approvedAmount, i) => ({ sequence: i + 1, approvedAmount })),
      });
    await decide(['8.111', '5.005']).expect(400);
    await decide(['8.112', '5.004', '0']).expect(400);
    await decide(['8.111', '5.005', '0'], '13.115').expect(400);
    const decision = await decide(['8.111', '5.005', '0']).expect(201);
    expect(decision.body.fhirResponsePayload.item).toHaveLength(3);
    const balance = async (reserved: string, used: string) => {
      const ledger = await prisma.nationalCoverageLedger.findUniqueOrThrow({ where: { policyId: policy.id } });
      expect(Money.toDbString(ledger.reservedAmount)).toBe(reserved);
      expect(Money.toDbString(ledger.usedAmount)).toBe(used);
    };
    await balance('13.116', '0.000');
    const batch = (label: string, rows: [number, string][], preview = false) =>
      post('provider/claim-batches' + (preview ? '/validate' : ''), sarayaProvToken, {
        externalBatchId: 'MB-' + label, payerCode: 'LY-PHIF',
        claims: rows.map(([index, claimedAmount], i) => ({
          ...identity, externalClaimId: 'MC-' + label + i, preAuthCaseId: id,
          icd10Code: 'I20.9', serviceCodes: ['LINE-' + index], claimedAmount,
        })),
      });
    await batch('denied', [[2, '0.001']]).expect(400);
    const invalid: [number, string][] = [[0, '5.000'], [0, '3.112']];
    expect((await batch('over', invalid, true).expect(201)).body.valid).toBe(false);
    await batch('over', invalid).expect(400);
    const rows: [number, string][] = [[0, '5.000'], [1, '2.000']];
    expect((await batch('ok', rows, true).expect(201)).body.valid).toBe(true);
    const first = (await batch('ok', rows).expect(201)).body;
    await batch('ok', rows).expect(201);
    await batch('ok', [[1, '5.000'], [1, '2.000']]).expect(409);
    const results = await Promise.all(['a', 'b'].map(label => batch(label, [[0, '3.111']])));
    expect(results.map(r => r.status).sort()).toEqual([201, 400]);
    const winner = results.find(r => r.status === 201)!.body;
    const adjudicate = (b: { id: number; claims: { id: number; serviceCodes: string[] }[] }) =>
      post('payer/claim-batches/' + b.id + '/adjudicate', phifToken, {
        decisions: b.claims.map(c => c.serviceCodes[0] === 'LINE-1'
          ? { claimId: c.id, status: 'REJECTED', reason: 'Missing evidence', denialCode: 'MISSING_DOC' }
          : { claimId: c.id, status: 'APPROVED', reason: 'Service approved' }),
      }).expect(201);
    await adjudicate(winner);
    await balance('10.005', '3.111');
    await adjudicate(first);
    await balance('3.005', '8.111');
    await batch('retry-denied', [[1, '3.006']]).expect(400);
    await prisma.coverageReservation.update({
      where: { preAuthCaseId: id }, data: { expiresAt: new Date(Date.now() - 60_000) },
    });
    await post('operator/reservations/expire-stale', operatorToken, {}).expect(201);
    await balance('0.000', '8.111');
    await batch('expired', [[1, '0.001']]).expect(400);
  });

  it('publishes Libya NCHIC FHIR R4 IG, profiles, CodeSystems, examples, and validates resources via /$validate', async () => {
    const server = app.getHttpServer();
    const igRes = await request(server).get('/api/v1/fhir/ig').expect(200);
    expect(igRes.headers['x-nchic-ig-version']).toBe('1.0.0');
    expect(igRes.body.resourceType).toBe('ImplementationGuide');
    expect(igRes.body.profiles).toHaveLength(7);
    expect(igRes.body.codeSystems).toHaveLength(5);

    const profilesRes = await request(server).get('/api/v1/fhir/profiles').expect(200);
    expect(profilesRes.body.resourceType).toBe('Bundle');
    expect(profilesRes.body.total).toBe(7);

    const claimProfile = await request(server)
      .get('/api/v1/fhir/profiles/LibyaNationalClaim')
      .expect(200);
    expect(claimProfile.body.resourceType).toBe('StructureDefinition');
    expect(claimProfile.body.type).toBe('Claim');

    const errorCs = await request(server)
      .get('/api/v1/fhir/codesystems/nchic-error-codes')
      .expect(200);
    expect(errorCs.body.resourceType).toBe('CodeSystem');
    expect(errorCs.body.concept.length).toBe(15);

    const validClaimRes = await request(server)
      .get('/api/v1/fhir/examples/claim-valid')
      .expect(200);
    const validateOk = await request(server)
      .post('/api/v1/fhir/$validate')
      .set('Content-Type', 'application/fhir+json')
      .send(validClaimRes.body)
      .expect(200);
    expect(validateOk.body.resourceType).toBe('OperationOutcome');
    expect(
      validateOk.body.issue.some((i: { severity: string }) => i.severity === 'error'),
    ).toBe(false);
    expect(
      validateOk.body.issue.some((i: { severity: string }) => i.severity === 'information'),
    ).toBe(true);

    const invalidClaimRes = await request(server)
      .get('/api/v1/fhir/examples/claim-invalid-sum-mismatch')
      .expect(200);
    const validateBad = await request(server)
      .post('/api/v1/fhir/$validate')
      .set('Content-Type', 'application/fhir+json')
      .send(invalidClaimRes.body)
      .expect(200);
    expect(validateBad.body.resourceType).toBe('OperationOutcome');
    const codes = validateBad.body.issue.flatMap(
      (i: { details?: { coding?: Array<{ code: string }> } }) =>
        i.details?.coding?.map((c) => c.code) ?? [],
    );
    expect(codes).toContain('NCHIC-ERR-005');
  });

  it('executes Phase 29 partner onboarding, automated 7-check conformance, certification, partner health, and version recertification', async () => {
    const server = app.getHttpServer();

    // 1) External HIS vendor submits onboarding application publicly
    const submitRes = await request(server)
      .post('/api/v1/developer/applications')
      .send({
        partnerType: 'PROVIDER',
        organizationCode: 'HOSP-EXT-PHASE29',
        nameAr: 'مركز طرابلس الطبي الخارجي',
        nameEn: 'Tripoli External Medical Center',
        hisVendorName: 'OpenMed HIS v4',
        licenseNumber: 'LIC-LY-2026-991',
        contactName: 'Eng. Omar Ali',
        contactEmail: 'integration@tripoli-ext.ly',
        contactPhone: '+218910009911',
        webhookUrl: 'https://his.tripoli-ext.ly/nchic/webhook',
        mtlsSubjectDn: 'CN=hosp-ext-phase29.nchic.ly,O=Tripoli External',
      })
      .expect(201);

    const appId = submitRes.body.id as number;
    const appNumber = submitRes.body.applicationNumber as string;
    expect(appNumber).toMatch(/^ONB-LY-\d{4}-[A-F0-9]{8}$/);
    expect(submitRes.body.status).toBe('SUBMITTED');

    // 2) Operator cannot certify before conformance suite passes
    await request(server)
      .post(`/api/v1/operator/onboarding/applications/${appId}/certify`)
      .set('Authorization', `Bearer ${operatorToken}`)
      .send({})
      .expect(400);

    // 3) Developer runs automated 7-check conformance suite linked to the application
    const confRes = await request(server)
      .post('/api/v1/developer/sandbox/conformance')
      .send({ applicationNumber: appNumber })
      .expect(200);
    expect(confRes.body.persisted).toBe(true);
    expect(confRes.body.status).toBe('PASSED');
    expect(confRes.body.passedChecks).toBe(7);
    expect(confRes.body.totalChecks).toBe(7);
    expect(confRes.body.readyForCertification).toBe(true);

    // 4) Operator certifies partner and receives certificate number + chained audit
    const certRes = await request(server)
      .post(`/api/v1/operator/onboarding/applications/${appId}/certify`)
      .set('Authorization', `Bearer ${operatorToken}`)
      .send({ reviewNotes: 'Approved for Phase 29 acceptance' })
      .expect(201);
    expect(certRes.body.status).toBe('CERTIFIED');
    expect(certRes.body.certifiedIgVersion).toBe('1.0.0');
    expect(certRes.body.certificateNumber).toMatch(/^NCHIC-CERT-\d{4}-[A-F0-9]{8}$/);

    // 5) Operator reads live partner connection health matrix
    const healthRes = await request(server)
      .get('/api/v1/operator/onboarding/partner-health')
      .set('Authorization', `Bearer ${operatorToken}`)
      .expect(200);
    expect(healthRes.body.igVersion).toBe('1.0.0');
    expect(Array.isArray(healthRes.body.providers)).toBe(true);
    expect(Array.isArray(healthRes.body.payers)).toBe(true);

    // 6) Trigger recertification when a new IG version is published
    const recertRes = await request(server)
      .post('/api/v1/operator/onboarding/recertify-outdated')
      .set('Authorization', `Bearer ${operatorToken}`)
      .send({ newIgVersion: '2.0.0', reason: 'FHIR IG v2.0 rollout' })
      .expect(201);
    expect(recertRes.body.affectedCount).toBeGreaterThanOrEqual(1);

    const statusAfter = await request(server)
      .get(`/api/v1/developer/applications/${appNumber}`)
      .expect(200);
    expect(statusAfter.body.status).toBe('RECERTIFICATION_REQUIRED');
    expect(statusAfter.body.targetIgVersion).toBe('2.0.0');

    // Audit chain integrity remains intact
    const verifyAudit = await request(server)
      .get('/api/v1/operator/audit/verify')
      .set('Authorization', `Bearer ${operatorToken}`)
      .expect(200);
    expect(verifyAudit.body.valid).toBe(true);
  });

  it('executes Phase 30 national intelligence, idempotent fraud scanning, regulator read-only enforcement, and investigation workflow', async () => {
    const server = app.getHttpServer();

    // Seed two duplicate claims plus one high-value outlier under an existing policy/provider/payer
    const existingBatch = await prisma.claimBatchEnvelope.findFirstOrThrow();
    const baseClaimData = {
      batchId: existingBatch.id,
      providerOrgId: existingBatch.providerOrgId,
      payerOrgId: existingBatch.payerOrgId,
      policyId: (await prisma.nationalBeneficiaryPolicy.findFirstOrThrow()).id,
      icd10Code: 'M54.5',
      serviceCodes: ['RAD-MRI-LUMBAR'],
      status: 'RECEIVED' as const,
      fhirClaimResource: { resourceType: 'Claim' },
    };

    await prisma.claimEnvelope.create({
      data: {
        ...baseClaimData,
        claimNumber: 'CLM-FRD-DUP-1',
        externalClaimId: 'EXT-FRD-DUP-1',
        claimedAmount: '6200.000',
      },
    });
    await prisma.claimEnvelope.create({
      data: {
        ...baseClaimData,
        claimNumber: 'CLM-FRD-DUP-2',
        externalClaimId: 'EXT-FRD-DUP-2',
        claimedAmount: '6200.000',
      },
    });

    // 1) Regulator is strictly read-only: cannot run scan or mutate alerts
    await request(server)
      .post('/api/v1/intelligence/fraud-alerts/scan')
      .set('Authorization', `Bearer ${regulatorToken}`)
      .send({})
      .expect(403);

    // 2) Operator runs fraud scan (detects duplicate + high-value outlier)
    const scan1 = await request(server)
      .post('/api/v1/intelligence/fraud-alerts/scan')
      .set('Authorization', `Bearer ${operatorToken}`)
      .send({ highValueThresholdLyd: '5000.000' })
      .expect(200);
    expect(scan1.body.newAlertsCreated).toBeGreaterThanOrEqual(2);
    expect(scan1.body.alertsByRule.DUPLICATE_CLAIM).toBeGreaterThanOrEqual(1);
    expect(scan1.body.alertsByRule.AMOUNT_OUTLIER).toBeGreaterThanOrEqual(2);

    // 3) Re-running scan is 100% idempotent
    const scan2 = await request(server)
      .post('/api/v1/intelligence/fraud-alerts/scan')
      .set('Authorization', `Bearer ${operatorToken}`)
      .send({ highValueThresholdLyd: '5000.000' })
      .expect(200);
    expect(scan2.body.newAlertsCreated).toBe(0);

    // 4) Regulator reads intelligence dashboard and fraud alerts cleanly
    const dashRes = await request(server)
      .get('/api/v1/intelligence/dashboard')
      .set('Authorization', `Bearer ${regulatorToken}`)
      .expect(200);
    expect(dashRes.body.qualityMetrics).toBeDefined();
    expect(dashRes.body.settlementAging.buckets['0_7_DAYS']).toBeDefined();
    expect(dashRes.body.fraudSummary.totalAlerts).toBeGreaterThanOrEqual(2);

    const listRes = await request(server)
      .get('/api/v1/intelligence/fraud-alerts')
      .set('Authorization', `Bearer ${regulatorToken}`)
      .expect(200);
    const dupAlert = listRes.body.alerts.find(
      (a: { ruleType: string }) => a.ruleType === 'DUPLICATE_CLAIM',
    );
    expect(dupAlert).toBeDefined();

    // 5) Operator investigates and confirms fraud (notes required on terminal transition)
    await request(server)
      .patch(`/api/v1/intelligence/fraud-alerts/${dupAlert.id}`)
      .set('Authorization', `Bearer ${operatorToken}`)
      .send({ status: 'UNDER_INVESTIGATION' })
      .expect(200);

    await request(server)
      .patch(`/api/v1/intelligence/fraud-alerts/${dupAlert.id}`)
      .set('Authorization', `Bearer ${operatorToken}`)
      .send({ status: 'CONFIRMED_FRAUD' })
      .expect(400);

    const confirmed = await request(server)
      .patch(`/api/v1/intelligence/fraud-alerts/${dupAlert.id}`)
      .set('Authorization', `Bearer ${operatorToken}`)
      .send({
        status: 'CONFIRMED_FRAUD',
        resolutionNotes: 'Confirmed duplicate MRI billing after human audit',
      })
      .expect(200);
    expect(confirmed.body.status).toBe('CONFIRMED_FRAUD');

    // Audit chain stays valid
    const verifyAudit = await request(server)
      .get('/api/v1/operator/audit/verify')
      .set('Authorization', `Bearer ${operatorToken}`)
      .expect(200);
    expect(verifyAudit.body.valid).toBe(true);
  });

  it('executes Phase 31 multi-hospital concurrency, liveness/readiness probes, Prometheus metrics, and per-partner SLA reporting', async () => {
    const server = app.getHttpServer();

    // 1) Register two additional hospitals to verify concurrent multi-partner load
    const h3 = await request(server)
      .post('/api/v1/operator/providers')
      .set('Authorization', `Bearer ${operatorToken}`)
      .send({
        code: 'HOSP-SCALE-03',
        nameAr: 'مستشفى بنغازي التخصصي',
        nameEn: 'Benghazi Specialty Hospital',
        hisVendor: 'EXTERNAL_HIS',
        licenseNumber: 'LIC-SCALE-03',
      })
      .expect(201);
    const h4 = await request(server)
      .post('/api/v1/operator/providers')
      .set('Authorization', `Bearer ${operatorToken}`)
      .send({
        code: 'HOSP-SCALE-04',
        nameAr: 'مركز مصراتة الطبي',
        nameEn: 'Misrata Medical Center',
        hisVendor: 'SARAYA_ERP',
        licenseNumber: 'LIC-SCALE-04',
      })
      .expect(201);
    expect(h3.body.id).toBeDefined();
    expect(h4.body.id).toBeDefined();

    // 2) Fire 24 parallel requests across multiple actors/endpoints (FHIR, $validate, regulator, operator)
    const validClaim = (
      await request(server).get('/api/v1/fhir/examples/claim-valid').expect(200)
    ).body;

    const parallelOps = [
      ...Array.from({ length: 6 }, () =>
        request(server).get('/api/v1/fhir/ig').expect(200),
      ),
      ...Array.from({ length: 6 }, () =>
        request(server)
          .post('/api/v1/fhir/$validate')
          .set('Content-Type', 'application/fhir+json')
          .send(validClaim)
          .expect(200),
      ),
      ...Array.from({ length: 6 }, () =>
        request(server)
          .get('/api/v1/intelligence/dashboard')
          .set('Authorization', `Bearer ${regulatorToken}`)
          .expect(200),
      ),
      ...Array.from({ length: 6 }, () =>
        request(server)
          .get('/api/v1/operator/onboarding/partner-health')
          .set('Authorization', `Bearer ${operatorToken}`)
          .expect(200),
      ),
    ];
    const results = await Promise.all(parallelOps);
    expect(results).toHaveLength(24);

    // 3) Liveness & Readiness probes
    const liveRes = await request(server).get('/api/v1/health/live').expect(200);
    expect(liveRes.body.alive).toBe(true);
    expect(liveRes.body.service).toBe('saraya-national-clearinghouse');

    const readyRes = await request(server).get('/api/v1/health/ready').expect(200);
    expect(readyRes.body.ready).toBe(true);
    expect(readyRes.body.checks.database.status).toBe('up');
    expect(readyRes.body.checks.redis.status).toBe('up');

    // 4) Prometheus metrics exposition
    const metricsRes = await request(server)
      .get('/api/v1/health/metrics')
      .expect(200);
    expect(metricsRes.text).toContain('nchic_database_up');
    expect(metricsRes.text).toContain('nchic_redis_up');
    expect(metricsRes.text).toContain('nchic_http_requests_total');
    expect(metricsRes.text).toContain('nchic_partner_p95_ms');

    // 5) Operator SLA report
    const slaRes = await request(server)
      .get('/api/v1/operator/sla-metrics')
      .set('Authorization', `Bearer ${operatorToken}`)
      .expect(200);
    expect(slaRes.body.global.requests).toBeGreaterThanOrEqual(24);
    expect(slaRes.body.global.errors5xx).toBe(0);
    expect(slaRes.body.global.slaStatus).toBe('COMPLIANT');
    expect(Array.isArray(slaRes.body.partners)).toBe(true);
  });
});
