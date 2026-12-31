import { lazy } from "react";
import { Route } from "react-router-dom";
import { FeatureRoute } from "../components/FeatureRoute";

// --- Admin & Settings ---
const OrganizationSettingsPage = lazy(
  () => import("../pages/OrganizationSettingsPage"),
);
const DepartmentsPage = lazy(() => import("../pages/settings/DepartmentsPage"));
const SpecialtiesPage = lazy(() => import("../pages/settings/SpecialtiesPage"));
const BedManagementSettingsPage = lazy(
  () => import("../pages/settings/BedManagementSettingsPage"),
);
const ServicesMasterPage = lazy(() => import("../pages/ServicesMasterPage"));
const BackupSettingsPage = lazy(() => import("../pages/settings/BackupSettingsPage"));
const SystemSettingsPage = lazy(() => import("../pages/settings/SystemSettingsPage"));
const PaymentGatewaySettingsPage = lazy(
  () => import("../pages/settings/PaymentGatewaySettingsPage"),
);
const PriceListsPage = lazy(() => import("../pages/PriceListsPage"));
const PriceListDetailsPage = lazy(() => import("../pages/PriceListDetailsPage"));
const UsersAndRolesPage = lazy(() => import("../pages/UsersAndRolesPage"));
const AuditLogsPage = lazy(() => import("../pages/AuditLogsPage"));
const IntegrationPage = lazy(() => import("../pages/IntegrationPage"));
const ExecutiveDashboardPage = lazy(() =>
  import("../pages/dashboard/ExecutiveDashboard").then((m) => ({
    default: m.ExecutiveDashboard,
  })),
);
const ClinicalKpisPage = lazy(() => import("../pages/ClinicalKpisPage"));
const DoctorPerformancePage = lazy(() => import("../pages/DoctorPerformancePage"));
const CommissionSettingsPage = lazy(() => import("../pages/settings/CommissionSettingsPage"));
const RevenueDepartmentPage = lazy(() => import("../pages/RevenueDepartmentPage"));
const ReferralsPage = lazy(() => import("../pages/ReferralsPage"));
const NoteTemplatesPage = lazy(() => import("../pages/settings/NoteTemplatesPage"));
const OrganizationsPage = lazy(() => import("../pages/settings/OrganizationsPage"));
const BranchesAccessPage = lazy(() => import("../pages/settings/BranchesAccessPage"));
const ComplianceDashboardPage = lazy(() => import("../pages/settings/ComplianceDashboardPage"));

// --- HR ---
const PayrollPage = lazy(() => import("../pages/PayrollPage"));
const AttendancePage = lazy(() => import("../pages/AttendancePage"));
const ShiftsPage = lazy(() => import("../pages/ShiftsPage"));
const RosterPage = lazy(() => import("../pages/RosterPage"));
const LeavesPage = lazy(() => import("../pages/LeavesPage"));
const EmployeesPage = lazy(() => import("../pages/hr/EmployeesPage"));
const EmployeeFormPage = lazy(() => import("../pages/hr/EmployeeFormPage"));
const EmployeeDetailsPage = lazy(() => import("../pages/hr/EmployeeDetailsPage"));
const OrgStructurePage = lazy(() => import("../pages/hr/OrgStructurePage"));
const MyHrPortalPage = lazy(() => import("../pages/hr/MyHrPortalPage"));
const DoctorSettlementsPage = lazy(
  () => import("../pages/hr/DoctorSettlementsPage"),
);

const DoctorSchedulesPage = lazy(() => import("../pages/settings/DoctorSchedulesPage"));

// --- Quality & Patient Safety ---
const QualityAndSafetyPage = lazy(() => import("../pages/QualityAndSafetyPage"));

// --- Electronic Archive & DMS ---
const ArchivePage = lazy(() => import("../pages/archive/ArchivePage"));

