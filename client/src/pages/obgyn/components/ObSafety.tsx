import { useEffect, useState } from "react";
import { apiClient } from "@/api/apiClient";
import { useAuth } from "@/hooks/useAuth";
import { toast } from "sonner";

const field =
  "block my-1 w-full rounded-lg border border-slate-600 p-2 bg-slate-900 text-sm text-white";
export function ConsentChoice({
  patientId,
  purpose,
  value,
  onChange,
}: {
  patientId?: number;
  purpose: string;
  value: string;
  onChange: (s: string) => void;
}) {
  const [result, setResult] = useState<{
    patientId: number;
    purpose: string;
    items: { id: number; title: string; formType: string }[];
  }>();
  const forms =
    result && result.patientId === patientId && result.purpose === purpose
      ? result.items
      : [];
  useEffect(() => {
    let active = true;
    onChange("");
    if (patientId)
      apiClient
        .get("/obgyn/fertility/consents/patient/" + patientId)
        .then((res) => {
          if (active)
            setResult({
              patientId,
              purpose,
              items: res.data.filter(
                (f: { formType: string; encounterId?: number }) =>
                  !f.encounterId && f.formType === purpose,
              ),
            });
        })
        .catch(() => {
          if (active) toast.error("تعذر تحميل الموافقات");
        });
    return () => {
      active = false;
    };
  }, [patientId, purpose, onChange]);
  return (
    <label className="block text-xs text-slate-300">
      موافقة موقعة للإجراء
      <select
        className={field}
        value={value}
        onChange={(e) => onChange(e.target.value)}
      >
        <option value="">
          {forms.length
            ? "اختر الموافقة"
            : "أنشئ ووقّع النموذج في موافقات المريض أولاً"}
        </option>
        {forms.map((f) => (
          <option key={f.id} value={f.id}>
            #{f.id} {f.title}
          </option>
        ))}
      </select>
    </label>
  );
}

interface Pending {
  id: number;
  action: string;
  patientId: number;
  itemId: number | null;
  performerId: number;
  consentId: number;
  discardReason?: string;
  itemType?: string;
  ivfCycleId?: number;
  canisterId?: number;
  expiresAt: string;
}
export function WitnessQueue({ onChange }: { onChange: () => void }) {
  const { user } = useAuth();
  if (!user?.permissions?.includes("obgyn:witness")) return null;
  return <WitnessRequests key={user.id} onChange={onChange} />;
}
function WitnessRequests({ onChange }: { onChange: () => void }) {
  const [queue, setQueue] = useState<Pending[]>([]);
  const [active, setActive] = useState<number>();
  const [barcode, setBarcode] = useState("");
  const [mrn, setMrn] = useState("");
  const [busy, setBusy] = useState(false);
  const load = async () => {
    try {
      const res = await apiClient.get<Pending[]>(
        "/obgyn/fertility/cryo/requests",
      );
      setQueue(res.data.filter((r) => r.action));
    } catch {
      toast.error("تعذر تحميل طلبات الشهادة");
    }
  };
  useEffect(() => {
    void load();
  }, []);
  const submit = async (id: number, accept: boolean) => {
    setBusy(true);
    try {
      await apiClient.post(
        "/obgyn/fertility/cryo/requests/" +
          id +
          (accept ? "/confirm" : "/reject"),
        accept ? { scannedBarcode: barcode, patientMrn: mrn } : {},
      );
      toast.success(accept ? "تمت المطابقة وتنفيذ الإجراء" : "رُفض الطلب");
      setActive(undefined);
      await load();
      onChange();
    } catch {
      toast.error(
        "لم ينفذ الإجراء. تحقق من بيانات العينة والمريض وصلاحية الطلب",
      );
    } finally {
      setBusy(false);
    }
  };
  return (
    <section
      dir="rtl"
      className="p-3 rounded-lg bg-slate-900 border border-cyan-800 text-sm text-slate-100"
    >
      <button type="button" onClick={load} className="text-cyan-300">
        تحديث طلبات الشهادة الموجهة إليّ ({queue.length})
      </button>
      {queue.map((r) => (
        <div key={r.id} className="mt-2 border-t border-slate-700 pt-2">
          <button
            type="button"
            onClick={() => {
              setActive(r.id);
              setBarcode("");
              setMrn("");
            }}
          >
            مراجعة{" "}
            {r.action === "FREEZE"
              ? "تجميد"
              : r.action === "THAW"
                ? "إذابة"
                : "إتلاف"}{" "}
            • طلب #{r.id} • المريض #{r.patientId} • المنفذ #{r.performerId} •
            الموافقة #{r.consentId}
          </button>
          {active === r.id && (
            <div className="mt-2">
              {r.itemId
                ? "عينة #" + r.itemId
                : r.itemType + " • حاوية #" + r.canisterId}{" "}
              {r.ivfCycleId && "دورة #" + r.ivfCycleId} {r.discardReason} • صالح
              حتى {new Date(r.expiresAt).toLocaleTimeString()}
              <input
                className={field}
                placeholder="امسح باركود القصبة"
                value={barcode}
                onChange={(e) => setBarcode(e.target.value)}
              />
              <input
                className={field}
                placeholder="رقم الملف الطبي من هوية المريض"
                value={mrn}
                onChange={(e) => setMrn(e.target.value)}
              />
              <button
                className="text-emerald-300 disabled:opacity-40"
                disabled={busy || !barcode || !mrn}
                type="button"
                onClick={() => submit(r.id, true)}
              >
                أشهد بالمطابقة وأنفّذ الإجراء
              </button>
              <button
                className="mx-6 text-rose-300"
                disabled={busy}
                type="button"
                onClick={() => submit(r.id, false)}
              >
                رفض الطلب
              </button>
            </div>
          )}
        </div>
      ))}
    </section>
  );
}

