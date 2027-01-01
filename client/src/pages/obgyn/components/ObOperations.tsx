import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { apiClient } from "@/api/apiClient";
import { useAuth } from "@/hooks/useAuth";
import { useLicenseFeatures } from "@/hooks/useLicenseFeatures";
import { toast } from "sonner";

interface Review {
  items: Array<{
    id: number;
    encounterId: number;
    billingAttempts: number;
    billingFailure: string | null;
    billingLastAttemptAt: string | null;
    billingPlan: { code: string; price: string | null }[] | null;
  }>;
  prices: Array<{
    code: string;
    serviceCode: string;
    ready: boolean;
    price: string | null;
  }>;
}
const reasons: Record<string, string> = {
  LEGACY_REVIEW: "لا توجد تسعيرة محفوظة. طابق المستندات يدويًا.",
  EXISTING_CHARGE: "يوجد رسم سابق. طابق الفاتورة قبل أي إجراء.",
  PRICE_NOT_READY: "اضبط أسعار الخدمات وفعّلها أولًا.",
  POSTING_FAILED: "تعذر إصدار الفاتورة أو ترحيلها. راجع إعدادات الحسابات.",
};
const base = "/obgyn/deliveries/";
export function ObBillingReview() {
  const { user, hasPermission } = useAuth();
  const cache = useQueryClient();
  const { hasFeature } = useLicenseFeatures();
  const allowed = hasPermission("billing:manage") && hasFeature("OBGYN");
  const review = useQuery({
    queryKey: ["ob-billing-review", user?.id, user?.hospitalId],
    queryFn: async () =>
      (await apiClient.get<Review>(base + "billing/review")).data,
    enabled: allowed,
    refetchInterval: 60000,
    retry: false,
  });
  const retry = useMutation({
    mutationFn: async (id: number) =>
      (
        await apiClient.post<{ billingInvoiceId: number }>(
          base + id + "/billing/retry",
        )
      ).data,
    onSuccess: async (result) => {
      toast.success(
        "تمت تسوية الولادة بالفاتورة رقم " + result.billingInvoiceId,
      );
      await cache.invalidateQueries({ queryKey: ["invoices"] });
    },
    onError: () => toast.error("تعذرت التسوية. راجع سبب التعليق."),
    onSettled: async () => {
      await review.refetch();
    },
  });
  if (!allowed) return null;
  if (review.isError)
    return (
      <button className="text-rose-400" onClick={() => void review.refetch()}>
        تعذّر تحميل فوترة الولادات. إعادة المحاولة
      </button>
    );
  if (!review.data) return null;
  const { items, prices } = review.data;
  const missing = prices.filter((x) => !x.ready);
  return (
    <details
      dir="rtl"
      className="rounded-xl p-3 border border-slate-600 text-sm max-h-96 overflow-auto shrink-0"
    >
      <summary className="cursor-pointer font-bold">
        تسوية فواتير الولادة ({items.length}) • خدمات تحتاج إعدادًا (
        {missing.length})
      </summary>
      <button
        type="button"
        className="py-2 text-cyan-500"
        onClick={() => void review.refetch()}
      >
        تحديث القائمة والأسعار
      </button>
      {missing.length > 0 && (
        <p className="text-amber-500">
          راجع التفعيل والسعر في دليل الخدمات{" "}
          <bdi>{missing.map((s) => s.serviceCode).join(" • ")}</bdi>
        </p>
      )}
      {items.map((r) => {
        const unavailable =
          !r.billingPlan?.length ||
          r.billingPlan.some(
            (l) => !prices.find((p) => p.code === l.code)?.ready,
          ) ||
          r.billingFailure === "EXISTING_CHARGE";
        return (
          <section
            key={r.id}
            className="border-t border-slate-600 py-3 space-y-1"
          >
            <strong>
              ولادة #{r.id} • زيارة #{r.encounterId} • المحاولات{" "}
              {r.billingAttempts}
            </strong>
            {r.billingLastAttemptAt && (
              <div>
                آخر محاولة{" "}
                {new Date(r.billingLastAttemptAt).toLocaleString("ar-LY")}
              </div>
            )}
            <p>{reasons[r.billingFailure ?? ""] ?? "في انتظار الفوترة"}</p>
            {r.billingPlan?.map((line) => (
              <div key={line.code}>
                <bdi>{line.code}</bdi> • سعر الوحدة{" "}
                {line.price ??
                  prices.find((p) => p.code === line.code)?.price ??
                  "غير محدد"}
              </div>
            ))}
            <button
              type="button"
              className="px-3 py-1 bg-cyan-800 text-white rounded disabled:opacity-40"
              disabled={unavailable || retry.isPending}
              onClick={() => {
                if (
                  window.confirm(
                    "إصدار فاتورة الولادة رقم " +
                      r.id +
                      " للزيارة رقم " +
                      r.encounterId +
                      " بعد مراجعة الأسعار؟",
                  )
                )
                  retry.mutate(r.id);
              }}
            >
              إعادة محاولة الفوترة
            </button>
          </section>
        );
      })}
    </details>
  );
}

export function UnroutedAlerts() {
  const { user, hasPermission } = useAuth();
  const allowed = hasPermission("obgyn:manage");
  const alerts = useQuery({
    queryKey: ["ob-unrouted", user?.id, user?.hospitalId],
    queryFn: async () =>
      (
        await apiClient.get<
          { id: number; encounterId: number; kind: string }[]
        >(base + "alerts/unrouted")
      ).data,
    enabled: allowed,
    refetchInterval: 30000,
    retry: false,
  });
  if (!allowed) return null;
  if (alerts.isError)
    return (
      <div role="alert">
        تعذر فحص التنبيهات دون مستلم. راجع مسؤول المناوبة فورًا.
      </div>
    );
  if (!alerts.data?.length) return null;
  return (
    <section
      role="alert"
      dir="rtl"
      className="bg-rose-950 p-4 text-white rounded-xl"
    >
      <strong>
        تنبيهات بلا مستلم مؤهل. تواصل مع المناوب فورًا وراجع الصلاحيات.
      </strong>
      {alerts.data.map((a) => (
        <div key={a.id}>
          زيارة #{a.encounterId} • {a.kind}
        </div>
      ))}
    </section>
  );
}