export const AdminRoutes = (
  <>
    {/* Admin & Settings */}
    <Route path="/users" element={<UsersAndRolesPage />} />
    <Route path="/settings" element={<OrganizationSettingsPage />} />
    <Route path="/settings/organizations" element={<OrganizationsPage />} />
    <Route path="/settings/branch-access" element={<BranchesAccessPage />} />
    <Route path="/settings/compliance" element={<ComplianceDashboardPage />} />
    <Route
      path="/settings/departments"
      element={<DepartmentsPage />}
    />
    {/* ✅ جداول الأطباء */}
    <Route
      path="/settings/doctor-schedules"
      element={<DoctorSchedulesPage />}
    />
    <Route
      path="/settings/specialties"
      element={<SpecialtiesPage />}
    />
    <Route
      path="/settings/bed-management"
      element={
        <FeatureRoute feature="INPATIENT_ADT">
          <BedManagementSettingsPage />
        </FeatureRoute>
      }
    />
    <Route
      path="/settings/price-lists"
      element={<PriceListsPage />}
    />
    <Route path="/settings/backup" element={<BackupSettingsPage />} />
    <Route path="/settings/system" element={<SystemSettingsPage />} />
    <Route
      path="/settings/payment-gateways"
      element={
        <FeatureRoute
          feature="PAYMENT_GATEWAY"
          moduleLabel="بوابات الدفع الإلكتروني"
        >
          <PaymentGatewaySettingsPage />
        </FeatureRoute>
      }
    />
    <Route path="/settings/commissions" element={<CommissionSettingsPage />} />
    <Route
      path="/price-lists/:id"
      element={<PriceListDetailsPage />}
    />
    <Route path="/services" element={<ServicesMasterPage />} />

    <Route path="/audit/logs" element={<AuditLogsPage />} />
    <Route
      path="/integration"
      element={
        <FeatureRoute feature="DEVICE_INTEGRATION">
          <IntegrationPage />
        </FeatureRoute>
      }
    />
    <Route
      path="/analytics/executive"
      element={
        <FeatureRoute feature="ADVANCED_ANALYTICS" moduleLabel="اللوحة التنفيذية (KPIs)">
          <ExecutiveDashboardPage />
        </FeatureRoute>
      }
    />
    <Route
      path="/analytics/clinical-kpis"
      element={
        <FeatureRoute feature="ADVANCED_ANALYTICS" moduleLabel="مؤشرات الجودة (HIMSS)">
          <ClinicalKpisPage />
        </FeatureRoute>
      }
    />
    <Route path="/reports/doctor-performance" element={<DoctorPerformancePage />} />
    <Route path="/reports/revenue-department" element={<RevenueDepartmentPage />} />
    <Route
      path="/referrals"
      element={
        <FeatureRoute feature="ARCHIVE_DMS">
          <ReferralsPage />
        </FeatureRoute>
      }
    />
    <Route path="/settings/note-templates" element={<NoteTemplatesPage />} />

    {/* ✅ Quality & Patient Safety */}
    <Route
      path="/quality"
      element={
        <FeatureRoute feature="QUALITY">
          <QualityAndSafetyPage />
        </FeatureRoute>
      }
    />

    {/* ✅ Electronic Archive & Official Correspondence */}
    <Route
      path="/archive"
      element={
        <FeatureRoute feature="ARCHIVE_DMS">
          <ArchivePage />
        </FeatureRoute>
      }
    />

    {/* HR */}
    <Route
      path="/hr/employees"
      element={
        <FeatureRoute feature="HR" moduleLabel="شؤون الموظفين">
          <EmployeesPage />
        </FeatureRoute>
      }
    />
    <Route
      path="/hr/employees/new"
      element={
        <FeatureRoute feature="HR" moduleLabel="شؤون الموظفين">
          <EmployeeFormPage />
        </FeatureRoute>
      }
    />
    <Route
      path="/hr/employees/:id"
      element={
        <FeatureRoute feature="HR" moduleLabel="شؤون الموظفين">
          <EmployeeDetailsPage />
        </FeatureRoute>
      }
    />
    <Route
      path="/hr/employees/:id/edit"
      element={
        <FeatureRoute feature="HR" moduleLabel="شؤون الموظفين">
          <EmployeeFormPage />
        </FeatureRoute>
      }
    />
    <Route
      path="/hr/org"
      element={
        <FeatureRoute feature="HR" moduleLabel="الهيكل الوظيفي والشُعب">
          <OrgStructurePage />
        </FeatureRoute>
      }
    />
    <Route
      path="/hr/shifts"
      element={
        <FeatureRoute feature="HR" moduleLabel="الورديات والمناوبات">
          <ShiftsPage />
        </FeatureRoute>
      }
    />
    <Route
      path="/hr/roster"
      element={
        <FeatureRoute feature="HR" moduleLabel="جدول المناوبات والتراخيص">
          <RosterPage />
        </FeatureRoute>
      }
    />
    <Route
      path="/hr/leaves"
      element={
        <FeatureRoute feature="HR" moduleLabel="إدارة الإجازات">
          <LeavesPage />
        </FeatureRoute>
      }
    />
    <Route
      path="/attendance"
      element={
        <FeatureRoute feature="HR" moduleLabel="الحضور وساعات البصمة">
          <AttendancePage />
        </FeatureRoute>
      }
    />
    <Route
      path="/payroll"
      element={
        <FeatureRoute feature="HR" moduleLabel="الرواتب والأجور">
          <PayrollPage />
        </FeatureRoute>
      }
    />
    <Route
      path="/my-hr"
      element={
        <FeatureRoute feature="HR" moduleLabel="بوابتي الذاتية">
          <MyHrPortalPage />
        </FeatureRoute>
      }
    />
    <Route
      path="/hr/doctor-settlements"
      element={
        <FeatureRoute feature="HR" moduleLabel="تسويات الأطباء المتعاونين">
          <DoctorSettlementsPage />
        </FeatureRoute>
      }
    />
  </>
);

