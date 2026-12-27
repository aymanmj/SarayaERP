import React, { useState } from "react";
import { Code2, ShieldCheck } from "lucide-react";
import { useAuth } from "../context/AuthContext";

type LoginPageProps = {
  onOpenDeveloperPortal?: () => void;
};

export const LoginPage: React.FC<LoginPageProps> = ({ onOpenDeveloperPortal }) => {
  const { login } = useAuth();
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setSubmitting(true);
    try {
      await login(username.trim(), password);
    } catch (err: unknown) {
      const msg =
        (err as { response?: { data?: { message?: string } } })?.response?.data
          ?.message || "تعذر تسجيل الدخول إلى المنصة الوطنية للتأمين الصحي";
      setError(Array.isArray(msg) ? msg.join("، ") : msg);
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="min-h-screen flex items-center justify-center bg-slate-950 p-6">
      <div className="w-full max-w-md rounded-2xl border border-slate-800 bg-slate-900/90 p-8 shadow-2xl">
        <div className="flex items-center gap-3 mb-6">
          <div className="h-11 w-11 rounded-xl bg-emerald-500/15 border border-emerald-500/30 flex items-center justify-center text-emerald-400">
            <ShieldCheck className="h-6 w-6" />
          </div>
          <div>
            <h1 className="text-lg font-bold text-slate-100">
              المنصة الوطنية للتأمين الصحي والمقاصة
            </h1>
            <p className="text-xs text-slate-400">
              بوابة مستقلة لمقدمي الخدمة والضامنين وصندوق التأمين العام وهيئة الإشراف (LISA)
            </p>
          </div>
        </div>

        <form onSubmit={handleSubmit} className="space-y-4">
          <div>
            <label
              htmlFor="clh-username"
              className="block text-xs font-medium text-slate-300 mb-1.5"
            >
              اسم المستخدم أو البريد الإلكتروني
            </label>
            <input
              id="clh-username"
              value={username}
              onChange={(e) => setUsername(e.target.value)}
              className="w-full rounded-xl border border-slate-700 bg-slate-950 px-3.5 py-2.5 text-sm text-slate-100 focus:border-emerald-500 focus:outline-none"
              placeholder="مثال: phif_reviewer أو lisa_regulator"
              required
            />
          </div>

          <div>
            <label
              htmlFor="clh-password"
              className="block text-xs font-medium text-slate-300 mb-1.5"
            >
              كلمة المرور
            </label>
            <input
              id="clh-password"
              type="password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              className="w-full rounded-xl border border-slate-700 bg-slate-950 px-3.5 py-2.5 text-sm text-slate-100 focus:border-emerald-500 focus:outline-none"
              required
            />
          </div>

          {error && (
            <div className="rounded-xl border border-rose-500/40 bg-rose-950/50 px-3.5 py-2 text-xs text-rose-200">
              {error}
            </div>
          )}

          <button
            type="submit"
            disabled={submitting}
            className="w-full rounded-xl bg-emerald-600 hover:bg-emerald-500 disabled:opacity-50 px-4 py-2.5 text-sm font-semibold text-white transition"
          >
            {submitting ? "جارٍ التحقق..." : "تسجيل الدخول"}
          </button>
        </form>

        {onOpenDeveloperPortal && (
          <div className="mt-5 pt-4 border-t border-slate-800 text-center">
            <button
              type="button"
              onClick={onOpenDeveloperPortal}
              className="inline-flex items-center gap-1.5 text-xs text-sky-400 hover:text-sky-300 transition"
            >
              <Code2 className="h-3.5 w-3.5" />
              بوابة المطورين والـ Sandbox (FHIR R4)
            </button>
          </div>
        )}
      </div>
    </div>
  );
};
