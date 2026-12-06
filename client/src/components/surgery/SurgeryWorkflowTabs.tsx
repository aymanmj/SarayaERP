import { useMemo, useState } from "react";
import { toast } from "sonner";
import { useTranslation } from "react-i18next";
import { extractApiErrorMessage } from "../../lib/queryClient";
import type { SurgeryCaseDetails } from "../../api/surgery";
import {
  useSaveIntraopLog,
  useSavePacuLog,
  useSavePreopChecklist,
  useSaveSurgeryNotes,
} from "../../hooks/useSurgeryQueries";

type WorkflowTab = "operative" | "preop" | "intraop" | "pacu";

type WorkflowFormState = {
  surgeonNotes: string;
  anesthesiaNotes: string;
  preOpDiagnosis: string;
  postOpDiagnosis: string;
  preopIdentity: boolean;
  preopSite: boolean;
  preopConsent: boolean;
  preopAnesthesia: boolean;
  preopPulseOx: boolean;
  preopAllergies: boolean;
  preopAllergyDetails: string;
  preopAirway: boolean;
  preopBloodLoss: boolean;
  preopNotes: string;
  intraTimeOut: boolean;
  intraTeamIntro: boolean;
  intraCriticalEvents: boolean;
  intraAntibiotics: boolean;
  intraAntibioticDetails: string;
  intraSterility: boolean;
  intraCountsCorrect: boolean;
  intraSpecimenLabeled: boolean;
  intraNotes: string;
  pacuActivity: number;
  pacuRespiration: number;
  pacuCirculation: number;
  pacuConsciousness: number;
  pacuOxygen: number;
  pacuExtubated: boolean;
  pacuNotes: string;
};

function parseJsonSection<T extends Record<string, unknown>>(
  rawNotes: string | undefined,
  prefix: string,
): Partial<T> | null {
  if (!rawNotes) return null;
  const escaped = prefix.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const match = rawNotes.match(
    new RegExp(`--- ${escaped} \\(By User \\d+\\) ---\\n([\\s\\S]+)`),
  );
  if (!match) return null;
  try {
    return JSON.parse(match[1]) as Partial<T>;
  } catch {
    return null;
  }
}

interface SurgeryWorkflowTabsProps {
  surgery: SurgeryCaseDetails;
  isTerminal: boolean;
}

