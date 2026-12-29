import { type ReactNode } from "react";
import { Navigate } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { useLicenseFeatures } from "../hooks/useLicenseFeatures";

type FeatureRouteProps = {
  feature: string;
  moduleLabel?: string;
  children: ReactNode;
};

/**
 * Silent route-level license feature guard (WP-PKG-4).
 * Redirects direct URL access to unlicensed modules straight to "/"
 * without exposing lock screens, feature codes, or unpurchased plan names.
 */
export const FeatureRoute = ({ feature, children }: FeatureRouteProps) => {
  const { t, i18n } = useTranslation();
  const { hasFeature, isLoading } = useLicenseFeatures();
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
            isRtl
              ? "جارٍ التحقق من الصلاحيات..."
              : "Checking permissions...",
          )}
        </span>
      </div>
    );
  }

  if (!hasFeature(feature)) {
    return <Navigate to="/" replace />;
  }

  return <>{children}</>;
};
