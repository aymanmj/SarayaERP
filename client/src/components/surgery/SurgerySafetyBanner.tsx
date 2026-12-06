import { AlertTriangle, CheckCircle2, ShieldAlert, ShieldCheck } from "lucide-react";
import { useTranslation } from "react-i18next";
import type { SurgerySafetySummary } from "../../api/surgery";

interface SurgerySafetyBannerProps {
  summary?: SurgerySafetySummary;
  isLoading: boolean;
  onOpenSafetyModal: () => void;
}

export function SurgerySafetyBanner({
  summary,
  isLoading,
  onOpenSafetyModal,
}: SurgerySafetyBannerProps) {
  const { t } = useTranslation();

  if (isLoading) {
    return (
      <div className="bg-slate-900/70 border border-slate-800 rounded-2xl p-4 animate-pulse flex items-center justify-between">
        <span className="text-xs text-slate-400">
          {t("surgery.safety.loading", "جارِ فحص جاهزية السلامة الجراحية (WHO)...")}
        </span>
      </div>
    );
  }

  if (!summary) return null;

  const { readiness, countItems } = summary;
  const hasDiscrepancy = readiness.discrepancyCountItems > 0;
  const hasUnresolvedCount = readiness.unresolvedCountItems > 0;

  return (
    <div
      data-testid="surgery-safety-banner"
      className={`rounded-2xl border p-4 flex flex-col lg:flex-row lg:items-center justify-between gap-4 ${
        hasDiscrepancy
          ? "bg-rose-950/30 border-rose-700/60"
          : readiness.canCloseAndComplete
            ? "bg-emerald-950/25 border-emerald-700/50"
            : "bg-slate-900/70 border-slate-800"
      }`}
    >
      <div className="space-y-2">
        <div className="flex flex-wrap items-center gap-2">
          {readiness.canCloseAndComplete ? (
            <ShieldCheck className="w-5 h-5 text-emerald-400 shrink-0" />
          ) : hasDiscrepancy ? (
            <ShieldAlert className="w-5 h-5 text-rose-400 shrink-0" />
          ) : (
            <AlertTriangle className="w-5 h-5 text-amber-400 shrink-0" />
          )}

          <span className="text-sm font-bold text-slate-100">
            {t("surgery.safety.stripTitle", "مؤشر السلامة الجراحية والعدّ والتخدير (CAP05)")}
          </span>

          <span
            className={`text-[11px] font-semibold px-2.5 py-0.5 rounded-full border ${
              readiness.canCloseAndComplete
                ? "bg-emerald-900/50 text-emerald-300 border-emerald-500/40"
                : hasDiscrepancy
                  ? "bg-rose-900/50 text-rose-300 border-rose-500/40"
                  : "bg-amber-900/40 text-amber-300 border-amber-500/40"
            }`}
          >
            {readiness.canCloseAndComplete
              ? t("surgery.safety.readyToClose", "جاهز للإغلاق وإنهاء العملية")
              : hasDiscrepancy
                ? t("surgery.safety.discrepancyAlert", "يوجد فرق في العدّ الجراحي!")
                : readiness.canStartIncision
                  ? t("surgery.safety.readyForIncision", "جاهز للشق الجراحي — متبقي مراحل إغلاق")
                  : t("surgery.safety.gatesPending", "بانتظار استكمال بوابات السلامة")}
          </span>
        </div>

        {/* Readiness Pills */}
        <div className="flex flex-wrap items-center gap-2 text-xs">
          {[
            {
              key: "signIn",
              label: t("surgery.safety.signIn", "Sign In"),
              done: readiness.signInDone,
            },
            {
              key: "timeOut",
              label: t("surgery.safety.timeOut", "Time Out"),
              done: readiness.timeOutDone,
            },
            {
              key: "signOut",
              label: t("surgery.safety.signOut", "Sign Out"),
              done: readiness.signOutDone,
            },
          ].map((step) => (
            <span
              key={step.key}
              className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border font-medium ${
                step.done
                  ? "bg-emerald-950/50 text-emerald-300 border-emerald-700/50"
                  : "bg-slate-950 text-slate-400 border-slate-800"
              }`}
            >
              {step.done && <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400" />}
              <span>{step.label}</span>
            </span>
          ))}

          {/* Count Status */}
          <span
            className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border font-medium ${
              hasDiscrepancy
                ? "bg-rose-950/60 text-rose-300 border-rose-700/60"
                : hasUnresolvedCount
                  ? "bg-amber-950/40 text-amber-300 border-amber-700/50"
                  : "bg-slate-950 text-slate-300 border-slate-800"
            }`}
          >
            {hasDiscrepancy
              ? t("surgery.safety.countsDiscrepancy", "عدّ الأدوات: فرق ({{count}})", {
                  count: readiness.discrepancyCountItems,
                })
              : hasUnresolvedCount
                ? t("surgery.safety.countsOpen", "عدّ الأدوات: مفتوح ({{count}})", {
                    count: readiness.unresolvedCountItems,
                  })
                : t("surgery.safety.countsMatched", "عدّ الأدوات: مطابق ({{total}})", {
                    total: countItems.length,
                  })}
          </span>

          {/* Anesthesia Status */}
          <span
            className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border font-medium ${
              readiness.anesthesiaSigned
                ? "bg-emerald-950/50 text-emerald-300 border-emerald-700/50"
                : summary.anesthesiaRecord
                  ? "bg-amber-950/40 text-amber-300 border-amber-700/50"
                  : "bg-slate-950 text-slate-400 border-slate-800"
            }`}
          >
            {readiness.anesthesiaSigned
              ? t("surgery.safety.anesthesiaSigned", "سجل التخدير: موقّع")
              : summary.anesthesiaRecord
                ? t("surgery.safety.anesthesiaDraft", "سجل التخدير: مسودة")
                : t("surgery.safety.anesthesiaPending", "سجل التخدير: غير مدخل")}
          </span>
        </div>
      </div>

      <button
        type="button"
        onClick={onOpenSafetyModal}
        className="px-4 py-2 rounded-xl bg-sky-600 hover:bg-sky-500 text-white text-xs font-bold shrink-0 transition"
      >
        {t("surgery.safety.openSafetyConsole", "🛡️ فتح وحدة السلامة والعدّ والتخدير")}
      </button>
    </div>
  );
}
