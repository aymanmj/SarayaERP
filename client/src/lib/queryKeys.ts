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
} as const;
