import React from "react";
import { LogOut, ShieldCheck } from "lucide-react";
import { AuthProvider, useAuth } from "./context/AuthContext";
import { LoginPage } from "./pages/LoginPage";
import { OperatorConsolePage } from "./pages/OperatorConsolePage";
import { PayerPortalPage } from "./pages/PayerPortalPage";
import { ProviderPortalPage } from "./pages/ProviderPortalPage";
import { RegulatorPortalPage } from "./pages/RegulatorPortalPage";

export const PortalRouter: React.FC = () => {
  const { user, loading, logout } = useAuth();

  if (loading) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-slate-950 text-slate-300 text-sm">
        جارٍ التحقق من الجلسة...
      </div>
    );
  }

  if (!user) {
    return <LoginPage />;
  }

  return (
    <div className="min-h-screen bg-slate-950 text-slate-100">
      <header className="border-b border-slate-800 bg-slate-900/90 px-6 py-3 flex items-center justify-between">
        <div className="flex items-center gap-3">
          <ShieldCheck className="h-5 w-5 text-emerald-400" />
          <span className="font-bold text-sm">
            المنصة الوطنية للتأمين الصحي والمقاصة (NCHIC)
          </span>
          <span className="text-xs px-2 py-0.5 rounded bg-slate-800 text-slate-300">
            {user.fullName} · {user.actorType}
          </span>
        </div>
        <button
          onClick={logout}
          className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 px-3 py-1.5 text-xs text-slate-300 hover:bg-slate-800"
        >
          <LogOut className="h-3.5 w-3.5" /> تسجيل الخروج
        </button>
      </header>

      <main className="max-w-6xl mx-auto p-6">
        {user.actorType === "PROVIDER" && <ProviderPortalPage />}
        {user.actorType === "PAYER" && <PayerPortalPage />}
        {user.actorType === "CLEARINGHOUSE_OPERATOR" && <OperatorConsolePage />}
        {user.actorType === "REGULATOR" && <RegulatorPortalPage />}
      </main>
    </div>
  );
};

export const App: React.FC = () => (
  <AuthProvider>
    <PortalRouter />
  </AuthProvider>
);

export default App;