export function SurgeryWorkflowTabs({
  surgery,
  isTerminal,
}: SurgeryWorkflowTabsProps) {
  const { t } = useTranslation();
  const [activeTab, setActiveTab] = useState<WorkflowTab>("operative");
  const [draft, setDraft] = useState<Partial<WorkflowFormState>>({});

  const serverDefaults = useMemo<WorkflowFormState>(() => {
    const preop = parseJsonSection<Record<string, unknown>>(
      surgery.anesthesiaNotes,
      "PRE-OP CHECKLIST",
    );
    const intra = parseJsonSection<Record<string, unknown>>(
      surgery.surgeonNotes,
      "INTRA-OP LOG",
    );
    const pacu = parseJsonSection<Record<string, unknown>>(
      surgery.postOpDiagnosis,
      "PACU RECOVERY LOG",
    );

    return {
      surgeonNotes: surgery.surgeonNotes || "",
      anesthesiaNotes: surgery.anesthesiaNotes || "",
      preOpDiagnosis: surgery.preOpDiagnosis || "",
      postOpDiagnosis: surgery.postOpDiagnosis || "",
      preopIdentity: Boolean(preop?.identityVerified),
      preopSite: Boolean(preop?.siteMarked),
      preopConsent: Boolean(preop?.consentSigned),
      preopAnesthesia: Boolean(preop?.anesthesiaSafetyCheck),
      preopPulseOx: Boolean(preop?.pulseOximeterActive),
      preopAllergies: Boolean(preop?.allergiesKnown),
      preopAllergyDetails: String(preop?.allergyDetails || ""),
      preopAirway: Boolean(preop?.airwayRisk),
      preopBloodLoss: Boolean(preop?.bloodLossRisk),
      preopNotes: String(preop?.notes || ""),
      intraTimeOut: Boolean(intra?.timeOutCompleted),
      intraTeamIntro: Boolean(intra?.teamIntroduced),
      intraCriticalEvents: Boolean(intra?.criticalEventsDiscussed),
      intraAntibiotics: Boolean(intra?.antibioticProphylaxis),
      intraAntibioticDetails: String(intra?.antibioticDetails || ""),
      intraSterility: Boolean(intra?.sterilityVerified),
      intraCountsCorrect: Boolean(intra?.instrumentCountsCorrect),
      intraSpecimenLabeled: Boolean(intra?.specimenLabeled),
      intraNotes: String(intra?.notes || ""),
      pacuActivity: Number(pacu?.activity ?? 2),
      pacuRespiration: Number(pacu?.respiration ?? 2),
      pacuCirculation: Number(pacu?.circulation ?? 2),
      pacuConsciousness: Number(pacu?.consciousness ?? 2),
      pacuOxygen: Number(pacu?.oxygenSaturation ?? 2),
      pacuExtubated: pacu ? Boolean(pacu.extubated) : true,
      pacuNotes: String(pacu?.notes || ""),
    };
  }, [surgery]);

  const values: WorkflowFormState = { ...serverDefaults, ...draft };

  const updateField = <K extends keyof WorkflowFormState>(
    key: K,
    val: WorkflowFormState[K],
  ) => {
    setDraft((prev) => ({ ...prev, [key]: val }));
  };

  const clearDraftKeys = (keys: (keyof WorkflowFormState)[]) => {
    setDraft((prev) => {
      const next = { ...prev };
      for (const k of keys) delete next[k];
      return next;
    });
  };

  const saveNotesMutation = useSaveSurgeryNotes(surgery.id);
  const savePreopMutation = useSavePreopChecklist(surgery.id);
  const saveIntraopMutation = useSaveIntraopLog(surgery.id);
  const savePacuMutation = useSavePacuLog(surgery.id);

  const aldreteTotal =
    values.pacuActivity +
    values.pacuRespiration +
    values.pacuCirculation +
    values.pacuConsciousness +
    values.pacuOxygen;

  const handleSaveNotes = async () => {
    try {
      await saveNotesMutation.mutateAsync({
        surgeonNotes: values.surgeonNotes,
        anesthesiaNotes: values.anesthesiaNotes,
        preOpDiagnosis: values.preOpDiagnosis,
        postOpDiagnosis: values.postOpDiagnosis,
      });
      clearDraftKeys([
        "surgeonNotes",
        "anesthesiaNotes",
        "preOpDiagnosis",
        "postOpDiagnosis",
      ]);
      toast.success(t("surgery.details.reportSaved", "تم حفظ التقرير بنجاح"));
    } catch (err: unknown) {
      toast.error(
        extractApiErrorMessage(
          err,
          t("surgery.details.reportSaveFailed", "فشل حفظ التقرير"),
        ),
      );
    }
  };

  const handleSavePreop = async () => {
    try {
      await savePreopMutation.mutateAsync({
        identityVerified: values.preopIdentity,
        siteMarked: values.preopSite,
        consentSigned: values.preopConsent,
        anesthesiaSafetyCheck: values.preopAnesthesia,
        pulseOximeterActive: values.preopPulseOx,
        allergiesKnown: values.preopAllergies,
        allergyDetails: values.preopAllergyDetails,
        airwayRisk: values.preopAirway,
        bloodLossRisk: values.preopBloodLoss,
        notes: values.preopNotes,
      });
      clearDraftKeys([
        "preopIdentity",
        "preopSite",
        "preopConsent",
        "preopAnesthesia",
        "preopPulseOx",
        "preopAllergies",
        "preopAllergyDetails",
        "preopAirway",
        "preopBloodLoss",
        "preopNotes",
      ]);
      toast.success(
        t("surgery.details.preopSaved", "تم حفظ قائمة التحقق قبل الجراحة"),
      );
    } catch {
      toast.error(t("surgery.details.preopSaveFailed", "فشل حفظ قائمة التحقق"));
    }
  };

  const handleSaveIntraop = async () => {
    try {
      await saveIntraopMutation.mutateAsync({
        timeOutCompleted: values.intraTimeOut,
        teamIntroduced: values.intraTeamIntro,
        criticalEventsDiscussed: values.intraCriticalEvents,
        antibioticProphylaxis: values.intraAntibiotics,
        antibioticDetails: values.intraAntibioticDetails,
        sterilityVerified: values.intraSterility,
        instrumentCountsCorrect: values.intraCountsCorrect,
        specimenLabeled: values.intraSpecimenLabeled,
        notes: values.intraNotes,
      });
      clearDraftKeys([
        "intraTimeOut",
        "intraTeamIntro",
        "intraCriticalEvents",
        "intraAntibiotics",
        "intraAntibioticDetails",
        "intraSterility",
        "intraCountsCorrect",
        "intraSpecimenLabeled",
        "intraNotes",
      ]);
      toast.success(
        t("surgery.details.intraopSaved", "تم حفظ السجل أثناء العملية"),
      );
    } catch {
      toast.error(t("surgery.details.intraopSaveFailed", "فشل حفظ السجل"));
    }
  };

  const handleSavePacu = async () => {
    try {
      await savePacuMutation.mutateAsync({
        activity: values.pacuActivity,
        respiration: values.pacuRespiration,
        circulation: values.pacuCirculation,
        consciousness: values.pacuConsciousness,
        oxygenSaturation: values.pacuOxygen,
        extubated: values.pacuExtubated,
        notes: values.pacuNotes,
        aldreteScore: aldreteTotal,
      });
      clearDraftKeys([
        "pacuActivity",
        "pacuRespiration",
        "pacuCirculation",
        "pacuConsciousness",
        "pacuOxygen",
        "pacuExtubated",
        "pacuNotes",
      ]);
      toast.success(t("surgery.details.pacuSaved", "تم حفظ تقييم الإفاقة"));
    } catch {
      toast.error(t("surgery.details.pacuSaveFailed", "فشل حفظ التقييم"));
    }
  };

  return (
    <div className="bg-slate-900/60 border border-slate-800 rounded-2xl p-5 space-y-5">
      {/* Navigation Tabs */}
      <div className="flex border-b border-slate-800 gap-4 overflow-x-auto pb-1">
        {(
          [
            {
              key: "operative",
              label: t(
                "surgery.details.tabOperativeReport",
                "📋 التقرير الجراحي (Operative Report)",
              ),
            },
            {
              key: "preop",
              label: t(
                "surgery.details.tabPreopChecklist",
                "🛡️ التحقق قبل العملية (Pre-op Checklist)",
              ),
            },
            {
              key: "intraop",
              label: t(
                "surgery.details.tabIntraopLog",
                "⏱️ سجل الجراحة (Intra-op Log)",
              ),
            },
            {
              key: "pacu",
              label: t(
                "surgery.details.tabPacuRecovery",
                "🛌 تقييم الإفاقة (Aldrete Score / PACU)",
              ),
            },
          ] as { key: WorkflowTab; label: string }[]
        ).map((tab) => (
          <button
            key={tab.key}
            type="button"
            onClick={() => setActiveTab(tab.key)}
            className={`pb-3 text-sm font-bold transition-all whitespace-nowrap ${
              activeTab === tab.key
                ? "border-b-2 border-sky-500 text-sky-400"
                : "text-slate-400 hover:text-slate-200"
            }`}
          >
            {tab.label}
          </button>
        ))}
      </div>

      {/* Tab 1: Operative Report */}
      {activeTab === "operative" && (
        <div className="space-y-5 animate-fadeIn">
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div>
              <label className="text-xs text-slate-400 mb-1 block">
                {t(
                  "surgery.details.preOpDiagnosisLabel",
                  "التشخيص قبل العملية (Pre-Op Diagnosis)",
                )}
              </label>
              <textarea
                className="w-full bg-slate-950 border border-slate-800 rounded-xl px-4 py-3 text-sm text-slate-100 min-h-[80px] resize-y"
                placeholder={t(
                  "surgery.details.preOpDiagnosisPh",
                  "مثال: التهاب الزائدة الدودية الحاد...",
                )}
                value={values.preOpDiagnosis}
                onChange={(e) => updateField("preOpDiagnosis", e.target.value)}
                readOnly={isTerminal && Boolean(surgery.preOpDiagnosis)}
              />
            </div>

            <div>
              <label className="text-xs text-slate-400 mb-1 block">
                {t(
                  "surgery.details.postOpDiagnosisLabel",
                  "التشخيص بعد العملية (Post-Op Diagnosis)",
                )}
              </label>
              <textarea
                className="w-full bg-slate-950 border border-slate-800 rounded-xl px-4 py-3 text-sm text-slate-100 min-h-[80px] resize-y"
                placeholder={t(
                  "surgery.details.postOpDiagnosisPh",
                  "مثال: استئصال الزائدة الدودية — بدون مضاعفات...",
                )}
                value={values.postOpDiagnosis}
                onChange={(e) => updateField("postOpDiagnosis", e.target.value)}
              />
            </div>
          </div>

          <div>
            <label className="text-xs text-slate-400 mb-1 block">
              {t(
                "surgery.details.surgeonNotesLabel",
                "ملاحظات الجراح (Surgeon Notes)",
              )}
            </label>
            <textarea
              className="w-full bg-slate-950 border border-slate-800 rounded-xl px-4 py-3 text-sm text-slate-100 min-h-[120px] resize-y"
              placeholder={t(
                "surgery.details.surgeonNotesPh",
                "وصف تفصيلي لمجريات العملية، الإجراءات المتخذة، والملاحظات...",
              )}
              value={values.surgeonNotes}
              onChange={(e) => updateField("surgeonNotes", e.target.value)}
            />
          </div>

          <div>
            <label className="text-xs text-slate-400 mb-1 block">
              {t(
                "surgery.details.anesthesiaNotesLabel",
                "ملاحظات التخدير (Anesthesia Notes)",
              )}
            </label>
            <textarea
              className="w-full bg-slate-950 border border-slate-800 rounded-xl px-4 py-3 text-sm text-slate-100 min-h-[80px] resize-y"
              placeholder={t(
                "surgery.details.anesthesiaNotesPh",
                "نوع التخدير، الجرعة، ملاحظات خاصة...",
              )}
              value={values.anesthesiaNotes}
              onChange={(e) => updateField("anesthesiaNotes", e.target.value)}
            />
          </div>

          <div className="flex justify-end">
            <button
              type="button"
              onClick={() => void handleSaveNotes()}
              disabled={saveNotesMutation.isPending}
              className="px-8 py-3 bg-sky-600 hover:bg-sky-500 text-white font-bold rounded-xl shadow-lg disabled:opacity-50 transition-colors"
            >
              {saveNotesMutation.isPending
                ? t("surgery.details.savingReportBtn", "جارِ الحفظ...")
                : t("surgery.details.saveReportBtn", "💾 حفظ التقرير")}
            </button>
          </div>
        </div>
      )}

      {/* Tab 2: Pre-Op Checklist */}
      {activeTab === "preop" && (
        <div className="space-y-5 animate-fadeIn">
          <h3 className="text-sm font-bold text-sky-400">
            🛡️{" "}
            {t(
              "surgery.details.preopChecklistTitle",
              "قائمة التحقق قبل الجراحة - WHO Surgical Safety Checklist (Sign In)",
            )}
          </h3>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div className="space-y-3 bg-slate-950/40 p-4 rounded-xl border border-slate-800/80">
              {(
                [
                  [
                    "preopIdentity",
                    t(
                      "surgery.details.checklist.identityVerified",
                      "تأكيد هوية المريض وموقع الجراحة ونموذج الموافقة",
                    ),
                  ],
                  [
                    "preopSite",
                    t(
                      "surgery.details.checklist.siteMarked",
                      "تم تحديد موقع الشق الجراحي بوضوح (Surgical Site Marked)",
                    ),
                  ],
                  [
                    "preopConsent",
                    t(
                      "surgery.details.checklist.consentSigned",
                      "توقيع الموافقة المستنيرة للعملية والتخدير",
                    ),
                  ],
                  [
                    "preopAnesthesia",
                    t(
                      "surgery.details.checklist.anesthesiaSafetyCheck",
                      "اكتمال فحص أمان أجهزة وأدوية التخدير",
                    ),
                  ],
                ] as const
              ).map(([fieldKey, label]) => (
                <label
                  key={fieldKey}
                  className="flex items-center gap-3 p-2 hover:bg-slate-900/50 rounded-lg cursor-pointer transition-colors"
                >
                  <input
                    type="checkbox"
                    checked={values[fieldKey]}
                    onChange={(e) => updateField(fieldKey, e.target.checked)}
                    className="w-4 h-4 accent-sky-500 rounded"
                  />
                  <span className="text-sm text-slate-200">{label}</span>
                </label>
              ))}
            </div>

            <div className="space-y-3 bg-slate-950/40 p-4 rounded-xl border border-slate-800/80">
              {(
                [
                  [
                    "preopPulseOx",
                    t(
                      "surgery.details.checklist.pulseOximeterActive",
                      "جهاز قياس الأكسجين (Pulse Oximeter) موصول ويعمل",
                    ),
                  ],
                  [
                    "preopAirway",
                    t(
                      "surgery.details.checklist.airwayRisk",
                      "تقييم مخاطر صعوبة مجرى الهواء أو الاستنشاق (Airway/Aspiration Risk)",
                    ),
                  ],
                  [
                    "preopBloodLoss",
                    t(
                      "surgery.details.checklist.bloodLossRisk",
                      "خطر فقدان كمية كبيرة من الدم (>500 مل للبالغين) متوقع وجاهز",
                    ),
                  ],
                ] as const
              ).map(([fieldKey, label]) => (
                <label
                  key={fieldKey}
                  className="flex items-center gap-3 p-2 hover:bg-slate-900/50 rounded-lg cursor-pointer transition-colors"
                >
                  <input
                    type="checkbox"
                    checked={values[fieldKey]}
                    onChange={(e) => updateField(fieldKey, e.target.checked)}
                    className="w-4 h-4 accent-sky-500 rounded"
                  />
                  <span className="text-sm text-slate-200">{label}</span>
                </label>
              ))}

              <div className="pt-1">
                <label className="flex items-center gap-3 p-2 hover:bg-slate-900/50 rounded-lg cursor-pointer transition-colors">
                  <input
                    type="checkbox"
                    checked={values.preopAllergies}
                    onChange={(e) =>
                      updateField("preopAllergies", e.target.checked)
                    }
                    className="w-4 h-4 accent-sky-500 rounded"
                  />
                  <span className="text-sm font-bold text-rose-400">
                    {t(
                      "surgery.details.checklist.allergiesKnown",
                      "هل لدى المريض حساسية معروفة؟",
                    )}
                  </span>
                </label>
                {values.preopAllergies && (
                  <input
                    type="text"
                    value={values.preopAllergyDetails}
                    onChange={(e) =>
                      updateField("preopAllergyDetails", e.target.value)
                    }
                    placeholder={t(
                      "surgery.details.checklist.allergyDetailsPh",
                      "اكتب مسببات وتفاصيل الحساسية...",
                    )}
                    className="w-full mt-2 bg-slate-950 border border-rose-900/70 text-rose-200 placeholder:text-rose-400/50 rounded-lg px-3 py-2 text-xs"
                  />
                )}
              </div>
            </div>
          </div>

          <div>
            <label className="text-xs text-slate-400 mb-1 block">
              {t(
                "surgery.details.preopNotesLabel",
                "ملاحظات إضافية قبل الجراحة (Pre-Op Notes)",
              )}
            </label>
            <textarea
              className="w-full bg-slate-950 border border-slate-800 rounded-xl px-4 py-2 text-sm text-slate-100 min-h-[60px] resize-y"
              placeholder={t(
                "surgery.details.preopNotesPh",
                "ملاحظات سريرية، تجهيزات خاصة...",
              )}
              value={values.preopNotes}
              onChange={(e) => updateField("preopNotes", e.target.value)}
            />
          </div>

          <div className="flex justify-end">
            <button
              type="button"
              onClick={() => void handleSavePreop()}
              disabled={savePreopMutation.isPending}
              className="px-8 py-3 bg-sky-600 hover:bg-sky-500 text-white font-bold rounded-xl shadow-lg disabled:opacity-50 transition-colors"
            >
              {savePreopMutation.isPending
                ? t("common.saving", "جارِ الحفظ...")
                : t(
                    "surgery.details.savePreopBtn",
                    "💾 حفظ قائمة ما قبل الجراحة",
                  )}
            </button>
          </div>
        </div>
      )}

      {/* Tab 3: Intra-Op Log */}
      {activeTab === "intraop" && (
        <div className="space-y-5 animate-fadeIn">
          <h3 className="text-sm font-bold text-amber-400">
            ⏱️{" "}
            {t(
              "surgery.details.intraopTitle",
              "سجل الجراحة أثناء العملية - WHO Surgical Safety Checklist (Time Out)",
            )}
          </h3>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div className="space-y-3 bg-slate-950/40 p-4 rounded-xl border border-slate-800/80">
              {(
                [
                  [
                    "intraTimeOut",
                    t(
                      "surgery.details.checklist.timeOutCompleted",
                      "إجراء الوقفة الزمنية (Time Out) والتأكد من بيانات المريض الشفوية",
                    ),
                  ],
                  [
                    "intraTeamIntro",
                    t(
                      "surgery.details.checklist.teamIntroduced",
                      "تأكيد تعريف جميع أعضاء الفريق بالاسم والصفة لوظائفهم",
                    ),
                  ],
                  [
                    "intraCriticalEvents",
                    t(
                      "surgery.details.checklist.criticalEvents",
                      "مناقشة الجراح والتخدير للأحداث والمخاطر الحرجة المتوقعة",
                    ),
                  ],
                ] as const
              ).map(([fieldKey, label]) => (
                <label
                  key={fieldKey}
                  className="flex items-center gap-3 p-2 hover:bg-slate-900/50 rounded-lg cursor-pointer transition-colors"
                >
                  <input
                    type="checkbox"
                    checked={values[fieldKey]}
                    onChange={(e) => updateField(fieldKey, e.target.checked)}
                    className="w-4 h-4 accent-amber-500 rounded"
                  />
                  <span className="text-sm text-slate-200">{label}</span>
                </label>
              ))}
            </div>

            <div className="space-y-3 bg-slate-950/40 p-4 rounded-xl border border-slate-800/80">
              {(
                [
                  [
                    "intraSterility",
                    t(
                      "surgery.details.checklist.sterilityVerified",
                      "تم التحقق من تعقيم كافة الأدوات والمعدات ومؤشرات العقم",
                    ),
                  ],
                  [
                    "intraCountsCorrect",
                    t(
                      "surgery.details.checklist.instrumentCountsCorrect",
                      "تطابق عد الإبر والشاش والأدوات الجراحية قبل الإغلاق",
                    ),
                  ],
                  [
                    "intraSpecimenLabeled",
                    t(
                      "surgery.details.checklist.specimenLabeled",
                      "تعريف وتثبيت لصاقة العينات الجراحية بالاسم ورمز المريض بدقة",
                    ),
                  ],
                ] as const
              ).map(([fieldKey, label]) => (
                <label
                  key={fieldKey}
                  className="flex items-center gap-3 p-2 hover:bg-slate-900/50 rounded-lg cursor-pointer transition-colors"
                >
                  <input
                    type="checkbox"
                    checked={values[fieldKey]}
                    onChange={(e) => updateField(fieldKey, e.target.checked)}
                    className="w-4 h-4 accent-amber-500 rounded"
                  />
                  <span className="text-sm text-slate-200">{label}</span>
                </label>
              ))}

              <div className="pt-1">
                <label className="flex items-center gap-3 p-2 hover:bg-slate-900/50 rounded-lg cursor-pointer transition-colors">
                  <input
                    type="checkbox"
                    checked={values.intraAntibiotics}
                    onChange={(e) =>
                      updateField("intraAntibiotics", e.target.checked)
                    }
                    className="w-4 h-4 accent-amber-500 rounded"
                  />
                  <span className="text-sm font-bold text-amber-400">
                    {t(
                      "surgery.details.checklist.antibiotics",
                      "المضادات الحيوية الوقائية (Prophylaxis)",
                    )}
                  </span>
                </label>
                {values.intraAntibiotics && (
                  <input
                    type="text"
                    value={values.intraAntibioticDetails}
                    onChange={(e) =>
                      updateField("intraAntibioticDetails", e.target.value)
                    }
                    placeholder={t(
                      "surgery.details.checklist.antibioticsPh",
                      "اسم المضاد، الجرعة، وتوقيت الإعطاء...",
                    )}
                    className="w-full mt-2 bg-slate-950 border border-slate-700 rounded-lg px-3 py-2 text-xs text-slate-100"
                  />
                )}
              </div>
            </div>
          </div>

          <div>
            <label className="text-xs text-slate-400 mb-1 block">
              {t(
                "surgery.details.intraNotesLabel",
                "سجل الأحداث الجراحية والتخديرية (Intra-Op Notes)",
              )}
            </label>
            <textarea
              className="w-full bg-slate-950 border border-slate-800 rounded-xl px-4 py-2 text-sm text-slate-100 min-h-[60px] resize-y"
              placeholder={t(
                "surgery.details.intraNotesPh",
                "ملاحظات حول مجرى العملية، السوائل، والنزيف...",
              )}
              value={values.intraNotes}
              onChange={(e) => updateField("intraNotes", e.target.value)}
            />
          </div>

          <div className="flex justify-end">
            <button
              type="button"
              onClick={() => void handleSaveIntraop()}
              disabled={saveIntraopMutation.isPending}
              className="px-8 py-3 bg-sky-600 hover:bg-sky-500 text-white font-bold rounded-xl shadow-lg disabled:opacity-50 transition-colors"
            >
              {saveIntraopMutation.isPending
                ? t("common.saving", "جارِ الحفظ...")
                : t("surgery.details.saveIntraopBtn", "💾 حفظ سجل العملية")}
            </button>
          </div>
        </div>
      )}

      {/* Tab 4: PACU Recovery / Aldrete Score */}
      {activeTab === "pacu" && (
        <div className="space-y-5 animate-fadeIn">
          <div className="flex flex-col md:flex-row justify-between items-start md:items-center gap-3">
            <div>
              <h3 className="text-sm font-bold text-emerald-400">
                🛌{" "}
                {t(
                  "surgery.details.pacuTitle",
                  "تقييم الإنعاش واستعادة الوعي بعد التخدير (PACU Aldrete Score)",
                )}
              </h3>
              <p className="text-xs text-slate-400 mt-1">
                {t(
                  "surgery.details.pacuDesc",
                  "يساعد مقياس الدريد (Aldrete) في تحديد سلامة نقل المريض من وحدة الإفاقة إلى الجناح الطبي.",
                )}
              </p>
            </div>

            <div
              className={`px-5 py-3 rounded-2xl border flex flex-col items-center justify-center font-bold text-center transition-all shadow-lg ${
                aldreteTotal >= 8
                  ? "bg-emerald-950/60 border-emerald-500/50 text-emerald-300"
                  : "bg-amber-950/60 border-amber-500/50 text-amber-300"
              }`}
            >
              <div className="text-[10px] text-slate-400 uppercase tracking-widest">
                {t("surgery.details.aldreteScoreTitle", "مجموع نقاط الدريد")}
              </div>
              <div className="text-3xl font-mono mt-1">{aldreteTotal} / 10</div>
              <div className="text-[10px] mt-1">
                {aldreteTotal >= 8
                  ? t(
                      "surgery.details.aldreteReady",
                      "🟢 جاهز للنقل للجناح (Ready)",
                    )
                  : t(
                      "surgery.details.aldreteStay",
                      "🔴 غير جاهز - استمر في الملاحظة",
                    )}
              </div>
            </div>
          </div>

          <div className="grid grid-cols-1 gap-4 bg-slate-950/30 p-5 rounded-2xl border border-slate-800/80">
            {(
              [
                {
                  index: 1,
                  key: "pacuActivity",
                  title: t(
                    "surgery.details.aldrete.activityName",
                    "النشاط الحركي (Activity)",
                  ),
                  desc: t(
                    "surgery.details.aldrete.activityDesc",
                    "القدرة على تحريك الأطراف الأربعة",
                  ),
                  labels: [
                    t("surgery.details.aldrete.activity0", "لا يتحرك"),
                    t("surgery.details.aldrete.activity1", "يتحرك طرفين"),
                    t("surgery.details.aldrete.activity2", "يتحرك 4 أطراف"),
                  ],
                },
                {
                  index: 2,
                  key: "pacuRespiration",
                  title: t(
                    "surgery.details.aldrete.respName",
                    "التنفس (Respiration)",
                  ),
                  desc: t(
                    "surgery.details.aldrete.respDesc",
                    "القدرة على التنفس بعمق وحرية",
                  ),
                  labels: [
                    t("surgery.details.aldrete.resp0", "انقطاع التنفس"),
                    t("surgery.details.aldrete.resp1", "نفس سطحي وضيق"),
                    t("surgery.details.aldrete.resp2", "نفس عميق وسعال"),
                  ],
                },
                {
                  index: 3,
                  key: "pacuCirculation",
                  title: t(
                    "surgery.details.aldrete.circName",
                    "الدورة الدموية (Circulation)",
                  ),
                  desc: t(
                    "surgery.details.aldrete.circDesc",
                    "ضغط الدم مقارنة بالمستوى الأساسي",
                  ),
                  labels: [
                    t("surgery.details.aldrete.circ0", "تغير >50%"),
                    t("surgery.details.aldrete.circ1", "تغير ±20-50%"),
                    t("surgery.details.aldrete.circ2", "تغير ±20% فقط"),
                  ],
                },
                {
                  index: 4,
                  key: "pacuConsciousness",
                  title: t(
                    "surgery.details.aldrete.consName",
                    "مستوى الوعي (Consciousness)",
                  ),
                  desc: t(
                    "surgery.details.aldrete.consDesc",
                    "مدى استجابة ووعي المريض",
                  ),
                  labels: [
                    t("surgery.details.aldrete.cons0", "غير مستجيب"),
                    t("surgery.details.aldrete.cons1", "يستجيب عند النداء"),
                    t("surgery.details.aldrete.cons2", "مستيقظ بالكامل"),
                  ],
                },
                {
                  index: 5,
                  key: "pacuOxygen",
                  title: t(
                    "surgery.details.aldrete.o2Name",
                    "تشبع الأكسجين (O2 Saturation)",
                  ),
                  desc: t(
                    "surgery.details.aldrete.o2Desc",
                    "نسبة تركيز الأكسجين بالدم",
                  ),
                  labels: [
                    t("surgery.details.aldrete.o2_0", "SpO2 <90%"),
                    t("surgery.details.aldrete.o2_1", "يحتاج أكسجين SpO2>90%"),
                    t("surgery.details.aldrete.o2_2", "SpO2 >92% هواء"),
                  ],
                },
              ] as const
            ).map((criterion) => (
              <div
                key={criterion.index}
                className="flex flex-col md:flex-row md:items-center justify-between gap-2 p-3 bg-slate-950/60 rounded-xl border border-slate-900"
              >
                <div className="md:w-1/3">
                  <span className="text-sm font-bold text-slate-200 block">
                    {criterion.index}. {criterion.title}
                  </span>
                  <span className="text-xs text-slate-400">
                    {criterion.desc}
                  </span>
                </div>
                <div className="flex-1 grid grid-cols-3 gap-2">
                  {[2, 1, 0].map((score) => (
                    <button
                      key={score}
                      type="button"
                      onClick={() => updateField(criterion.key, score)}
                      className={`px-3 py-2 rounded-lg text-xs font-semibold text-center border transition-all ${
                        values[criterion.key] === score
                          ? "bg-sky-600 border-sky-500 text-white shadow-md shadow-sky-500/10"
                          : "bg-slate-900 border-slate-800 text-slate-400 hover:border-slate-700"
                      }`}
                    >
                      <div className="font-mono text-sm">{score}</div>
                      <div className="mt-1 text-[10px] truncate">
                        {criterion.labels[score]}
                      </div>
                    </button>
                  ))}
                </div>
              </div>
            ))}
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div className="bg-slate-950/40 p-4 rounded-xl border border-slate-800/80 flex items-center justify-between">
              <div>
                <span className="text-sm font-bold text-slate-200 block">
                  {t(
                    "surgery.details.pacu.extubatedLabel",
                    "تم إزالة أنبوب التنفس الصناعي (Extubated)",
                  )}
                </span>
                <span className="text-xs text-slate-400">
                  {t(
                    "surgery.details.pacu.extubatedDesc",
                    "إذا كان المريض تحت التخدير العام بمجرى تنفس اصطناعي",
                  )}
                </span>
              </div>
              <label className="relative inline-flex items-center cursor-pointer">
                <input
                  type="checkbox"
                  checked={values.pacuExtubated}
                  onChange={(e) =>
                    updateField("pacuExtubated", e.target.checked)
                  }
                  className="sr-only peer"
                />
                <div className="w-11 h-6 bg-slate-800 peer-focus:outline-none rounded-full peer peer-checked:after:translate-x-full peer-checked:after:border-white after:content-[''] after:absolute after:top-[2px] after:left-[2px] after:bg-slate-400 after:border-slate-300 after:border after:rounded-full after:h-5 after:w-5 after:transition-all peer-checked:bg-emerald-600 peer-checked:after:bg-white"></div>
              </label>
            </div>

            <div>
              <label className="text-xs text-slate-400 mb-1 block">
                {t(
                  "surgery.details.pacuNotesLabel",
                  "ملاحظات سريرية لوحدة الإفاقة (PACU Notes)",
                )}
              </label>
              <textarea
                className="w-full bg-slate-950 border border-slate-800 rounded-xl px-4 py-3 text-sm text-slate-100 min-h-[60px] resize-y"
                placeholder={t(
                  "surgery.details.pacuNotesPh",
                  "ملاحظات إضافية، مستوى الألم، الغثيان، إلخ...",
                )}
                value={values.pacuNotes}
                onChange={(e) => updateField("pacuNotes", e.target.value)}
              />
            </div>
          </div>

          <div className="flex justify-end">
            <button
              type="button"
              onClick={() => void handleSavePacu()}
              disabled={savePacuMutation.isPending}
              className="px-8 py-3 bg-sky-600 hover:bg-sky-500 text-white font-bold rounded-xl shadow-lg disabled:opacity-50 transition-colors"
            >
              {savePacuMutation.isPending
                ? t("common.saving", "جارِ الحفظ...")
                : t(
                    "surgery.details.savePacuBtn",
                    "💾 حفظ تقييم الإفاقة والدريد",
                  )}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
