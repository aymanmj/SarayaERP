// src/payroll/payroll-regulatory.util.ts

export interface MedicalStaffInfo {
  staffCategory?: string | null;
  isDoctor?: boolean | null;
}

export interface CredentialCheckRow {
  credentialType: string;
  title: string;
  expiryDate: Date;
  status: string;
}

export interface RegulatoryHoldResult {
  isHold: boolean;
  holdReason: string | null;
}

const MEDICAL_CATEGORIES = new Set([
  'MEDICAL',
  'NURSING',
  'ALLIED_HEALTH',
  'PHARMACY',
  'LABORATORY',
  'RADIOLOGY',
]);

export function isMedicalOrAlliedStaff(staff: MedicalStaffInfo): boolean {
  if (staff.isDoctor) return true;
  const cat = (staff.staffCategory ?? '').trim().toUpperCase();
  return MEDICAL_CATEGORIES.has(cat);
}

function isPracticeLicense(cred: CredentialCheckRow): boolean {
  return (
    /LICENSE|PRACTICE/i.test(cred.credentialType) ||
    cred.title.includes('مزاولة')
  );
}

function isHealthCertificate(cred: CredentialCheckRow): boolean {
  return (
    /HEALTH/i.test(cred.credentialType) ||
    cred.title.includes('شهادة صحية') ||
    cred.title.includes('الشهادة الصحية')
  );
}

export function evaluateMedicalRegulatoryHold(
  staff: MedicalStaffInfo,
  credentials: CredentialCheckRow[],
  checkDate: Date,
): RegulatoryHoldResult {
  if (!isMedicalOrAlliedStaff(staff)) {
    return { isHold: false, holdReason: null };
  }

  const activeCreds = credentials.filter(
    (c) => c.status !== 'SUSPENDED' && c.status !== 'REVOKED',
  );
  const checkMs = checkDate.getTime();

  const licenses = activeCreds.filter(isPracticeLicense);
  if (licenses.length === 0) {
    return {
      isHold: true,
      holdReason:
        'إذن مزاولة المهنة غير مسجّل بالمنظومة للكوادر الطبية والطبية المساعدة.',
    };
  }
  const hasValidLicense = licenses.some(
    (l) => l.expiryDate.getTime() >= checkMs,
  );
  if (!hasValidLicense) {
    const latest = [...licenses].sort(
      (a, b) => b.expiryDate.getTime() - a.expiryDate.getTime(),
    )[0];
    return {
      isHold: true,
      holdReason: `إذن مزاولة المهنة منتهي الصلاحية بتاريخ ${latest.expiryDate.toISOString().slice(0, 10)} — محجوز لحين التجديد.`,
    };
  }

  const healthCerts = activeCreds.filter(isHealthCertificate);
  if (healthCerts.length === 0) {
    return {
      isHold: true,
      holdReason:
        'الشهادة الصحية غير مسجّلة بالمنظومة للكوادر الطبية والطبية المساعدة.',
    };
  }
  const hasValidHealth = healthCerts.some(
    (h) => h.expiryDate.getTime() >= checkMs,
  );
  if (!hasValidHealth) {
    const latest = [...healthCerts].sort(
      (a, b) => b.expiryDate.getTime() - a.expiryDate.getTime(),
    )[0];
    return {
      isHold: true,
      holdReason: `الشهادة الصحية منتهية الصلاحية بتاريخ ${latest.expiryDate.toISOString().slice(0, 10)} — محجوز لحين التجديد.`,
    };
  }

  return { isHold: false, holdReason: null };
}
