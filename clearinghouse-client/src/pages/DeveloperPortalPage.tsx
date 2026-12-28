import React, { useEffect, useState } from "react";
import {
  ArrowRight,
  BookOpen,
  CheckCircle2,
  ClipboardCheck,
  Code2,
  Moon,
  Play,
  ShieldAlert,
  Sun,
  XCircle,
} from "lucide-react";
import { clhApi as api } from "../api/client";
import { useNchicTheme } from "../context/ThemeContext";

type IgSummary = {
  version: string;
  fhirVersion: string[];
  deprecationPolicy: {
    breakingChangeNoticeDays: number;
    versioningScheme: string;
  };
  profiles: Array<{ id: string; type: string; url: string; title: string }>;
  codeSystems: Array<{ id: string; url: string; title: string; conceptCount: number }>;
};

type ExampleSummary = {
  name: string;
  resourceType: string;
  profileId: string;
  expectedValid: boolean;
  expectedErrorCodes: string[];
  descriptionAr: string;
};

type OperationOutcomeIssue = {
  severity: "error" | "warning" | "information";
  code: string;
  diagnostics: string;
  expression?: string[];
  details?: { coding?: Array<{ code: string; display?: string }> };
};

type ConformanceCheck = {
  id: string;
  titleAr: string;
  titleEn: string;
  passed: boolean;
  errorCodes: string[];
  details: string;
};

type ConformanceReport = {
  runCode: string;
  applicationNumber: string | null;
  persisted: boolean;
  igVersion: string;
  status: "PASSED" | "FAILED";
  totalChecks: number;
  passedChecks: number;
  failedChecks: number;
  readyForCertification: boolean;
  checks: ConformanceCheck[];
};

type ApplicationStatusView = {
  applicationNumber: string;
  organizationCode: string;
  nameAr: string;
  hisVendorName: string;
  status: string;
  targetIgVersion: string;
  certifiedIgVersion: string | null;
  certificateNumber: string | null;
  reviewNotes: string | null;
};

type DeveloperPortalPageProps = {
  onBack?: () => void;
};

