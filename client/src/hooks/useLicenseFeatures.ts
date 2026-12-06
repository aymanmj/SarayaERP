import { useLicenseStore } from "../stores/licenseStore";

export function useLicenseFeatures() {
  const edition = useLicenseStore((state) => state.edition);
  const features = useLicenseStore((state) => state.features);
  const hasFeature = useLicenseStore((state) => state.hasFeature);
  const licenseState = useLicenseStore((state) => state.licenseState);

  return {
    edition,
    features,
    hasFeature,
    licenseState,
    isLoading: licenseState === "idle" || licenseState === "loading",
    isEnterprise: edition === "ENTERPRISE",
    isStandard: edition === "STANDARD" || edition === "PRO",
  };
}
