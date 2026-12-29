import { lazy } from "react";
import { Route } from "react-router-dom";
import { FeatureRoute } from "../components/FeatureRoute";

// --- Clinical ---
const PatientsPage = lazy(() =>
  import("../pages/PatientsPage").then((m) => ({ default: m.PatientsPage })),
);
const EncountersListPage = lazy(() => import("../pages/EncountersListPage"));
const EncounterDetailsPage = lazy(() => import("../pages/EncounterDetailsPage"));
const AppointmentsPage = lazy(() => import("../pages/AppointmentsPage"));
const AdmissionsPage = lazy(() => import("../pages/AdmissionsPage"));
const AdvancedAdmissionManagementPage = lazy(() => import("../pages/AdvancedAdmissionManagement"));
const ActiveInpatientsPage = lazy(() => import("../pages/ActiveInpatientsPage"));
const AdmissionDetailsPage = lazy(() => import("../pages/AdmissionDetailsPage")); // ✅
const DoctorRoundsPage = lazy(() => import("../pages/DoctorRoundsPage")); // ✅
const DischargePlanningPage = lazy(() => import("../pages/DischargePlanningPage")); // 🆕
const DischargeSummaryBuilderPage = lazy(() => import("../pages/DischargeSummaryBuilderPage").then(m => ({ default: m.DischargeSummaryBuilderPage }))); // 🆕
const BedManagementDashboardPage = lazy(() => import("../pages/BedManagementDashboard")); // 🆕
const ConsentFormsPage = lazy(() => import("../pages/clinical/consent-forms/ConsentFormsPage").then(m => ({ default: m.ConsentFormsPage }))); // 🆕 Consent Forms
const PatientChartPage = lazy(() => import("../pages/PatientChartPage")); // 🆕 EMR Patient Chart
const DeliveryRegistrationPage = lazy(() => import("../pages/obgyn/DeliveryRegistrationPage")); // 🆕 OBGYN
const AntenatalCarePage = lazy(() => import("../pages/obgyn/AntenatalCarePage")); // 🆕 ANC
const FertilityDashboardPage = lazy(() => import("../pages/obgyn/FertilityDashboardPage")); // 🆕 IVF
const AndrologyPage = lazy(() => import("../pages/andrology/AndrologyPage")); // 🆕 Andrology
const OrderSetsPage = lazy(() => import("../pages/OrderSetsPage")); // 🆕 Phase 3
const ClinicalPathwaysPage = lazy(() => import("../pages/ClinicalPathwaysPage")); // 🆕 Phase 3
const TriageDashboardPage = lazy(() =>
  import("../pages/clinical/triage/TriageDashboard").then((m) => ({
    default: m.TriageDashboard,
  })),
);

// ICU
const IcuDashboardPage = lazy(() => import("../pages/clinical/icu/IcuDashboard").then(m => ({ default: m.IcuDashboard })));
const IcuFlowsheetPage = lazy(() => import("../pages/clinical/icu/IcuFlowsheet").then(m => ({ default: m.IcuFlowsheet })));
const IcuPatientDetailPage = lazy(() => import("../pages/clinical/icu/IcuPatientDetail").then(m => ({ default: m.IcuPatientDetail })));

// Telehealth
const DoctorTelehealthDashboardPage = lazy(() => import("../pages/telehealth/DoctorTelehealthDashboard"));
const PatientTelehealthRoomPage = lazy(() => import("../pages/telehealth/PatientTelehealthRoom"));

// Registries & Care Gaps
const RegistriesDashboardPage = lazy(() => import("../pages/clinical/registries/RegistriesDashboard"));

// Advanced Scheduling & Waitlist
const ResourceSchedulerPage = lazy(() => import("../pages/clinical/scheduling/ResourceSchedulerPage"));
const WaitlistManagerPage = lazy(() => import("../pages/clinical/scheduling/WaitlistManager"));

const TriageAssessmentFormPage = lazy(() =>
  import("../pages/clinical/triage/TriageAssessmentForm").then((m) => ({
    default: m.TriageAssessmentForm,
  })),
);

