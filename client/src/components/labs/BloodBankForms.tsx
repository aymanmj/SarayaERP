import { useRef, useState, type FormEvent } from "react";
import { apiClient } from "../../api/apiClient";
import { toast } from "sonner";

import { BLOOD_GROUPS } from "./blood-bank.constants";

const field = "rounded border border-slate-700 bg-slate-900 px-2 py-1";
const action = "rounded bg-sky-700 px-3 py-2 text-white disabled:opacity-50";

type Encounter = {
  id: number;
  patient: { id: number; fullName: string; mrn: string };
};

type MatchableUnit = {
  id: number;
  unitNumber: string;
  bloodGroup: string;
  componentType: string;
};

export function CrossmatchForm({
  units,
  onSaved,
}: {
  units: MatchableUnit[];
  onSaved: () => Promise<void>;
}) {
  const [encounterNumber, setEncounterNumber] = useState("");
  const [encounter, setEncounter] = useState<Encounter | null>(null);
  const [unitId, setUnitId] = useState("");
  const [patientBloodGroup, setPatientBloodGroup] = useState("");
  const [antibodyScreen, setAntibodyScreen] = useState("");
  const [report, setReport] = useState("");
  const [compatible, setCompatible] = useState(false);
  const [busy, setBusy] = useState(false);

  async function findEncounter() {
    const id = Number(encounterNumber);
    if (!Number.isSafeInteger(id) || id < 1) return;
    setEncounter(null);
    setUnitId("");
    setPatientBloodGroup("");
    setAntibodyScreen("");
    setReport("");
    setCompatible(false);
    setBusy(true);
    try {
      const { data } = await apiClient.get<Encounter>(
        `/blood-bank/crossmatch-encounters/${id}`,
      );
      setEncounter(data);
    } catch {
      toast.error("تعذر العثور على الزيارة في هذه المنشأة");
    } finally {
      setBusy(false);
    }
  }

  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (
      !encounter ||
      !units.some((unit) => unit.id === Number(unitId)) ||
      !patientBloodGroup ||
      !antibodyScreen ||
      !report.trim() ||
      !compatible
    )
      return;
    setBusy(true);
    try {
      await apiClient.post("/blood-bank/crossmatches", {
        encounterId: encounter.id,
        patientId: encounter.patient.id,
        bloodUnitId: Number(unitId),
        patientBloodGroup,
        antibodyScreen,
        crossmatchResult: "COMPATIBLE",
        crossmatchReportReference: report.trim(),
      });
      setEncounterNumber("");
      setEncounter(null);
      toast.success("تم تسجيل المطابقة. يلزم اعتماد موظف آخر قبل الصرف.");
      await onSaved();
    } catch {
      toast.error(
        "تعذر تأكيد تسجيل المطابقة. حدّث القائمة وتحقق من النتيجة قبل إعادة المحاولة.",
      );
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="space-y-3 rounded-xl border border-slate-700 p-4">
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void findEncounter();
        }}
      >
        <fieldset disabled={busy} className="flex flex-wrap items-end gap-2">
          <label className="grid gap-1">
            رقم الزيارة
            <input
              className={field}
              type="number"
              min={1}
              required
              value={encounterNumber}
              onChange={(e) => {
                setEncounterNumber(e.target.value);
                setEncounter(null);
              }}
            />
          </label>
          <button className={action} type="submit">
            جلب هوية المريض
          </button>
        </fieldset>
      </form>
      {encounter && (
        <form onSubmit={(e) => void submit(e)}>
          <fieldset disabled={busy} className="grid gap-3 sm:grid-cols-2">
            <p className="sm:col-span-2" role="status">
              {encounter.patient.fullName} · {encounter.patient.mrn} · زيارة{" "}
              {encounter.id}
            </p>
            <label className="grid gap-1">
              وحدة الدم
              <select
                className={field}
                required
                value={unitId}
                onChange={(e) => {
                  setUnitId(e.target.value);
                  setCompatible(false);
                }}
              >
                <option value="">اختر وحدة موثقة ومتاحة</option>
                {units.map((unit) => (
                  <option key={unit.id} value={unit.id}>
                    {unit.unitNumber} · {unit.componentType} · {unit.bloodGroup}
                  </option>
                ))}
              </select>
            </label>
            <label className="grid gap-1">
              فصيلة المريض بحسب التقرير
              <select
                className={field}
                required
                value={patientBloodGroup}
                onChange={(e) => {
                  setPatientBloodGroup(e.target.value);
                  setCompatible(false);
                }}
              >
                <option value="">اختر فصيلة المريض</option>
                {BLOOD_GROUPS.map((group) => (
                  <option key={group}>{group}</option>
                ))}
              </select>
            </label>
            <label className="grid gap-1">
              فحص الأجسام المضادة
              <select
                className={field}
                required
                value={antibodyScreen}
                onChange={(e) => {
                  setAntibodyScreen(e.target.value);
                  setCompatible(false);
                }}
              >
                <option value="">اختر نتيجة التقرير</option>
                <option value="NEGATIVE">سلبي</option>
                <option value="POSITIVE">إيجابي</option>
              </select>
            </label>
            <label className="grid gap-1">
              مرجع تقرير المطابقة المعتمد
              <input
                className={field}
                required
                maxLength={100}
                value={report}
                onChange={(e) => {
                  setReport(e.target.value);
                  setCompatible(false);
                }}
              />
            </label>
            <label className="flex items-center gap-2 sm:col-span-2">
              <input
                type="checkbox"
                checked={compatible}
                onChange={(e) => setCompatible(e.target.checked)}
              />
              راجعت التقرير وهو يثبت توافق هذه الوحدة مع هذا المريض
            </label>
            <button
              className={action}
              type="submit"
              disabled={
                !compatible ||
                !report.trim() ||
                !unitId ||
                !patientBloodGroup ||
                !antibodyScreen
              }
            >
              تسجيل المطابقة
            </button>
          </fieldset>
        </form>
      )}
    </section>
  );
}

export function BedsideScanForm({
  disabled,
  onVerify,
  onCancel,
}: {
  disabled: boolean;
  onVerify: (mrn: string, unitNumber: string) => void;
  onCancel: () => void;
}) {
  const [mrn, setMrn] = useState("");
  const [unitNumber, setUnitNumber] = useState("");
  const bagInput = useRef<HTMLInputElement>(null);

  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        if (disabled || !mrn.trim() || !unitNumber.trim()) return;
        onVerify(mrn.trim(), unitNumber.trim());
      }}
    >
      <fieldset className="grid gap-2" disabled={disabled}>
        <label className="grid gap-1">
          رمز إسوارة المريض
          <input
            className={field}
            dir="ltr"
            autoComplete="off"
            maxLength={64}
            value={mrn}
            onChange={(e) => setMrn(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                if (mrn.trim()) bagInput.current?.focus();
              }
            }}
          />
        </label>
        <label className="grid gap-1">
          رمز كيس الدم
          <input
            ref={bagInput}
            className={field}
            dir="ltr"
            autoComplete="off"
            maxLength={64}
            value={unitNumber}
            onChange={(e) => setUnitNumber(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") e.preventDefault();
            }}
          />
        </label>
        <button
          className={action}
          disabled={!mrn.trim() || !unitNumber.trim()}
          type="submit"
        >
          تأكيد الرمزين
        </button>
        <button type="button" onClick={onCancel}>
          إلغاء المسح
        </button>
      </fieldset>
    </form>
  );
}
