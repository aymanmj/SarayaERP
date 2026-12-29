export enum SystemFeature {
  // Core / Default modules (Always in Standard)
  LAB = 'LAB',
  RADIOLOGY = 'RADIOLOGY',
  PHARMACY = 'PHARMACY',
  RECEPTION = 'RECEPTION',
  BILLING = 'BILLING',

  // Modular Hospital / Specialty / Operational Suites
  INPATIENT_ADT = 'INPATIENT_ADT', // Admission, beds, nursing, transfers, discharge summary, inpatient rounds
  ICU = 'ICU', // Intensive care unit & ventilators
  SURGERY = 'SURGERY', // OR, surgical packages, WHO safety checklist
  BLOOD_BANK = 'BLOOD_BANK', // Blood bank & transfusion safety (decoupled from LAB)
  INVENTORY_PROCUREMENT = 'INVENTORY_PROCUREMENT', // Warehouses, inventory count, purchases, suppliers, controlled/consignment
  ARCHIVE_DMS = 'ARCHIVE_DMS', // Electronic archive & referrals
  QUALITY = 'QUALITY', // Quality incidents & CAPA
  DEVICE_INTEGRATION = 'DEVICE_INTEGRATION', // Analyzers (ASTM/HL7), thermal ZPL labels, messaging hub

  // Advanced modules (Requires Enterprise or specific add-on)
  CDSS_ENGINE = 'CDSS_ENGINE',
  FHIR_INTEGRATION = 'FHIR_INTEGRATION',
  API_GATEWAY = 'API_GATEWAY',
  ADVANCED_ANALYTICS = 'ADVANCED_ANALYTICS',
  TELEMETRY = 'TELEMETRY',
  HR = 'HR',
  ASSETS = 'ASSETS',
  ACCOUNTS = 'ACCOUNTS', // General accounting
  OBGYN = 'OBGYN', // Specialty
  INSURANCE_INTEGRATION = 'INSURANCE_INTEGRATION', // National insurance & clearinghouse integration
  PAYMENT_GATEWAY = 'PAYMENT_GATEWAY', // Libyan electronic payment gateways (Plutu, DPay, Sandbox)
}
