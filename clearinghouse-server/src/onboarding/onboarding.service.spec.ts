import { BadRequestException } from '@nestjs/common';
import { ActorType, ConformanceRunStatus, UserRole } from '@prisma/client';
import { createHmac } from 'node:crypto';
import type { AuditChainService } from '../audit/audit-chain.service';
import type { ClearinghouseJwtPayload } from '../auth/auth.types';
import { FhirR4Service } from '../fhir/fhir-r4.service';
import type { PrismaService } from '../prisma/prisma.service';
import { OnboardingService } from './onboarding.service';

describe('OnboardingService (Phase 29 Conformance & Certification)', () => {
  const fhir = new FhirR4Service();
  const auditChain = {
    appendInTransaction: jest.fn().mockResolvedValue({}),
  } as unknown as AuditChainService;

  const operatorActor: ClearinghouseJwtPayload = {
    sub: 1,
    authKind: 'USER',
    actorType: ActorType.CLEARINGHOUSE_OPERATOR,
    role: UserRole.OPERATOR_ADMIN,
    scopes: ['operator:all'],
  };

  it('passes all 7 automated conformance checks with golden fixtures and valid HMAC', async () => {
    const prisma = {} as PrismaService;
    const service = new OnboardingService(prisma, fhir, auditChain);

    const payload = '{"event":"claim.adjudicated"}';
    const secret = 'synthetic-webhook-secret';
    const signatureHex = createHmac('sha256', secret)
      .update(payload, 'utf8')
      .digest('hex');

    const report = await service.runConformanceSuite({
      webhookHmacSample: { payload, secret, signatureHex },
      mtlsSubjectDn: 'CN=ext-his-01.nchic.ly,O=External Clinic',
    });

    expect(report.persisted).toBe(false);
    expect(report.status).toBe(ConformanceRunStatus.PASSED);
    expect(report.totalChecks).toBe(7);
    expect(report.passedChecks).toBe(7);
    expect(report.failedChecks).toBe(0);
    expect(report.readyForCertification).toBe(true);
  });

  it('fails CONF-01 on invalid Claim and CONF-07 on tampered HMAC or malformed mTLS DN', async () => {
    const prisma = {} as PrismaService;
    const service = new OnboardingService(prisma, fhir, auditChain);

    const report = await service.runConformanceSuite({
      claimPayload: { resourceType: 'Claim', status: 'draft' },
      webhookHmacSample: {
        payload: '{"event":"claim.adjudicated"}',
        secret: 'synthetic-webhook-secret',
        signatureHex: '0'.repeat(64),
      },
    });

    expect(report.status).toBe(ConformanceRunStatus.FAILED);
    expect(report.readyForCertification).toBe(false);
    expect(report.checks.find((c) => c.id === 'CONF-01')?.passed).toBe(false);
    expect(report.checks.find((c) => c.id === 'CONF-07')?.passed).toBe(false);
    expect(
      report.checks.find((c) => c.id === 'CONF-07')?.errorCodes,
    ).toContain('NCHIC-ERR-012');
  });

  it('refuses to certify an application before passing automated conformance', async () => {
    const prisma = {
      partnerOnboardingApplication: {
        findUnique: jest.fn().mockResolvedValue({
          id: 9,
          applicationNumber: 'ONB-LY-2026-0001',
          conformanceRuns: [],
        }),
      },
    } as unknown as PrismaService;

    const service = new OnboardingService(prisma, fhir, auditChain);
    await expect(
      service.certifyApplication(operatorActor, 9, {}),
    ).rejects.toThrow(BadRequestException);
  });
});
