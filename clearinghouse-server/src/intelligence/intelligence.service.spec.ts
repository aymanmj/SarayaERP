import { BadRequestException } from '@nestjs/common';
import {
  ActorType,
  FraudAlertStatus,
  FraudRuleType,
  UserRole,
} from '@prisma/client';
import type { AuditChainService } from '../audit/audit-chain.service';
import type { ClearinghouseJwtPayload } from '../auth/auth.types';
import type { PrismaService } from '../prisma/prisma.service';
import { IntelligenceService } from './intelligence.service';

describe('IntelligenceService (Phase 30 Fraud Detection & Oversight)', () => {
  const operatorActor: ClearinghouseJwtPayload = {
    sub: 1,
    authKind: 'USER',
    actorType: ActorType.CLEARINGHOUSE_OPERATOR,
    role: UserRole.OPERATOR_ADMIN,
    scopes: ['operator:all'],
  };

  it('detects duplicate claims, amount outliers, and repeated service frequency idempotently', async () => {
    const now = Date.now();
    const claims = [
      {
        id: 1,
        claimNumber: 'CLM-1',
        batchId: 10,
        providerOrgId: 1,
        payerOrgId: 2,
        policyId: 5,
        icd10Code: 'E11.9',
        serviceCodes: ['LAB-A1C'],
        claimedAmount: '100.000',
        status: 'APPROVED',
        createdAt: new Date(now - 3 * 86_400_000),
      },
      {
        id: 2,
        claimNumber: 'CLM-2',
        batchId: 10,
        providerOrgId: 1,
        payerOrgId: 2,
        policyId: 5,
        icd10Code: 'E11.9',
        serviceCodes: ['LAB-A1C'],
        claimedAmount: '100.000',
        status: 'APPROVED',
        createdAt: new Date(now - 2 * 86_400_000),
      },
      {
        id: 3,
        claimNumber: 'CLM-3',
        batchId: 11,
        providerOrgId: 1,
        payerOrgId: 2,
        policyId: 5,
        icd10Code: 'E11.9',
        serviceCodes: ['LAB-A1C'],
        claimedAmount: '6000.000',
        status: 'RECEIVED',
        createdAt: new Date(now - 86_400_000),
      },
    ];

    const created: Array<{ dedupeKey: string; ruleType: FraudRuleType }> = [];
    const prisma = {
      claimEnvelope: { findMany: jest.fn().mockResolvedValue(claims) },
      claimBatchEnvelope: { findMany: jest.fn().mockResolvedValue([]) },
      fraudAlert: {
        findMany: jest.fn().mockImplementation(() =>
          Promise.resolve(created.map((c) => ({ dedupeKey: c.dedupeKey }))),
        ),
        createMany: jest.fn().mockImplementation(({ data }) => {
          created.push(...data);
          return Promise.resolve({ count: data.length });
        }),
      },
      $transaction: jest.fn((cb: (tx: unknown) => Promise<unknown>) =>
        cb(prisma),
      ),
    } as unknown as PrismaService;

    const auditChain = {
      appendInTransaction: jest.fn().mockResolvedValue({}),
    } as unknown as AuditChainService;

    const service = new IntelligenceService(prisma, auditChain);
    const first = await service.runFraudScan(operatorActor);
    expect(first.lookbackDays).toBe(90);
    expect(typeof first.lookbackFrom).toBe('string');
    const findManyCalls = (prisma.claimEnvelope.findMany as jest.Mock).mock
      .calls as [{ where?: { createdAt?: { gte?: Date } } }];
    expect(findManyCalls[0][0].where?.createdAt?.gte).toBeInstanceOf(Date);
    expect(first.newAlertsCreated).toBeGreaterThanOrEqual(3);
    expect(first.alertsByRule.DUPLICATE_CLAIM).toBeGreaterThanOrEqual(1);
    expect(first.alertsByRule.AMOUNT_OUTLIER).toBe(1);
    expect(first.alertsByRule.SERVICE_FREQUENCY).toBe(1);

    // Second scan creates zero duplicate alerts due to deterministic dedupeKey
    const second = await service.runFraudScan(operatorActor);
    expect(second.newAlertsCreated).toBe(0);
    expect(second.existingAlertsMatched).toBe(first.newAlertsCreated);
  });

  it('requires resolutionNotes when confirming or resolving a fraud alert', async () => {
    const prisma = {
      fraudAlert: {
        findUnique: jest.fn().mockResolvedValue({
          id: 42,
          alertCode: 'FRD-2026-0042',
          status: FraudAlertStatus.OPEN,
          resolutionNotes: null,
          assignedToUserId: null,
          providerOrgId: 1,
          payerOrgId: 2,
        }),
      },
    } as unknown as PrismaService;

    const auditChain = {
      appendInTransaction: jest.fn().mockResolvedValue({}),
    } as unknown as AuditChainService;

    const service = new IntelligenceService(prisma, auditChain);
    await expect(
      service.updateFraudAlert(operatorActor, 42, {
        status: FraudAlertStatus.CONFIRMED_FRAUD,
        resolutionNotes: '   ',
      }),
    ).rejects.toThrow(BadRequestException);
  });
});
