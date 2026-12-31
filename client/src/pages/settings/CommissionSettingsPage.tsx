import { useState, useEffect } from 'react';
import { useTranslation } from 'react-i18next';
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import { toast } from "sonner";
import { apiClient } from "../../api/apiClient";

type CommissionRule = {
  id: number;
  serviceType: string;
  doctorId: number | null;
  doctorRate: number;
  hospitalRate: number;
  doctor?: { id: number; fullName: string } | null;
};

type Doctor = { id: number; fullName: string };

export default function CommissionSettingsPage() {
  const { t, i18n } = useTranslation();
  const isRtl = i18n.dir() === "rtl";
  const qc = useQueryClient();

  // Moved inside component to fix module-level t() bug
  const SERVICE_TYPES = [
    { key: "CONSULTATION", label: t("settings.commission.medicalAdvice", "استشارة طبية"), icon: "🩺" },
    { key: "SURGERY", label: t("settings.commission.surgery", "عملية جراحية"), icon: "🏥" },
    { key: "PROCEDURE", label: t("settings.commission.medicalProcedure", "إجراء طبي"), icon: "🔪" },
    { key: "LAB", label: t("settings.commission.laboratory", "مختبر"), icon: "🧪" },
    { key: "RADIOLOGY", label: t("settings.commission.rays", "أشعة"), icon: "📡" },
    { key: "PHARMACY", label: t("settings.commission.pharmacy", "صيدلية"), icon: "💊" },
    { key: "BED", label: t("settings.commission.accommodationbeds", "إيواء / أسرّة"), icon: "🛏️" },
    { key: "OTHER", label: t("settings.commission.other", "أخرى"), icon: "📋" },
  ];

  // Default rates (doctorId = null)
  const [defaults, setDefaults] = useState<Record<string, number>>({});
  const [saving, setSaving] = useState(false);
  const [basisSaving, setBasisSaving] = useState(false);

  const { data: basisData } = useQuery<{ commissionBasisMode: string }>({
    queryKey: ["commission-basis-mode"],
    queryFn: async () => {
      const res = await apiClient.get("/commission-rules/basis");
      return res.data;
    },
  });

  const handleSaveBasisMode = async (mode: string) => {
    setBasisSaving(true);
    try {
      await apiClient.put("/commission-rules/basis", {
        commissionBasisMode: mode,
      });
      await qc.invalidateQueries({ queryKey: ["commission-basis-mode"] });
      toast.success("تم تحديث أساس احتساب عمولات الأطباء بنجاح");
    } catch {
      toast.error("تعذّر تحديث أساس احتساب العمولات");
    } finally {
      setBasisSaving(false);
    }
  };

  // Doctor-specific overrides
  const [showDoctorSection, setShowDoctorSection] = useState(false);
  const [selectedDoctorId, setSelectedDoctorId] = useState<number | null>(null);
  const [doctorOverrides, setDoctorOverrides] = useState<Record<string, number>>({});

  const { data: rules = [], isLoading } = useQuery<CommissionRule[]>({
    queryKey: ["commission-rules"],
    queryFn: async () => {
      const res = await apiClient.get("/commission-rules");
      return res.data;
    },
  });

  const { data: doctors = [] } = useQuery<Doctor[]>({
    queryKey: ["doctors-list"],
    queryFn: async () => {
      const res = await apiClient.get("/users/doctors-list");
      return res.data;
    },
  });

  // Initialize defaults from API data
  useEffect(() => {
    const defaultRules: Record<string, number> = {};
    SERVICE_TYPES.forEach((st) => {
      const rule = rules.find(
        (r) => r.serviceType === st.key && r.doctorId === null
      );
      defaultRules[st.key] = rule ? Number(rule.doctorRate) : 0;
    });
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setDefaults(defaultRules);
  }, [rules]);

  // Load doctor-specific overrides when doctor selected
  useEffect(() => {
    if (!selectedDoctorId) return;
    const overrides: Record<string, number> = {};
    SERVICE_TYPES.forEach((st) => {
      const rule = rules.find(
        (r) => r.serviceType === st.key && r.doctorId === selectedDoctorId
      );
      overrides[st.key] = rule ? Number(rule.doctorRate) : -1; // -1 = use default
    });
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setDoctorOverrides(overrides);
  }, [selectedDoctorId, rules]);

  const saveMutation = useMutation({
     
    mutationFn: async (payload: { rules: any[] }) => {
      await apiClient.post("/commission-rules/bulk", payload);
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["commission-rules"] });
      setSaving(false);
    },
  });

  const handleSaveDefaults = () => {
    setSaving(true);
    const rulesPayload = SERVICE_TYPES.map((st) => ({
      serviceType: st.key,
      doctorId: null,
      doctorRate: defaults[st.key] || 0,
    }));
    saveMutation.mutate({ rules: rulesPayload });
  };

  const handleSaveDoctorOverrides = () => {
    if (!selectedDoctorId) return;
    setSaving(true);
    const rulesPayload = SERVICE_TYPES.filter(
      (st) => doctorOverrides[st.key] !== undefined && doctorOverrides[st.key] >= 0
    ).map((st) => ({
      serviceType: st.key,
      doctorId: selectedDoctorId,
      doctorRate: doctorOverrides[st.key],
    }));
    saveMutation.mutate({ rules: rulesPayload });
  };

  const deleteMutation = useMutation({
    mutationFn: async (id: number) => {
      await apiClient.delete(`/commission-rules/${id}`);
    },
    onSuccess: () => qc.invalidateQueries({ queryKey: ["commission-rules"] }),
  });

  if (isLoading) {
    return (
      <div className="text-center py-20 text-slate-500 animate-pulse">
        {t("common.loading", "جارِ تحميل الإعدادات...")}
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-6 text-slate-100" dir={isRtl ? "rtl" : "ltr"}>
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-3xl font-black text-white tracking-tight">
            ⚙️ {t("commissionSettings.title", "إعدادات العمولات وتوزيع الإيرادات")}
          </h1>
          <p className="text-sm text-slate-400 mt-1">
            {t("commissionSettings.subtitle", "تحديد نسب توزيع الإيرادات بين المؤسسة والأطباء حسب نوع الخدمة")}
          </p>
        </div>
        <Link
          to="/hr/doctor-settlements"
          className="px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-bold"
        >
          تسويات الأطباء المتعاونين ←
        </Link>
      </div>

      {/* 3-Mode Commission Basis Selector */}
      <div className="bg-slate-900/50 border border-slate-800 rounded-2xl p-5 space-y-3">
        <div>
          <h2 className="text-base font-bold text-white">
            أساس احتساب عمولات الأطباء (3 أوضاع)
          </h2>
          <p className="text-xs text-slate-400 mt-0.5">
            يُطبق تلقائياً على مسير الرواتب وكشوف تسويات الأطباء المتعاونين مع خصم المرتجعات والتعديلات.
          </p>
        </div>
        <div className="grid grid-cols-1 md:grid-cols-3 gap-3 text-xs">
          {[
            {
              key: "BILLED_ISSUED",
              title: "الفواتير الصادرة (BILLED_ISSUED)",
              desc: "استحقاق العمولة فور إصدار الفاتورة بعد الخصومات والتعديلات.",
            },
            {
              key: "COLLECTED_CASH_ONLY",
              title: "المحصّل النقدي فقط (COLLECTED_CASH_ONLY)",
              desc: "احتساب العمولة فقط من صافي ما دفعه المريض نقداً (مخصوماً منه الاستردادات).",
            },
            {
              key: "COLLECTED_TOTAL",
              title: "إجمالي المحصّل (COLLECTED_TOTAL)",
              desc: "احتساب العمولة من صافي دفع المريض مضافاً إليه تسويات شركات التأمين المحصّلة.",
            },
          ].map((opt) => {
            const active =
              (basisData?.commissionBasisMode ?? "BILLED_ISSUED") === opt.key;
            return (
              <button
                key={opt.key}
                type="button"
                disabled={basisSaving}
                onClick={() => void handleSaveBasisMode(opt.key)}
                className={`text-right p-4 rounded-xl border transition-all cursor-pointer ${
                  active
                    ? "bg-emerald-500/15 border-emerald-500/60 text-emerald-100"
                    : "bg-slate-950/60 border-slate-800 text-slate-300 hover:bg-slate-800/50"
                }`}
              >
                <div className="font-bold mb-1">{opt.title}</div>
                <div className="text-[11px] opacity-80">{opt.desc}</div>
              </button>
            );
          })}
        </div>
      </div>

      {/* Default Rates Section */}
      <div className="bg-slate-900/50 border border-slate-800 rounded-2xl p-6">
        <h2 className="text-lg font-bold text-white mb-1">
          📊 {t("commissionSettings.defaults.title", "النسب الافتراضية (لجميع الأطباء)")}
        </h2>
        <p className="text-xs text-slate-500 mb-5">
          {t("commissionSettings.defaults.desc", "هذه النسب تُطبّق على جميع الأطباء ما لم يتم تحديد نسبة مخصصة")}
        </p>

        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-4">
          {SERVICE_TYPES.map((st) => {
            const doctorPct = defaults[st.key] ?? 0;
            const hospitalPct = Math.round((100 - doctorPct) * 100) / 100;

            return (
              <div
                key={st.key}
                className="bg-slate-950/60 border border-slate-800 rounded-xl p-4 flex flex-col gap-3"
              >
                <div className="flex items-center gap-2">
                  <span className="text-xl">{st.icon}</span>
                  <span className="font-bold text-sm text-slate-200">
                    {t("services.type." + st.key.toLowerCase(), st.label)}
                  </span>
                </div>

                <div className="flex items-center gap-3">
                  <div className="flex-1">
                    <label className="text-[10px] text-slate-500 font-bold block mb-1">
                      {t("commissionSettings.doctorRate", "حصة الطبيب %")}
                    </label>
                    <input
                      type="number"
                      min={0}
                      max={100}
                      step={1}
                      className="w-full bg-slate-900 border border-slate-700 rounded-lg px-3 py-2 text-sm text-emerald-400 font-mono outline-none focus:border-sky-500"
                      value={doctorPct}
                      onChange={(e) =>
                        setDefaults({
                          ...defaults,
                          [st.key]: Math.min(100, Math.max(0, Number(e.target.value))),
                        })
                      }
                    />
                  </div>
                  <div className="flex-1">
                    <label className="text-[10px] text-slate-500 font-bold block mb-1">
                      {t("commissionSettings.hospitalRate", "حصة المستشفى %")}
                    </label>
                    <div className="w-full bg-slate-900/40 border border-slate-800 rounded-lg px-3 py-2 text-sm text-sky-400 font-mono">
                      {hospitalPct}%
                    </div>
                  </div>
                </div>

                {/* Mini progress bar */}
                <div className="w-full h-2 bg-slate-800 rounded-full overflow-hidden flex">
                  <div
                    className="h-full bg-emerald-500 transition-all"
                    style={{ width: `${doctorPct}%` }}
                  />
                  <div
                    className="h-full bg-sky-500 transition-all"
                    style={{ width: `${hospitalPct}%` }}
                  />
                </div>
                <div className="flex justify-between text-[9px] text-slate-600">
                  <span>🩺 {t("common.doctor", "طبيب")}</span>
                  <span>🏥 {t("common.hospital", "مستشفى")}</span>
                </div>
              </div>
            );
          })}
        </div>

        <button
          onClick={handleSaveDefaults}
          disabled={saving}
          className="mt-5 px-6 py-2.5 bg-sky-600 hover:bg-sky-500 text-white font-bold text-sm rounded-xl transition-all disabled:opacity-50"
        >
          {saving ? t("common.saving", "جارِ الحفظ...") : t("commissionSettings.btn.saveDefaults", "💾 حفظ النسب الافتراضية")}
        </button>
      </div>

      {/* Doctor-Specific Overrides */}
      <div className="bg-slate-900/50 border border-slate-800 rounded-2xl p-6">
        <div className="flex items-center justify-between mb-4">
          <div>
            <h2 className="text-lg font-bold text-white mb-1">
              👨‍⚕️ {t("commissionSettings.custom.title", "نسب مخصصة لطبيب معين")}
            </h2>
            <p className="text-xs text-slate-500">
              {t("commissionSettings.custom.desc", "تجاوز النسب الافتراضية لطبيب محدد (الأولوية الأعلى)")}
            </p>
          </div>
          <button
            onClick={() => setShowDoctorSection(!showDoctorSection)}
            className="px-4 py-2 text-xs font-bold rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-400 border border-slate-700 transition"
          >
            {showDoctorSection ? t("common.hide", "إخفاء") : t("commissionSettings.addCustom", "+ إضافة نسبة مخصصة")}
          </button>
        </div>

        {showDoctorSection && (
          <div className="space-y-4">
            {/* Doctor Selector */}
            <select
              className="bg-slate-950 border border-slate-700 rounded-xl px-4 py-2.5 text-sm text-white outline-none focus:border-sky-500 w-full max-w-xs"
              value={selectedDoctorId || ""}
              onChange={(e) =>
                setSelectedDoctorId(Number(e.target.value) || null)
              }
            >
              <option value="">-- {t("commissionSettings.selectDoctor", "اختر طبيباً")} --</option>
              {doctors.map((doc) => (
                <option key={doc.id} value={doc.id}>
                  {doc.fullName}
                </option>
              ))}
            </select>

            {selectedDoctorId && (
              <>
                <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-3">
                  {SERVICE_TYPES.map((st) => {
                    const val = doctorOverrides[st.key] ?? -1;
                    const isUsingDefault = val < 0;
                    const effectiveRate = isUsingDefault
                      ? defaults[st.key] || 0
                      : val;

                    return (
                      <div
                        key={st.key}
                        className={`border rounded-xl p-3 flex flex-col gap-2 ${
                          isUsingDefault
                            ? "bg-slate-950/30 border-slate-800/50 opacity-60"
                            : "bg-slate-950/60 border-amber-800/40"
                        }`}
                      >
                        <div className="flex items-center justify-between">
                          <span className="text-xs font-bold text-slate-300">
                            {st.icon} {t("services.type." + st.key.toLowerCase(), st.label)}
                          </span>
                          <label className="flex items-center gap-1 cursor-pointer">
                            <input
                              type="checkbox"
                              className="accent-amber-500"
                              checked={!isUsingDefault}
                              onChange={(e) => {
                                setDoctorOverrides({
                                  ...doctorOverrides,
                                  [st.key]: e.target.checked
                                    ? defaults[st.key] || 0
                                    : -1,
                                });
                              }}
                            />
                            <span className="text-[9px] text-slate-500">
                              {t("common.customize", "تخصيص")}
                            </span>
                          </label>
                        </div>

                        <input
                          type="number"
                          min={0}
                          max={100}
                          disabled={isUsingDefault}
                          className="w-full bg-slate-900 border border-slate-700 rounded-lg px-2 py-1.5 text-xs text-amber-400 font-mono outline-none focus:border-amber-500 disabled:opacity-40"
                          value={effectiveRate}
                          onChange={(e) =>
                            setDoctorOverrides({
                              ...doctorOverrides,
                              [st.key]: Math.min(
                                100,
                                Math.max(0, Number(e.target.value))
                              ),
                            })
                          }
                        />
                        <span className="text-[9px] text-slate-600">
                          {isUsingDefault ? t("commissionSettings.usingDefault", "يستخدم النسبة الافتراضية") : (t("commissionSettings.customized", "مخصص:") + ` ${effectiveRate}% ` + t("common.doctor", "طبيب") + " / " + `${100 - effectiveRate}% ` + t("common.hospital", "مستشفى"))}
                        </span>
                      </div>
                    );
                  })}
                </div>

                <button
                  onClick={handleSaveDoctorOverrides}
                  disabled={saving}
                  className="px-6 py-2.5 bg-amber-600 hover:bg-amber-500 text-white font-bold text-sm rounded-xl transition-all disabled:opacity-50"
                >
                  {saving ? t("common.saving", "جارِ الحفظ...") : t("commissionSettings.btn.saveCustom", "💾 حفظ النسب المخصصة")}
                </button>
              </>
            )}
          </div>
        )}

        {/* Existing overrides list */}
        {rules.filter((r) => r.doctorId !== null).length > 0 && (
          <div className="mt-5 border-t border-slate-800 pt-4">
            <h3 className="text-sm font-bold text-slate-400 mb-3">
              {t("commissionSettings.currentOverrides", "القواعد المخصصة الحالية:")}
            </h3>
            <div className="space-y-2">
              {rules
                .filter((r) => r.doctorId !== null)
                .map((r) => (
                  <div
                    key={r.id}
                    className="flex items-center justify-between bg-slate-950/40 border border-slate-800 rounded-lg px-4 py-2"
                  >
                    <div className="flex items-center gap-3 text-xs">
                      <span className="font-bold text-slate-200">
                        {r.doctor?.fullName}
                      </span>
                      <span className="text-slate-600">|</span>
                      <span className="text-slate-400">
                        {t("services.type." + r.serviceType.toLowerCase(), SERVICE_TYPES.find((s) => s.key === r.serviceType)?.label || r.serviceType)}
                      </span>
                      <span className="text-emerald-400 font-mono">
                        {Number(r.doctorRate)}%
                      </span>
                    </div>
                    <button
                      onClick={() => deleteMutation.mutate(r.id)}
                      className="text-red-500 hover:text-red-400 text-xs font-bold"
                    >
                      {t("common.delete", "حذف")}
                    </button>
                  </div>
                ))}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
