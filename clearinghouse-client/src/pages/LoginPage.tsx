import React, { useState } from "react";
import {
  Building2,
  Code2,
  Eye,
  Landmark,
  LockKeyhole,
  Moon,
  Network,
  ShieldCheck,
  Sun,
} from "lucide-react";
import { useAuth } from "../context/AuthContext";
import { useNchicTheme } from "../context/ThemeContext";

type LoginPageProps = {
  onOpenDeveloperPortal?: () => void;
};

const ACTOR_CARDS = [
  {
    icon: Building2,
    title: "مقدمو الخدمات الصحية",
    desc: "فحص الأهلية اللحظي، الموافقات المسبقة، ودفعات المطالبات FHIR R4",
    accent: "text-sky-300",
  },
  {
    icon: Landmark,
    title: "الضامنون وصندوق التأمين (PHIF)",
    desc: "صندوق موحّد للمراجعة السريرية والمالية مع عزل صارم بين الشركات",
    accent: "text-emerald-300",
  },
  {
    icon: Network,
    title: "مركز مشغّل المقاصة الوطنية",
    desc: "إدارة العقود الشبكية، مفاتيح OAuth2 / mTLS، وفوترة المشغّل",
    accent: "text-indigo-300",
  },
  {
    icon: Eye,
    title: "هيئة الإشراف على التأمين (LISA)",
    desc: "رقابة سيادية للقراءة فقط ومؤشرات مكافحة الاحتيال وسلامة التدقيق",
    accent: "text-amber-300",
  },
] as const;