export const DeveloperPortalPage: React.FC<DeveloperPortalPageProps> = ({ onBack }) => {
  const { isLight, toggleTheme } = useNchicTheme();
  const [tab, setTab] = useState<"ig" | "validate" | "onboarding">("ig");
  const [ig, setIg] = useState<IgSummary | null>(null);
  const [igError, setIgError] = useState<string | null>(null);

  const [examples, setExamples] = useState<ExampleSummary[]>([]);
  const [selectedExample, setSelectedExample] = useState<string>("claim-valid");
  const [payloadText, setPayloadText] = useState<string>("");
  const [validating, setValidating] = useState(false);
  const [outcomeIssues, setOutcomeIssues] = useState<OperationOutcomeIssue[] | null>(null);
  const [validateError, setValidateError] = useState<string | null>(null);

  const [form, setForm] = useState({
    partnerType: "PROVIDER" as "PROVIDER" | "PAYER",
    organizationCode: "",
    nameAr: "",
    nameEn: "",
    hisVendorName: "",
    licenseNumber: "",
    contactName: "",
    contactEmail: "",
    contactPhone: "",
    webhookUrl: "",
    mtlsSubjectDn: "",
  });
  const [submittingApp, setSubmittingApp] = useState(false);
  const [appMessage, setAppMessage] = useState<string | null>(null);
  const [appError, setAppError] = useState<string | null>(null);

  const [lookupNumber, setLookupNumber] = useState("");
  const [trackedApp, setTrackedApp] = useState<ApplicationStatusView | null>(null);
  const [runningConformance, setRunningConformance] = useState(false);
  const [conformanceReport, setConformanceReport] = useState<ConformanceReport | null>(null);

  useEffect(() => {
    let active = true;
    api
      .get<IgSummary>("/fhir/ig")
      .then((res) => {
        if (active) setIg(res.data);
      })
      .catch(() => {
        if (active) setIgError("تعذر تحميل دليل التكامل الوطني حاليًا.");
      });

    api
      .get<{ examples: ExampleSummary[] }>("/fhir/examples")
      .then((res) => {
        if (!active) return;
        setExamples(res.data.examples || []);
      })
      .catch(() => {
        if (active) setExamples([]);
      });

    return () => {
      active = false;
    };
  }, []);

  const loadExamplePayload = async (name: string) => {
    setSelectedExample(name);
    setValidateError(null);
    setOutcomeIssues(null);
    try {
      const res = await api.get(`/fhir/examples/${name}`);
      setPayloadText(JSON.stringify(res.data, null, 2));
    } catch {
      setValidateError("تعذر تحميل المثال المختار.");
    }
  };

  useEffect(() => {
    if (tab === "validate" && !payloadText) {
      void loadExamplePayload(selectedExample);
    }
  }, [tab]);

  const handleValidate = async () => {
    setValidateError(null);
    setOutcomeIssues(null);
    let parsed: unknown;
    try {
      parsed = JSON.parse(payloadText);
    } catch {
      setValidateError("صيغة JSON غير صالحة. يرجى التحقق من الأقواس والفواصل.");
      return;
    }
    setValidating(true);
    try {
      const res = await api.post<{ issue?: OperationOutcomeIssue[] }>(
        "/fhir/$validate",
        parsed,
        { headers: { "Content-Type": "application/fhir+json" } },
      );
      setOutcomeIssues(res.data.issue || []);
    } catch {
      setValidateError("تعذر تنفيذ الفحص عبر خدمة $validate.");
    } finally {
      setValidating(false);
    }
  };

  const handleSubmitApplication = async (e: React.FormEvent) => {
    e.preventDefault();
    setAppError(null);
    setAppMessage(null);
    setSubmittingApp(true);
    try {
      const payload = {
        ...form,
        webhookUrl: form.webhookUrl.trim() || undefined,
        mtlsSubjectDn: form.mtlsSubjectDn.trim() || undefined,
      };
      const res = await api.post<ApplicationStatusView>("/developer/applications", payload);
      setLookupNumber(res.data.applicationNumber);
      setTrackedApp(res.data);
      setAppMessage(`تم تسجيل طلب الانضمام بنجاح برقم: ${res.data.applicationNumber}`);
    } catch (err: unknown) {
      const msg = (err as { response?: { data?: { message?: string | string[] } } })?.response
        ?.data?.message;
      setAppError(Array.isArray(msg) ? msg.join("، ") : msg || "تعذر إرسال طلب الانضمام.");
    } finally {
      setSubmittingApp(false);
    }
  };

  const handleLookup = async () => {
    if (!lookupNumber.trim()) return;
    setAppError(null);
    try {
      const res = await api.get<ApplicationStatusView>(
        `/developer/applications/${encodeURIComponent(lookupNumber.trim())}`,
      );
      setTrackedApp(res.data);
    } catch {
      setTrackedApp(null);
      setAppError("لم يتم العثور على طلب انضمام بهذا الرقم.");
    }
  };

  const handleRunConformance = async () => {
    setAppError(null);
    setRunningConformance(true);
    try {
      const res = await api.post<ConformanceReport>("/developer/sandbox/conformance", {
        applicationNumber: lookupNumber.trim() || undefined,
        mtlsSubjectDn: form.mtlsSubjectDn.trim() || undefined,
      });
      setConformanceReport(res.data);
      if (lookupNumber.trim()) {
        await handleLookup();
      }
    } catch {
      setAppError("تعذر تشغيل اختبارات المطابقة الآلية.");
    } finally {
      setRunningConformance(false);
    }
  };

  return (
    <div className="min-h-screen bg-slate-950 text-slate-100 p-4 md:p-6 lg:p-8" dir="rtl">
      <div className="max-w-6xl mx-auto space-y-6">
        <div className="nchic-card rounded-2xl p-5 flex flex-wrap items-center justify-between gap-4 border-t-4 border-t-sky-500">
          <div className="flex items-center gap-3.5">
            <div className="h-12 w-12 rounded-2xl bg-sky-500/15 border border-sky-500/30 flex items-center justify-center text-sky-400 shrink-0">
              <Code2 className="h-6 w-6" />
            </div>
            <div>
              <h1 className="text-lg md:text-xl font-extrabold text-slate-100">
                بوابة المطورين والبيئة التجريبية (NCHIC Sandbox)
              </h1>
              <p className="text-xs text-slate-400 mt-0.5">
                دليل التكامل الوطني الليبي HL7 FHIR R4 · أداة $validate · التأهيل والاعتماد الآلي للشركاء
              </p>
            </div>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={toggleTheme}
              aria-label={isLight ? "التبديل للوضع الداكن" : "التبديل للوضع النهاري"}
              className="inline-flex items-center gap-1.5 rounded-xl border border-slate-700 bg-slate-900 px-3 py-2 text-xs font-semibold text-slate-200 hover:bg-slate-800 transition cursor-pointer"
            >
              {isLight ? (
                <>
                  <Moon className="h-3.5 w-3.5" />
                  <span className="hidden sm:inline">داكن</span>
                </>
              ) : (
                <>
                  <Sun className="h-3.5 w-3.5" />
                  <span className="hidden sm:inline">نهاري</span>
                </>
              )}
            </button>
            {onBack && (
              <button
                type="button"
                onClick={onBack}
                className="inline-flex items-center gap-1.5 rounded-xl border border-slate-700 bg-slate-900 px-4 py-2 text-xs font-semibold text-slate-200 hover:bg-slate-800 transition cursor-pointer"
              >
                <ArrowRight className="h-3.5 w-3.5" /> العودة إلى البوابة
              </button>
            )}
          </div>
        </div>

        <div className="nchic-card rounded-2xl p-2 flex flex-wrap gap-2">
          <button
            type="button"
            onClick={() => setTab("ig")}
            className={`inline-flex items-center gap-2 rounded-xl px-4 py-2.5 text-xs font-bold border transition cursor-pointer ${
              tab === "ig"
                ? "bg-sky-600 border-sky-600 text-white shadow-sm"
                : "bg-transparent border-transparent text-slate-300 hover:bg-slate-800"
            }`}
          >
            <BookOpen className="h-4 w-4" /> دليل التكامل وملفات FHIR
          </button>
          <button
            type="button"
            onClick={() => setTab("validate")}
            className={`inline-flex items-center gap-2 rounded-xl px-4 py-2.5 text-xs font-bold border transition cursor-pointer ${
              tab === "validate"
                ? "bg-emerald-600 border-emerald-600 text-white shadow-sm"
                : "bg-transparent border-transparent text-slate-300 hover:bg-slate-800"
            }`}
          >
            <Play className="h-4 w-4" /> مختبر التحقق ($validate Sandbox)
          </button>
          <button
            type="button"
            onClick={() => setTab("onboarding")}
            className={`inline-flex items-center gap-2 rounded-xl px-4 py-2.5 text-xs font-bold border transition cursor-pointer ${
              tab === "onboarding"
                ? "bg-amber-600 border-amber-600 text-white shadow-sm"
                : "bg-transparent border-transparent text-slate-300 hover:bg-slate-800"
            }`}
          >
            <ClipboardCheck className="h-4 w-4" /> التأهيل والاعتماد الآلي
          </button>
        </div>

        {tab === "ig" && (
          <div className="space-y-6">
            {igError && (
              <div className="rounded-xl border border-rose-500/40 bg-rose-950/40 p-4 text-xs text-rose-200">
                {igError}
              </div>
            )}
            {ig && (
              <>
                <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                  <div className="rounded-2xl border border-slate-800 bg-slate-900/70 p-4">
                    <div className="text-xs text-slate-400">إصدار الدليل الوطني (IG)</div>
                    <div className="text-2xl font-bold text-sky-400 mt-1" dir="ltr">
                      v{ig.version}
                    </div>
                    <div className="text-[11px] text-slate-400 mt-1">
                      FHIR {ig.fhirVersion.join(", ")} · {ig.deprecationPolicy.versioningScheme}
                    </div>
                  </div>
                  <div className="rounded-2xl border border-slate-800 bg-slate-900/70 p-4">
                    <div className="text-xs text-slate-400">ملفات التعريف الوطنية</div>
                    <div className="text-2xl font-bold text-emerald-400 mt-1">
                      {ig.profiles.length} Profiles
                    </div>
                    <div className="text-[11px] text-slate-400 mt-1">
                      {ig.codeSystems.length} قواميس أكواد معيارية
                    </div>
                  </div>
                  <div className="rounded-2xl border border-slate-800 bg-slate-900/70 p-4">
                    <div className="text-xs text-slate-400">مهلة إشعار التغييرات الكاسرة</div>
                    <div className="text-2xl font-bold text-amber-400 mt-1">
                      {ig.deprecationPolicy.breakingChangeNoticeDays} يومًا
                    </div>
                    <div className="text-[11px] text-slate-400 mt-1">
                      مع إعادة اعتماد آلية للشركاء عند ترقية الإصدار
                    </div>
                  </div>
                </div>

                <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
                  <div className="rounded-2xl border border-slate-800 bg-slate-900/70 p-5">
                    <h2 className="font-bold text-sm mb-3">ملفات التعريف الوطنية (StructureDefinitions)</h2>
                    <div className="space-y-2">
                      {ig.profiles.map((p) => (
                        <div
                          key={p.id}
                          className="rounded-xl border border-slate-800 bg-slate-950/70 p-3 flex items-center justify-between gap-2"
                        >
                          <div>
                            <div className="text-xs font-semibold text-sky-300" dir="ltr">
                              {p.id}
                            </div>
                            <div className="text-[11px] text-slate-400">{p.title}</div>
                          </div>
                          <span className="text-[10px] px-2 py-0.5 rounded bg-slate-800 text-slate-300" dir="ltr">
                            {p.type}
                          </span>
                        </div>
                      ))}
                    </div>
                  </div>

                  <div className="rounded-2xl border border-slate-800 bg-slate-900/70 p-5">
                    <h2 className="font-bold text-sm mb-3">قواميس الأكواد الوطنية (CodeSystems)</h2>
                    <div className="space-y-2">
                      {ig.codeSystems.map((cs) => (
                        <div
                          key={cs.id}
                          className="rounded-xl border border-slate-800 bg-slate-950/70 p-3 flex items-center justify-between gap-2"
                        >
                          <div>
                            <div className="text-xs font-semibold text-emerald-300" dir="ltr">
                              {cs.id}
                            </div>
                            <div className="text-[11px] text-slate-400">{cs.title}</div>
                          </div>
                          <span className="text-[10px] px-2 py-0.5 rounded bg-slate-800 text-slate-300">
                            {cs.conceptCount} كود
                          </span>
                        </div>
                      ))}
                    </div>
                  </div>
                </div>
              </>
            )}
          </div>
        )}

        {tab === "validate" && (
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
            <div className="rounded-2xl border border-slate-800 bg-slate-900/70 p-5 space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <label htmlFor="fhir-example-select" className="text-xs font-bold">
                  اختر مثالًا قياسيًا (Golden Fixture)
                </label>
                <select
                  id="fhir-example-select"
                  value={selectedExample}
                  onChange={(e) => void loadExamplePayload(e.target.value)}
                  className="rounded-lg border border-slate-700 bg-slate-950 px-3 py-1.5 text-xs text-slate-100"
                  dir="ltr"
                >
                  {examples.map((ex) => (
                    <option key={ex.name} value={ex.name}>
                      {ex.name} ({ex.expectedValid ? "valid" : "invalid"})
                    </option>
                  ))}
                </select>
              </div>
              <textarea
                aria-label="FHIR JSON Payload"
                value={payloadText}
                onChange={(e) => setPayloadText(e.target.value)}
                rows={16}
                dir="ltr"
                className="w-full rounded-xl border border-slate-700 bg-slate-950 p-3 font-mono text-[11px] text-slate-100 focus:border-emerald-500 focus:outline-none"
              />
              <button
                type="button"
                onClick={() => void handleValidate()}
                disabled={validating}
                className="w-full rounded-xl bg-emerald-600 hover:bg-emerald-500 disabled:opacity-50 px-4 py-2.5 text-xs font-bold text-white"
              >
                {validating ? "جارٍ الفحص..." : "فحص الحمولة عبر $validate"}
              </button>
              {validateError && (
                <div className="rounded-xl border border-rose-500/40 bg-rose-950/40 p-3 text-xs text-rose-200">
                  {validateError}
                </div>
              )}
            </div>

            <div className="rounded-2xl border border-slate-800 bg-slate-900/70 p-5 space-y-3">
              <h2 className="text-sm font-bold">نتيجة الفحص (FHIR OperationOutcome)</h2>
              {!outcomeIssues ? (
                <p className="text-xs text-slate-400">
                  اختر مثالًا أو الصق مورد FHIR R4 بصيغة JSON ثم اضغط «فحص الحمولة عبر $validate».
                </p>
              ) : (
                <div className="space-y-2">
                  {outcomeIssues.map((issue, idx) => (
                    <div
                      key={idx}
                      className={`rounded-xl border p-3 text-xs space-y-1 ${
                        issue.severity === "error"
                          ? "border-rose-500/40 bg-rose-950/40 text-rose-100"
                          : issue.severity === "warning"
                            ? "border-amber-500/40 bg-amber-950/40 text-amber-100"
                            : "border-emerald-500/40 bg-emerald-950/40 text-emerald-100"
                      }`}
                    >
                      <div className="flex items-center gap-2 font-semibold">
                        {issue.severity === "error" && <XCircle className="h-4 w-4 shrink-0" />}
                        {issue.severity === "warning" && <ShieldAlert className="h-4 w-4 shrink-0" />}
                        {issue.severity === "information" && (
                          <CheckCircle2 className="h-4 w-4 shrink-0" />
                        )}
                        <span dir="ltr">
                          {issue.details?.coding?.[0]?.code || issue.severity.toUpperCase()}
                        </span>
                      </div>
                      <p>{issue.diagnostics}</p>
                      {issue.expression && issue.expression.length > 0 && (
                        <div className="text-[10px] opacity-80 font-mono" dir="ltr">
                          {issue.expression.join(", ")}
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        )}

        {tab === "onboarding" && (
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
            <form
              onSubmit={handleSubmitApplication}
              className="rounded-2xl border border-slate-800 bg-slate-900/70 p-5 space-y-3"
            >
              <h2 className="text-sm font-bold">تقديم طلب انضمام شريك جديد</h2>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
                <select
                  value={form.partnerType}
                  onChange={(e) =>
                    setForm({ ...form, partnerType: e.target.value as "PROVIDER" | "PAYER" })
                  }
                  className="rounded-lg border border-slate-700 bg-slate-950 px-3 py-2"
                >
                  <option value="PROVIDER">مقدم خدمة طبية (PROVIDER)</option>
                  <option value="PAYER">ضامن / شركة تأمين (PAYER)</option>
                </select>
                <input
                  placeholder="كود الجهة (مثال: HOSP-EXT-01)"
                  value={form.organizationCode}
                  onChange={(e) => setForm({ ...form, organizationCode: e.target.value })}
                  required
                  className="rounded-lg border border-slate-700 bg-slate-950 px-3 py-2"
                />
                <input
                  placeholder="الاسم بالعربية"
                  value={form.nameAr}
                  onChange={(e) => setForm({ ...form, nameAr: e.target.value })}
                  required
                  className="rounded-lg border border-slate-700 bg-slate-950 px-3 py-2"
                />
                <input
                  placeholder="Name in English"
                  value={form.nameEn}
                  onChange={(e) => setForm({ ...form, nameEn: e.target.value })}
                  required
                  className="rounded-lg border border-slate-700 bg-slate-950 px-3 py-2"
                />
                <input
                  placeholder="اسم النظام الطبي (HIS Vendor)"
                  value={form.hisVendorName}
                  onChange={(e) => setForm({ ...form, hisVendorName: e.target.value })}
                  required
                  className="rounded-lg border border-slate-700 bg-slate-950 px-3 py-2"
                />
                <input
                  placeholder="رقم الترخيص"
                  value={form.licenseNumber}
                  onChange={(e) => setForm({ ...form, licenseNumber: e.target.value })}
                  required
                  className="rounded-lg border border-slate-700 bg-slate-950 px-3 py-2"
                />
                <input
                  placeholder="اسم مسؤول التكامل"
                  value={form.contactName}
                  onChange={(e) => setForm({ ...form, contactName: e.target.value })}
                  required
                  className="rounded-lg border border-slate-700 bg-slate-950 px-3 py-2"
                />
                <input
                  type="email"
                  placeholder="البريد الإلكتروني"
                  value={form.contactEmail}
                  onChange={(e) => setForm({ ...form, contactEmail: e.target.value })}
                  required
                  className="rounded-lg border border-slate-700 bg-slate-950 px-3 py-2"
                />
                <input
                  placeholder="رقم الهاتف"
                  value={form.contactPhone}
                  onChange={(e) => setForm({ ...form, contactPhone: e.target.value })}
                  required
                  className="rounded-lg border border-slate-700 bg-slate-950 px-3 py-2"
                />
                <input
                  placeholder="mTLS Subject DN (اختياري)"
                  value={form.mtlsSubjectDn}
                  onChange={(e) => setForm({ ...form, mtlsSubjectDn: e.target.value })}
                  className="rounded-lg border border-slate-700 bg-slate-950 px-3 py-2"
                  dir="ltr"
                />
              </div>
              <input
                placeholder="رابط Webhook (اختياري https://...)"
                value={form.webhookUrl}
                onChange={(e) => setForm({ ...form, webhookUrl: e.target.value })}
                className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-xs"
                dir="ltr"
              />
              <button
                type="submit"
                disabled={submittingApp}
                className="w-full rounded-xl bg-amber-600 hover:bg-amber-500 disabled:opacity-50 px-4 py-2.5 text-xs font-bold text-white"
              >
                {submittingApp ? "جارٍ إرسال الطلب..." : "تسجيل طلب الانضمام"}
              </button>
              {appMessage && (
                <div className="rounded-xl border border-emerald-500/40 bg-emerald-950/40 p-3 text-xs text-emerald-200">
                  {appMessage}
                </div>
              )}
              {appError && (
                <div className="rounded-xl border border-rose-500/40 bg-rose-950/40 p-3 text-xs text-rose-200">
                  {appError}
                </div>
              )}
            </form>

            <div className="rounded-2xl border border-slate-800 bg-slate-900/70 p-5 space-y-4">
              <h2 className="text-sm font-bold">متابعة الطلب واختبارات المطابقة الآلية (7 فحوص)</h2>
              <div className="flex gap-2">
                <input
                  placeholder="رقم الطلب ONB-LY-..."
                  value={lookupNumber}
                  onChange={(e) => setLookupNumber(e.target.value)}
                  className="flex-1 rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-xs"
                  dir="ltr"
                />
                <button
                  type="button"
                  onClick={() => void handleLookup()}
                  className="rounded-lg border border-slate-700 px-3 py-2 text-xs hover:bg-slate-800"
                >
                  متابعة
                </button>
              </div>

              {trackedApp && (
                <div className="rounded-xl border border-slate-700 bg-slate-950/70 p-3 text-xs space-y-1">
                  <div className="flex items-center justify-between">
                    <span className="font-bold text-sky-300" dir="ltr">
                      {trackedApp.applicationNumber}
                    </span>
                    <span className="px-2 py-0.5 rounded bg-slate-800 text-amber-300">
                      {trackedApp.status}
                    </span>
                  </div>
                  <div className="text-slate-300">
                    {trackedApp.nameAr} — {trackedApp.hisVendorName}
                  </div>
                  {trackedApp.certificateNumber && (
                    <div className="text-emerald-400 font-mono" dir="ltr">
                      Cert: {trackedApp.certificateNumber} (IG v{trackedApp.certifiedIgVersion})
                    </div>
                  )}
                </div>
              )}

              <button
                type="button"
                onClick={() => void handleRunConformance()}
                disabled={runningConformance}
                className="w-full rounded-xl bg-sky-600 hover:bg-sky-500 disabled:opacity-50 px-4 py-2.5 text-xs font-bold text-white"
              >
                {runningConformance
                  ? "جارٍ تنفيذ اختبارات المطابقة..."
                  : "تشغيل حزمة اختبارات المطابقة الآلية (7/7)"}
              </button>

              {conformanceReport && (
                <div className="space-y-2">
                  <div
                    className={`rounded-xl border p-3 text-xs font-bold flex items-center justify-between ${
                      conformanceReport.status === "PASSED"
                        ? "border-emerald-500/40 bg-emerald-950/40 text-emerald-200"
                        : "border-rose-500/40 bg-rose-950/40 text-rose-200"
                    }`}
                  >
                    <span>
                      {conformanceReport.status === "PASSED"
                        ? "اجتاز جميع فحوص المطابقة — جاهز للاعتماد"
                        : "فشل في بعض فحوص المطابقة"}
                    </span>
                    <span dir="ltr">
                      {conformanceReport.passedChecks}/{conformanceReport.totalChecks}
                    </span>
                  </div>
                  {conformanceReport.checks.map((c) => (
                    <div
                      key={c.id}
                      className="rounded-lg border border-slate-800 bg-slate-950/60 p-2.5 text-[11px] flex items-start justify-between gap-2"
                    >
                      <div>
                        <div className="font-semibold text-slate-200">
                          {c.id} — {c.titleAr}
                        </div>
                        <div className="text-slate-400">{c.details}</div>
                      </div>
                      <span
                        className={`shrink-0 px-1.5 py-0.5 rounded font-mono text-[10px] ${
                          c.passed
                            ? "bg-emerald-500/20 text-emerald-300"
                            : "bg-rose-500/20 text-rose-300"
                        }`}
                      >
                        {c.passed ? "PASS" : "FAIL"}
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
