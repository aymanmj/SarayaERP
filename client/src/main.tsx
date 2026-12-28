// src/main.tsx

import React, { Suspense, lazy } from "react";
import ReactDOM from "react-dom/client";
import { BrowserRouter, Route, Routes } from "react-router-dom";
import "@fontsource/cairo/400.css";
import "@fontsource/cairo/500.css";
import "@fontsource/cairo/600.css";
import "@fontsource/cairo/700.css";
import "@fontsource/cairo/800.css";
import "@fontsource/cairo/900.css";
import "@fontsource/tajawal/400.css";
import "@fontsource/tajawal/500.css";
import "@fontsource/tajawal/700.css";
import "@fontsource/tajawal/800.css";
import "@fontsource/tajawal/900.css";
import "./styles.css";
import "./lib/i18n";
import { Toaster } from "sonner";
import { useAuthStore } from "./stores/authStore";
import { useThemeStore } from "./stores/themeStore";
import { ProtectedRoute } from "./components/ProtectedRoute";
import { FeatureRoute } from "./components/FeatureRoute";
import { MainLayout } from "./layout/MainLayout";
import { NetworkStatusBanner } from "./components/NetworkStatusBanner";
import { AppErrorBoundary } from "./components/AppErrorBoundary";
import { installGlobalChunkRecovery } from "./utils/chunkRecovery";

// 1. Static Imports
import { LoginPage } from "./pages/LoginPage";
import ActivationPage from "./pages/ActivationPage";

// 2. Modular Routes
import { ClinicalRoutes } from "./routes/ClinicalRoutes";
import { FinanceRoutes } from "./routes/FinanceRoutes";
import { AdminRoutes } from "./routes/AdminRoutes";
import { InventoryRoutes } from "./routes/InventoryRoutes";
import { PortalRoutes } from "./routes/PortalRoutes";
import { usePortalAuthStore } from "./stores/portalAuthStore";

// 3. Core Dashboard
const DashboardPage = lazy(() =>
  import("./pages/DashboardPage").then((m) => ({ default: m.DashboardPage })),
);
const AboutPage = lazy(() =>
  import("./pages/AboutPage").then((m) => ({ default: m.AboutPage })),
);
const DeviceSessionsPage = lazy(() => import("./pages/settings/DeviceSessionsPage"));
const NotFoundPage = lazy(() => import("./pages/NotFoundPage"));

// Print Pages (outside MainLayout)
const InvoicePrintCleanPage = lazy(() => import("./pages/InvoicePrintCleanPage"));
const InvoicePrintPDFPage = lazy(() => import("./pages/InvoicePrintPDFPage"));
const PaymentReceiptPrintPage = lazy(() => import("./pages/PaymentReceiptPrintPage"));
const DischargePaperPrintPage = lazy(() => import("./pages/DischargePaperPrintPage"));
const LabReportPrintPage = lazy(() => import("./pages/LabReportPrintPage"));
const RadiologyReportPrintPage = lazy(() => import("./pages/RadiologyReportPrintPage"));
const InventoryCountPrintPage = lazy(() => import("./pages/inventory/InventoryCountPrintPage"));
const PurchaseReturnPrintPage = lazy(() => import("./pages/PurchaseReturnPrintPage"));
const RefundVoucherPrintPage = lazy(() => import("./pages/RefundVoucherPrintPage"));

// --- Component Loader ---
// eslint-disable-next-line react-refresh/only-export-components
const PageLoader = () => (
  <div className="h-full w-full flex flex-col items-center justify-center text-slate-500 min-h-[60vh]">
    <div className="animate-spin rounded-full h-10 w-10 border-b-2 border-sky-500 mb-4"></div>
    <div className="text-sm animate-pulse">جارِ تحميل النظام...</div>
  </div>
);

// Hydrate Session & Clinical Theme
if (typeof window !== "undefined") {
  installGlobalChunkRecovery();
  useThemeStore.getState().hydrateTheme();
  useAuthStore.getState().hydrateFromStorage();
  usePortalAuthStore.getState().hydrateFromStorage();
}

// React Query
import { QueryClientProvider } from '@tanstack/react-query';
import { queryClient } from './lib/queryClient';

ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
  <React.StrictMode>
    <QueryClientProvider client={queryClient}>
      <BrowserRouter>
        <NetworkStatusBanner />
        <Toaster richColors position="top-center" closeButton dir="rtl" />

        {/* ErrorBoundary + Suspense Wrap the App */}
        <AppErrorBoundary>
          <Suspense fallback={<PageLoader />}>
            <Routes>
              {/* Public Routes */}
              <Route path="/login" element={<LoginPage />} />
              <Route path="/activation" element={<ActivationPage />} />

              {/* Print Routes - Outside MainLayout */}
              <Route path="/invoices/:id/print" element={<InvoicePrintCleanPage />} />
              <Route path="/invoices/:id/pdf" element={<InvoicePrintPDFPage />} />
              <Route path="/payments/:id/receipt/print" element={<PaymentReceiptPrintPage />} />
              <Route path="/discharge-summary/:admissionId/print" element={<DischargePaperPrintPage />} />

              {/* Patient Portal Routes */}
              {PortalRoutes}

              {/* Protected Routes */}
              <Route element={<ProtectedRoute />}>
                {/* Clinical Print Routes - Protected & Licensed, Outside MainLayout */}
                <Route
                  path="/lab/encounters/:id/print"
                  element={
                    <FeatureRoute feature="LAB" moduleLabel="مختبر التحاليل">
                      <LabReportPrintPage />
                    </FeatureRoute>
                  }
                />
                <Route
                  path="/radiology/orders/:id/print"
                  element={
                    <FeatureRoute feature="RADIOLOGY" moduleLabel="الأشعة والتصوير الطبي">
                      <RadiologyReportPrintPage />
                    </FeatureRoute>
                  }
                />
                <Route
                  path="/inventory/counts/:id/print"
                  element={<InventoryCountPrintPage />}
                />
                <Route
                  path="/purchases/returns/:id/print"
                  element={<PurchaseReturnPrintPage />}
                />
                <Route
                  path="/invoices/:invoiceId/refunds/:id/print"
                  element={<RefundVoucherPrintPage />}
                />

                <Route element={<MainLayout />}>
                  {/* Dashboard */}
                  <Route path="/" element={<DashboardPage />} />
                  <Route path="/about" element={<AboutPage />} />
                  <Route path="/account/sessions" element={<DeviceSessionsPage />} />

                  {/* Module Routes */}
                  {ClinicalRoutes}
                  {FinanceRoutes}
                  {AdminRoutes}
                  {InventoryRoutes}
                </Route>
              </Route>

              {/* 404 Fallback */}
              <Route path="*" element={<NotFoundPage />} />
            </Routes>
          </Suspense>
        </AppErrorBoundary>
      </BrowserRouter>
    </QueryClientProvider>
  </React.StrictMode>,
);
