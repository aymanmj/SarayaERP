import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import {
  ActorType,
  ConformanceRunStatus,
  OnboardingStatus,
  OutboxStatus,
  Prisma,
} from '@prisma/client';
import { AuditChainService } from '../audit/audit-chain.service';
import type { ClearinghouseJwtPayload } from '../auth/auth.types';
import { FhirR4Service } from '../fhir/fhir-r4.service';
import { NCHIC_IG_VERSION } from '../fhir/libya-national-profiles';
import { PrismaService } from '../prisma/prisma.service';
import type {
  CertifyApplicationDto,
  RejectApplicationDto,
  RunConformanceSuiteDto,
  SubmitOnboardingApplicationDto,
  TriggerRecertificationDto,
} from './onboarding.dto';

export interface ConformanceCheckResult {
  id: string;
  titleAr: string;
  titleEn: string;
  passed: boolean;
  errorCodes: string[];
  details: string;
}

export interface ConformanceSuiteSummary {
  runCode: string;
  applicationNumber: string | null;
  persisted: boolean;
  igVersion: string;
  status: ConformanceRunStatus;
  totalChecks: number;
  passedChecks: number;
  failedChecks: number;
  readyForCertification: boolean;
  checks: ConformanceCheckResult[];
}

const MTLS_DN_PATTERN = /(?:^|,)\s*CN\s*=\s*[^,]+/i;

function extractErrorCodes(outcome: {
  issue: Array<{
    severity: string;
    details?: { coding?: Array<{ code: string }> };
  }>;
}): string[] {
  return outcome.issue
    .filter((i) => i.severity === 'error')
    .flatMap((i) => i.details?.coding?.map((c) => c.code) ?? []);
}

function verifyHmacHexConstantTime(
  payload: string,
  secret: string,
  signatureHex: string,
): boolean {
  const cleanSig = signatureHex.trim().toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(cleanSig)) return false;
  const expectedHex = createHmac('sha256', secret)
    .update(payload, 'utf8')
    .digest('hex');
  return timingSafeEqual(
    Buffer.from(cleanSig, 'hex'),
    Buffer.from(expectedHex, 'hex'),
  );
}

