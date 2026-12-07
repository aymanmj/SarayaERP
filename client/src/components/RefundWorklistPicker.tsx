import { useQuery } from "@tanstack/react-query";
import { ClipboardList } from "lucide-react";
import { useTranslation } from "react-i18next";
import { apiClient } from "../api/apiClient";
import { useAuthStore } from "../stores/authStore";

export function RefundWorklistPicker({
  onSelect,
}: {
  onSelect: (invoiceId: number) => void;
}) {
  const { t } = useTranslation();
  const user = useAuthStore((state) => state.user);
  const allowed =
    !!user &&
    (user.roles.includes("ADMIN") ||
      user.permissions.some(
        (permission) =>
          permission === "ADMIN_FULL_ACCESS" ||
          permission.startsWith("cashier:refunds:"),
      ));
  const query = useQuery({
    queryKey: ["refund-worklist"],
    enabled: allowed,
    queryFn: async () =>
      (
        await apiClient.get<
          {
            id: number;
            invoiceId: number;
            amount: string;
            status: string;
            invoice: { patient: { fullName: string; mrn: string } };
          }[]
        >("/cashier/refund-worklist")
      ).data,
  });
  if (!allowed) return null;

  const items = query.data ?? [];

  return (
    <section className="rounded-2xl border border-slate-800 bg-slate-900/80 p-4 space-y-3 shadow-sm text-xs">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <ClipboardList className="w-4 h-4 text-amber-400" />
          <h2 className="text-sm font-bold text-slate-100">
            {t("refunds.worklist", "طلبات الاسترداد قيد المتابعة")}
          </h2>
        </div>
        <span className="px-2 py-0.5 rounded-full bg-slate-800 text-slate-300 font-mono text-[11px]">
          {items.length}
        </span>
      </div>

      {query.isError && (
        <button
          type="button"
          onClick={() => void query.refetch()}
          className="px-3 py-1.5 rounded-xl bg-rose-950/40 border border-rose-500/30 text-rose-300 font-bold cursor-pointer"
        >
          {t("refunds.retry", "إعادة المحاولة")}
        </button>
      )}

      {!query.isError && items.length === 0 && (
        <p className="text-slate-500">لا توجد طلبات استرداد معلقة حالياً.</p>
      )}

      {items.length > 0 && (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-2">
          {items.map((row) => (
            <button
              type="button"
              key={row.id}
              onClick={() => onSelect(row.invoiceId)}
              className="w-full text-right rounded-xl border border-slate-800 bg-slate-950/60 hover:border-sky-500/50 hover:bg-sky-500/10 px-3.5 py-2.5 text-slate-200 transition-colors cursor-pointer"
            >
              #{row.id} · {row.invoice.patient.fullName} ·{" "}
              {row.invoice.patient.mrn} · {row.amount} LYD ·{" "}
              {t(`refunds.status.${row.status}`, row.status)}
            </button>
          ))}
        </div>
      )}
    </section>
  );
}
