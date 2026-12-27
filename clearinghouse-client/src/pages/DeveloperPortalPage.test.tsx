import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { clhApi as api } from "../api/client";
import { DeveloperPortalPage } from "./DeveloperPortalPage";

vi.mock("../api/client", () => ({
  clhApi: {
    get: vi.fn(),
    post: vi.fn(),
  },
}));

describe("DeveloperPortalPage (Phase 29 Sandbox & Onboarding)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(api.get).mockImplementation((url: string) => {
      if (url === "/fhir/ig") {
        return Promise.resolve({
          data: {
            version: "1.0.0",
            fhirVersion: ["4.0.1"],
            deprecationPolicy: {
              breakingChangeNoticeDays: 180,
              versioningScheme: "SemVer 2.0.0",
            },
            profiles: [
              {
                id: "LibyaNationalClaim",
                type: "Claim",
                url: "https://nchic.gov.ly/fhir/StructureDefinition/LibyaNationalClaim",
                title: "Libya National Claim Profile",
              },
            ],
            codeSystems: [
              {
                id: "nchic-error-codes",
                url: "https://nchic.gov.ly/fhir/CodeSystem/nchic-error-codes",
                title: "NCHIC Error Codes",
                conceptCount: 15,
              },
            ],
          },
        });
      }
      if (url === "/fhir/examples") {
        return Promise.resolve({
          data: {
            examples: [
              {
                name: "claim-valid",
                resourceType: "Claim",
                profileId: "LibyaNationalClaim",
                expectedValid: true,
                expectedErrorCodes: [],
                descriptionAr: "مطالبة صالحة",
              },
            ],
          },
        });
      }
      if (url === "/fhir/examples/claim-valid") {
        return Promise.resolve({
          data: { resourceType: "Claim", status: "active" },
        });
      }
      return Promise.reject(new Error(`Unexpected GET ${url}`));
    });
  });

  it("loads IG summary, executes $validate sandbox, and runs 7-check conformance suite", async () => {
    vi.mocked(api.post).mockImplementation((url: string) => {
      if (url === "/fhir/$validate") {
        return Promise.resolve({
          data: {
            resourceType: "OperationOutcome",
            issue: [
              {
                severity: "information",
                code: "informational",
                diagnostics: "Resource conforms to Libya NCHIC FHIR R4 profile",
              },
            ],
          },
        });
      }
      if (url === "/developer/sandbox/conformance") {
        return Promise.resolve({
          data: {
            runCode: "CONF-2026-ABCD1234",
            applicationNumber: null,
            persisted: false,
            igVersion: "1.0.0",
            status: "PASSED",
            totalChecks: 7,
            passedChecks: 7,
            failedChecks: 0,
            readyForCertification: true,
            checks: [
              {
                id: "CONF-01",
                titleAr: "مطابقة مطالبة التأمين",
                titleEn: "LibyaNationalClaim",
                passed: true,
                errorCodes: [],
                details: "Valid Claim",
              },
            ],
          },
        });
      }
      return Promise.reject(new Error(`Unexpected POST ${url}`));
    });

    render(<DeveloperPortalPage />);

    // Tab 1: IG Summary
    await waitFor(() => {
      expect(screen.getByText("LibyaNationalClaim")).toBeInTheDocument();
      expect(screen.getByText("nchic-error-codes")).toBeInTheDocument();
    });

    // Tab 2: $validate Sandbox
    fireEvent.click(screen.getByText("مختبر التحقق ($validate Sandbox)"));
    await waitFor(() => {
      expect(screen.getByLabelText("FHIR JSON Payload")).toHaveValue(
        JSON.stringify({ resourceType: "Claim", status: "active" }, null, 2),
      );
    });
    fireEvent.click(screen.getByText("فحص الحمولة عبر $validate"));
    await waitFor(() => {
      expect(
        screen.getByText("Resource conforms to Libya NCHIC FHIR R4 profile"),
      ).toBeInTheDocument();
    });

    // Tab 3: Onboarding & Automated Conformance
    fireEvent.click(screen.getByText("التأهيل والاعتماد الآلي"));
    fireEvent.click(screen.getByText("تشغيل حزمة اختبارات المطابقة الآلية (7/7)"));
    await waitFor(() => {
      expect(
        screen.getByText("اجتاز جميع فحوص المطابقة — جاهز للاعتماد"),
      ).toBeInTheDocument();
      expect(screen.getByText("7/7")).toBeInTheDocument();
    });
  });
});
