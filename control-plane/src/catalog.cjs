'use strict';

/**
 * Canonical Hybrid Packaging Catalog for Saraya Medical ERP.
 * Matches server/src/licensing/enums/{system-editions,system-features}.enum.ts.
 */
const SYSTEM_FEATURES = [
  { code: 'RECEPTION', nameAr: 'الاستقبال والملف الطبي', nameEn: 'Reception & Registration', category: 'CORE', coreDefault: true },
  { code: 'BILLING', nameAr: 'الفوترة والخزينة', nameEn: 'Billing & Cashier', category: 'CORE', coreDefault: true },
  { code: 'LAB', nameAr: 'المختبر الطبي LIS', nameEn: 'Laboratory (LIS)', category: 'CLINICAL', coreDefault: true },
  { code: 'RADIOLOGY', nameAr: 'الأشعة وPACS/DICOM', nameEn: 'Radiology & PACS', category: 'CLINICAL', coreDefault: false },
  { code: 'PHARMACY', nameAr: 'الصيدلية والمستلزمات', nameEn: 'Pharmacy & Medications', category: 'CLINICAL', coreDefault: true },
  { code: 'INPATIENT_ADT', nameAr: 'الإيواء والأسرة والتمريض', nameEn: 'Inpatient ADT & Nursing', category: 'CLINICAL', coreDefault: false },
  { code: 'ICU', nameAr: 'العناية المركزة ICU', nameEn: 'Intensive Care Unit (ICU)', category: 'CLINICAL', coreDefault: false },
  { code: 'SURGERY', nameAr: 'العمليات الجراحية وWHO', nameEn: 'Surgery & OR Safety', category: 'CLINICAL', coreDefault: false },
  { code: 'BLOOD_BANK', nameAr: 'بنك الدم ونقل الدم', nameEn: 'Blood Bank & Transfusion', category: 'CLINICAL', coreDefault: false },
  { code: 'OBGYN', nameAr: 'النساء والولادة والخصوبة', nameEn: 'OB/GYN & Fertility', category: 'CLINICAL', coreDefault: false },
  { code: 'ACCOUNTS', nameAr: 'المحاسبة العامة GL', nameEn: 'General Accounting', category: 'FINANCE_ADMIN', coreDefault: false },
  { code: 'INVENTORY_PROCUREMENT', nameAr: 'المخازن الكبرى والمشتريات', nameEn: 'Inventory & Procurement', category: 'FINANCE_ADMIN', coreDefault: false },
  { code: 'HR', nameAr: 'الموارد البشرية والرواتب', nameEn: 'HR & Payroll', category: 'FINANCE_ADMIN', coreDefault: false },
  { code: 'ASSETS', nameAr: 'إدارة الأصول والصيانة', nameEn: 'Assets & Maintenance', category: 'FINANCE_ADMIN', coreDefault: false },
  { code: 'ARCHIVE_DMS', nameAr: 'الأرشيف الإلكتروني والإحالات', nameEn: 'Archive DMS & Referrals', category: 'FINANCE_ADMIN', coreDefault: false },
  { code: 'QUALITY', nameAr: 'الجودة وسلامة المريض وCAPA', nameEn: 'Quality & Patient Safety', category: 'FINANCE_ADMIN', coreDefault: false },
  { code: 'INSURANCE_INTEGRATION', nameAr: 'التأمين الصحي والمطالبات', nameEn: 'Insurance & Clearinghouse', category: 'FINANCE_ADMIN', coreDefault: false },
  { code: 'PAYMENT_GATEWAY', nameAr: 'بوابات الدفع الإلكتروني الليبية', nameEn: 'Libyan Electronic Payment Gateways', category: 'FINANCE_ADMIN', coreDefault: false },
  { code: 'DEVICE_INTEGRATION', nameAr: 'ربط الأجهزة الطبية والملصقات والرسائل', nameEn: 'Device Integration, ZPL & Messaging', category: 'ENTERPRISE_INTEGRATION', coreDefault: false },
  { code: 'CDSS_ENGINE', nameAr: 'دعم القرار السريري CDSS', nameEn: 'Clinical Decision Support', category: 'ENTERPRISE_INTEGRATION', coreDefault: false },
  { code: 'FHIR_INTEGRATION', nameAr: 'معيار HL7 FHIR R4 / SMART', nameEn: 'HL7 FHIR R4 / SMART', category: 'ENTERPRISE_INTEGRATION', coreDefault: false },
  { code: 'API_GATEWAY', nameAr: 'بوابة الربط البرمجي API', nameEn: 'Enterprise API Gateway', category: 'ENTERPRISE_INTEGRATION', coreDefault: false },
  { code: 'ADVANCED_ANALYTICS', nameAr: 'التحليلات ومؤشرات الأداء', nameEn: 'Executive Analytics & KPIs', category: 'ENTERPRISE_INTEGRATION', coreDefault: false },
  { code: 'TELEMETRY', nameAr: 'المراقبة والتشخيص عن بُعد', nameEn: 'Telemetry & Observability', category: 'ENTERPRISE_INTEGRATION', coreDefault: false },
];

const EDITIONS = {
  CLINIC: {
    code: 'CLINIC',
    nameAr: 'السرايا كلينك (عيادات ومجمعات طبية)',
    nameEn: 'Clinic Suite',
    defaultMaxUsers: 10,
    defaultModules: ['RECEPTION', 'BILLING', 'LAB', 'PHARMACY'],
  },
  MEDICAL_CENTER: {
    code: 'MEDICAL_CENTER',
    nameAr: 'السرايا مصحّات الأعمال ERP',
    nameEn: 'Medical Center ERP Suite',
    defaultMaxUsers: 25,
    defaultModules: [
      'RECEPTION',
      'BILLING',
      'LAB',
      'RADIOLOGY',
      'PHARMACY',
      'INPATIENT_ADT',
      'SURGERY',
      'ACCOUNTS',
      'INVENTORY_PROCUREMENT',
      'HR',
    ],
  },
  HOSPITAL: {
    code: 'HOSPITAL',
    nameAr: 'السرايا للمستشفيات المتكاملة',
    nameEn: 'Hospital Suite',
    defaultMaxUsers: 60,
    defaultModules: [
      'RECEPTION',
      'BILLING',
      'LAB',
      'RADIOLOGY',
      'PHARMACY',
      'INPATIENT_ADT',
      'SURGERY',
      'ACCOUNTS',
      'INVENTORY_PROCUREMENT',
      'HR',
      'ICU',
      'BLOOD_BANK',
      'CDSS_ENGINE',
      'ASSETS',
      'ARCHIVE_DMS',
      'QUALITY',
      'INSURANCE_INTEGRATION',
      'DEVICE_INTEGRATION',
    ],
  },
  ENTERPRISE: {
    code: 'ENTERPRISE',
    nameAr: 'السرايا للمجموعات والمدن الطبية',
    nameEn: 'Enterprise Hospital Suite',
    defaultMaxUsers: 500,
    defaultModules: SYSTEM_FEATURES.map((f) => f.code),
  },
};

function resolveEditionPlan(editionCode) {
  const normalized = String(editionCode || 'HOSPITAL').trim().toUpperCase();
  return EDITIONS[normalized] || EDITIONS.HOSPITAL;
}

module.exports = {
  SYSTEM_FEATURES,
  EDITIONS,
  resolveEditionPlan,
};
