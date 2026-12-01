import { useState, type FormEvent } from "react";
import { useTranslation } from "react-i18next";

const vitals = [
  {
    name: "temperatureC",
    labelKey: "bloodBank.monitoring.vitals.temperatureC",
    defaultLabel: "الحرارة (°م)",
    min: 30,
    max: 45,
    step: 0.1,
  },
  {
    name: "heartRate",
    labelKey: "bloodBank.monitoring.vitals.heartRate",
    defaultLabel: "النبض (نبضة/دقيقة)",
    min: 20,
    max: 260,
  },
  {
    name: "systolicBp",
    labelKey: "bloodBank.monitoring.vitals.systolicBp",
    defaultLabel: "الضغط الانقباضي (ملم زئبق)",
    min: 40,
    max: 300,
  },
  {
    name: "diastolicBp",
    labelKey: "bloodBank.monitoring.vitals.diastolicBp",
    defaultLabel: "الضغط الانبساطي (ملم زئبق)",
    min: 20,
    max: 200,
  },
  {
    name: "respiratoryRate",
    labelKey: "bloodBank.monitoring.vitals.respiratoryRate",
    defaultLabel: "التنفس (مرة/دقيقة)",
    min: 4,
    max: 80,
  },
  {
    name: "spo2",
    labelKey: "bloodBank.monitoring.vitals.spo2",
    defaultLabel: "تشبع الأكسجين (%)",
    min: 0,
    max: 100,
  },
] as const;

const eventLabels: Record<string, { key: string; defaultLabel: string }> = {
  PRE_TRANSFUSION_VITALS: {
    key: "bloodBank.monitoring.events.preTransfusionVitals",
    defaultLabel: "قبل بدء النقل",
  },
  FIFTEEN_MIN_VITALS: {
    key: "bloodBank.monitoring.events.fifteenMinVitals",
    defaultLabel: "قياس 15 دقيقة",
  },
  HOURLY_VITALS: {
    key: "bloodBank.monitoring.events.hourlyVitals",
    defaultLabel: "قياس دوري أثناء النقل",
  },
  POST_TRANSFUSION_VITALS: {
    key: "bloodBank.monitoring.events.postTransfusionVitals",
    defaultLabel: "بعد انتهاء النقل أو توقفه",
  },
  REACTION_REPORTED: {
    key: "bloodBank.monitoring.events.reactionReported",
    defaultLabel: "بلاغ تفاعل نقل الدم",
  },
};

export type TransfusionEvent = {
  id: number;
  eventType: string;
  recordedAt: string;
  recordedBy?: { fullName: string };
  notes?: string | null;
  reactionSymptoms?: string | null;
  actionTaken?: string | null;
} & Partial<Record<(typeof vitals)[number]["name"], number | string | null>>;

export type MonitoringAction = "vitals" | "complete" | "reaction";
type MonitoringPayload = Record<string, string | number>;

const inputStyle = "rounded-md border border-slate-600 bg-slate-900 px-2 py-1";

export function TransfusionEventHistory({
  events,
}: {
  events: TransfusionEvent[];
}) {
  const { t, i18n } = useTranslation();
  const locale = i18n?.language?.startsWith("en") ? "en-GB" : "ar-LY";
  if (!events.length) return null;
  return (
    <details className="mt-2">
      <summary className="cursor-pointer text-sky-300">
        {t("bloodBank.monitoring.historySummary", {
          defaultValue: "سجل المراقبة ({{count}})",
          count: events.length,
        })}
      </summary>
      <ul className="mt-2 space-y-2">
        {events.map((event) => {
          const eventMeta = eventLabels[event.eventType];
          return (
            <li key={event.id} className="rounded border border-slate-700 p-2">
              <strong>
                {eventMeta
                  ? t(eventMeta.key, eventMeta.defaultLabel)
                  : event.eventType}
              </strong>
              <p>
                <time dateTime={event.recordedAt}>
                  {new Date(event.recordedAt).toLocaleString(locale)}
                </time>{" "}
                {event.recordedBy?.fullName}
              </p>
              <dl>
                {vitals.map(({ name, labelKey, defaultLabel }) =>
                  event[name] == null ? null : (
                    <div key={name} className="flex gap-1">
                      <dt>{t(labelKey, defaultLabel)}</dt>
                      <dd>{event[name]}</dd>
                    </div>
                  ),
                )}
              </dl>
              {event.notes && <p>{event.notes}</p>}
              {event.reactionSymptoms && <p>{event.reactionSymptoms}</p>}
              {event.actionTaken && <p>{event.actionTaken}</p>}
            </li>
          );
        })}
      </ul>
    </details>
  );
}