// Specialized
const NursingStationPage = lazy(() => import("../pages/NursingStationPage"));
const NursingPatientDetailsPage = lazy(
  () => import("../pages/NursingPatientDetailsPage"),
);
const HousekeepingPage = lazy(() => import("../pages/HousekeepingPage"));

const LabWorklistPage = lazy(() => import("../pages/LabWorklistPage"));

const RadiologyWorklistPage = lazy(
  () => import("../pages/RadiologyWorklistPage"),
);

const PharmacyWorklistPage = lazy(() => import("../pages/PharmacyWorklistPage"));
const PharmacyStockPage = lazy(() => import("../pages/PharmacyStockPage"));
const PharmacyStockReportPage = lazy(
  () => import("../pages/PharmacyStockReportPage"),
);

const SurgerySchedulePage = lazy(() => import("../pages/SurgerySchedulePage"));
const SurgeryCaseDetailsPage = lazy(
  () => import("../pages/SurgeryCaseDetailsPage"),
);

export const ClinicalRoutes = (
  <>
    {/* Core Clinical */}
    <Route path="/patients" element={<PatientsPage />} />
    <Route path="/patients/:id/consents" element={<ConsentFormsPage />} /> {/* 🆕 Consent Forms */}
    <Route path="/patients/:id/chart" element={<PatientChartPage />} /> {/* 🆕 EMR Patient Chart */}
    <Route path="/encounters" element={<EncountersListPage />} />
    <Route path="/encounters/:id" element={<EncounterDetailsPage />} />
    <Route path="/appointments" element={<AppointmentsPage />} />
    <Route
      path="/admissions"
      element={
        <FeatureRoute feature="INPATIENT_ADT" moduleLabel="الإيواء والدخول">
          <AdmissionsPage />
        </FeatureRoute>
      }
    />
    <Route
      path="/admissions/advanced"
      element={
        <FeatureRoute feature="INPATIENT_ADT" moduleLabel="الإيواء المتقدم">
          <AdvancedAdmissionManagementPage />
        </FeatureRoute>
      }
    />
    <Route
      path="/admissions/:id"
      element={
        <FeatureRoute feature="INPATIENT_ADT" moduleLabel="تفاصيل الإيواء">
          <AdmissionDetailsPage />
        </FeatureRoute>
      }
    />
    <Route
      path="/active-inpatients"
      element={
        <FeatureRoute feature="INPATIENT_ADT" moduleLabel="حالات الإيواء">
          <ActiveInpatientsPage />
        </FeatureRoute>
      }
    />
    <Route
      path="/doctor-rounds"
      element={
        <FeatureRoute feature="INPATIENT_ADT" moduleLabel="جولات الأطباء">
          <DoctorRoundsPage />
        </FeatureRoute>
      }
    />
    <Route
      path="/discharge-planning"
      element={
        <FeatureRoute feature="INPATIENT_ADT" moduleLabel="تخطيط الخروج">
          <DischargePlanningPage />
        </FeatureRoute>
      }
    />
    <Route
      path="/discharge-summary/:admissionId"
      element={
        <FeatureRoute feature="INPATIENT_ADT" moduleLabel="ملخص الخروج">
          <DischargeSummaryBuilderPage />
        </FeatureRoute>
      }
    />
    <Route
      path="/bed-management"
      element={
        <FeatureRoute feature="INPATIENT_ADT" moduleLabel="إدارة الأسرة">
          <BedManagementDashboardPage />
        </FeatureRoute>
      }
    />
    <Route
      path="/obgyn/deliveries/new"
      element={
        <FeatureRoute feature="OBGYN" moduleLabel="النساء والولادة">
          <DeliveryRegistrationPage />
        </FeatureRoute>
      }
    />
    <Route
      path="/obgyn/anc"
      element={
        <FeatureRoute feature="OBGYN" moduleLabel="متابعة الحمل (ANC)">
          <AntenatalCarePage />
        </FeatureRoute>
      }
    />
    <Route
      path="/obgyn/fertility"
      element={
        <FeatureRoute feature="OBGYN" moduleLabel="الحقن المجهري والخصوبة">
          <FertilityDashboardPage />
        </FeatureRoute>
      }
    />
    <Route
      path="/andrology"
      element={
        <FeatureRoute feature="OBGYN" moduleLabel="أمراض الذكورة والعقم">
          <AndrologyPage />
        </FeatureRoute>
      }
    />
    <Route path="/triage" element={<TriageDashboardPage />} />
    <Route
      path="/clinical/icu"
      element={
        <FeatureRoute feature="ICU" moduleLabel="العناية المركزة">
          <IcuDashboardPage />
        </FeatureRoute>
      }
    />
    <Route
      path="/clinical/icu/flowsheet/:encounterId"
      element={
        <FeatureRoute feature="ICU" moduleLabel="العناية المركزة">
          <IcuFlowsheetPage />
        </FeatureRoute>
      }
    />
    <Route
      path="/clinical/icu/patient/:encounterId"
      element={
        <FeatureRoute feature="ICU" moduleLabel="العناية المركزة">
          <IcuPatientDetailPage />
        </FeatureRoute>
      }
    />
    {/* Triage Assessment Route */}
    <Route
      path="/clinical/triage/assess/:id"
      element={<TriageAssessmentFormPage />}
    />

    {/* Nursing & Housekeeping */}
    <Route
      path="/nursing"
      element={
        <FeatureRoute feature="INPATIENT_ADT" moduleLabel="محطة التمريض">
          <NursingStationPage />
        </FeatureRoute>
      }
    />
    <Route
      path="/nursing/patient/:id"
      element={
        <FeatureRoute feature="INPATIENT_ADT" moduleLabel="محطة التمريض">
          <NursingPatientDetailsPage />
        </FeatureRoute>
      }
    />
    <Route
      path="/housekeeping"
      element={
        <FeatureRoute feature="INPATIENT_ADT" moduleLabel="تجهيز الأسرة">
          <HousekeepingPage />
        </FeatureRoute>
      }
    />

    {/* Lab */}
    <Route
      path="/lab"
      element={
        <FeatureRoute feature="LAB" moduleLabel="مختبر التحاليل">
          <LabWorklistPage />
        </FeatureRoute>
      }
    />

    {/* Radiology */}
    <Route
      path="/radiology"
      element={
        <FeatureRoute feature="RADIOLOGY" moduleLabel="الأشعة والتصوير الطبي">
          <RadiologyWorklistPage />
        </FeatureRoute>
      }
    />

    {/* Pharmacy */}
    <Route
      path="/pharmacy"
      element={
        <FeatureRoute feature="PHARMACY" moduleLabel="الصيدلية">
          <PharmacyWorklistPage />
        </FeatureRoute>
      }
    />
    <Route
      path="/pharmacy/stock"
      element={
        <FeatureRoute feature="PHARMACY" moduleLabel="مخزون الصيدلية">
          <PharmacyStockPage />
        </FeatureRoute>
      }
    />
    <Route
      path="/pharmacy/stock-report"
      element={
        <FeatureRoute feature="PHARMACY" moduleLabel="تقارير مخزون الصيدلية">
          <PharmacyStockReportPage />
        </FeatureRoute>
      }
    />

    {/* Surgery */}
    <Route
      path="/surgery"
      element={
        <FeatureRoute feature="SURGERY" moduleLabel="العمليات الجراحية">
          <SurgerySchedulePage />
        </FeatureRoute>
      }
    />
    <Route
      path="/surgery/:id"
      element={
        <FeatureRoute feature="SURGERY" moduleLabel="العمليات الجراحية">
          <SurgeryCaseDetailsPage />
        </FeatureRoute>
      }
    />

    {/* EMR - Phase 3 (Order Sets & Clinical Pathways) */}
    <Route path="/clinical/order-sets" element={<OrderSetsPage />} />
    <Route path="/clinical/pathways" element={<ClinicalPathwaysPage />} />

    {/* Telehealth */}
    <Route path="/telehealth/doctor" element={<DoctorTelehealthDashboardPage />} />
    <Route path="/telehealth/room/:id" element={<PatientTelehealthRoomPage />} />

    {/* Registries */}
    <Route path="/clinical/registries" element={<RegistriesDashboardPage />} />

    {/* Advanced Scheduling */}
    <Route path="/clinical/scheduling" element={<ResourceSchedulerPage />} />
    <Route path="/clinical/waitlist" element={<WaitlistManagerPage />} />
  </>
);
