export interface HospitalIdentityRecord {
  name?: string | null;
  nameAr?: string | null;
  nameEn?: string | null;
  displayName?: string | null;
  displayNameAr?: string | null;
  displayNameEn?: string | null;
  legalName?: string | null;
  legalNameAr?: string | null;
  legalNameEn?: string | null;
  addressLine1?: string | null;
  addressLine1Ar?: string | null;
  addressLine1En?: string | null;
  addressLine2?: string | null;
  city?: string | null;
}

/**
 * Resolves the facility display name without falling back to any hardcoded brand name.
 */
export function resolveHospitalDisplayName(
  hospital?: HospitalIdentityRecord | null,
  lang: 'ar' | 'en' = 'ar',
): string {
  if (!hospital) return '';
  const candidates =
    lang === 'en'
      ? [
          hospital.displayNameEn,
          hospital.nameEn,
          hospital.displayName,
          hospital.name,
          hospital.displayNameAr,
          hospital.nameAr,
        ]
      : [
          hospital.displayNameAr,
          hospital.nameAr,
          hospital.displayName,
          hospital.name,
        ];
  for (const value of candidates) {
    if (typeof value === 'string' && value.trim()) {
      return value.trim();
    }
  }
  return '';
}

/**
 * Resolves the formatted facility address for printouts and receipts.
 */
export function resolveHospitalAddress(
  hospital?: HospitalIdentityRecord | null,
  lang: 'ar' | 'en' = 'ar',
): string {
  if (!hospital) return '';
  const line1 =
    lang === 'en'
      ? hospital.addressLine1 || hospital.addressLine1Ar
      : hospital.addressLine1Ar || hospital.addressLine1;

  return [line1, hospital.addressLine2, hospital.city]
    .map((part) => (typeof part === 'string' ? part.trim() : ''))
    .filter(Boolean)
    .join(' - ');
}