export function TransfusionMonitoringForm({
  action,
  status,
  disabled,
  onSave,
  onCancel,
}: {
  action: MonitoringAction;
  status: string;
  disabled: boolean;
  onSave: (payload: MonitoringPayload) => void;
  onCancel: () => void;
}) {
  const { t } = useTranslation();
  const [error, setError] = useState("");
  const phases =
    status === "VERIFIED_BEDSIDE"
      ? ["PRE_TRANSFUSION_VITALS"]
      : status === "IN_PROGRESS"
        ? ["FIFTEEN_MIN_VITALS", "HOURLY_VITALS"]
        : ["POST_TRANSFUSION_VITALS"];

  function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const data = new FormData(e.currentTarget);
    const payload: MonitoringPayload = {};
    for (const key of [
      "eventType",
      "notes",
      "reactionType",
      "severity",
      "reactionSymptoms",
      "actionTaken",
    ]) {
      const value = String(data.get(key) ?? "").trim();
      if (value) payload[key] = value;
    }
    for (const key of [
      ...vitals.map(({ name }) => name),
      "volumeTransfusedMl",
    ]) {
      const value = data.get(key);
      if (typeof value === "string" && value.trim())
        payload[key] = Number(value);
    }
    if (
      action === "vitals" &&
      !payload.notes &&
      !vitals.some(({ name }) => name in payload)
    ) {
      setError(
        t(
          "bloodBank.monitoring.errors.vitalsRequired",
          "أدخل قراءة واحدة على الأقل أو ملاحظة للمراقبة",
        ),
      );
      return;
    }
    if (
      action === "reaction" &&
      (!payload.reactionType ||
        !payload.reactionSymptoms ||
        !payload.actionTaken)
    ) {
      setError(
        t(
          "bloodBank.monitoring.errors.reactionRequired",
          "أدخل نوع التفاعل والأعراض والإجراء المتخذ",
        ),
      );
      return;
    }
    setError("");
    onSave(payload);
  }

  return (
    <form
      onSubmit={submit}
      className="mt-2 min-w-60 rounded-lg border border-slate-700 p-3"
    >
      <fieldset disabled={disabled} className="grid gap-2">
        {action === "vitals" && (
          <label className="grid gap-1">
            {t("bloodBank.monitoring.phaseLabel", "مرحلة القياس")}
            <select
              name="eventType"
              required
              className={inputStyle}
              defaultValue=""
            >
              <option value="">
                {t("bloodBank.monitoring.phasePlaceholder", "اختر مرحلة القياس")}
              </option>
              {phases.map((phase) => {
                const phaseMeta = eventLabels[phase];
                return (
                  <option key={phase} value={phase}>
                    {phaseMeta ? t(phaseMeta.key, phaseMeta.defaultLabel) : phase}
                  </option>
                );
              })}
            </select>
          </label>
        )}
        {action === "reaction" && (
          <>
            <label className="grid gap-1">
              {t("bloodBank.monitoring.reactionType", "نوع التفاعل")}
              <input
                name="reactionType"
                required
                maxLength={80}
                className={inputStyle}
              />
            </label>
            <label className="grid gap-1">
              {t("bloodBank.monitoring.recordedSeverity", "الشدة المسجلة")}
              <select
                name="severity"
                required
                className={inputStyle}
                defaultValue=""
              >
                <option value="">
                  {t(
                    "bloodBank.monitoring.severityPlaceholder",
                    "اختر الشدة بحسب تقييم الفريق",
                  )}
                </option>
                <option value="MINOR">
                  {t("bloodBank.monitoring.severity.minor", "طفيف")}
                </option>
                <option value="MODERATE">
                  {t("bloodBank.monitoring.severity.moderate", "متوسط")}
                </option>
                <option value="MAJOR">
                  {t("bloodBank.monitoring.severity.major", "شديد")}
                </option>
                <option value="SENTINEL">
                  {t("bloodBank.monitoring.severity.sentinel", "حادث جسيم")}
                </option>
              </select>
            </label>
            <label className="grid gap-1">
              {t("bloodBank.monitoring.symptoms", "الأعراض")}
              <textarea
                name="reactionSymptoms"
                required
                maxLength={500}
                className={inputStyle}
              />
            </label>
            <label className="grid gap-1">
              {t("bloodBank.monitoring.actionTaken", "الإجراء المتخذ")}
              <textarea
                name="actionTaken"
                required
                maxLength={500}
                className={inputStyle}
              />
            </label>
          </>
        )}
        {(action === "complete" ||
          (action === "reaction" && status === "IN_PROGRESS")) && (
          <label className="grid gap-1">
            {t("bloodBank.monitoring.volumeTransfusedMl", "الحجم المنقول (مل)")}
            <input
              name="volumeTransfusedMl"
              type="number"
              min={0}
              max={2000}
              required={action === "complete"}
              className={inputStyle}
            />
          </label>
        )}
        {action !== "complete" &&
          vitals
            .filter(
              ({ name }) => action !== "reaction" || name !== "respiratoryRate",
            )
            .map(({ name, labelKey, defaultLabel, min, max, ...options }) => (
              <label key={name} className="grid gap-1">
                {t(labelKey, defaultLabel)}
                <input
                  name={name}
                  type="number"
                  min={min}
                  max={max}
                  step={"step" in options ? options.step : 1}
                  className={inputStyle}
                />
              </label>
            ))}
        {action !== "reaction" && (
          <label className="grid gap-1">
            {t("bloodBank.monitoring.optionalNote", "ملاحظة اختيارية")}
            <textarea name="notes" maxLength={500} className={inputStyle} />
          </label>
        )}
        {error && (
          <p role="alert" className="text-rose-300">
            {error}
          </p>
        )}
        <button
          type="submit"
          className={
            action === "reaction"
              ? "rounded bg-rose-700 p-2"
              : "rounded bg-sky-700 p-2"
          }
        >
          {action === "reaction"
            ? t("bloodBank.monitoring.saveReaction", "حفظ بلاغ التفاعل")
            : action === "complete"
              ? t("bloodBank.monitoring.confirmComplete", "تأكيد إنهاء النقل")
              : t("bloodBank.monitoring.saveVitals", "حفظ القياس")}
        </button>
        <button type="button" onClick={onCancel}>
          {t("bloodBank.monitoring.cancel", "إلغاء")}
        </button>
      </fieldset>
    </form>
  );
}
