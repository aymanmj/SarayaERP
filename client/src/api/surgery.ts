import { apiClient } from "./apiClient";

export type SurgeryStatus =
  | "SCHEDULED"
  | "IN_PROGRESS"
  | "RECOVERY"
  | "COMPLETED"
  | "CANCELLED";

export type SurgeryTeamRole =
  | "SURGEON"
  | "ASSISTANT_SURGEON"
  | "ANESTHETIST"
  | "SCRUB_NURSE"
  | "CIRCULATING_NURSE"
  | "TECHNICIAN";

export const SURGERY_ROLES: readonly SurgeryTeamRole[] = [
  "SURGEON",
  "ASSISTANT_SURGEON",
  "ANESTHETIST",
  "SCRUB_NURSE",
  "CIRCULATING_NURSE",
  "TECHNICIAN",
] as const;

/**
 * Mirrors server/src/surgery/surgery.service.ts allowedTransitions state machine.
 */
export const ALLOWED_STATUS_TRANSITIONS: Record<
  SurgeryStatus,
  readonly SurgeryStatus[]
> = {
  SCHEDULED: ["IN_PROGRESS", "RECOVERY", "COMPLETED", "CANCELLED"],
  IN_PROGRESS: ["RECOVERY", "COMPLETED", "CANCELLED"],
  RECOVERY: ["COMPLETED"],
  COMPLETED: [],
  CANCELLED: [],
};

export interface OperatingTheatre {
  id: number;
  name: string;
}

export interface SurgeryServiceItem {
  id: number;
  code: string;
  name: string;
  defaultPrice: string;
}

export interface ActiveInpatientOption {
  id: number;
  type?: string;
  patient: { fullName: string; mrn: string };
}

export interface StaffMemberOption {
  id: number;
  fullName: string;
}

export interface PharmacyCatalogItem {
  id: number;
  name: string;
  stockOnHand: string;
  type: string;
}

export interface SurgeryTeamMemberSummary {
  id?: number;
  role: string;
  commissionAmount?: string;
  user: { fullName: string };
}

export interface SurgeryCaseLite {
  id: number;
  surgeryName: string;
  scheduledStart: string;
  scheduledEnd: string;
  status: SurgeryStatus;
  theatre: { id?: number; name: string };
  serviceItem?: { name: string; code: string; defaultPrice: string };
  encounter: {
    patient: { fullName: string; mrn: string };
  };
  team: SurgeryTeamMemberSummary[];
}

export interface SurgeryConsumableItem {
  id: number;
  quantity: string;
  product: { name: string };
  totalPrice: string;
}

export interface SurgeryCaseDetails {
  id: number;
  surgeryName: string;
  status: SurgeryStatus;
  scheduledStart: string;
  scheduledEnd?: string;
  actualStart?: string;
  actualEnd?: string;
  surgeonNotes?: string;
  anesthesiaNotes?: string;
  preOpDiagnosis?: string;
  postOpDiagnosis?: string;
  serviceItem?: SurgeryServiceItem;
  encounter: {
    patient: { fullName: string; mrn: string };
    department?: { name: string };
    bedAssignments?: {
      bed: {
        bedNumber: string;
        room: { roomNumber: string };
        ward: { name: string };
      };
    }[];
  };
  theatre: { id?: number; name: string };
  team: {
    id: number;
    role: string;
    commissionAmount?: string;
    user: { fullName: string };
  }[];
  financialPreview: {
    cataloguePrice: string;
    consumables: string;
    estimatedTotal: string;
    teamCommissions: string;
  };
  consumables: SurgeryConsumableItem[];
}

export interface SurgerySafetySummary {
  surgeryCaseId: number;
  surgeryName: string;
  status: string;
  checklists: {
    id: number;
    phase: "SIGN_IN" | "TIME_OUT" | "SIGN_OUT";
    signedAt: string;
  }[];
  countItems: {
    id: number;
    itemName: string;
    status:
      | "OPEN"
      | "MATCHED"
      | "DISCREPANCY"
      | "RESOLVED_WITH_XRAY"
      | "ESCALATED_INCIDENT";
  }[];
  anesthesiaRecord: {
    id: number;
    status: "DRAFT" | "SIGNED";
  } | null;
  readiness: {
    signInDone: boolean;
    timeOutDone: boolean;
    signOutDone: boolean;
    anesthesiaSigned: boolean;
    unresolvedCountItems: number;
    discrepancyCountItems: number;
    canStartIncision: boolean;
    canCloseAndComplete: boolean;
  };
}