@Injectable()
export class OnboardingService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly fhir: FhirR4Service,
    private readonly auditChain: AuditChainService,
  ) {}

  async submitApplication(dto: SubmitOnboardingApplicationDto) {
    if (
      dto.partnerType !== ActorType.PROVIDER &&
      dto.partnerType !== ActorType.PAYER
    ) {
      throw new BadRequestException(
        'partnerType must be PROVIDER or PAYER — نوع الشريك يجب أن يكون مقدم خدمة أو ضامنًا',
      );
    }

    const year = new Date().getUTCFullYear();
    const suffix = randomBytes(4).toString('hex').toUpperCase();
    const applicationNumber = `ONB-LY-${year}-${suffix}`;

    const created = await this.prisma.partnerOnboardingApplication.create({
      data: {
        applicationNumber,
        partnerType: dto.partnerType,
        organizationCode: dto.organizationCode.trim().toUpperCase(),
        nameAr: dto.nameAr.trim(),
        nameEn: dto.nameEn.trim(),
        hisVendorName: dto.hisVendorName.trim(),
        licenseNumber: dto.licenseNumber.trim(),
        contactName: dto.contactName.trim(),
        contactEmail: dto.contactEmail.trim().toLowerCase(),
        contactPhone: dto.contactPhone.trim(),
        webhookUrl: dto.webhookUrl?.trim() || null,
        mtlsSubjectDn: dto.mtlsSubjectDn?.trim() || null,
        targetIgVersion: dto.targetIgVersion?.trim() || NCHIC_IG_VERSION,
        status: OnboardingStatus.SUBMITTED,
      },
    });

    return {
      id: created.id,
      applicationNumber: created.applicationNumber,
      partnerType: created.partnerType,
      organizationCode: created.organizationCode,
      nameAr: created.nameAr,
      nameEn: created.nameEn,
      hisVendorName: created.hisVendorName,
      targetIgVersion: created.targetIgVersion,
      status: created.status,
      createdAt: created.createdAt,
    };
  }

  async getApplicationStatus(applicationNumber: string) {
    const app = await this.prisma.partnerOnboardingApplication.findUnique({
      where: { applicationNumber: applicationNumber.trim() },
      include: {
        conformanceRuns: {
          orderBy: { createdAt: 'desc' },
          take: 5,
        },
      },
    });

    if (!app) {
      throw new NotFoundException(
        `Onboarding application "${applicationNumber}" not found`,
      );
    }

    return {
      id: app.id,
      applicationNumber: app.applicationNumber,
      partnerType: app.partnerType,
      organizationCode: app.organizationCode,
      nameAr: app.nameAr,
      nameEn: app.nameEn,
      hisVendorName: app.hisVendorName,
      targetIgVersion: app.targetIgVersion,
      status: app.status,
      certifiedIgVersion: app.certifiedIgVersion,
      certificateNumber: app.certificateNumber,
      certifiedAt: app.certifiedAt,
      recertificationDueAt: app.recertificationDueAt,
      reviewNotes: app.reviewNotes,
      createdAt: app.createdAt,
      updatedAt: app.updatedAt,
      conformanceRuns: app.conformanceRuns.map((run) => ({
        runCode: run.runCode,
        igVersion: run.igVersion,
        status: run.status,
        totalChecks: run.totalChecks,
        passedChecks: run.passedChecks,
        failedChecks: run.failedChecks,
        checks: run.checksJson,
        createdAt: run.createdAt,
      })),
    };
  }

  async runConformanceSuite(
    dto: RunConformanceSuiteDto,
    executedByActor = 'SANDBOX_DEVELOPER',
  ): Promise<ConformanceSuiteSummary> {
    let linkedApp: {
      id: number;
      applicationNumber: string;
      status: OnboardingStatus;
      mtlsSubjectDn: string | null;
    } | null = null;

    if (dto.applicationNumber?.trim()) {
      linkedApp = await this.prisma.partnerOnboardingApplication.findUnique({
        where: { applicationNumber: dto.applicationNumber.trim() },
        select: {
          id: true,
          applicationNumber: true,
          status: true,
          mtlsSubjectDn: true,
        },
      });
      if (!linkedApp) {
        throw new NotFoundException(
          `Onboarding application "${dto.applicationNumber}" not found`,
        );
      }
    }

    const checks: ConformanceCheckResult[] = [];

    // CONF-01: Valid Claim
    const claimPayload =
      dto.claimPayload ?? this.fhir.getExampleByName('claim-valid')!.resource;
    const claimOutcome = this.fhir.validateResource(claimPayload);
    const claimErrors = extractErrorCodes(claimOutcome);
    checks.push({
      id: 'CONF-01',
      titleAr: 'مطابقة مطالبة التأمين (LibyaNationalClaim)',
      titleEn: 'LibyaNationalClaim profile validation',
      passed: claimErrors.length === 0,
      errorCodes: claimErrors,
      details:
        claimErrors.length === 0
          ? 'Valid Claim conforming to LibyaNationalClaim'
          : `Claim failed validation: ${claimErrors.join(', ')}`,
    });

    // CONF-02: Valid PreAuth
    const preAuthPayload =
      dto.preAuthPayload ??
      this.fhir.getExampleByName('preauth-valid')!.resource;
    const preAuthOutcome = this.fhir.validateResource(preAuthPayload);
    const preAuthErrors = extractErrorCodes(preAuthOutcome);
    checks.push({
      id: 'CONF-02',
      titleAr: 'مطابقة طلب الموافقة المسبقة (LibyaNationalPreAuth)',
      titleEn: 'LibyaNationalPreAuth profile validation',
      passed: preAuthErrors.length === 0,
      errorCodes: preAuthErrors,
      details:
        preAuthErrors.length === 0
          ? 'Valid Pre-Authorization conforming to LibyaNationalPreAuth'
          : `PreAuth failed validation: ${preAuthErrors.join(', ')}`,
    });

    // CONF-03: Valid Coverage
    const coveragePayload =
      dto.coveragePayload ??
      this.fhir.getExampleByName('coverage-valid')!.resource;
    const coverageOutcome = this.fhir.validateResource(coveragePayload);
    const coverageErrors = extractErrorCodes(coverageOutcome);
    checks.push({
      id: 'CONF-03',
      titleAr: 'مطابقة وثيقة التغطية (LibyaNationalCoverage)',
      titleEn: 'LibyaNationalCoverage profile validation',
      passed: coverageErrors.length === 0,
      errorCodes: coverageErrors,
      details:
        coverageErrors.length === 0
          ? 'Valid Coverage conforming to LibyaNationalCoverage'
          : `Coverage failed validation: ${coverageErrors.join(', ')}`,
    });

    // CONF-04: Negative test — sum mismatch must trigger NCHIC-ERR-005
    const badSumPayload = this.fhir.getExampleByName(
      'claim-invalid-sum-mismatch',
    )!.resource;
    const badSumCodes = extractErrorCodes(
      this.fhir.validateResource(badSumPayload),
    );
    const caughtSumMismatch = badSumCodes.includes('NCHIC-ERR-005');
    checks.push({
      id: 'CONF-04',
      titleAr: 'التحقق السلبي: كشف عدم توازن مجموع بنود المطالبة',
      titleEn: 'Negative check: Claim sum mismatch rejection (NCHIC-ERR-005)',
      passed: caughtSumMismatch,
      errorCodes: caughtSumMismatch ? [] : ['NCHIC-ERR-005'],
      details: caughtSumMismatch
        ? 'Validator correctly rejected mismatched Claim total with NCHIC-ERR-005'
        : 'Validator failed to emit NCHIC-ERR-005',
    });

    // CONF-05: Negative test — invalid ICD-10 must trigger NCHIC-ERR-003
    const badIcdPayload = this.fhir.getExampleByName(
      'claim-invalid-icd10',
    )!.resource;
    const badIcdCodes = extractErrorCodes(
      this.fhir.validateResource(badIcdPayload),
    );
    const caughtBadIcd = badIcdCodes.includes('NCHIC-ERR-003');
    checks.push({
      id: 'CONF-05',
      titleAr: 'التحقق السلبي: كشف رمز التشخيص ICD-10 غير الصالح',
      titleEn: 'Negative check: Invalid ICD-10 rejection (NCHIC-ERR-003)',
      passed: caughtBadIcd,
      errorCodes: caughtBadIcd ? [] : ['NCHIC-ERR-003'],
      details: caughtBadIcd
        ? 'Validator correctly rejected invalid ICD-10 code with NCHIC-ERR-003'
        : 'Validator failed to emit NCHIC-ERR-003',
    });

    // CONF-06: ERA balance + Communication attachment SHA-256 integrity
    const eraPayload =
      dto.paymentReconciliationPayload ??
      this.fhir.getExampleByName('payment-reconciliation-valid')!.resource;
    const commPayload =
      dto.communicationPayload ??
      this.fhir.getExampleByName('communication-response-valid')!.resource;
    const eraErrors = extractErrorCodes(this.fhir.validateResource(eraPayload));
    const commErrors = extractErrorCodes(
      this.fhir.validateResource(commPayload),
    );
    const conf06Errors = [...eraErrors, ...commErrors];
    checks.push({
      id: 'CONF-06',
      titleAr: 'توازن التسوية المالية ERA وسلامة بصمة مرفقات الاستيضاح (SHA-256)',
      titleEn: 'PaymentReconciliation balance & Communication SHA-256 check',
      passed: conf06Errors.length === 0,
      errorCodes: conf06Errors,
      details:
        conf06Errors.length === 0
          ? 'PaymentReconciliation and Communication passed national validation'
          : `Failed validation: ${conf06Errors.join(', ')}`,
    });

    // CONF-07: Transport security (HMAC-SHA256 sample OR valid mTLS Subject DN)
    const dnCandidate = (
      dto.mtlsSubjectDn ??
      linkedApp?.mtlsSubjectDn ??
      ''
    ).trim();
    let conf07Passed = true;
    let conf07Errors: string[] = [];
    let conf07Details =
      'Sandbox dry-run passed (no transport credentials supplied; verify HMAC/mTLS before production cutover)';

    if (dto.webhookHmacSample) {
      const ok = verifyHmacHexConstantTime(
        dto.webhookHmacSample.payload,
        dto.webhookHmacSample.secret,
        dto.webhookHmacSample.signatureHex,
      );
      if (!ok) {
        conf07Passed = false;
        conf07Errors = ['NCHIC-ERR-012'];
        conf07Details =
          'Webhook HMAC-SHA256 signature verification failed (timing-safe comparison mismatch)';
      } else {
        conf07Details = 'Webhook HMAC-SHA256 signature verified successfully';
      }
    }

    if (conf07Passed && dnCandidate) {
      if (!MTLS_DN_PATTERN.test(dnCandidate)) {
        conf07Passed = false;
        conf07Errors = ['NCHIC-ERR-012'];
        conf07Details = `Invalid mTLS Subject DN format "${dnCandidate}" (must contain CN=...)`;
      } else if (!dto.webhookHmacSample) {
        conf07Details = `mTLS Subject DN syntax verified (${dnCandidate})`;
      }
    }

    checks.push({
      id: 'CONF-07',
      titleAr: 'التحقق الأمني للنقل (توقيع HMAC-SHA256 أو شهادة mTLS DN)',
      titleEn: 'Transport security verification (HMAC-SHA256 / mTLS Subject DN)',
      passed: conf07Passed,
      errorCodes: conf07Errors,
      details: conf07Details,
    });

    const totalChecks = checks.length;
    const passedChecks = checks.filter((c) => c.passed).length;
    const failedChecks = totalChecks - passedChecks;
    const status =
      failedChecks === 0
        ? ConformanceRunStatus.PASSED
        : ConformanceRunStatus.FAILED;
    const runCode = `CONF-${new Date().getUTCFullYear()}-${randomBytes(4).toString('hex').toUpperCase()}`;

    if (linkedApp) {
      await this.prisma.$transaction(async (tx) => {
        await tx.conformanceTestRun.create({
          data: {
            runCode,
            applicationId: linkedApp.id,
            igVersion: NCHIC_IG_VERSION,
            status,
            totalChecks,
            passedChecks,
            failedChecks,
            checksJson: checks as unknown as Prisma.InputJsonValue,
            executedByActor,
          },
        });
        if (
          linkedApp.status === OnboardingStatus.SUBMITTED ||
          linkedApp.status === OnboardingStatus.RECERTIFICATION_REQUIRED
        ) {
          await tx.partnerOnboardingApplication.update({
            where: { id: linkedApp.id },
            data: { status: OnboardingStatus.IN_CONFORMANCE },
          });
        }
      });
    }

    return {
      runCode,
      applicationNumber: linkedApp?.applicationNumber ?? null,
      persisted: Boolean(linkedApp),
      igVersion: NCHIC_IG_VERSION,
      status,
      totalChecks,
      passedChecks,
      failedChecks,
      readyForCertification: failedChecks === 0,
      checks,
    };
  }

  async listApplications(status?: OnboardingStatus) {
    return this.prisma.partnerOnboardingApplication.findMany({
      where: status ? { status } : undefined,
      include: {
        providerOrg: { select: { id: true, code: true, nameAr: true } },
        payerOrg: { select: { id: true, code: true, nameAr: true } },
        conformanceRuns: {
          orderBy: { createdAt: 'desc' },
          take: 1,
        },
      },
      orderBy: { createdAt: 'desc' },
    });
  }

  async certifyApplication(
    actor: ClearinghouseJwtPayload,
    applicationId: number,
    dto: CertifyApplicationDto,
  ) {
    const app = await this.prisma.partnerOnboardingApplication.findUnique({
      where: { id: applicationId },
      include: {
        conformanceRuns: {
          where: {
            igVersion: NCHIC_IG_VERSION,
            status: ConformanceRunStatus.PASSED,
          },
          orderBy: { createdAt: 'desc' },
          take: 1,
        },
      },
    });

    if (!app) {
      throw new NotFoundException(
        `Onboarding application #${applicationId} not found`,
      );
    }

    if (app.conformanceRuns.length === 0) {
      throw new BadRequestException(
        `Cannot certify before passing automated conformance suite for IG v${NCHIC_IG_VERSION} — لا يمكن إصدار الشهادة قبل اجتياز اختبارات المطابقة الآلية`,
      );
    }

    const now = new Date();
    const recertificationDueAt = new Date(
      now.getTime() + 365 * 24 * 60 * 60 * 1000,
    );
    const certificateNumber =
      app.certificateNumber ||
      `NCHIC-CERT-${now.getUTCFullYear()}-${randomBytes(4).toString('hex').toUpperCase()}`;

    return this.prisma.$transaction(async (tx) => {
      const updated = await tx.partnerOnboardingApplication.update({
        where: { id: applicationId },
        data: {
          status: OnboardingStatus.CERTIFIED,
          certifiedIgVersion: NCHIC_IG_VERSION,
          certificateNumber,
          certifiedAt: now,
          recertificationDueAt,
          reviewNotes: dto.reviewNotes?.trim() || app.reviewNotes,
          providerOrgId: dto.providerOrgId ?? app.providerOrgId,
          payerOrgId: dto.payerOrgId ?? app.payerOrgId,
          reviewedByUserId: typeof actor.sub === 'number' ? actor.sub : null,
        },
      });

      await this.auditChain.appendInTransaction(tx, {
        actorType: actor.actorType,
        actorUserId: typeof actor.sub === 'number' ? actor.sub : null,
        actorClientId: actor.clientId ?? null,
        providerOrgId: updated.providerOrgId,
        payerOrgId: updated.payerOrgId,
        action: 'PARTNER_CERTIFIED',
        entityType: 'PartnerOnboardingApplication',
        entityId: updated.id,
        details: {
          applicationNumber: updated.applicationNumber,
          certificateNumber: updated.certificateNumber,
          certifiedIgVersion: updated.certifiedIgVersion,
          conformanceRunCode: app.conformanceRuns[0].runCode,
        },
      });

      return updated;
    });
  }

  async rejectApplication(
    actor: ClearinghouseJwtPayload,
    applicationId: number,
    dto: RejectApplicationDto,
  ) {
    const existing = await this.prisma.partnerOnboardingApplication.findUnique({
      where: { id: applicationId },
    });
    if (!existing) {
      throw new NotFoundException(
        `Onboarding application #${applicationId} not found`,
      );
    }

    return this.prisma.$transaction(async (tx) => {
      const updated = await tx.partnerOnboardingApplication.update({
        where: { id: applicationId },
        data: {
          status: OnboardingStatus.REJECTED,
          reviewNotes: dto.reviewNotes.trim(),
          reviewedByUserId: typeof actor.sub === 'number' ? actor.sub : null,
        },
      });

      await this.auditChain.appendInTransaction(tx, {
        actorType: actor.actorType,
        actorUserId: typeof actor.sub === 'number' ? actor.sub : null,
        actorClientId: actor.clientId ?? null,
        providerOrgId: updated.providerOrgId,
        payerOrgId: updated.payerOrgId,
        action: 'PARTNER_ONBOARDING_REJECTED',
        entityType: 'PartnerOnboardingApplication',
        entityId: updated.id,
        details: {
          applicationNumber: updated.applicationNumber,
          reviewNotes: updated.reviewNotes,
        },
      });

      return updated;
    });
  }

  async triggerRecertificationForOutdated(
    actor: ClearinghouseJwtPayload,
    dto: TriggerRecertificationDto,
  ) {
    const newVersion = dto.newIgVersion.trim();
    return this.prisma.$transaction(async (tx) => {
      const result = await tx.partnerOnboardingApplication.updateMany({
        where: {
          status: OnboardingStatus.CERTIFIED,
          OR: [
            { certifiedIgVersion: null },
            { certifiedIgVersion: { not: newVersion } },
          ],
        },
        data: {
          status: OnboardingStatus.RECERTIFICATION_REQUIRED,
          targetIgVersion: newVersion,
          reviewNotes:
            dto.reason?.trim() ||
            `Recertification required for IG v${newVersion}`,
        },
      });

      await this.auditChain.appendInTransaction(tx, {
        actorType: actor.actorType,
        actorUserId: typeof actor.sub === 'number' ? actor.sub : null,
        actorClientId: actor.clientId ?? null,
        action: 'PARTNER_RECERTIFICATION_TRIGGERED',
        entityType: 'PartnerOnboardingApplication',
        entityId: 0,
        details: {
          newIgVersion: newVersion,
          affectedCount: result.count,
          reason: dto.reason?.trim() || null,
        },
      });

      return {
        newIgVersion: newVersion,
        affectedCount: result.count,
      };
    });
  }

  async getPartnerConnectionHealth() {
    const [providers, payers, outboxGroups, applications] = await Promise.all([
      this.prisma.providerOrganization.findMany({
        include: {
          integrationClients: {
            where: { isActive: true },
            select: { id: true, clientId: true },
          },
        },
        orderBy: { code: 'asc' },
      }),
      this.prisma.payerOrganization.findMany({
        include: {
          integrationClients: {
            where: { isActive: true },
            select: { id: true, clientId: true },
          },
        },
        orderBy: { code: 'asc' },
      }),
      this.prisma.outboxDelivery.groupBy({
        by: ['targetActorType', 'targetOrgId', 'status'],
        _count: { _all: true },
      }),
      this.prisma.partnerOnboardingApplication.findMany({
        orderBy: { updatedAt: 'desc' },
        select: {
          partnerType: true,
          organizationCode: true,
          providerOrgId: true,
          payerOrgId: true,
          status: true,
          certifiedIgVersion: true,
          certificateNumber: true,
        },
      }),
    ]);

    const countOutbox = (
      actorType: ActorType,
      orgId: number,
      statuses: OutboxStatus[],
    ) =>
      outboxGroups
        .filter(
          (g) =>
            g.targetActorType === actorType &&
            g.targetOrgId === orgId &&
            statuses.includes(g.status),
        )
        .reduce((sum, g) => sum + g._count._all, 0);

    const resolveCertification = (
      actorType: ActorType,
      orgId: number,
      orgCode: string,
    ) => {
      const matched = applications.find(
        (a) =>
          (actorType === ActorType.PROVIDER && a.providerOrgId === orgId) ||
          (actorType === ActorType.PAYER && a.payerOrgId === orgId) ||
          (a.partnerType === actorType &&
            a.organizationCode.toUpperCase() === orgCode.toUpperCase()),
      );
      return {
        certificationStatus: matched?.status ?? 'UNCERTIFIED',
        certifiedIgVersion: matched?.certifiedIgVersion ?? null,
        certificateNumber: matched?.certificateNumber ?? null,
      };
    };

    return {
      igVersion: NCHIC_IG_VERSION,
      generatedAt: new Date().toISOString(),
      providers: providers.map((p) => ({
        id: p.id,
        code: p.code,
        nameAr: p.nameAr,
        nameEn: p.nameEn,
        hisVendor: p.hisVendor,
        isActive: p.isActive,
        activeClientCount: p.integrationClients.length,
        hasWebhookUrl: Boolean(p.webhookUrl),
        hasMtlsSubjectDn: Boolean(p.mtlsSubjectDn),
        outbox: {
          delivered: countOutbox(ActorType.PROVIDER, p.id, [
            OutboxStatus.DELIVERED,
            OutboxStatus.ACKNOWLEDGED,
          ]),
          retrying: countOutbox(ActorType.PROVIDER, p.id, [
            OutboxStatus.RETRY_SCHEDULED,
          ]),
          deadLetter: countOutbox(ActorType.PROVIDER, p.id, [
            OutboxStatus.DEAD_LETTER,
          ]),
          awaitingPoll: countOutbox(ActorType.PROVIDER, p.id, [
            OutboxStatus.AWAITING_POLL,
          ]),
        },
        ...resolveCertification(ActorType.PROVIDER, p.id, p.code),
      })),
      payers: payers.map((p) => ({
        id: p.id,
        code: p.code,
        nameAr: p.nameAr,
        nameEn: p.nameEn,
        payerType: p.payerType,
        isActive: p.isActive,
        activeClientCount: p.integrationClients.length,
        hasWebhookUrl: Boolean(p.webhookUrl),
        hasMtlsSubjectDn: Boolean(p.mtlsSubjectDn),
        outbox: {
          delivered: countOutbox(ActorType.PAYER, p.id, [
            OutboxStatus.DELIVERED,
            OutboxStatus.ACKNOWLEDGED,
          ]),
          retrying: countOutbox(ActorType.PAYER, p.id, [
            OutboxStatus.RETRY_SCHEDULED,
          ]),
          deadLetter: countOutbox(ActorType.PAYER, p.id, [
            OutboxStatus.DEAD_LETTER,
          ]),
          awaitingPoll: countOutbox(ActorType.PAYER, p.id, [
            OutboxStatus.AWAITING_POLL,
          ]),
        },
        ...resolveCertification(ActorType.PAYER, p.id, p.code),
      })),
    };
  }
}
