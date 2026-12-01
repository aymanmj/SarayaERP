import { ForbiddenException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { BillingService } from '../../billing/billing.service';
import { VaultService } from '../../common/vault/vault.service';
import { PriceListsService } from '../../price-lists/price-lists.service';
import type { PrismaService } from '../../prisma/prisma.service';
import { ServicesService } from '../../services/services.service';
import { AiCodingService } from './ai-coding.service';
import { FollowUpListener } from './follow-up.listener';
import {
  AI_CLINICAL_ASSISTANT_SETTING_KEY,
  isHospitalAiEnabled,
  redactClinicalPhi,
} from './phi-redactor.util';

describe('AI Clinical Privacy Governance & PHI Redaction', () => {
  const originalAllowLive = process.env.ALLOW_LIVE_AI_IN_TESTS;

  afterEach(() => {
    if (originalAllowLive === undefined) {
      delete process.env.ALLOW_LIVE_AI_IN_TESTS;
    } else {
      process.env.ALLOW_LIVE_AI_IN_TESTS = originalAllowLive;
    }
  });

  it('fails closed when hospital setting is absent or not explicitly true', async () => {
    const findUnique = jest.fn().mockResolvedValue(null);
    const prisma = {
      systemSetting: { findUnique },
    } as unknown as PrismaService;

    await expect(isHospitalAiEnabled(prisma, 1)).resolves.toBe(false);
    expect(findUnique).toHaveBeenCalledWith({
      where: {
        hospitalId_key: {
          hospitalId: 1,
          key: AI_CLINICAL_ASSISTANT_SETTING_KEY,
        },
      },
      select: { value: true },
    });

    findUnique.mockResolvedValueOnce({ value: 'false' });
    await expect(isHospitalAiEnabled(prisma, 1)).resolves.toBe(false);

    findUnique.mockResolvedValueOnce({ value: 'true' });
    await expect(isHospitalAiEnabled(prisma, 1)).resolves.toBe(true);
  });

  it('strips direct PHI identifiers from clinical text before external AI calls', () => {
    const raw =
      'Patient سالم محمد عمر (MRN-2026-1001), ID 119900223344, DOB: 1985-04-12, phone +218912345678, salem@example.ly — schedule MRI brain in 2 weeks.';
    const redacted = redactClinicalPhi(raw, {
      fullName: 'سالم محمد عمر',
      mrn: 'MRN-2026-1001',
      nationalId: '119900223344',
      phone: '+218912345678',
      email: 'salem@example.ly',
    });

    expect(redacted).not.toContain('سالم محمد عمر');
    expect(redacted).not.toContain('MRN-2026-1001');
    expect(redacted).not.toContain('119900223344');
    expect(redacted).not.toContain('1985-04-12');
    expect(redacted).not.toContain('+218912345678');
    expect(redacted).not.toContain('salem@example.ly');
    expect(redacted).toContain('schedule MRI brain in 2 weeks');
  });

  it('blocks FollowUpListener and AiCodingService when per-hospital AI gate is disabled, and redacts PHI when enabled', async () => {
    process.env.ALLOW_LIVE_AI_IN_TESTS = 'true';

    const extractFollowUpPlan = jest
      .fn<Promise<[]>, [string, number?]>()
      .mockResolvedValue([]);
    const prismaMock = {
      systemSetting: {
        findUnique: jest.fn().mockResolvedValue(null),
      },
      patient: {
        findFirst: jest.fn().mockResolvedValue({
          fullName: 'سالم علي',
          mrn: 'MRN-4455',
          nationalId: '123456789012',
          identityNumber: null,
          phone: '0911234567',
          email: null,
        }),
      },
      user: { findMany: jest.fn().mockResolvedValue([]) },
    };

    const listener = new FollowUpListener(
      { extractFollowUpPlan } as unknown as AiCodingService,
      prismaMock as unknown as PrismaService,
    );

    await listener.handlePlanSaved({
      noteId: 10,
      encounterId: 20,
      patientId: 30,
      hospitalId: 2,
      planText: 'Follow up سالم علي MRN-4455 in 7 days',
      createdById: 9,
    });
    expect(extractFollowUpPlan).not.toHaveBeenCalled();

    prismaMock.systemSetting.findUnique.mockResolvedValueOnce({
      value: 'true',
    });
    await listener.handlePlanSaved({
      noteId: 10,
      encounterId: 20,
      patientId: 30,
      hospitalId: 2,
      planText:
        'Follow up سالم علي (MRN-4455, 123456789012, 0911234567) for HbA1c in 2 weeks.',
      createdById: 9,
    });
    expect(extractFollowUpPlan).toHaveBeenCalledTimes(1);
    const forwardedText = extractFollowUpPlan.mock.calls[0][0];
    expect(forwardedText).not.toContain('سالم علي');
    expect(forwardedText).not.toContain('MRN-4455');
    expect(forwardedText).not.toContain('123456789012');
    expect(forwardedText).not.toContain('0911234567');
    expect(forwardedText).toContain('HbA1c in 2 weeks');

    const aiService = new AiCodingService(
      { get: jest.fn() } as unknown as ConfigService,
      { getOptionalSecret: jest.fn() } as unknown as VaultService,
      {
        systemSetting: { findUnique: jest.fn().mockResolvedValue(null) },
      } as unknown as PrismaService,
      {} as unknown as PriceListsService,
      {} as unknown as BillingService,
      {} as unknown as ServicesService,
      { emit: jest.fn() } as unknown as EventEmitter2,
    );

    await expect(aiService.suggestCodes('Fever', undefined, 2)).rejects.toThrow(
      ForbiddenException,
    );
  });
});
