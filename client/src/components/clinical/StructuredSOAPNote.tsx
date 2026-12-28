import React, { useState } from "react";
import { useTranslation } from "react-i18next";

interface SOAPNoteProps {
  note: any;
  onSave: (data: any) => Promise<void>;
  onSign?: (noteId: number) => Promise<void>;
  onCoSign?: (noteId: number) => Promise<void>;
  isReadOnly?: boolean;
  onAiAnalyze?: (data: any) => void;
  isAnalyzing?: boolean;
  isSaving?: boolean;
}

const TEXTAREA_CLS =
  "w-full rounded-xl border border-slate-700 bg-slate-800 px-3 py-2.5 text-sm text-slate-100 shadow-sm focus:border-sky-500 focus:ring-2 focus:ring-sky-500/30 outline-none transition disabled:opacity-60 disabled:cursor-not-allowed";

export const StructuredSOAPNote: React.FC<SOAPNoteProps> = ({
  note,
  onSave,
  onSign,
  onCoSign,
  isReadOnly = false,
  onAiAnalyze,
  isAnalyzing,
  isSaving,
}) => {
  const { t } = useTranslation();
  const [isStructured, setIsStructured] = useState(
    !!note?.subjective || !!note?.objective,
  );
  const [content, setContent] = useState(note?.content || "");
  const [subjective, setSubjective] = useState(note?.subjective || "");
  const [objective, setObjective] = useState(note?.objective || "");
  const [assessment, setAssessment] = useState(note?.assessment || "");
  const [plan, setPlan] = useState(note?.plan || "");

  const handleSave = async () => {
    if (isStructured) {
      await onSave({
        subjective,
        objective,
        assessment,
        plan,
      });
    } else {
      await onSave({ content });
    }
  };

  const isSigned = !!note?.signedById;
  const isCoSigned = !!note?.coSignedById;
  const disabled = isReadOnly || isSigned;

  return (
    <div className="saraya-card bg-slate-900 rounded-2xl shadow-sm border border-slate-800 p-5 mb-4">
      <div className="flex flex-wrap justify-between items-center gap-3 mb-4">
        <h4 className="text-lg font-bold text-slate-100">
          {t("soapNote.clinicalNote", "الملاحظة السريرية")}
        </h4>

        {!disabled && (
          <div className="flex items-center gap-2">
            <span className="text-xs font-medium text-slate-400">
              {t("soapNote.freeText", "نص حر")}
            </span>
            <button
              type="button"
              onClick={() => setIsStructured(!isStructured)}
              aria-label={
                isStructured
                  ? t("soapNote.freeText", "نص حر")
                  : t("soapNote.structuredSOAP", "مهيكل (SOAP)")
              }
              className={`w-12 h-6 rounded-full border border-slate-700 transition-colors cursor-pointer ${
                isStructured ? "bg-indigo-600" : "bg-slate-700"
              } relative`}
            >
              <div
                className={`w-4 h-4 bg-white rounded-full absolute top-0.5 transition-all ${
                  isStructured ? "left-1" : "right-1"
                }`}
              />
            </button>
            <span className="text-xs font-medium text-slate-400">
              {t("soapNote.structuredSOAP", "مهيكل (SOAP)")}
            </span>
          </div>
        )}
      </div>

      <div className="space-y-4">
        {isStructured ? (
          <>
            <div>
              <label className="block text-sm font-medium text-slate-300 mb-1.5">
                Subjective (S)
              </label>
              <textarea
                value={subjective}
                onChange={(e) => setSubjective(e.target.value)}
                disabled={disabled}
                placeholder={t(
                  "soapNote.subjectivePlaceholder",
                  "شكوى المريض وما يذكره...",
                )}
                className={TEXTAREA_CLS}
                rows={2}
              />
            </div>
            <div>
              <label className="block text-sm font-medium text-slate-300 mb-1.5">
                Objective (O)
              </label>
              <textarea
                value={objective}
                onChange={(e) => setObjective(e.target.value)}
                disabled={disabled}
                placeholder={t(
                  "soapNote.objectivePlaceholder",
                  "العلامات الحيوية، الفحص السريري، نتائج المختبر...",
                )}
                className={TEXTAREA_CLS}
                rows={2}
              />
            </div>
            <div>
              <label className="block text-sm font-medium text-slate-300 mb-1.5">
                Assessment (A)
              </label>
              <textarea
                value={assessment}
                onChange={(e) => setAssessment(e.target.value)}
                disabled={disabled}
                placeholder={t(
                  "soapNote.assessmentPlaceholder",
                  "التقييم الطبي والمشكلة...",
                )}
                className={TEXTAREA_CLS}
                rows={2}
              />
            </div>
            <div>
              <label className="block text-sm font-medium text-slate-300 mb-1.5">
                Plan (P)
              </label>
              <textarea
                value={plan}
                onChange={(e) => setPlan(e.target.value)}
                disabled={disabled}
                placeholder={t(
                  "soapNote.planPlaceholder",
                  "الأدوية، التحاليل المطلوبة، المتابعة...",
                )}
                className={TEXTAREA_CLS}
                rows={2}
              />
            </div>
          </>
        ) : (
          <div>
            <label className="block text-sm font-medium text-slate-300 mb-1.5">
              {t("soapNote.openNoteDetails", "تفاصيل الملاحظة المفتوحة")}
            </label>
            <textarea
              value={content}
              onChange={(e) => setContent(e.target.value)}
              disabled={disabled}
              placeholder={t(
                "soapNote.freeTextPlaceholder",
                "اكتب ملاحظاتك بحرية هنا...",
              )}
              className={TEXTAREA_CLS}
              rows={6}
            />
          </div>
        )}

        {/* Action Bar */}
        <div className="pt-4 border-t border-slate-800 mt-6">
          <div className="flex flex-col sm:flex-row justify-between items-start sm:items-center gap-4">
            <div className="flex flex-wrap gap-2">
              {isSigned ? (
                <span className="inline-flex items-center px-2.5 py-1 rounded-lg text-xs font-semibold bg-emerald-500/15 text-emerald-400 border border-emerald-500/30">
                  ✅ {t("soapNote.signedByDoctor", "وقعها الطبيب المعالج")}
                </span>
              ) : (
                !isReadOnly &&
                onSign && (
                  <button
                    type="button"
                    onClick={() => onSign(note.id)}
                    disabled={!note?.id}
                    className="px-3.5 py-1.5 bg-slate-800 hover:bg-slate-700 text-slate-200 text-sm font-medium rounded-xl transition cursor-pointer disabled:opacity-50 border border-slate-700"
                    title={t(
                      "soapNote.cannotEditAfterSign",
                      "يمنع تعديل الملاحظة نهائياً بعد التوقيع",
                    )}
                  >
                    توقيع إلكتروني (Sign)
                  </button>
                )
              )}

              {isCoSigned && (
                <span className="inline-flex items-center px-2.5 py-1 rounded-lg text-xs font-semibold bg-sky-500/15 text-sky-400 border border-sky-500/30">
                  ☑️ {t("soapNote.coSigned", "توقيع مشترك")}
                </span>
              )}
            </div>

            <div className="flex flex-wrap gap-2">
              {onAiAnalyze && !isSigned && (
                <button
                  type="button"
                  onClick={() => {
                    const noteData = isStructured
                      ? { subjective, objective, assessment, plan }
                      : { content };
                    onAiAnalyze({ note: noteData });
                  }}
                  disabled={isAnalyzing}
                  className="bg-indigo-600/15 hover:bg-indigo-600/25 text-indigo-400 border border-indigo-500/30 px-3.5 py-1.5 rounded-xl text-xs font-bold transition-all flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                >
                  {isAnalyzing
                    ? t("soapNote.analyzing", "جاري التحليل...")
                    : t("soapNote.aiAnalyze", "تحليل بواسطة الذكاء الاصطناعي 🧠")}
                </button>
              )}

              {!isSigned && (
                <button
                  type="button"
                  onClick={handleSave}
                  disabled={disabled || isSaving}
                  className="px-4 py-1.5 bg-emerald-600 text-white rounded-xl hover:bg-emerald-500 transition cursor-pointer disabled:opacity-50 font-semibold text-sm shadow-sm"
                >
                  {isSaving
                    ? t("common.saving", "جاري الحفظ...")
                    : t("soapNote.saveNote", "حفظ الملاحظة")}
                </button>
              )}

              {isSigned && !isCoSigned && onCoSign && (
                <button
                  type="button"
                  onClick={() => onCoSign(note.id)}
                  className="px-3.5 py-1.5 bg-sky-600 hover:bg-sky-500 text-white text-sm font-semibold rounded-xl transition cursor-pointer shadow-sm"
                >
                  توقيع مشترك (Co-Sign)
                </button>
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
