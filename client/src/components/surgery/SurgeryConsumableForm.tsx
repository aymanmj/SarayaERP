import { useRef, useState } from "react";
import { isAxiosError } from "axios";
import { AlertTriangle, Info, PackageMinus } from "lucide-react";
import { apiClient } from "@/api/apiClient";

type Payload = { productId: number; quantity: string; requestId: string };

const FIELD_CLS =
  "mt-1.5 block w-full rounded-xl border border-slate-700 bg-slate-800 px-3 py-2.5 text-sm text-slate-100 outline-none focus:border-amber-500 focus:ring-2 focus:ring-amber-500/30 transition disabled:opacity-60 disabled:cursor-not-allowed";

export function SurgeryConsumableForm({
  caseId,
  products,
  onPosted,
}: {
  caseId: number;
  products: { id: number; name: string; type: string }[];
  onPosted: () => void;
}) {
  const [productId, setProductId] = useState("");
  const [quantity, setQuantity] = useState("1.000");
  const [pending, setPending] = useState<Payload | null>(null);
  const [busy, setBusy] = useState(false);
  const inFlight = useRef(false);
  const [message, setMessage] = useState("");
  const [isSuccess, setIsSuccess] = useState(false);

  async function submit() {
    if (inFlight.current) return;
    if (
      !pending &&
      (!productId ||
        !/^(0|[1-9]\d{0,14})(\.\d{1,3})?$/.test(quantity) ||
        !/[1-9]/.test(quantity))
    ) {
      setIsSuccess(false);
      setMessage("اختر مستلزمًا وكمية موجبة بدقة ثلاث خانات كحد أقصى");
      return;
    }
    const body = pending ?? {
      productId: Number(productId),
      quantity,
      requestId: crypto.randomUUID(),
    };
    inFlight.current = true;
    setBusy(true);
    setPending(body);
    setMessage("");
    setIsSuccess(false);
    try {
      await apiClient.post(`/surgery/cases/${caseId}/consumables`, body);
      setPending(null);
      setQuantity("1.000");
      setIsSuccess(true);
      setMessage("تم الصرف وتسجيل رسوم المستهلك بنجاح");
      try {
        onPosted();
      } catch {
        setIsSuccess(false);
        setMessage(
          "تم الصرف؛تعذر تحديث العرض. حدّث بيانات العملية دون إعادة الصرف",
        );
      }
    } catch (error: unknown) {
      const response = isAxiosError<{ message?: string | string[] }>(error)
        ? error.response
        : undefined;
      // A retry rejection cannot disprove an earlier commit whose reply was lost.
      if (
        !pending &&
        response &&
        [400, 401, 403, 404, 409, 422].includes(response.status)
      ) {
        setPending(null);
      }
      const detail = response?.data?.message;
      setIsSuccess(false);
      setMessage(
        (Array.isArray(detail) ? detail.join("، ") : detail) ||
          "لم يتأكد الرد؛أعد المحاولة بالطلب نفسه دون تسجيل صرف جديد",
      );
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  }

  return (
    <form
      className="saraya-card rounded-2xl border border-slate-800 bg-slate-900 p-5 shadow-sm space-y-4"
      onSubmit={(e) => {
        e.preventDefault();
        void submit();
      }}
    >
      <div className="flex items-start gap-2.5 rounded-xl border border-sky-500/25 bg-sky-500/10 px-3.5 py-2.5 text-xs text-sky-300">
        <Info className="h-4 w-4 shrink-0 mt-0.5" />
        <p>
          المستلزمات فقط؛الأدوية تخضع لدورة الصيدلية المعتمدة. الكمية بالوحدة
          الأساسية للصنف.
        </p>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
        <label className="block text-sm font-medium text-slate-300">
          المستلزم
          <select
            className={FIELD_CLS}
            value={productId}
            disabled={busy || !!pending}
            onChange={(e) => setProductId(e.target.value)}
          >
            <option value="">اختر المستلزم</option>
            {products
              .filter((p) => p.type === "SUPPLY")
              .map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
          </select>
        </label>

        <label className="block text-sm font-medium text-slate-300">
          الكمية
          <input
            className={`${FIELD_CLS} font-mono tabular-nums`}
            inputMode="decimal"
            value={quantity}
            disabled={busy || !!pending}
            onChange={(e) => setQuantity(e.target.value)}
            placeholder="1.000"
          />
        </label>
      </div>

      <div className="flex justify-end">
        <button
          className="inline-flex items-center justify-center gap-2 rounded-xl bg-amber-600 hover:bg-amber-500 px-5 py-2.5 text-sm font-semibold text-white shadow-sm transition cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
          disabled={busy}
          type="submit"
        >
          <PackageMinus className="h-4 w-4" />
          {busy
            ? "جارٍ الصرف"
            : pending
              ? "إعادة المحاولة بالطلب نفسه"
              : "صرف المستلزم"}
        </button>
      </div>

      {pending && !busy && (
        <div
          role="alert"
          className="flex items-start gap-2 rounded-xl border border-amber-500/30 bg-amber-500/10 px-3.5 py-2.5 text-xs text-amber-300"
        >
          <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5" />
          <p>
            احتُفظ بالطلب حتى يتأكد الرد. لا تغلق الصفحة قبل حسم النتيجة.
          </p>
        </div>
      )}

      {message && (
        <p
          role="status"
          className={`rounded-xl border px-3.5 py-2.5 text-xs ${
            isSuccess
              ? "border-emerald-500/30 bg-emerald-500/10 text-emerald-300"
              : "border-rose-500/30 bg-rose-500/10 text-rose-300"
          }`}
        >
          {message}
        </p>
      )}
    </form>
  );
}
