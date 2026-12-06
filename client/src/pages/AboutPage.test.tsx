import { describe, it, expect, beforeEach } from "vitest";
import { render, screen } from "@testing-library/react";
import { AboutPage } from "./AboutPage";
import { APP_VERSION_LABEL } from "../config/appVersion";
import { useLicenseStore } from "../stores/licenseStore";

describe("AboutPage", () => {
  beforeEach(() => {
    useLicenseStore.setState({
      edition: "ENTERPRISE",
      details: {
        hospitalName: "مستشفى السرايا النموذجي",
        plan: "ENTERPRISE_CLINICAL",
      },
    });
  });

  it("renders unified canonical release version and excludes stale version strings", () => {
    const { container } = render(<AboutPage />);

    expect(screen.getAllByText(APP_VERSION_LABEL).length).toBeGreaterThanOrEqual(2);
    expect(container.textContent).not.toContain("v1.1.0");
    expect(container.textContent).not.toContain("v1.0.0");
    expect(container.textContent).not.toContain("v4.0");
  });

  it("displays active license edition, facility name, and company contact channels", () => {
    render(<AboutPage />);

    expect(screen.getByText("ENTERPRISE_CLINICAL")).toBeInTheDocument();
    expect(screen.getByText("مستشفى السرايا النموذجي")).toBeInTheDocument();
    expect(screen.getByText("alsarayatech.ly")).toBeInTheDocument();
    expect(screen.getByText("info@alsarayatech.ly")).toBeInTheDocument();
    expect(screen.getByText("0916523434")).toBeInTheDocument();
  });
});
