// src/pages/SurgeryCaseDetailsPage.tsx

import { useEffect, useMemo, useState } from "react";
import { useNavigate, useParams } from "react-router-dom";
import { useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { useTranslation } from "react-i18next";
import { CheckCircle2, Trash2 } from "lucide-react";
import { SurgerySourcePolicy } from "../components/surgery/SurgerySourcePolicy";
import { SurgeryConsumableForm } from "../components/surgery/SurgeryConsumableForm";
import { SurgicalSafetyModal } from "../components/surgery/SurgicalSafetyModal";
import { SurgerySafetyBanner } from "../components/surgery/SurgerySafetyBanner";
import { SurgeryStatusConfirmModal } from "../components/surgery/SurgeryStatusConfirmModal";
import { SurgeryWorkflowTabs } from "../components/surgery/SurgeryWorkflowTabs";
import { formatMoney, Money } from "../utils/money";
import { extractApiErrorMessage } from "../lib/queryClient";
import { queryKeys } from "../lib/queryKeys";
import {
  SURGERY_ROLES,
  type SurgeryStatus,
  type SurgeryTeamRole,
} from "../api/surgery";
import {
  useAddSurgeryTeamMember,
  usePharmacyCatalog,
  useRemoveSurgeryTeamMember,
  useStaffList,
  useSurgeryCaseDetails,
  useSurgerySafetySummary,
  useUpdateSurgeryStatus,
} from "../hooks/useSurgeryQueries";

const LIFECYCLE_STAGES: readonly SurgeryStatus[] = [
  "SCHEDULED",
  "IN_PROGRESS",
  "RECOVERY",
  "COMPLETED",
];

export default function SurgeryCaseDetailsPage() {
  const { t, i18n } = useTranslation();
  const isRtl =
    typeof i18n?.dir === "function"
      ? i18n.dir() === "rtl"
      : i18n?.language !== "en";
  const { id } = useParams<{ id: string }>();
  const caseId = Number(id);
  const validCaseId = Number.isFinite(caseId) && caseId > 0 ? caseId : null;
  const navigate = useNavigate();
  const qc = useQueryClient();

  const [showSafetyModal, setShowSafetyModal] = useState(false);
  const [pendingStatusTarget, setPendingStatusTarget] =
    useState<SurgeryStatus | null>(null);
  const [selectedUser, setSelectedUser] = useState("");
  const [selectedRole, setSelectedRole] = useState<SurgeryTeamRole>(
    SURGERY_ROLES[0],
  );

  const caseQuery = useSurgeryCaseDetails(validCaseId);
  const safetyQuery = useSurgerySafetySummary(validCaseId);
  const staffQuery = useStaffList();
  const catalogQuery = usePharmacyCatalog();

  const updateStatusMutation = useUpdateSurgeryStatus(caseId);
  const addTeamMutation = useAddSurgeryTeamMember(caseId);
  const removeTeamMutation = useRemoveSurgeryTeamMember(caseId);

  const surgery = caseQuery.data;
  const users = useMemo(() => staffQuery.data ?? [], [staffQuery.data]);
  const products = useMemo(() => catalogQuery.data ?? [], [catalogQuery.data]);

  useEffect(() => {
    if (caseQuery.isError) {
      toast.error(t("surgery.details.loadFailed", "فشل تحميل البيانات"));
    }
  }, [caseQuery.isError, t]);

  const getRoleLabel = (role: string) => {
    const keys: Record<string, { key: string; defaultValue: string }> = {
      SURGEON: { key: "surgery.role.surgeon", defaultValue: "جراح رئيسي" },
      ASSISTANT_SURGEON: {
        key: "surgery.role.assistantSurgeon",
        defaultValue: "مساعد جراح",
      },
      ANESTHETIST: {
        key: "surgery.role.anesthetist",
        defaultValue: "طبيب تخدير",
      },
      TECHNICIAN: {
        key: "surgery.role.anesthetistTech",
        defaultValue: "فني تخدير / عمليات",
      },
      SCRUB_NURSE: {
        key: "surgery.role.scrubNurse",
        defaultValue: "ممرضة تعقيم",
      },
      CIRCULATING_NURSE: {
        key: "surgery.role.circulatingNurse",
        defaultValue: "ممرضة متجولة",
      },
    };
    const item = keys[role];
    return item ? t(item.key, item.defaultValue) : role;
  };

  const getStatusLabel = (status: SurgeryStatus) => {
    switch (status) {
      case "SCHEDULED":
        return t("surgery.status.scheduled", "مجدولة");
      case "IN_PROGRESS":
        return t("surgery.status.inProgress", "جارية الآن");
      case "RECOVERY":
        return t("surgery.status.recovery", "في الإفاقة");
      case "COMPLETED":
        return t("surgery.status.completedChecked", "مكتملة ✅");
      case "CANCELLED":
        return t("surgery.status.cancelled", "ملغاة");
    }
  };

  // Compute Money-safe totals locally in addition to server financialPreview
  const consumablesComputed = useMemo(() => {
    if (!surgery) return "0.000";
    if (surgery.consumables.length === 0) {
      return Money.toFixed(surgery.financialPreview.consumables || "0");
    }
    return Money.toFixed(
      Money.sumPosted(...surgery.consumables.map((c) => c.totalPrice)),
    );
  }, [surgery]);

  const estimatedTotalComputed = useMemo(() => {
    if (!surgery) return "0.000";
    if (surgery.financialPreview?.estimatedTotal) {
      return Money.toFixed(surgery.financialPreview.estimatedTotal);
    }
    return Money.toFixed(
      Money.sumPosted(
        surgery.financialPreview?.cataloguePrice || "0",
        consumablesComputed,
      ),
    );
  }, [surgery, consumablesComputed]);

  const handleConfirmStatusChange = async () => {
    if (!pendingStatusTarget) return;
    try {
      await updateStatusMutation.mutateAsync(pendingStatusTarget);
      toast.success(t("surgery.details.statusUpdated", "تم تحديث الحالة"));
      setPendingStatusTarget(null);
    } catch (err: unknown) {
      toast.error(
        extractApiErrorMessage(
          err,
          t("surgery.details.updateFailed", "فشل التحديث"),
        ),
      );
    }
  };

  const handleAddTeamMember = async () => {
    if (!selectedUser) return;
    try {
      await addTeamMutation.mutateAsync({
        userId: selectedUser,
        role: selectedRole,
      });
      toast.success(t("surgery.details.memberAdded", "تم إضافة العضو"));
      setSelectedUser("");
    } catch (err: unknown) {
      toast.error(
        extractApiErrorMessage(
          err,
          t("surgery.details.addFailed", "فشل الإضافة"),
        ),
      );
    }
  };

  const handleRemoveTeamMember = async (memberId: number) => {
    try {
      await removeTeamMutation.mutateAsync(memberId);
      toast.success(t("surgery.details.memberRemoved", "تمت إزالة العضو من الفريق"));
    } catch (err: unknown) {
      toast.error(
        extractApiErrorMessage(
          err,
          t("surgery.details.removeFailed", "تعذرت إزالة العضو"),
        ),
      );
    }
  };

  const formatDate = (iso?: string) => {
    if (!iso) return "--";
    return new Date(iso).toLocaleString(
      i18n.language === "ar" ? "ar-LY" : "en-US",
      {
        hour: "2-digit",
        minute: "2-digit",
        second: "2-digit",
        year: "numeric",
        month: "2-digit",
        day: "2-digit",
      },
    );
  };

  if (caseQuery.isLoading || !surgery) {
    return (
      <div className="p-6 text-slate-400">
        {t("common.loading", "جارِ التحميل...")}
      </div>
    );
  }

  const isTerminal =
    surgery.status === "COMPLETED" || surgery.status === "CANCELLED";
  const canCancel = surgery.consumables.length === 0;
  const currentStageIndex = LIFECYCLE_STAGES.indexOf(surgery.status);

  return (
    <div
      className="p-6 text-slate-100 h-full flex flex-col space-y-5 overflow-auto"
      dir={isRtl ? "rtl" : "ltr"}
    >
      {/* Header */}
      <div className="bg-slate-900/80 border border-slate-800 rounded-2xl p-6 space-y-5">
        <div className="flex flex-col lg:flex-row justify-between items-start lg:items-center gap-4">
          <div>
            <button
              type="button"
              onClick={() => navigate("/surgery")}
              className="text-xs text-slate-400 hover:text-sky-400 mb-2 transition"
            >
              {t("surgery.details.backToSchedule", "➜ العودة للجدول")}
            </button>
            <h1 className="text-2xl font-bold text-slate-100">
              {surgery.surgeryName}
            </h1>
            <div className="text-sm text-slate-400 mt-1 flex flex-wrap items-center gap-2">
              <span>
                {t("surgery.details.patientLabel", "المريض:")}{" "}
                <span className="text-slate-200 font-semibold">
                  {surgery.encounter.patient.fullName}
                </span>
              </span>
              <span className="text-slate-600">|</span>
              <span className="font-mono text-xs text-slate-300">
                {surgery.encounter.patient.mrn}
              </span>
              <span className="text-slate-600">|</span>
              <span>
                {t("surgery.details.theatreLabel", "غرفة العمليات:")}{" "}
                <span className="text-sky-400 font-medium">
                  {surgery.theatre.name}
                </span>
              </span>
            </div>

            {(surgery.encounter.department ||
              surgery.encounter.bedAssignments?.length) && (
              <div className="flex items-center gap-3 mt-2.5 flex-wrap">
                {surgery.encounter.department && (
                  <span className="text-xs text-slate-400 bg-slate-950 px-2.5 py-1 rounded border border-slate-800">
                    🏥 {surgery.encounter.department.name}
                  </span>
                )}
                {surgery.encounter.bedAssignments?.[0]?.bed ? (
                  <span className="text-xs text-emerald-400 bg-emerald-950/30 px-2.5 py-1 rounded border border-emerald-800/40">
                    {t(
                      "surgery.details.bedAssigned",
                      "🛏️ {{wardName}} — غرفة {{roomNumber}} — سرير {{bedNumber}}",
                      {
                        wardName:
                          surgery.encounter.bedAssignments[0].bed.ward.name,
                        roomNumber:
                          surgery.encounter.bedAssignments[0].bed.room
                            .roomNumber,
                        bedNumber:
                          surgery.encounter.bedAssignments[0].bed.bedNumber,
                      },
                    )}
                  </span>
                ) : (
                  <span className="text-xs text-rose-400 bg-rose-950/30 px-2.5 py-1 rounded border border-rose-800/40">
                    {t("surgery.details.noBedAssigned", "⚠️ بدون سرير معيّن")}
                  </span>
                )}
              </div>
            )}

            {(surgery.actualStart || surgery.actualEnd) && (
              <div className="text-xs text-slate-400 mt-2.5 flex flex-wrap gap-4">
                {surgery.actualStart && (
                  <div>
                    {t("surgery.details.actualStartLabel", "⏱️ بداية العملية:")}{" "}
                    <span className="text-emerald-400 font-mono">
                      {formatDate(surgery.actualStart)}
                    </span>
                  </div>
                )}
                {surgery.actualEnd && (
                  <div>
                    {t("surgery.details.actualEndLabel", "⏱️ نهاية العملية:")}{" "}
                    <span className="text-rose-400 font-mono">
                      {formatDate(surgery.actualEnd)}
                    </span>
                  </div>
                )}
              </div>
            )}
          </div>

          {/* Lifecycle Action Controls */}
          <div className="flex gap-2 items-center flex-wrap">
            <span className="text-xs font-semibold text-slate-300 bg-slate-950 px-3 py-1.5 rounded-xl border border-slate-800">
              {getStatusLabel(surgery.status)}
            </span>

            {surgery.status === "SCHEDULED" && (
              <button
                type="button"
                onClick={() => setPendingStatusTarget("IN_PROGRESS")}
                className="px-5 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-sm font-bold shadow-lg transition"
              >
                {t("surgery.details.startBtn", "بدء العملية ▶")}
              </button>
            )}

            {surgery.status === "IN_PROGRESS" && (
              <>
                <button
                  type="button"
                  onClick={() => setPendingStatusTarget("RECOVERY")}
                  className="px-4 py-2 rounded-xl bg-violet-600 hover:bg-violet-500 text-white text-sm font-bold shadow-lg transition"
                >
                  {t("surgery.details.moveToRecoveryBtn", "نقل للإفاقة (PACU)")}
                </button>
                <button
                  type="button"
                  onClick={() => setPendingStatusTarget("COMPLETED")}
                  className="px-5 py-2 rounded-xl bg-rose-600 hover:bg-rose-500 text-white text-sm font-bold shadow-lg transition"
                >
                  {t("surgery.details.endBtn", "إنهاء العملية ■")}
                </button>
              </>
            )}

            {surgery.status === "RECOVERY" && (
              <button
                type="button"
                onClick={() => setPendingStatusTarget("COMPLETED")}
                className="px-5 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-sm font-bold shadow-lg transition"
              >
                {t("surgery.details.endBtn", "إنهاء العملية ■")}
              </button>
            )}

            {(surgery.status === "SCHEDULED" ||
              surgery.status === "IN_PROGRESS") && (
              <button
                type="button"
                disabled={!canCancel}
                title={
                  canCancel
                    ? t("surgery.details.cancelBtn", "إلغاء العملية")
                    : t(
                        "surgery.details.cancelBlockedConsumables",
                        "لا يمكن إلغاء العملية بعد صرف مستهلكات من المخزن.",
                      )
                }
                onClick={() => setPendingStatusTarget("CANCELLED")}
                className="px-4 py-2 rounded-xl bg-slate-800 hover:bg-rose-900/70 text-rose-300 border border-rose-800/50 text-xs font-semibold disabled:opacity-40 disabled:cursor-not-allowed transition"
              >
                {t("surgery.details.cancelBtn", "إلغاء العملية")}
              </button>
            )}
          </div>
        </div>

        {/* Perioperative Lifecycle Stepper */}
        {surgery.status !== "CANCELLED" && (
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 pt-4 border-t border-slate-800/80">
            {LIFECYCLE_STAGES.map((stage, idx) => {
              const reached = currentStageIndex >= idx;
              const isCurrent = surgery.status === stage;
              return (
                <div
                  key={stage}
                  className={`rounded-xl px-3 py-2 border text-xs flex items-center gap-2 transition ${
                    isCurrent
                      ? "bg-sky-950/60 border-sky-500/50 text-sky-300 font-bold"
                      : reached
                        ? "bg-emerald-950/30 border-emerald-800/40 text-emerald-300"
                        : "bg-slate-950/50 border-slate-800 text-slate-500"
                  }`}
                >
                  <CheckCircle2
                    className={`w-4 h-4 shrink-0 ${
                      reached ? "text-emerald-400" : "text-slate-600"
                    }`}
                  />
                  <span>{getStatusLabel(stage)}</span>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* CAP05 Live Surgical Safety Readiness Banner */}
      <SurgerySafetyBanner
        summary={safetyQuery.data}
        isLoading={safetyQuery.isLoading}
        onOpenSafetyModal={() => setShowSafetyModal(true)}
      />

      {/* Post-Op Completion Hint */}
      {surgery.status === "COMPLETED" && (
        <div className="bg-emerald-950/40 border border-emerald-800/50 rounded-2xl p-4 flex flex-col sm:flex-row sm:items-center gap-3">
          <span className="text-2xl">✅</span>
          <div className="flex-1">
            <p className="text-emerald-300 font-bold text-sm">
              {t(
                "surgery.details.successMessageTitle",
                "تم إنهاء العملية بنجاح",
              )}
            </p>
            <p className="text-emerald-400/80 text-xs mt-1">
              {t(
                "surgery.details.successMessageDesc",
                "يُرجى كتابة التقرير الجراحي أدناه ثم نقل المريض إلى غرفة الإفاقة أو قسم الإيواء المناسب.",
              )}
            </p>
          </div>
          <button
            type="button"
            onClick={() => navigate("/active-inpatients")}
            className="px-4 py-2 bg-emerald-700 hover:bg-emerald-600 text-white rounded-xl text-sm font-semibold shrink-0"
          >
            {t("surgery.details.manageInpatientBtn", "إدارة الإيواء")}
          </button>
        </div>
      )}

      {/* Money-Exact Financial Summary */}
      {surgery.serviceItem && (
        <div className="bg-slate-900/70 border border-slate-800 rounded-2xl p-5">
          <h3 className="text-sm font-bold text-sky-400 mb-3 flex items-center gap-2">
            {t(
              "surgery.details.financialSummaryTitle",
              "💰 الملخص المالي للعملية",
            )}
          </h3>
          <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
            <div className="bg-slate-950/60 rounded-xl p-3 border border-slate-800">
              <div className="text-[11px] text-slate-400 mb-1">
                {t("surgery.details.surgeryFeeLabel", "رسوم العملية")}
              </div>
              <div className="text-lg font-bold text-emerald-400 font-mono">
                {formatMoney(surgery.financialPreview.cataloguePrice)}
              </div>
              <div className="text-[11px] text-slate-500 mt-0.5">
                {surgery.serviceItem.code} — {surgery.serviceItem.name}
              </div>
            </div>

            <div className="bg-slate-950/60 rounded-xl p-3 border border-slate-800">
              <div className="text-[11px] text-slate-400 mb-1">
                {t("surgery.details.consumablesLabel", "المستهلكات")}
              </div>
              <div className="text-lg font-bold text-amber-400 font-mono">
                {formatMoney(consumablesComputed)}
              </div>
              <div className="text-[11px] text-slate-500 mt-0.5">
                {t("surgery.details.itemCount", "{{count}} صنف", {
                  count: surgery.consumables.length,
                })}
              </div>
            </div>

            <div className="bg-slate-950/60 rounded-xl p-3 border border-sky-900/40">
              <div className="text-[11px] text-slate-400 mb-1">
                {t("surgery.details.estimatedTotalLabel", "الإجمالي التقديري")}
              </div>
              <div className="text-lg font-bold text-slate-100 font-mono">
                {formatMoney(estimatedTotalComputed)}
              </div>
            </div>

            {Money.decimal(surgery.financialPreview.teamCommissions || "0").gt(
              0,
            ) && (
              <div className="bg-slate-950/60 rounded-xl p-3 border border-violet-900/40">
                <div className="text-[11px] text-slate-400 mb-1">
                  {t("surgery.details.surgeonCommissionLabel", "عمولة الجراح")}
                </div>
                <div className="text-lg font-bold text-violet-400 font-mono">
                  {formatMoney(surgery.financialPreview.teamCommissions)}
                </div>
              </div>
            )}
          </div>

          <div
            className={`mt-2.5 text-[11px] flex items-center gap-1 ${
              isTerminal ? "text-emerald-400" : "text-amber-400"
            }`}
          >
            {isTerminal
              ? t(
                  "surgery.details.completedReviewBilling",
                  "اكتملت العملية؛ راجع بنود الرسوم والفاتورة للتأكد من استكمال الفوترة",
                )
              : t(
                  "surgery.details.pendingBillMsg",
                  "⏳ سيتم تسجيل رسوم العملية عند اكتمالها",
                )}
          </div>
        </div>
      )}

      {/* Team & Consumables Grid */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        {/* Team Section */}
        <div className="bg-slate-900/60 border border-slate-800 rounded-2xl p-5 flex flex-col">
          <h2 className="text-lg font-bold text-slate-100 mb-4 flex items-center gap-2">
            {t("surgery.details.medicalStaffTitle", "👨‍⚕️ الطاقم الطبي")}
          </h2>

          <div className="flex-1 overflow-y-auto mb-4 space-y-4">
            {[
              {
                title: t(
                  "surgery.details.surgeryTeamHeader",
                  "فريق الجراحة - Surgical Team",
                ),
                headerClass:
                  "text-sky-400 bg-sky-950/30 border-sky-900/50",
                members: surgery.team.filter((m) =>
                  ["SURGEON", "ASSISTANT_SURGEON"].includes(m.role),
                ),
                showEmpty: true,
              },
              {
                title: t(
                  "surgery.details.anesthesiaTeamHeader",
                  "فريق التخدير - Anesthesia Team",
                ),
                headerClass:
                  "text-amber-400 bg-amber-950/30 border-amber-900/50",
                members: surgery.team.filter((m) =>
                  ["ANESTHETIST", "TECHNICIAN"].includes(m.role),
                ),
                showEmpty: false,
              },
              {
                title: t(
                  "surgery.details.nursingTeamHeader",
                  "فريق التمريض - Nursing Team",
                ),
                headerClass:
                  "text-emerald-400 bg-emerald-950/30 border-emerald-900/50",
                members: surgery.team.filter((m) =>
                  ["SCRUB_NURSE", "CIRCULATING_NURSE"].includes(m.role),
                ),
                showEmpty: false,
              },
            ].map((group) => (
              <div key={group.title} className="space-y-2">
                <h3
                  className={`text-xs font-bold uppercase tracking-wider p-2 rounded border ${group.headerClass}`}
                >
                  {group.title}
                </h3>
                {group.members.map((member) => (
                  <div
                    key={member.id}
                    className="flex justify-between items-center p-3 bg-slate-950/50 rounded-xl border border-slate-800 gap-2"
                  >
                    <span className="font-semibold text-slate-200">
                      {member.user.fullName}
                    </span>
                    <div className="flex items-center gap-2">
                      <span className="text-xs text-slate-400 bg-slate-900 px-2 py-1 rounded border border-slate-800">
                        {getRoleLabel(member.role)}
                      </span>
                      {!isTerminal && (
                        <button
                          type="button"
                          data-testid={`remove-team-member-${member.id}`}
                          disabled={removeTeamMutation.isPending}
                          aria-label={t(
                            "surgery.details.removeMember",
                            "إزالة {{name}}",
                            { name: member.user.fullName },
                          )}
                          title={t("surgery.details.removeMemberTitle", "إزالة العضو")}
                          onClick={() => void handleRemoveTeamMember(member.id)}
                          className="p-1.5 rounded-lg text-rose-400 hover:bg-rose-950/60 hover:text-rose-300 transition disabled:opacity-40"
                        >
                          <Trash2 className="w-4 h-4" />
                        </button>
                      )}
                    </div>
                  </div>
                ))}
                {group.showEmpty && group.members.length === 0 && (
                  <div className="text-xs text-slate-500 italic px-2">
                    {t("common.none", "-- لا يوجد --")}
                  </div>
                )}
              </div>
            ))}
          </div>

          {!isTerminal && (
            <div className="bg-slate-900 p-3 rounded-xl border border-slate-800">
              <h3 className="text-xs font-bold text-slate-400 mb-2">
                {t(
                  "surgery.details.addTeamMemberTitle",
                  "➕ إضافة عضو للطاقم الطبي",
                )}
              </h3>
              <div className="flex flex-col gap-2">
                <select
                  aria-label={t(
                    "surgery.details.selectStaffPlaceholder",
                    "اختر الطبيب / الممرض...",
                  )}
                  className="bg-slate-950 border border-slate-700 rounded-lg px-2 py-2 text-sm text-slate-100"
                  value={selectedUser}
                  onChange={(e) => setSelectedUser(e.target.value)}
                >
                  <option value="">
                    {t(
                      "surgery.details.selectStaffPlaceholder",
                      "اختر الطبيب / الممرض...",
                    )}
                  </option>
                  {users.map((u) => (
                    <option key={u.id} value={u.id}>
                      {u.fullName}
                    </option>
                  ))}
                </select>
                <div className="flex gap-2">
                  <select
                    aria-label={t("surgery.details.roleLabel", "الدور الجراحي")}
                    className="flex-1 bg-slate-950 border border-slate-700 rounded-lg px-2 py-2 text-sm text-slate-100"
                    value={selectedRole}
                    onChange={(e) =>
                      setSelectedRole(e.target.value as SurgeryTeamRole)
                    }
                  >
                    {SURGERY_ROLES.map((r) => (
                      <option key={r} value={r}>
                        {getRoleLabel(r)}
                      </option>
                    ))}
                  </select>
                  <button
                    type="button"
                    disabled={!selectedUser || addTeamMutation.isPending}
                    onClick={() => void handleAddTeamMember()}
                    className="px-4 py-2 bg-sky-600 hover:bg-sky-500 text-white rounded-lg text-sm font-semibold disabled:opacity-50"
                  >
                    {t("common.add", "إضافة")}
                  </button>
                </div>
              </div>
            </div>
          )}
        </div>

        {/* Consumables Section */}
        <div className="bg-slate-900/60 border border-slate-800 rounded-2xl p-5 flex flex-col">
          <h2 className="text-lg font-bold text-slate-100 mb-4 flex items-center gap-2">
            {t("surgery.details.consumablesTitle", "💉 المستهلكات والأدوية")}
          </h2>

          <div className="flex-1 overflow-y-auto mb-4">
            <table className="w-full text-sm text-start">
              <thead className="text-slate-400 border-b border-slate-800">
                <tr>
                  <th className="pb-2 text-start">
                    {t("surgery.details.productHeader", "الصنف")}
                  </th>
                  <th className="pb-2 text-start">
                    {t("surgery.details.qtyHeader", "الكمية")}
                  </th>
                  <th className="pb-2 text-start">
                    {t("surgery.details.totalHeader", "الإجمالي")}
                  </th>
                </tr>
              </thead>
              <tbody>
                {surgery.consumables.map((c) => (
                  <tr key={c.id} className="border-b border-slate-800/50">
                    <td className="py-2 text-slate-200">{c.product.name}</td>
                    <td className="py-2 font-mono text-sky-400">
                      {Money.toFixed(c.quantity, 3)}
                    </td>
                    <td className="py-2 font-mono text-emerald-400">
                      {formatMoney(c.totalPrice)}
                    </td>
                  </tr>
                ))}
                {surgery.consumables.length === 0 && (
                  <tr>
                    <td
                      colSpan={3}
                      className="py-6 text-center text-xs text-slate-500"
                    >
                      {t("surgery.details.noConsumables", "لم تُصرف مستهلكات بعد.")}
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>

          <SurgerySourcePolicy />
          {!isTerminal && (
            <SurgeryConsumableForm
              key={surgery.id}
              caseId={surgery.id}
              products={products}
              onPosted={() => {
                void qc.invalidateQueries({
                  queryKey: queryKeys.surgery.caseDetails(surgery.id),
                });
              }}
            />
          )}
        </div>
      </div>

      {/* Surgical Workflows & Clinical Records */}
      <SurgeryWorkflowTabs surgery={surgery} isTerminal={isTerminal} />

      {/* CAP05 Surgical Safety Modal */}
      {showSafetyModal && (
        <SurgicalSafetyModal
          surgeryCaseId={surgery.id}
          users={users}
          onClose={() => {
            setShowSafetyModal(false);
            void qc.invalidateQueries({
              queryKey: queryKeys.surgery.safetySummary(surgery.id),
            });
            void qc.invalidateQueries({
              queryKey: queryKeys.surgery.caseDetails(surgery.id),
            });
          }}
        />
      )}

      {/* Accessible Lifecycle Status Confirmation Modal */}
      {pendingStatusTarget && (
        <SurgeryStatusConfirmModal
          targetStatus={pendingStatusTarget}
          consumablesCount={surgery.consumables.length}
          safetySummary={safetyQuery.data}
          isPending={updateStatusMutation.isPending}
          onCancel={() => setPendingStatusTarget(null)}
          onConfirm={() => void handleConfirmStatusChange()}
          onOpenSafetyModal={() => setShowSafetyModal(true)}
        />
      )}
    </div>
  );
}
