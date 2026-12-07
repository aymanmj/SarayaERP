/**
 * Centralized deterministic TanStack Query key registry.
 * Keeps cache invalidation consistent and prevents key collisions across modules.
 */
export const queryKeys = {
  surgery: {
    all: ["surgery"] as const,
    cases: (date: string) => ["surgery", "cases", date] as const,
    caseDetails: (id: number) => ["surgery", "case", id] as const,
    safetySummary: (id: number) => ["surgery", "safety-summary", id] as const,
    theatres: ["surgery", "theatres"] as const,
    serviceItems: ["surgery", "service-items"] as const,
    packages: ["surgery", "packages"] as const,
    packageEnrollments: ["surgery", "package-enrollments"] as const,
  },
  clinical: {
    activeInpatients: ["clinical", "active-inpatients"] as const,
  },
  staff: {
    list: ["staff", "list"] as const,
  },
  pharmacy: {
    catalog: ["pharmacy", "catalog"] as const,
  },
  cashier: {
    all: ["cashier"] as const,
    worklist: ["cashier", "worklist"] as const,
  },
  triage: {
    all: ["triage"] as const,
    waiting: ["triage", "waiting"] as const,
  },
  nursing: {
    all: ["nursing"] as const,
    inpatients: ["nursing", "inpatients"] as const,
    carePlan: (encounterId: number) =>
      ["nursing", "care-plan", encounterId] as const,
  },
  bloodBank: {
    all: ["blood-bank"] as const,
    overview: ["blood-bank", "overview"] as const,
    bedsideTransfusions: (encounterId: number) =>
      ["blood-bank", "transfusions", encounterId] as const,
  },
  paymentGateways: {
    all: ["payment-gateways"] as const,
    configs: ["payment-gateways", "configs"] as const,
    available: (invoiceId?: number) =>
      ["payment-gateways", "available", invoiceId ?? "all"] as const,
    invoiceTransactions: (invoiceId: number) =>
      ["payment-gateways", "transactions", invoiceId] as const,
  },
} as const;
