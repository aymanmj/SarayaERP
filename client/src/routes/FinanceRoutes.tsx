import { lazy } from "react";
import { Route } from "react-router-dom";
import { FeatureRoute } from "../components/FeatureRoute";

// --- Revenue Cycle (Cashier & Insurance) ---
const CashierPage = lazy(() => import("../pages/CashierPage"));
const CashierDailyReportPage = lazy(
  () => import("../pages/CashierDailyReportPage"),
);
const CashierUserReportPage = lazy(
  () => import("../pages/CashierUserReportPage"),
);
const CashierClosedShiftsPage = lazy(
  () => import("../pages/CashierClosedShiftsPage"),
);
const PaymentReceiptPage = lazy(() => import("../pages/PaymentReceiptPage"));
// eslint-disable-next-line @typescript-eslint/no-unused-vars
const PaymentReceiptPrintPage = lazy(() => import("../pages/PaymentReceiptPrintPage"));
const TestPrintPage = lazy(() => import("../pages/TestPrintPage"));
const PatientStatementPage = lazy(() => import("../pages/PatientStatementPage"));
const InvoicePrintPage = lazy(() => import("../pages/InvoicePrintPage"));
// eslint-disable-next-line @typescript-eslint/no-unused-vars
const InvoicePrintCleanPage = lazy(() => import("../pages/InvoicePrintCleanPage"));
const InvoicesListPage = lazy(() => import("../pages/InvoicesListPage"));
const InvoiceDetailsPage = lazy(() => import("../pages/InvoiceDetailsPage"));
const InsuranceProvidersPage = lazy(
  () => import("../pages/InsuranceProvidersPage"),
);
const InsuranceProviderDetailsPage = lazy(
  () => import("../pages/InsuranceProviderDetailsPage"),
);
const PlanRulesPage = lazy(() => import("../pages/PlanRulesPage"));
const PreAuthPage = lazy(() => import("../pages/PreAuthPage"));
const InsuranceClaimsPage = lazy(() => import("../pages/InsuranceClaimsPage"));

// --- Procurement & Inventory ---
const SuppliersPage = lazy(() => import("../pages/SuppliersPage"));
const SupplierStatementPage = lazy(
  () => import("../pages/SupplierStatementPage"),
);
const SuppliersAgingPage = lazy(() => import("../pages/SuppliersAgingPage"));
const PurchaseInvoicesPage = lazy(() => import("../pages/PurchaseInvoicesPage"));
const PurchaseInvoiceDetailsPage = lazy(
  () => import("../pages/PurchaseInvoiceDetailsPage"),
);
const NewPurchaseReturnPage = lazy(
  () => import("../pages/NewPurchaseReturnPage"), // ✅ [NEW]
);
const PurchaseReturnsPage = lazy(
  () => import("../pages/PurchaseReturnsPage"),
);
const PatientRefundsPage = lazy(
  () => import("../pages/PatientRefundsPage"),
);
const InventoryTransfersPage = lazy(
  () => import("../pages/InventoryTransfersPage"),
);

// --- Assets ---
const AssetsPage = lazy(() => import("../pages/AssetsPage"));
const MaintenancePage = lazy(() => import("../pages/MaintenancePage"));
const DepreciationPage = lazy(() => import("../pages/DepreciationPage"));

// --- Accounting & Finance ---
const FinancialYearsPage = lazy(() => import("../pages/FinancialYearsPage"));
const ChartOfAccountsPage = lazy(() => import("../pages/ChartOfAccountsPage"));
const CostCentersPage = lazy(
  () => import("../pages/accounting/CostCentersPage"),
);
const VouchersListPage = lazy(() => import("../pages/vouchers/VouchersListPage"));
const PrintVoucherPage = lazy(() => import("../pages/vouchers/PrintVoucherPage"));
const OpeningBalancesPage = lazy(() => import("../pages/OpeningBalancesPage"));
const ManualEntryPage = lazy(() => import("../pages/ManualEntryPage"));
const AccountingJournalPage = lazy(
  () => import("../pages/AccountingJournalPage"),
);
const AccountingEntriesPage = lazy(
  () => import("../pages/AccountingEntriesPage"),
);
const GeneralLedgerPage = lazy(() => import("../pages/GeneralLedgerPage"));
const TrialBalancePage = lazy(() => import("../pages/TrialBalancePage"));
const IncomeStatementPage = lazy(() => import("../pages/IncomeStatementPage"));
const BalanceSheetPage = lazy(() => import("../pages/BalanceSheetPage"));
const PatientsAgingPage = lazy(() => import("../pages/PatientsAgingPage"));
const YearClosingPage = lazy(() => import("../pages/YearClosingPage"));

