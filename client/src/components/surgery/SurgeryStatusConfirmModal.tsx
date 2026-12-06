import { AlertTriangle, ShieldAlert } from "lucide-react";
import { useTranslation } from "react-i18next";
import type { SurgerySafetySummary, SurgeryStatus } from "../../api/surgery";

interface SurgeryStatusConfirmModalProps {
  targetStatus: SurgeryStatus;
  consumablesCount: number;
  safetySummary?: SurgerySafetySummary;
  isPending: boolean;
  onConfirm: () => void;
  onCancel: () => void;
  onOpenSafetyModal: () => void;
}

export function SurgeryStatusConfirmModal({
  targetStatus,
  consumablesCount,
  safetySummary,
  isPending,
  onConfirm,
  onCancel,
  onOpenSafetyModal,
}: SurgeryStatusConfirmModalProps) {
  const { t } = useTranslation();

  const statusLabels: Record<SurgeryStatus, string> = {
    SCHEDULED: t("surgery.status.scheduled", "مجدولة"),
    IN_PROGRESS: t("surgery.status.inProgress", "جارية الآن"),
    RECOVERY: t("surgery.status.recovery", "إفاقة"),
    COMPLETED: t("surgery.status.completed", "مكتملة"),
    CANCELLED: t("surgery.status.cancelled", "ملغاة"),
  };

  const hasSafetyBlocker =
    targetStatus === "COMPLETED" &&
    Boolean(safetySummary) &&
    !safetySummary?.readiness.canCloseAndComplete;

  const isCancel = targetStatus === "CANCELLED";

  return (
    <div className="fixed inset-0 bg-black/75 flex items-center justify-center z-50 p-4 backdrop-blur-sm">
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="surgery-status-confirm-title"
        className="bg-slate-900 border border-slate-700 rounded-2xl p-6 w-full max-w-md space-y-4 shadow-2xl"
      >
        <div className="flex items-start gap-3">
          {isCancel || hasSafetyBlocker ? (
            <ShieldAlert className="w-6 h-6 text-amber-400 shrink-0 mt-0.5" />
          ) : (
            <AlertTriangle className="w-6 h-6 text-sky-400 shrink-0 mt-0.5" />
          )}
          <div>
            <h2
              id="surgery-status-confirm-title"
              className="text-lg font-bold text-slate-100"
            >
              {t("surgery.confirmModal.title", "تأكيد تغيير حالة العملية")}
            </h2>
            <p className="text-sm text-slate-300 mt-1">
              {t(
                "surgery.details.confirmStatusChange",
                "هل أنت متأكد من تغيير الحالة إلى {{status}}؟",
                { status: statusLabels[targetStatus] },
              )}
            </p>
          </div>
        </div>

        {targetStatus === "COMPLETED" && (
          <div className="bg-slate-950/70 border border-slate-800 rounded-xl p-3 text-xs text-slate-300 space-y-1.5">
            <p>
              {t(
                "surgery.confirmModal.completeBillingHint",
                "سيتم ترحيل رسوم العملية وعمولات الطاقم الجراحي إلى الفاتورة تلقائياً عند الإغلاق.",
              )}
            </p>
          </div>
        )}

        {isCancel && consumablesCount > 0 && (
          <div className="bg-rose-950/40 border border-rose-700/50 rounded-xl p-3 text-xs text-rose-300">
            {t(
              "surgery.details.cancelBlockedConsumables",
              "لا يمكن إلغاء العملية بعد صرف مستهلكات من المخزن.",
            )}
          </div>
        )}

        {hasSafetyBlocker && safetySummary && (
          <div className="bg-amber-950/40 border border-amber-700/50 rounded-xl p-3 text-xs text-amber-200 space-y-2">
            <p className="font-semibold">
              {t(
                "surgery.confirmModal.safetyWarningTitle",
                "تنبيه بوابات السلامة الجراحية (CAP05):",
              )}
            </p>
            <ul className="list-disc ps-4 space-y-1 text-amber-300/90">
              {safetySummary.readiness.discrepancyCountItems > 0 && (
                <li>
                  {t(
                    "surgery.confirmModal.discrepancyWarning",
                    "يوجد فرق غير محلول في عدّ الأدوات/الشاش.",
                  )}
                </li>
              )}
              {safetySummary.readiness.unresolvedCountItems > 0 && (
                <li>
                  {t(
                    "surgery.confirmModal.openCountsWarning",
                    "توجد بنود عدّ جراحي لم تُطابق نهائياً بعد.",
                  )}
                </li>
              )}
              {(!safetySummary.readiness.signInDone ||
                !safetySummary.readiness.timeOutDone ||
                !safetySummary.readiness.signOutDone) && (
                <li>
                  {t(
                    "surgery.confirmModal.whoPendingWarning",
                    "قائمة WHO الجراحية غير مكتملة بجميع مراحلها.",
                  )}
                </li>
              )}
              {!safetySummary.readiness.anesthesiaSigned && (
                <li>
                  {t(
                    "surgery.confirmModal.anesthesiaUnsignedWarning",
                    "سجل التخدير غير موقّع نهائياً بعد.",
                  )}
                </li>
              )}
            </ul>
            <button
              type="button"
              onClick={() => {
                onCancel();
                onOpenSafetyModal();
              }}
              className="text-sky-400 hover:text-sky-300 underline font-semibold"
            >
              {t(
                "surgery.confirmModal.goToSafetyModal",
                "مراجعة وحدة السلامة الجراحية الآن",
              )}
            </button>
          </div>
        )}

        <div className="flex justify-end gap-2 pt-3 border-t border-slate-800">
          <button
            type="button"
            onClick={onCancel}
            disabled={isPending}
            className="px-4 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-200 text-sm"
          >
            {t("common.cancel", "إلغاء")}
          </button>
          <button
            type="button"
            onClick={onConfirm}
            disabled={isPending}
            className={`px-5 py-2 rounded-xl text-white text-sm font-bold disabled:opacity-50 ${
              isCancel
                ? "bg-rose-600 hover:bg-rose-500"
                : targetStatus === "COMPLETED"
                  ? "bg-emerald-600 hover:bg-emerald-500"
                  : "bg-sky-600 hover:bg-sky-500"
            }`}
          >
            {isPending
              ? t("common.saving", "جارِ الحفظ...")
              : t("surgery.confirmModal.confirmBtn", "تأكيد التنفيذ")}
          </button>
        </div>
      </div>
    </div>
  );
}
