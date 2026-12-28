import React, { useState } from "react";
import {
  Building2,
  Code2,
  Eye,
  Landmark,
  LogOut,
  Menu,
  Moon,
  Network,
  ShieldCheck,
  Sun,
  X,
} from "lucide-react";
import { AuthProvider, useAuth } from "./context/AuthContext";
import { ThemeProvider, useNchicTheme } from "./context/ThemeContext";
import { DeveloperPortalPage } from "./pages/DeveloperPortalPage";
import { LoginPage } from "./pages/LoginPage";
import { OperatorConsolePage } from "./pages/OperatorConsolePage";
import { PayerPortalPage } from "./pages/PayerPortalPage";
import { ProviderPortalPage } from "./pages/ProviderPortalPage";
import { RegulatorPortalPage } from "./pages/RegulatorPortalPage";

const ACTOR_META = {
  PROVIDER: {
    label: "مقدم خدمة صحية",
    badge: "PROVIDER",
    icon: Building2,
    accent: "text-sky-400",
  },
  PAYER: {
    label: "جهة ضامنة / PHIF",
    badge: "PAYER",
    icon: Landmark,
    accent: "text-emerald-400",
  },
  CLEARINGHOUSE_OPERATOR: {
    label: "مشغّل المقاصة الوطنية",
    badge: "OPERATOR",
    icon: Network,
    accent: "text-indigo-400",
  },
  REGULATOR: {
    label: "رقابة هيئة الإشراف",
    badge: "REGULATOR",
    icon: Eye,
    accent: "text-amber-400",
  },
} as const;