const ReportsDashboardPage = lazy(() => import("../pages/ReportsDashboardPage"));
const InventoryReportsHubPage = lazy(() => import("../pages/InventoryReportsHubPage"));

export const FinanceRoutes = (
  <>
    {/* Cashier */}
    <Route path="/cashier" element={<CashierPage />} />
    <Route
      path="/cashier/reports/daily"
      element={<CashierDailyReportPage />}
    />
    <Route
      path="/cashier/reports/by-cashier"
      element={<CashierUserReportPage />}
    />
    <Route
      path="/cashier/shifts"
      element={<CashierClosedShiftsPage />}
    />
    <Route path="/invoices" element={<InvoicesListPage />} />
    <Route path="/billing/refunds" element={<PatientRefundsPage />} />
    <Route
      path="/billing/invoices/:id"
      element={<InvoiceDetailsPage />}
    />
    <Route
      path="/invoices/:id/print/old"
      element={<InvoicePrintPage />}
    />
    <Route
      path="/payments/:id/receipt"
      element={<PaymentReceiptPage />}
    />
    <Route
      path="/test-print"
      element={<TestPrintPage />}
    />
    <Route
      path="/patients/:id/statement"
      element={<PatientStatementPage />}
    />

    {/* Insurance */}
    <Route
      path="/insurance/providers"
      element={
        <FeatureRoute feature="INSURANCE_INTEGRATION" moduleLabel="التأمين الصحي والمطالبات">
          <InsuranceProvidersPage />
        </FeatureRoute>
      }
    />
    <Route
      path="/insurance/providers/:id"
      element={
        <FeatureRoute feature="INSURANCE_INTEGRATION" moduleLabel="التأمين الصحي والمطالبات">
          <InsuranceProviderDetailsPage />
        </FeatureRoute>
      }
    />
    <Route
      path="/insurance/plans/:id"
      element={
        <FeatureRoute feature="INSURANCE_INTEGRATION" moduleLabel="التأمين الصحي والمطالبات">
          <PlanRulesPage />
        </FeatureRoute>
      }
    />
    <Route
      path="/insurance/pre-auth"
      element={
        <FeatureRoute feature="INSURANCE_INTEGRATION" moduleLabel="الموافقات المسبقة للتأمين">
          <PreAuthPage />
        </FeatureRoute>
      }
    />
    <Route
      path="/insurance/claims"
      element={
        <FeatureRoute feature="INSURANCE_INTEGRATION" moduleLabel="مطالبات التأمين">
          <InsuranceClaimsPage />
        </FeatureRoute>
      }
    />

    {/* Procurement */}
    <Route
      path="/suppliers"
      element={
        <FeatureRoute feature="INVENTORY_PROCUREMENT">
          <SuppliersPage />
        </FeatureRoute>
      }
    />
    <Route
      path="/suppliers/:id/statement"
      element={
        <FeatureRoute feature="INVENTORY_PROCUREMENT">
          <SupplierStatementPage />
        </FeatureRoute>
      }
    />
    <Route
      path="/suppliers/aging"
      element={
        <FeatureRoute feature="INVENTORY_PROCUREMENT">
          <SuppliersAgingPage />
        </FeatureRoute>
      }
    />
    <Route
      path="/purchases/invoices"
      element={
        <FeatureRoute feature="INVENTORY_PROCUREMENT">
          <PurchaseInvoicesPage />
        </FeatureRoute>
      }
    />
    <Route
      path="/purchases/invoices/:id"
      element={
        <FeatureRoute feature="INVENTORY_PROCUREMENT">
          <PurchaseInvoiceDetailsPage />
        </FeatureRoute>
      }
    />
    <Route
      path="/purchases/returns"
      element={
        <FeatureRoute feature="INVENTORY_PROCUREMENT">
          <PurchaseReturnsPage />
        </FeatureRoute>
      }
    />
    <Route
      path="/purchases/returns/new"
      element={
        <FeatureRoute feature="INVENTORY_PROCUREMENT">
          <NewPurchaseReturnPage />
        </FeatureRoute>
      }
    />
    <Route
      path="/inventory/transfers"
      element={
        <FeatureRoute feature="INVENTORY_PROCUREMENT">
          <InventoryTransfersPage />
        </FeatureRoute>
      }
    />

    {/* Assets */}
    <Route
      path="/assets"
      element={
        <FeatureRoute feature="ASSETS" moduleLabel="سجل الأصول الثابتة">
          <AssetsPage />
        </FeatureRoute>
      }
    />
    <Route
      path="/assets/maintenance"
      element={
        <FeatureRoute feature="ASSETS" moduleLabel="صيانة الأصول والمعدات">
          <MaintenancePage />
        </FeatureRoute>
      }
    />
    <Route
      path="/assets/depreciation"
      element={
        <FeatureRoute feature="ASSETS" moduleLabel="احتساب الإهلاك">
          <DepreciationPage />
        </FeatureRoute>
      }
    />

    {/* Accounting */}
    <Route
      path="/financial-years"
      element={
        <FeatureRoute feature="ACCOUNTS" moduleLabel="السنوات المالية">
          <FinancialYearsPage />
        </FeatureRoute>
      }
    />
    <Route
      path="/accounting/chart-of-accounts"
      element={
        <FeatureRoute feature="ACCOUNTS" moduleLabel="دليل الحسابات">
          <ChartOfAccountsPage />
        </FeatureRoute>
      }
    />
    <Route
      path="/accounting/cost-centers"
      element={
        <FeatureRoute feature="ACCOUNTS" moduleLabel="مراكز التكلفة">
          <CostCentersPage />
        </FeatureRoute>
      }
    />
    <Route
      path="/accounting/vouchers"
      element={
        <FeatureRoute feature="ACCOUNTS" moduleLabel="أذونات الصرف والقبض">
          <VouchersListPage />
        </FeatureRoute>
      }
    />
    <Route
      path="/accounting/vouchers/:id/print"
      element={
        <FeatureRoute feature="ACCOUNTS" moduleLabel="أذونات الصرف والقبض">
          <PrintVoucherPage />
        </FeatureRoute>
      }
    />
    <Route
      path="/accounting/opening-balances"
      element={
        <FeatureRoute feature="ACCOUNTS" moduleLabel="الأرصدة الافتتاحية">
          <OpeningBalancesPage />
        </FeatureRoute>
      }
    />
    <Route
      path="/accounting/manual-entry"
      element={
        <FeatureRoute feature="ACCOUNTS" moduleLabel="القيود اليدوية">
          <ManualEntryPage />
        </FeatureRoute>
      }
    />
    <Route
      path="/accounting/journal"
      element={
        <FeatureRoute feature="ACCOUNTS" moduleLabel="دفتر اليومية العامة">
          <AccountingJournalPage />
        </FeatureRoute>
      }
    />
    <Route
      path="/accounting/entries"
      element={
        <FeatureRoute feature="ACCOUNTS" moduleLabel="سجل القيود المحاسبية">
          <AccountingEntriesPage />
        </FeatureRoute>
      }
    />
    <Route
      path="/accounting/ledger"
      element={
        <FeatureRoute feature="ACCOUNTS" moduleLabel="دفتر الأستاذ العام">
          <GeneralLedgerPage />
        </FeatureRoute>
      }
    />
    <Route
      path="/accounting/trial-balance"
      element={
        <FeatureRoute feature="ACCOUNTS" moduleLabel="ميزان المراجعة">
          <TrialBalancePage />
        </FeatureRoute>
      }
    />
    <Route
      path="/accounting/income-statement"
      element={
        <FeatureRoute feature="ACCOUNTS" moduleLabel="قائمة الدخل">
          <IncomeStatementPage />
        </FeatureRoute>
      }
    />
    <Route
      path="/accounting/balance-sheet"
      element={
        <FeatureRoute feature="ACCOUNTS" moduleLabel="الميزانية العمومية">
          <BalanceSheetPage />
        </FeatureRoute>
      }
    />
    <Route
      path="/accounting/patients-aging"
      element={
        <FeatureRoute feature="ACCOUNTS">
          <PatientsAgingPage />
        </FeatureRoute>
      }
    />
    <Route
      path="/accounting/year-closing"
      element={
        <FeatureRoute feature="ACCOUNTS" moduleLabel="إقفال السنة المالية">
          <YearClosingPage />
        </FeatureRoute>
      }
    />

    {/* Reporting */}
    <Route path="/reports" element={<ReportsDashboardPage />} />
    <Route
      path="/reports/inventory-pharmacy"
      element={
        <FeatureRoute feature="INVENTORY_PROCUREMENT">
          <InventoryReportsHubPage />
        </FeatureRoute>
      }
    />
  </>
);