const labels: Record<string, string> = {
  LABOUR: "مراجعة قراءات مخطط المخاض",
  POSTNATAL: "مراجعة تنبيهات متابعة النفاس",
  NICU_UNASSIGNED:
    "لم يتم تعيين وحدة عناية حديثي الولادة. رتّب التحويل يدويًا فورًا",
  NICU: "مراجعة حالة المولود",
  PPH: "تنبيه نزيف بعد الولادة",
  Rh: "مراجعة عامل Rh للأم والمولود",
  EMERGENCY_CONSENT: "مراجعة استثناء الموافقة الطارئ",
  CTG_III: "مراجعة تخطيط الجنين فورًا",
};
export function ObAlerts({ encounterId }: { encounterId: string }) {
  const [items, setItems] = useState<{ id: number; kind: string }[]>([]);
  const [error, setError] = useState(false);
  useEffect(() => {
    let active = true;
    const load = () =>
      apiClient
        .get("/obgyn/deliveries/alerts/" + encounterId)
        .then((res) => {
          if (active) {
            setItems(res.data);
            setError(false);
          }
        })
        .catch(() => {
          if (active) setError(true);
        });
    void load();
    const interval = setInterval(load, 15000);
    return () => {
      active = false;
      clearInterval(interval);
    };
  }, [encounterId]);
  return (
    <>
      {error && <p role="alert">تعذر جلب التنبيهات</p>}
      {items.map((a) => (
        <div
          role="alert"
          key={a.id}
          className="p-3 rounded bg-rose-950 text-rose-100"
        >
          {labels[a.kind] ?? a.kind}
          <button
            type="button"
            className="mx-4 underline"
            onClick={async () => {
              try {
                await apiClient.post(
                  "/obgyn/deliveries/alerts/" + a.id + "/ack",
                );
                setItems((x) => x.filter((i) => i.id !== a.id));
              } catch {
                toast.error("تعذر تأكيد الاستلام");
              }
            }}
          >
            تأكيد الاستلام
          </button>
        </div>
      ))}
    </>
  );
}