export const PortalRouter: React.FC = () => {
  const { user, loading, logout } = useAuth();
  const { isLight, toggleTheme } = useNchicTheme();
  const [showDeveloperPortal, setShowDeveloperPortal] = useState(false);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);

  if (showDeveloperPortal) {
    return <DeveloperPortalPage onBack={() => setShowDeveloperPortal(false)} />;
  }

  if (loading) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-slate-950 text-slate-300 text-sm">
        <div className="flex items-center gap-3 rounded-2xl nchic-card px-6 py-4">
          <ShieldCheck className="h-5 w-5 text-emerald-500 animate-pulse" />
          <span>جارٍ التحقق من الجلسة...</span>
        </div>
      </div>
    );
  }

  if (!user) {
    return (
      <LoginPage onOpenDeveloperPortal={() => setShowDeveloperPortal(true)} />
    );
  }

  const meta = ACTOR_META[user.actorType];
  const ActorIcon = meta.icon;

  return (
    <div className="min-h-screen flex bg-slate-950 text-slate-100" dir="rtl">
      {/* Desktop Sovereign Sidebar */}
      <aside className="nchic-sidebar hidden lg:flex lg:flex-col w-72 shrink-0 sticky top-0 h-screen overflow-y-auto custom-scrollbar border-l border-slate-800/70 select-none">
        <div className="p-5 border-b border-white/10">
          <div className="flex items-center gap-3">
            <div className="h-11 w-11 rounded-2xl bg-emerald-500/20 border border-emerald-400/35 flex items-center justify-center text-emerald-300 shrink-0">
              <ShieldCheck className="h-6 w-6" />
            </div>
            <div className="min-w-0">
              <div className="text-sm font-extrabold nchic-brand-title truncate">
                Libya NCHIC
              </div>
              <div className="text-[11px] nchic-brand-muted truncate">
                المقاصة الوطنية للتأمين الصحي
              </div>
            </div>
          </div>
        </div>

        {/* Active Actor Card — strictly scoped to signed-in actor only */}
        <div className="p-4 space-y-4 flex-1">
          <div className="nchic-nav-surface rounded-2xl border p-4 space-y-2.5">
            <div className="flex items-center gap-2.5">
              <div className="h-9 w-9 rounded-xl bg-white/10 flex items-center justify-center shrink-0">
                <ActorIcon className="h-5 w-5 text-emerald-300" />
              </div>
              <div className="min-w-0">
                <div className="text-xs font-bold nchic-brand-title truncate">
                  {user.fullName}
                </div>
                <div className="text-[11px] nchic-brand-muted truncate">
                  {meta.label}
                </div>
              </div>
            </div>
            <div className="flex items-center justify-between pt-2 border-t border-white/10">
              <span className="text-[10px] nchic-brand-muted">نوع الحساب</span>
              <span
                dir="ltr"
                className="font-mono text-[10px] font-semibold px-2 py-0.5 rounded-md bg-emerald-500/20 text-emerald-300 border border-emerald-400/25"
              >
                {meta.badge}
              </span>
            </div>
          </div>

          <nav className="space-y-1.5" aria-label="التنقل الرئيسي">
            <div className="text-[10px] font-semibold uppercase tracking-wider px-2 pb-1 nchic-brand-muted">
              مساحة العمل النشطة
            </div>
            <div className="nchic-nav-active flex items-center gap-2.5 rounded-xl border px-3.5 py-2.5 text-xs font-bold">
              <ActorIcon className="h-4 w-4 text-emerald-300 shrink-0" />
              <span>{meta.label}</span>
            </div>
          </nav>
        </div>

        {/* Bottom Standards Footer */}
        <div className="p-4 border-t border-white/10 space-y-2.5">
          <div className="nchic-nav-surface rounded-xl border px-3.5 py-2.5 space-y-1">
            <div className="flex items-center justify-between text-[10px]">
              <span className="nchic-brand-muted">المعيار الوطني</span>
              <span dir="ltr" className="font-mono text-emerald-300 font-semibold">
                FHIR R4
              </span>
            </div>
            <div className="flex items-center justify-between text-[10px]">
              <span className="nchic-brand-muted">إصدار الدليل</span>
              <span dir="ltr" className="font-mono nchic-brand-subtitle">
                IG v1.0.0 · LYD
              </span>
            </div>
          </div>
          <div className="flex items-center justify-center gap-1.5 text-[10px] nchic-brand-muted">
            <span className="h-1.5 w-1.5 rounded-full bg-emerald-400" />
            <span>سلسلة التدقيق المشفّرة نشطة</span>
          </div>
        </div>
      </aside>

      {/* Mobile Drawer */}
      {mobileMenuOpen && (
        <div className="fixed inset-0 z-50 lg:hidden flex" dir="rtl">
          <div
            className="fixed inset-0 bg-black/60 backdrop-blur-sm"
            onClick={() => setMobileMenuOpen(false)}
            aria-hidden="true"
          />
          <aside className="nchic-sidebar relative z-10 w-72 max-w-[85vw] h-full flex flex-col shadow-2xl">
            <div className="p-5 border-b border-white/10 flex items-center justify-between">
              <div className="flex items-center gap-2.5">
                <ShieldCheck className="h-6 w-6 text-emerald-300" />
                <span className="text-sm font-extrabold nchic-brand-title">
                  Libya NCHIC
                </span>
              </div>
              <button
                type="button"
                aria-label="إغلاق القائمة"
                onClick={() => setMobileMenuOpen(false)}
                className="p-1.5 rounded-lg bg-white/10 text-white cursor-pointer"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="p-4 space-y-4 flex-1">
              <div className="nchic-nav-surface rounded-2xl border p-4 space-y-1.5">
                <div className="text-xs font-bold nchic-brand-title">
                  {user.fullName}
                </div>
                <div className="text-[11px] nchic-brand-muted">
                  {meta.label} · {user.actorType}
                </div>
              </div>
              <div className="nchic-nav-active flex items-center gap-2.5 rounded-xl border px-3.5 py-2.5 text-xs font-bold">
                <ActorIcon className="h-4 w-4 text-emerald-300 shrink-0" />
                <span>{meta.label}</span>
              </div>
            </div>
          </aside>
        </div>
      )}

      {/* Main Column */}
      <div className="flex-1 min-w-0 flex flex-col">
        {/* Sticky Executive Topbar */}
        <header className="nchic-topbar sticky top-0 z-30 px-4 md:px-6 py-3 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3 min-w-0">
            <button
              type="button"
              aria-label="فتح القائمة"
              onClick={() => setMobileMenuOpen(true)}
              className="lg:hidden inline-flex items-center justify-center rounded-xl border border-slate-700 bg-slate-900 p-2 text-slate-200 hover:bg-slate-800 cursor-pointer"
            >
              <Menu className="h-4 w-4" />
            </button>
            <div className="flex items-center gap-2.5 min-w-0">
              <ShieldCheck className="h-5 w-5 text-emerald-400 shrink-0 lg:hidden" />
              <span className="font-bold text-sm text-slate-100 truncate">
                المنصة الوطنية للتأمين الصحي والمقاصة (NCHIC)
              </span>
              <span className="hidden sm:inline-flex items-center gap-1.5 text-[11px] font-medium px-2.5 py-1 rounded-full bg-slate-800/80 border border-slate-700 text-slate-300 whitespace-nowrap">
                {user.fullName} · {user.actorType}
              </span>
            </div>
          </div>

          <div className="flex items-center gap-2">
            <span className="hidden md:inline-flex items-center gap-1.5 rounded-full border border-emerald-500/30 bg-emerald-500/10 px-3 py-1 text-[11px] font-semibold text-emerald-400">
              <span className="h-1.5 w-1.5 rounded-full bg-emerald-400" />
              مقاصة متصلة
            </span>
            <button
              type="button"
              onClick={toggleTheme}
              aria-label={isLight ? "التبديل للوضع الداكن" : "التبديل للوضع النهاري"}
              className="inline-flex items-center gap-1.5 rounded-xl border border-slate-700 bg-slate-900 hover:bg-slate-800 px-3 py-1.5 text-xs font-semibold text-slate-200 transition cursor-pointer"
            >
              {isLight ? (
                <Moon className="h-3.5 w-3.5" />
              ) : (
                <Sun className="h-3.5 w-3.5" />
              )}
              <span className="hidden sm:inline">
                {isLight ? "داكن" : "نهاري"}
              </span>
            </button>
            <button
              type="button"
              onClick={() => setShowDeveloperPortal(true)}
              className="inline-flex items-center gap-1.5 rounded-xl border border-sky-500/40 bg-sky-500/10 px-3 py-1.5 text-xs font-semibold text-sky-400 hover:bg-sky-500/20 transition cursor-pointer"
            >
              <Code2 className="h-3.5 w-3.5" /> بوابة المطورين
            </button>
            <button
              type="button"
              onClick={logout}
              className="inline-flex items-center gap-1.5 rounded-xl border border-slate-700 bg-slate-900 px-3 py-1.5 text-xs font-semibold text-slate-300 hover:bg-rose-500/10 hover:text-rose-400 hover:border-rose-500/30 transition cursor-pointer"
            >
              <LogOut className="h-3.5 w-3.5" /> تسجيل الخروج
            </button>
          </div>
        </header>

        <main className="flex-1 w-full max-w-7xl mx-auto p-4 md:p-6 lg:p-8">
          {user.actorType === "PROVIDER" && <ProviderPortalPage />}
          {user.actorType === "PAYER" && <PayerPortalPage />}
          {user.actorType === "CLEARINGHOUSE_OPERATOR" && <OperatorConsolePage />}
          {user.actorType === "REGULATOR" && <RegulatorPortalPage />}
        </main>
      </div>
    </div>
  );
};

export const App: React.FC = () => (
  <ThemeProvider>
    <AuthProvider>
      <PortalRouter />
    </AuthProvider>
  </ThemeProvider>
);

export default App;
