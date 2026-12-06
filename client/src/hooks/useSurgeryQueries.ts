import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  addSurgeryTeamMember,
  createOperatingTheatre,
  fetchActiveInpatients,
  fetchPharmacyCatalog,
  fetchStaffList,
  fetchSurgeryCaseDetails,
  fetchSurgeryCases,
  fetchSurgerySafetySummary,
  fetchSurgeryServiceItems,
  fetchSurgeryTheatres,
  removeSurgeryTeamMember,
  saveSurgeryIntraopLog,
  saveSurgeryOperativeNotes,
  saveSurgeryPacuLog,
  saveSurgeryPreopChecklist,
  scheduleSurgeryCase,
  updateSurgeryCaseStatus,
  type ScheduleSurgeryPayload,
  type SurgeryStatus,
  type SurgeryTeamRole,
} from "../api/surgery";
import { STALE_TIME } from "../lib/queryClient";
import { queryKeys } from "../lib/queryKeys";

export function useSurgeryCases(date: string) {
  return useQuery({
    queryKey: queryKeys.surgery.cases(date),
    queryFn: () => fetchSurgeryCases(date),
    staleTime: STALE_TIME.CLINICAL_LIVE_MS,
    enabled: Boolean(date),
  });
}

export function useSurgeryCaseDetails(caseId: number | null) {
  return useQuery({
    queryKey: queryKeys.surgery.caseDetails(caseId ?? 0),
    queryFn: () => fetchSurgeryCaseDetails(caseId!),
    staleTime: STALE_TIME.CLINICAL_LIVE_MS,
    enabled: Boolean(caseId && caseId > 0),
  });
}

export function useSurgerySafetySummary(caseId: number | null) {
  return useQuery({
    queryKey: queryKeys.surgery.safetySummary(caseId ?? 0),
    queryFn: () => fetchSurgerySafetySummary(caseId!),
    staleTime: STALE_TIME.CLINICAL_LIVE_MS,
    enabled: Boolean(caseId && caseId > 0),
  });
}

export function useSurgeryTheatres() {
  return useQuery({
    queryKey: queryKeys.surgery.theatres,
    queryFn: fetchSurgeryTheatres,
    staleTime: STALE_TIME.REFERENCE_MS,
  });
}

export function useSurgeryServiceItems() {
  return useQuery({
    queryKey: queryKeys.surgery.serviceItems,
    queryFn: fetchSurgeryServiceItems,
    staleTime: STALE_TIME.REFERENCE_MS,
  });
}

export function useActiveInpatients(enabled = true) {
  return useQuery({
    queryKey: queryKeys.clinical.activeInpatients,
    queryFn: fetchActiveInpatients,
    staleTime: STALE_TIME.OPERATIONAL_MS,
    enabled,
  });
}

export function useStaffList() {
  return useQuery({
    queryKey: queryKeys.staff.list,
    queryFn: fetchStaffList,
    staleTime: STALE_TIME.REFERENCE_MS,
  });
}

export function usePharmacyCatalog() {
  return useQuery({
    queryKey: queryKeys.pharmacy.catalog,
    queryFn: fetchPharmacyCatalog,
    staleTime: STALE_TIME.REFERENCE_MS,
  });
}

export function useScheduleSurgery() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (payload: ScheduleSurgeryPayload) => scheduleSurgeryCase(payload),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: queryKeys.surgery.all });
    },
  });
}

export function useCreateTheatre() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (name: string) => createOperatingTheatre(name),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: queryKeys.surgery.theatres });
    },
  });
}

export function useUpdateSurgeryStatus(caseId: number) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (status: SurgeryStatus) => updateSurgeryCaseStatus(caseId, status),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: queryKeys.surgery.caseDetails(caseId) });
      void qc.invalidateQueries({ queryKey: queryKeys.surgery.safetySummary(caseId) });
      void qc.invalidateQueries({ queryKey: queryKeys.surgery.all });
    },
  });
}

export function useAddSurgeryTeamMember(caseId: number) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (payload: {
      userId: number | string;
      role: SurgeryTeamRole;
      commission?: number;
    }) => addSurgeryTeamMember(caseId, payload),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: queryKeys.surgery.caseDetails(caseId) });
      void qc.invalidateQueries({ queryKey: queryKeys.surgery.all });
    },
  });
}

export function useRemoveSurgeryTeamMember(caseId: number) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (memberId: number) => removeSurgeryTeamMember(caseId, memberId),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: queryKeys.surgery.caseDetails(caseId) });
      void qc.invalidateQueries({ queryKey: queryKeys.surgery.all });
    },
  });
}

export function useSaveSurgeryNotes(caseId: number) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (payload: {
      surgeonNotes: string;
      anesthesiaNotes: string;
      preOpDiagnosis: string;
      postOpDiagnosis: string;
    }) => saveSurgeryOperativeNotes(caseId, payload),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: queryKeys.surgery.caseDetails(caseId) });
    },
  });
}

export function useSavePreopChecklist(caseId: number) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (payload: Record<string, unknown>) =>
      saveSurgeryPreopChecklist(caseId, payload),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: queryKeys.surgery.caseDetails(caseId) });
    },
  });
}

export function useSaveIntraopLog(caseId: number) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (payload: Record<string, unknown>) =>
      saveSurgeryIntraopLog(caseId, payload),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: queryKeys.surgery.caseDetails(caseId) });
    },
  });
}

export function useSavePacuLog(caseId: number) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (payload: Record<string, unknown>) =>
      saveSurgeryPacuLog(caseId, payload),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: queryKeys.surgery.caseDetails(caseId) });
    },
  });
}
