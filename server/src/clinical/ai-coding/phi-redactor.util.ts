import type { PrismaService } from '../../prisma/prisma.service';

export const AI_CLINICAL_ASSISTANT_SETTING_KEY =
  'ai.clinical_assistant.enabled';

export interface KnownPatientPhi {
  fullName?: string | null;
  mrn?: string | null;
  nationalId?: string | null;
  identityNumber?: string | null;
  phone?: string | null;
  email?: string | null;
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Checks whether external clinical AI processing is explicitly approved
 * and enabled for the specified hospital. Defaults to fail-closed (false).
 */
export async function isHospitalAiEnabled(
  prisma: Pick<PrismaService, 'systemSetting'> | undefined,
  hospitalId?: number | null,
): Promise<boolean> {
  if (!prisma?.systemSetting || !hospitalId || hospitalId <= 0) {
    return false;
  }

  const setting = await prisma.systemSetting.findUnique({
    where: {
      hospitalId_key: {
        hospitalId,
        key: AI_CLINICAL_ASSISTANT_SETTING_KEY,
      },
    },
    select: { value: true },
  });

  return setting?.value?.trim().toLowerCase() === 'true';
}

/**
 * Redacts direct patient identifiers (PHI) from free-text clinical notes or
 * demographics before sending prompts to any external AI provider.
 */
export function redactClinicalPhi(
  text: string,
  knownPhi?: KnownPatientPhi | null,
): string {
  if (!text) return '';

  let sanitized = text;

  const knownTokens = [
    knownPhi?.fullName,
    knownPhi?.mrn,
    knownPhi?.nationalId,
    knownPhi?.identityNumber,
    knownPhi?.phone,
    knownPhi?.email,
  ]
    .map((val) => val?.trim())
    .filter((val): val is string => Boolean(val && val.length >= 3))
    .sort((a, b) => b.length - a.length);

  for (const token of knownTokens) {
    sanitized = sanitized.replace(
      new RegExp(escapeRegExp(token), 'gi'),
      '[REDACTED_PHI]',
    );
  }

  // Strip email addresses
  sanitized = sanitized.replace(
    /\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/gi,
    '[REDACTED_EMAIL]',
  );

  // Strip MRN tags (e.g. MRN-2026-1001, MRN: 12345)
  sanitized = sanitized.replace(
    /\b(?:MRN|NB)[-#:\s]*[A-Z0-9-]{3,}\b/gi,
    '[REDACTED_MRN]',
  );

  // Strip Libyan / international phone numbers (+218..., 00218..., 09X..., 8-15 digit phone chains)
  sanitized = sanitized.replace(
    /(?:\+218|00218|\+?0?9[1-5])[-.\s]?\d{2,3}[-.\s]?\d{4,7}/g,
    '[REDACTED_PHONE]',
  );

  // Strip long national ID / passport / identity sequences (10-14 digits)
  sanitized = sanitized.replace(/\b\d{10,14}\b/g, '[REDACTED_ID]');

  // Strip explicit DOB markers (Arabic & English)
  sanitized = sanitized.replace(
    /(?:DOB|Date of Birth|تاريخ\s+الميلاد)\s*[:：]?\s*\d{1,4}[/-]\d{1,2}[/-]\d{1,4}/gi,
    '[REDACTED_DOB]',
  );

  return sanitized;
}
