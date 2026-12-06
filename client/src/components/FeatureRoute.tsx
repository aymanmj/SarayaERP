import { type ReactNode, useState } from "react";
import { Link } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { ArrowRight, KeyRound, Lock, RefreshCw } from "lucide-react";
import { toast } from "sonner";
import { useLicenseFeatures } from "../hooks/useLicenseFeatures";
import { useLicenseStore } from "../stores/licenseStore";

type FeatureRouteProps = {
  feature: string;
  moduleLabel?: string;
  children: ReactNode;
};

/**
 * Route-level license feature guard.
 * Blocks direct URL access to unlicensed modules while offering immediate
 * subscription sync or navigation back to the main dashboard.
 */
export const FeatureRoute = ({
  feature,
  moduleLabel,
  children,
}: FeatureRouteProps) => {
  const { t, i18n } = useTranslation();
  const { edition, hasFeature, isLoading } = useLicenseFeatures();
  const syncLicense = useLicenseStore((s) => s.syncLicense);
  const [syncing, setSyncing] = useState(false);
  const isRtl = i18n.language?.startsWith("ar") ?? true;

  if (isLoading) {
    return (
      <div
        data-testid="feature-route-loading"
        className="min-h-[60vh] flex flex-col items-center justify-center gap-3 text-slate-400"
      >
        <div className="w-8 h-8 border-2 border-emerald-500 border-t-transparent rounded-full animate-spin" />
        <span className="text-sm">
          {t(
            "license.checkingFeature",
            isRtl ? "جارٍ التحقق من صلاحيات الباقة..." : "Checking subscription permissions...",
          )}
        </span>
      </div>
    );
  }

  if (!hasFeature(feature)) {
    const displayModule = moduleLabel || feature;

    const handleSync = async () => {
      setSyncing(true);
      const res = await syncLicense();
      setSyncing(false);
      if (res.success) {
        toast.success(res.message);
      } else {
        toast.error(res.message);
      }
    };

    return (
      <div
        data-testid="feature-not-licensed"
        dir={isRtl ? "rtl" : "ltr"}
        className="min-h-[65vh] flex items-center justify-center p-6"
      >
        <div className="max-w-lg w-full rounded-2xl border border-amber-500/30 bg-slate-900/90 p-7 text-center shadow-2xl space-y-5">
          <div className="mx-auto w-14 h-14 rounded-2xl bg-amber-500/15 border border-amber-400/30 flex items-center justify-center text-amber-400">
            <Lock size={26} />
          </div>

          <div className="space-y-2">
            <h2 className="text-xl font-bold text-slate-100">
              {t(
                "license.moduleNotIncludedTitle",
                isRtl
                  ? "الوحدة غير مفعّلة في باقة الاشتراك الحالية"
                  : "Module Not Enabled in Current Subscription",
              )}
            </h2>
            <p className="text-sm text-slate-300 leading-relaxed">
              {t(
                "license.moduleNotIncludedDesc",
                isRtl
                  ? `وحدة (${displayModule}) غير مشمولة ضمن ترخيص باقة "${edition}" الحالية. يرجى التواصل مع مزوّد النظام لتفعيلها أو مزامنة الاشتراك بعد الترقية.`
                  : `Module (${displayModule}) is not included in the current "${edition}" plan. Please contact your vendor to enable it or sync your subscription after upgrading.`,
              )}
            </p>
          </div>

          <div className="rounded-xl bg-slate-950/60 border border-slate-800 px-4 py-2.5 text-xs text-slate-400 flex items-center justify-between">
            <span>{t("license.currentEdition", isRtl ? "الباقة الحالية" : "Current Plan")}:</span>
            <span className="font-mono font-semibold text-amber-300">
              {edition} ({feature})
            </span>
          </div>

          <div className="flex flex-wrap items-center justify-center gap-3 pt-1">
            <button
              type="button"
              disabled={syncing}
              onClick={handleSync}
              className="saraya-solid-bg inline-flex items-center gap-2 px-4 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-xs font-semibold transition-colors disabled:opacity-50 cursor-pointer"
              style={{ color: "#ffffff" }}
            >
              <RefreshCw size={14} className={syncing ? "animate-spin" : ""} />
              <span>{t("license.syncSubscription", isRtl ? "مزامنة الاشتراك" : "Sync Subscription")}</span>
            </button>

            <Link
              to="/"
              className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-200 text-xs font-semibold border border-slate-700 transition-colors"
            >
              <ArrowRight size={14} className={isRtl ? "" : "rotate-180"} />
              <span>{t("license.returnHome", isRtl ? "العودة للرئيسية" : "Back to Dashboard")}</span>
            </Link>

            <Link
              to="/activation"
              className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl bg-amber-500/15 hover:bg-amber-500/25 text-amber-300 text-xs font-semibold border border-amber-500/30 transition-colors"
            >
              <KeyRound size={14} />
              <span>{t("license.manageLicense", isRtl ? "إدارة التفعيل والترخيص" : "Manage License")}</span>
            </Link>
          </div>
        </div>
      </div>
    );
  }

  return <>{children}</>;
};