export interface ScheduleSurgeryPayload {
  encounterId: number;
  theatreId: number;
  serviceItemId: number;
  scheduledStart: string;
  scheduledEnd: string;
  teamMembers: { userId: number; role: SurgeryTeamRole }[];
}

export async function fetchSurgeryCases(date: string): Promise<SurgeryCaseLite[]> {
  const res = await apiClient.get<SurgeryCaseLite[]>("/surgery/cases", {
    params: { date },
  });
  return Array.isArray(res.data) ? res.data : [];
}

export async function fetchSurgeryTheatres(): Promise<OperatingTheatre[]> {
  const res = await apiClient.get<OperatingTheatre[]>("/surgery/theatres");
  return Array.isArray(res.data) ? res.data : [];
}

export async function fetchSurgeryServiceItems(): Promise<SurgeryServiceItem[]> {
  const res = await apiClient.get<SurgeryServiceItem[]>("/surgery/service-items");
  return Array.isArray(res.data) ? res.data : [];
}

export async function fetchActiveInpatients(): Promise<ActiveInpatientOption[]> {
  const res = await apiClient.get<ActiveInpatientOption[]>(
    "/encounters/list/active-inpatients",
    { params: { includeEr: "true" } },
  );
  return Array.isArray(res.data) ? res.data : [];
}

export async function fetchStaffList(): Promise<StaffMemberOption[]> {
  const res = await apiClient.get<StaffMemberOption[]>("/users/staff-list");
  return Array.isArray(res.data) ? res.data : [];
}

export async function fetchPharmacyCatalog(): Promise<PharmacyCatalogItem[]> {
  const res = await apiClient.get<
    PharmacyCatalogItem[] | { items?: PharmacyCatalogItem[] }
  >("/pharmacy/catalog");
  if (Array.isArray(res.data)) return res.data;
  return Array.isArray(res.data?.items) ? res.data.items : [];
}

export async function fetchSurgeryCaseDetails(
  caseId: number,
): Promise<SurgeryCaseDetails> {
  const res = await apiClient.get<SurgeryCaseDetails>(`/surgery/cases/${caseId}`);
  return res.data;
}

export async function fetchSurgerySafetySummary(
  caseId: number,
): Promise<SurgerySafetySummary> {
  const res = await apiClient.get<SurgerySafetySummary>(
    `/surgery/safety/cases/${caseId}/summary`,
  );
  return res.data;
}

export async function scheduleSurgeryCase(payload: ScheduleSurgeryPayload) {
  const res = await apiClient.post("/surgery/schedule", payload);
  return res.data;
}

export async function createOperatingTheatre(name: string) {
  const res = await apiClient.post("/surgery/theatres", { name });
  return res.data;
}

export async function updateSurgeryCaseStatus(
  caseId: number,
  status: SurgeryStatus,
) {
  const res = await apiClient.post(`/surgery/cases/${caseId}/status`, {
    status,
  });
  return res.data;
}

export async function addSurgeryTeamMember(
  caseId: number,
  payload: { userId: number | string; role: SurgeryTeamRole; commission?: number },
) {
  const res = await apiClient.post(`/surgery/cases/${caseId}/team`, {
    userId: Number(payload.userId),
    role: payload.role,
    ...(payload.commission !== undefined
      ? { commission: payload.commission }
      : {}),
  });
  return res.data;
}

export async function removeSurgeryTeamMember(
  caseId: number,
  memberId: number,
) {
  const res = await apiClient.delete(`/surgery/cases/${caseId}/team/${memberId}`);
  return res.data;
}

export async function saveSurgeryOperativeNotes(
  caseId: number,
  payload: {
    surgeonNotes: string;
    anesthesiaNotes: string;
    preOpDiagnosis: string;
    postOpDiagnosis: string;
  },
) {
  const res = await apiClient.post(`/surgery/cases/${caseId}/notes`, payload);
  return res.data;
}

export async function saveSurgeryPreopChecklist(
  caseId: number,
  payload: Record<string, unknown>,
) {
  const res = await apiClient.post(
    `/surgery/cases/${caseId}/preop-checklist`,
    payload,
  );
  return res.data;
}

export async function saveSurgeryIntraopLog(
  caseId: number,
  payload: Record<string, unknown>,
) {
  const res = await apiClient.post(
    `/surgery/cases/${caseId}/intraop-log`,
    payload,
  );
  return res.data;
}

export async function saveSurgeryPacuLog(
  caseId: number,
  payload: Record<string, unknown>,
) {
  const res = await apiClient.post(`/surgery/cases/${caseId}/postop-pacu`, payload);
  return res.data;
}
