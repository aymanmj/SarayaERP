import { useState, type FormEvent } from "react";

const vitals = [
  { name: "temperatureC", label: "الحرارة (°م)", min: 30, max: 45, step: 0.1 },
  { name: "heartRate", label: "النبض (نبضة/دقيقة)", min: 20, max: 260 },
  {
    name: "systolicBp",
    label: "الضغط الانقباضي (ملم زئبق)",
    min: 40,
    max: 300,
  },
  {
    name: "diastolicBp",
    label: "الضغط الانبساطي (ملم زئبق)",
    min: 20,
    max: 200,
  },
  { name: "respiratoryRate", label: "التنفس (مرة/دقيقة)", min: 4, max: 80 },
  { name: "spo2", label: "تشبع الأكسجين (%)", min: 0, max: 100 },
] as const;

const eventLabels: Record<string, string> = {
  PRE_TRANSFUSION_VITALS: "قبل بدء النقل",
  FIFTEEN_MIN_VITALS: "قياس 15 دقيقة",
  HOURLY_VITALS: "قياس دوري أثناء النقل",
  POST_TRANSFUSION_VITALS: "بعد انتهاء النقل أو توقفه",
  REACTION_REPORTED: "بلاغ تفاعل نقل الدم",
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
  if (!events.length) return null;
  return (
    <details className="mt-2">
      <summary className="cursor-pointer text-sky-300">
        سجل المراقبة ({events.length})
      </summary>
      <ul className="mt-2 space-y-2">
        {events.map((event) => (
          <li key={event.id} className="rounded border border-slate-700 p-2">
            <strong>{eventLabels[event.eventType] ?? event.eventType}</strong>
            <p>
              <time dateTime={event.recordedAt}>
                {new Date(event.recordedAt).toLocaleString("ar-LY")}
              </time>{" "}
              {event.recordedBy?.fullName}
            </p>
            <dl>
              {vitals.map(({ name, label }) =>
                event[name] == null ? null : (
                  <div key={name} className="flex gap-1">
                    <dt>{label}</dt>
                    <dd>{event[name]}</dd>
                  </div>
                ),
              )}
            </dl>
            {event.notes && <p>{event.notes}</p>}
            {event.reactionSymptoms && <p>{event.reactionSymptoms}</p>}
            {event.actionTaken && <p>{event.actionTaken}</p>}
          </li>
        ))}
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
      setError("أدخل قراءة واحدة على الأقل أو ملاحظة للمراقبة");
      return;
    }
    if (
      action === "reaction" &&
      (!payload.reactionType ||
        !payload.reactionSymptoms ||
        !payload.actionTaken)
    ) {
      setError("أدخل نوع التفاعل والأعراض والإجراء المتخذ");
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
            مرحلة القياس
            <select
              name="eventType"
              required
              className={inputStyle}
              defaultValue=""
            >
              <option value="">اختر مرحلة القياس</option>
              {phases.map((phase) => (
                <option key={phase} value={phase}>
                  {eventLabels[phase]}
                </option>
              ))}
            </select>
          </label>
        )}
        {action === "reaction" && (
          <>
            <label className="grid gap-1">
              نوع التفاعل
              <input
                name="reactionType"
                required
                maxLength={80}
                className={inputStyle}
              />
            </label>
            <label className="grid gap-1">
              الشدة المسجلة
              <select
                name="severity"
                required
                className={inputStyle}
                defaultValue=""
              >
                <option value="">اختر الشدة بحسب تقييم الفريق</option>
                <option value="MINOR">طفيف</option>
                <option value="MODERATE">متوسط</option>
                <option value="MAJOR">شديد</option>
                <option value="SENTINEL">حادث جسيم</option>
              </select>
            </label>
            <label className="grid gap-1">
              الأعراض
              <textarea
                name="reactionSymptoms"
                required
                maxLength={500}
                className={inputStyle}
              />
            </label>
            <label className="grid gap-1">
              الإجراء المتخذ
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
            الحجم المنقول (مل)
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
            .map(({ name, label, min, max, ...options }) => (
              <label key={name} className="grid gap-1">
                {label}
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
            ملاحظة اختيارية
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
            ? "حفظ بلاغ التفاعل"
            : action === "complete"
              ? "تأكيد إنهاء النقل"
              : "حفظ القياس"}
        </button>
        <button type="button" onClick={onCancel}>
          إلغاء
        </button>
      </fieldset>
    </form>
  );
}