export const LoginPage: React.FC<LoginPageProps> = ({
  onOpenDeveloperPortal,
}) => {
  const { login } = useAuth();
  const { isLight, toggleTheme } = useNchicTheme();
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
    <div className="min-h-screen grid lg:grid-cols-12" dir="rtl">
      {/* Sovereign Navy Brand Showcase Panel */}
      <section className="nchic-login-showcase hidden lg:flex lg:col-span-7 flex-col justify-between p-10 xl:p-14 relative overflow-hidden">
        <div
          aria-hidden="true"
          className="pointer-events-none absolute -top-32 -left-32 h-96 w-96 rounded-full bg-emerald-500/10 blur-3xl"
        />
        <div
          aria-hidden="true"
          className="pointer-events-none absolute -bottom-32 -right-32 h-96 w-96 rounded-full bg-sky-500/10 blur-3xl"
        />

        <div className="relative z-10 flex items-center gap-3.5">
          <div className="h-12 w-12 rounded-2xl bg-emerald-500/20 border border-emerald-400/35 flex items-center justify-center text-emerald-300 shadow-lg">
            <ShieldCheck className="h-7 w-7" />
          </div>
          <div>
            <div className="text-lg font-extrabold nchic-brand-title tracking-tight">
              Libya NCHIC
            </div>
            <div className="text-xs nchic-brand-muted">
              المنصة الوطنية للتأمين الصحي والمقاصة الإلكترونية
            </div>
          </div>
        </div>

        <div className="relative z-10 space-y-6 my-auto py-8">
          <div className="space-y-3 max-w-xl">
            <span className="inline-flex items-center gap-2 rounded-full border border-emerald-400/30 bg-emerald-500/15 px-3.5 py-1 text-xs font-semibold text-emerald-300">
              <LockKeyhole className="h-3.5 w-3.5" />
              بنية وطنية آمنة ومعزولة متعدد الأطراف
            </span>
            <h2 className="text-3xl xl:text-4xl font-extrabold leading-tight nchic-brand-title">
              البوابة الموحّدة لتبادل مطالبات وموافقات التأمين الصحي في ليبيا
            </h2>
            <p className="text-sm leading-relaxed nchic-brand-subtitle">
              ربط معياري مشفّر بين المستشفيات وصندوق التأمين الصحي العام وشركات
              التأمين وهيئة الإشراف، وفق مواصفات HL7 FHIR R4 IG v1.0.0 وسلسلة
              تدقيق غير قابلة للتعديل.
            </p>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5 max-w-2xl">
            {ACTOR_CARDS.map((card) => {
              const Icon = card.icon;
              return (
                <div
                  key={card.title}
                  className="nchic-showcase-card rounded-2xl border p-4 transition"
                >
                  <div className="flex items-center gap-2.5 mb-1.5">
                    <Icon className={`h-4 w-4 ${card.accent}`} />
                    <div className="text-xs font-bold nchic-brand-title">
                      {card.title}
                    </div>
                  </div>
                  <p className="text-[11px] leading-relaxed nchic-brand-muted">
                    {card.desc}
                  </p>
                </div>
              );
            })}
          </div>
        </div>

        <div className="relative z-10 flex flex-wrap items-center gap-2 text-[11px] font-mono">
          {[
            "FHIR R4 IG v1.0.0",
            "mTLS + HMAC-SHA256",
            "LYD 3dp Money",
            "Immutable Audit Chain",
          ].map((badge) => (
            <span
              key={badge}
              dir="ltr"
              className="rounded-lg border border-white/15 bg-white/5 px-2.5 py-1 nchic-brand-subtitle"
            >
              {badge}
            </span>
          ))}
        </div>
      </section>

      {/* Login Form Column */}
      <section className="lg:col-span-5 flex flex-col justify-between p-6 sm:p-10 bg-slate-950">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2 lg:hidden">
            <div className="h-9 w-9 rounded-xl bg-emerald-500/15 border border-emerald-500/30 flex items-center justify-center text-emerald-400">
              <ShieldCheck className="h-5 w-5" />
            </div>
            <span className="text-sm font-bold text-slate-100">Libya NCHIC</span>
          </div>
          <div className="hidden lg:block" />
          <button
            type="button"
            onClick={toggleTheme}
            className="inline-flex items-center gap-1.5 rounded-xl border border-slate-700 bg-slate-900 px-3 py-1.5 text-xs font-semibold text-slate-200 hover:bg-slate-800 transition cursor-pointer"
          >
            {isLight ? (
              <>
                <Moon className="h-3.5 w-3.5" />
                الوضع الداكن
              </>
            ) : (
              <>
                <Sun className="h-3.5 w-3.5" />
                الوضع النهاري
              </>
            )}
          </button>
        </div>

        <div className="w-full max-w-md mx-auto my-8">
          <div className="nchic-card rounded-2xl p-7 sm:p-8 shadow-lg space-y-6">
            <div className="flex items-center gap-3.5">
              <div className="h-12 w-12 rounded-2xl bg-emerald-500/15 border border-emerald-500/30 flex items-center justify-center text-emerald-400 shrink-0">
                <ShieldCheck className="h-6 w-6" />
              </div>
              <div>
                <h1 className="text-lg font-extrabold text-slate-100">
                  المنصة الوطنية للتأمين الصحي والمقاصة
                </h1>
                <p className="text-xs text-slate-400 mt-0.5 leading-relaxed">
                  بوابة مستقلة لمقدمي الخدمة والضامنين وصندوق التأمين العام
                  وهيئة الإشراف (LISA)
                </p>
              </div>
            </div>

            <form onSubmit={handleSubmit} className="space-y-4">
              <div>
                <label
                  htmlFor="clh-username"
                  className="block text-xs font-semibold text-slate-300 mb-1.5"
                >
                  اسم المستخدم أو البريد الإلكتروني
                </label>
                <input
                  id="clh-username"
                  value={username}
                  onChange={(e) => setUsername(e.target.value)}
                  className="w-full rounded-xl border border-slate-700 bg-slate-950 px-3.5 py-2.5 text-sm text-slate-100 focus:border-emerald-500 focus:outline-none transition"
                  placeholder="مثال: phif_reviewer أو lisa_regulator"
                  required
                />
              </div>

              <div>
                <label
                  htmlFor="clh-password"
                  className="block text-xs font-semibold text-slate-300 mb-1.5"
                >
                  كلمة المرور
                </label>
                <input
                  id="clh-password"
                  type="password"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  className="w-full rounded-xl border border-slate-700 bg-slate-950 px-3.5 py-2.5 text-sm text-slate-100 focus:border-emerald-500 focus:outline-none transition"
                  required
                />
              </div>

              {error && (
                <div className="rounded-xl border border-rose-500/40 bg-rose-950/50 px-3.5 py-2.5 text-xs text-rose-300 font-medium">
                  {error}
                </div>
              )}

              <button
                type="submit"
                disabled={submitting}
                className="w-full rounded-xl bg-emerald-600 hover:bg-emerald-500 disabled:opacity-50 px-4 py-3 text-sm font-bold text-white shadow-sm transition cursor-pointer"
              >
                {submitting ? "جارٍ التحقق..." : "تسجيل الدخول"}
              </button>
            </form>

            {onOpenDeveloperPortal && (
              <div className="pt-4 border-t border-slate-800 text-center">
                <button
                  type="button"
                  onClick={onOpenDeveloperPortal}
                  className="inline-flex items-center justify-center gap-2 w-full rounded-xl border border-sky-500/30 bg-sky-500/10 hover:bg-sky-500/20 px-4 py-2.5 text-xs font-semibold text-sky-400 transition cursor-pointer"
                >
                  <Code2 className="h-4 w-4" />
                  بوابة المطورين والـ Sandbox (FHIR R4)
                </button>
              </div>
            )}
          </div>
        </div>

        <div className="text-center text-[11px] text-slate-400">
          جميع الجلسات والعمليات مسجّلة ومشفّرة ضمن سلسلة التدقيق الوطنية
        </div>
      </section>
    </div>
  );
};
