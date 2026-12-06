import React from "react";
import { useTranslation } from "react-i18next";
import {
  ShieldCheck,
  Server,
  Activity,
  Globe,
  Mail,
  Phone,
  Database,
  Layout,
  Stethoscope,
  HeartPulse,
  Network,
  Lock,
  ScanLine,
  Layers,
  Building2,
  Award,
  CheckCircle2,
} from "lucide-react";
import { APP_RELEASE_EDITION, APP_VERSION_LABEL } from "../config/appVersion";
import { useLicenseStore } from "../stores/licenseStore";

export const AboutPage = () => {
  const { t, i18n } = useTranslation();
  const isRtl =
    typeof i18n?.dir === "function"
      ? i18n.dir() === "rtl"
      : i18n?.language !== "en";
  const edition = useLicenseStore((s) => s.edition);
  const details = useLicenseStore((s) => s.details);

  const facilityName =
    details?.hospitalName ||
    t("about.meta.defaultFacility", "منشأة طبية مرخّصة");
  const activeEdition = details?.plan || edition || "ENTERPRISE";

  const pillars = [
    {
      icon: <Stethoscope className="w-6 h-6 text-emerald-500" />,
      badgeBg: "bg-emerald-500/10 border-emerald-500/25",
      title: t("about.features.clinical.title", "دقة سريرية متناهية"),
      desc: t(
        "about.features.clinical.desc",
        "إدارة شاملة لملفات المرضى، التمريض بالباركود، العمليات، بنك الدم، والأطباء بمعايير سريرية عالمية.",
      ),
    },
    {
      icon: <ShieldCheck className="w-6 h-6 text-sky-500" />,
      badgeBg: "bg-sky-500/10 border-sky-500/25",
      title: t("about.features.security.title", "أمان وحوكمة متقدمة"),
      desc: t(
        "about.features.security.desc",
        "عزل متعدد المستأجرين، صلاحيات دقيقة (ABAC/RBAC)، تشفير v2 للبيانات الحساسة، وسجلات تدقيق متسلسلة.",
      ),
    },
    {
      icon: <Activity className="w-6 h-6 text-indigo-500" />,
      badgeBg: "bg-indigo-500/10 border-indigo-500/25",
      title: t("about.features.finance.title", "قوة مالية ومقاصة ذكية"),
      desc: t(
        "about.features.finance.desc",
        "محاسبة مزدوجة القيد بدقة Money، فوترة تأمين ومطالبات RCM، رقابة الصندوق، وإدارة مخزون صارمة.",
      ),
    },
    {
      icon: <Network className="w-6 h-6 text-amber-500" />,
      badgeBg: "bg-amber-500/10 border-amber-500/25",
      title: t("about.features.interoperability.title", "تشغيل بيني عالمي"),
      desc: t(
        "about.features.interoperability.desc",
        "تكامل FHIR R4 وSMART on FHIR (PKCE)، وأرشفة أشعة DICOM/Orthanc، والربط مع المنصة الوطنية للتأمين.",
      ),
    },
  ];

  const techStack = [
    {
      label: "Frontend",
      value: "React 19 + TypeScript",
      icon: <Layout className="text-sky-500 w-5 h-5" />,
    },
    {
      label: "State & UI",
      value: "TanStack Query + Vite",
      icon: <Layers className="text-emerald-500 w-5 h-5" />,
    },
    {
      label: "Backend Engine",
      value: "NestJS + Prisma ORM",
      icon: <Server className="text-rose-500 w-5 h-5" />,
    },
    {
      label: "Data & Cache",
      value: "PostgreSQL 16 + Redis",
      icon: <Database className="text-indigo-500 w-5 h-5" />,
    },
    {
      label: "Imaging PACS",
      value: "Orthanc + OHIF Viewer",
      icon: <ScanLine className="text-amber-500 w-5 h-5" />,
    },
    {
      label: "Edge & Secrets",
      value: "TLS 1.3 • QUIC/PQC • Vault",
      icon: <Lock className="text-cyan-500 w-5 h-5" />,
    },
  ];

  return (
    <div
      dir={isRtl ? "rtl" : "ltr"}
      className="min-h-[calc(100vh-4rem)] bg-slate-950 text-slate-100 relative overflow-hidden"
    >
      <div className="absolute inset-0 overflow-hidden pointer-events-none">
        <div className="absolute -top-24 -end-24 w-96 h-96 bg-sky-500/5 rounded-full blur-3xl" />
        <div className="absolute -bottom-24 -start-24 w-96 h-96 bg-emerald-500/5 rounded-full blur-3xl" />
      </div>

      <div className="relative z-10 max-w-6xl mx-auto px-4 sm:px-6 lg:px-8 py-10 md:py-14 space-y-10">
        {/* Executive Hero Card */}
        <section className="rounded-2xl bg-slate-900 border border-slate-800 shadow-sm p-6 sm:p-8 lg:p-10">
          <div className="flex flex-col md:flex-row md:items-center justify-between gap-6">
            <div className="flex items-start sm:items-center gap-5">
              <div className="w-16 h-16 sm:w-20 sm:h-20 rounded-2xl bg-slate-950 border border-slate-800 p-2.5 flex items-center justify-center flex-shrink-0 shadow-xs">
                <img
                  src="/sarayalogo.png"
                  alt="Saraya Medical ERP"
                  className="w-full h-full object-contain"
                />
              </div>

              <div className="space-y-2">
                <div className="flex flex-wrap items-center gap-2.5">
                  <span
                    dir="ltr"
                    className="inline-flex items-center gap-2 px-3 py-1 rounded-full bg-sky-500/10 border border-sky-500/30 text-sky-400 text-xs font-bold font-mono"
                  >
                    <span className="relative flex h-2 w-2">
                      <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-emerald-400 opacity-75" />
                      <span className="relative inline-flex rounded-full h-2 w-2 bg-emerald-500" />
                    </span>
                    {APP_VERSION_LABEL}
                  </span>
                  <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-slate-950 border border-slate-800 text-slate-300 text-xs font-semibold">
                    <CheckCircle2 className="w-3.5 h-3.5 text-emerald-500" />
                    {t("about.badge", APP_RELEASE_EDITION)}
                  </span>
                </div>

                <h1 className="text-3xl sm:text-4xl lg:text-5xl font-black tracking-tight text-slate-100">
                  {t("about.title", "Saraya Medical ERP")}
                </h1>
                <p className="text-sm sm:text-base font-medium text-sky-400">
                  {t(
                    "about.subtitle",
                    "منظومة السرايا الطبية المؤسسية لإدارة المستشفيات والمنشآت الصحية",
                  )}
                </p>
              </div>
            </div>
          </div>

          <p className="mt-6 text-base sm:text-lg text-slate-300 max-w-4xl leading-relaxed">
            {t(
              "about.description",
              "نظام إدارة مستشفيات متكامل، صُمم بمعايير عالمية ليوفر دقة مالية، كفاءة تشغيلية، وتجربة مستخدم لا تضاهى.",
            )}
          </p>

          {/* System & License Telemetry Strip */}
          <div className="mt-8 pt-6 border-t border-slate-800 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3.5">
            <TelemetryItem
              icon={<Award className="w-4 h-4 text-sky-400" />}
              label={t("about.meta.version", "إصدار النظام")}
              value={APP_VERSION_LABEL}
              ltr
            />
            <TelemetryItem
              icon={<ShieldCheck className="w-4 h-4 text-emerald-400" />}
              label={t("about.meta.edition", "نسخة الترخيص")}
              value={activeEdition}
              ltr
            />
            <TelemetryItem
              icon={<Building2 className="w-4 h-4 text-amber-400" />}
              label={t("about.meta.facility", "المنشأة المفعّلة")}
              value={facilityName}
            />
            <TelemetryItem
              icon={<Network className="w-4 h-4 text-indigo-400" />}
              label={t("about.meta.standards", "المعايير المعتمدة")}
              value="FHIR R4 • HL7 • DICOM • ICD-10"
              ltr
            />
          </div>
        </section>

        {/* Core Clinical & Operational Pillars */}
        <section className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-4 gap-5">
          {pillars.map((item) => (
            <div
              key={item.title}
              className="rounded-2xl bg-slate-900 border border-slate-800 p-6 shadow-xs hover:border-sky-500/40 transition-colors"
            >
              <div
                className={`w-12 h-12 rounded-xl border flex items-center justify-center mb-4 ${item.badgeBg}`}
              >
                {item.icon}
              </div>
              <h2 className="text-lg font-bold text-slate-100 mb-2">
                {item.title}
              </h2>
              <p className="text-sm text-slate-400 leading-relaxed">
                {item.desc}
              </p>
            </div>
          ))}
        </section>

        {/* Technical Architecture */}
        <section className="rounded-2xl bg-slate-900 border border-slate-800 p-6 sm:p-8 shadow-xs">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 mb-6">
            <div>
              <h2 className="text-xl sm:text-2xl font-bold text-slate-100">
                {t(
                  "about.architecture.title",
                  "البنية التقنية — Technical Architecture",
                )}
              </h2>
              <p className="text-sm text-slate-400 mt-1">
                {t(
                  "about.architecture.subtitle",
                  "مكوّنات التشغيل عالية الاعتمادية والعزل التام للمستأجرين",
                )}
              </p>
            </div>
          </div>

          <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-6 gap-4">
            {techStack.map((tech) => (
              <div
                key={tech.label}
                className="rounded-xl bg-slate-950 border border-slate-800 p-4 flex flex-col items-center text-center gap-3 hover:border-sky-500/35 transition-colors"
              >
                <div className="p-2.5 rounded-lg bg-slate-900 border border-slate-800">
                  {tech.icon}
                </div>
                <div>
                  <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">
                    {tech.label}
                  </div>
                  <div
                    dir="ltr"
                    className="mt-1 text-xs font-mono font-bold text-slate-100"
                  >
                    {tech.value}
                  </div>
                </div>
              </div>
            ))}
          </div>
        </section>

        {/* Company Info Card */}
        <section className="rounded-2xl bg-slate-900 border border-slate-800 p-6 sm:p-8 lg:p-10 shadow-sm">
          <div className="flex flex-col md:flex-row items-center gap-8">
            <div className="w-32 h-32 sm:w-36 sm:h-36 rounded-2xl bg-white p-3 border border-slate-800 shadow-xs flex items-center justify-center flex-shrink-0 overflow-hidden">
              <img
                src="/saraya-tech-logo.jpg"
                alt="Saraya Tech"
                className="w-full h-full object-contain"
              />
            </div>

            <div className="flex-1 text-center md:text-start space-y-3">
              <div className="text-xs font-bold uppercase tracking-wider text-sky-400">
                {t("about.company.tagline", "الشريك التقني للمؤسسات الصحية")}
              </div>
              <h3 className="text-2xl sm:text-3xl font-black text-slate-100">
                {t("about.company.name", "شركة السرايا للتقنية")}
              </h3>
              <p className="text-slate-300 text-sm sm:text-base leading-relaxed max-w-3xl">
                {t(
                  "about.company.desc",
                  "نبتكر حلولاً برمجية ذكية تعيد تعريف طريقة إدارة المؤسسات الصحية. نلتزم بالجودة، السرعة، والدعم المستمر لضمان تفوق شركائنا.",
                )}
              </p>

              <div className="flex flex-wrap items-center justify-center md:justify-start gap-3 pt-3">
                <a
                  href="https://alsarayatech.ly"
                  target="_blank"
                  rel="noreferrer"
                  dir="ltr"
                  className="inline-flex items-center gap-2 px-4 py-2 rounded-xl bg-slate-950 border border-slate-800 text-sky-400 hover:border-sky-500/40 text-sm font-medium transition-colors"
                >
                  <Globe className="w-4 h-4" />
                  <span>{t("about.company.website", "alsarayatech.ly")}</span>
                </a>
                <a
                  href="mailto:info@alsarayatech.ly"
                  dir="ltr"
                  className="inline-flex items-center gap-2 px-4 py-2 rounded-xl bg-slate-950 border border-slate-800 text-slate-200 hover:border-sky-500/40 text-sm font-medium transition-colors"
                >
                  <Mail className="w-4 h-4 text-sky-400" />
                  <span>
                    {t("about.company.email", "info@alsarayatech.ly")}
                  </span>
                </a>
                <span
                  dir="ltr"
                  className="inline-flex items-center gap-2 px-4 py-2 rounded-xl bg-slate-950 border border-slate-800 text-slate-200 text-sm font-mono font-semibold"
                >
                  <Phone className="w-4 h-4 text-emerald-500" />
                  <span>{t("about.company.phone", "0916523434")}</span>
                </span>
              </div>
            </div>
          </div>
        </section>

        {/* Footer */}
        <footer className="text-center pt-2 pb-4 text-slate-400 text-xs sm:text-sm space-y-1.5">
          <p>
            {t("about.footer.developedWith", "تم التطوير بـ")}{" "}
            <HeartPulse className="inline-block w-4 h-4 text-rose-500 mx-1" />{" "}
            by Eng. Ayman Jaballa & Saraya Team
          </p>
          <p>
            © {new Date().getFullYear()} Saraya Medical ERP{" "}
            <span dir="ltr" className="font-mono font-semibold text-slate-300">
              {APP_VERSION_LABEL}
            </span>{" "}
            · {t("about.footer.rights", "جميع الحقوق محفوظة.")}
          </p>
        </footer>
      </div>
    </div>
  );
};

function TelemetryItem({
  icon,
  label,
  value,
  ltr = false,
}: {
  icon: React.ReactNode;
  label: string;
  value: string;
  ltr?: boolean;
}) {
  return (
    <div className="rounded-xl bg-slate-950 border border-slate-800 px-4 py-3 flex items-center gap-3">
      <div className="w-8 h-8 rounded-lg bg-slate-900 border border-slate-800 flex items-center justify-center flex-shrink-0">
        {icon}
      </div>
      <div className="min-w-0">
        <div className="text-[11px] font-medium text-slate-400 truncate">
          {label}
        </div>
        <div
          dir={ltr ? "ltr" : undefined}
          className={`text-sm font-bold text-slate-100 truncate ${ltr ? "font-mono" : ""}`}
        >
          {value}
        </div>
      </div>
    </div>
  );
}
