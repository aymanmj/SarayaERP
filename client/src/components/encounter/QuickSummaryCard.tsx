// client/src/components/encounter/QuickSummaryCard.tsx

import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Activity, CheckCircle2, Lock, XCircle } from "lucide-react";
import { apiClient } from "../../api/apiClient";

type EncounterStatus = "OPEN" | "CLOSED" | "CANCELLED";

export default function QuickSummaryCard({
  encounterId,
  status,
}: {
  encounterId: number;
  status: EncounterStatus;
}) {
  const { t } = useTranslation();

  const [vitals, setVitals] = useState<any[]>([]);
  const [diagnoses, setDiagnoses] = useState<any[]>([]);

  useEffect(() => {
    apiClient
      .get(`/vitals/encounter/${encounterId}`)
      .then((response) => setVitals(response.data))
      .catch(() => {});
    apiClient
      .get(`/diagnosis/encounter/${encounterId}`)
      .then((response) => setDiagnoses(response.data))
      .catch(() => {});
  }, [encounterId]);

  const latestVital = vitals.length > 0 ? vitals[0] : null;
  const primaryDx = diagnoses.find((diagnosis: any) => diagnosis.type === "PRIMARY");

  return (
    <div className="saraya-card bg-slate-900/80 border border-slate-800 p-4 rounded-2xl shadow-sm">
      <h3 className="text-xs font-bold text-slate-200 mb-3 border-b border-slate-800 pb-2.5 flex items-center gap-2">
        <Activity className="w-4 h-4 text-sky-400" />
        <span>{t("encounter.quickSummary.title", "ملخص سريع")}</span>
      </h3>
      <div className="space-y-3 text-xs">
        <div className="flex justify-between items-center gap-2">
          <span className="text-slate-400">
            {t("encounter.quickSummary.vitals", "العلامات الحيوية:")}
          </span>
          {latestVital ? (
            <span dir="ltr" className="text-emerald-400 font-mono tabular-nums font-semibold">
              {latestVital.bpSystolic && `${latestVital.bpSystolic}/${latestVital.bpDiastolic}`}
              {latestVital.pulse && ` | HR ${latestVital.pulse}`}
              {latestVital.temperature && ` | ${latestVital.temperature}°`}
              {latestVital.o2Sat && ` | O₂ ${latestVital.o2Sat}%`}
              {!latestVital.bpSystolic &&
                !latestVital.pulse &&
                !latestVital.temperature &&
                !latestVital.o2Sat &&
                t("encounter.quickSummary.recorded", "مسجلة")}
            </span>
          ) : (
            <span className="text-rose-400 font-medium">
              {t("encounter.quickSummary.noReadings", "لا توجد قراءات")}
            </span>
          )}
        </div>

        <div className="flex justify-between items-center gap-3">
          <span className="text-slate-400">
            {t("encounter.quickSummary.primaryDiagnosis", "التشخيص المبدئي:")}
          </span>
          {primaryDx ? (
            <span
              className="text-emerald-400 font-medium truncate max-w-[180px]"
              title={primaryDx.diagnosisCode?.nameEn}
            >
              {primaryDx.diagnosisCode?.code} —{" "}
              {primaryDx.diagnosisCode?.nameAr || primaryDx.diagnosisCode?.nameEn}
            </span>
          ) : (
            <span className="text-rose-400 font-medium">
              {t("encounter.quickSummary.notAvailable", "غير متوفر")}
            </span>
          )}
        </div>

        <div className="flex justify-between items-center gap-2">
          <span className="text-slate-400">
            {t("encounter.quickSummary.fileStatus", "حالة الملف:")}
          </span>
          {status === "OPEN" ? (
            <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full bg-emerald-500/15 text-emerald-400 border border-emerald-500/30 font-semibold">
              <CheckCircle2 className="w-3.5 h-3.5" />
              {t("encounter.status.open", "مفتوح")}
            </span>
          ) : status === "CLOSED" ? (
            <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full bg-slate-800 text-slate-300 border border-slate-700 font-semibold">
              <Lock className="w-3.5 h-3.5" />
              {t("encounter.status.closed", "مغلق")}
            </span>
          ) : (
            <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full bg-rose-500/15 text-rose-400 border border-rose-500/30 font-semibold">
              <XCircle className="w-3.5 h-3.5" />
              {t("encounter.status.cancelled", "ملغي")}
            </span>
          )}
        </div>
      </div>
    </div>
  );
}
