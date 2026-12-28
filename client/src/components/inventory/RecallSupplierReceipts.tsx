import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { apiClient } from "../../api/apiClient";
import { Money } from "../../utils/money";

type History = {
  returnId: number;
  supplier: string;
  returnedQuantity: string;
  acknowledgedQuantity: string;
  outstandingQuantity: string;
  records: {
    id: number;
    quantity: string;
    evidenceReference: string;
    receivedBy: string;
    receivedAt: string;
    recordedById: number;
  }[];
  nextBefore: number | null;
};

const empty = {
  quantity: "",
  evidenceReference: "",
  receivedBy: "",
  receivedAt: "",
};

const FIELD_CLS =
  "mt-1 block w-full rounded-xl border border-slate-700 bg-slate-800 px-3 py-2 text-xs text-slate-100 outline-none focus:border-sky-500 focus:ring-2 focus:ring-sky-500/30 transition disabled:opacity-60";

export function RecallSupplierReceipts({
  stockId,
  movementId,
  recallKey,
  onClose,
}: {
  stockId: number;
  movementId: number;
  recallKey: readonly unknown[];
  onClose: () => void;
}) {
  const { t, i18n } = useTranslation();
  const client = useQueryClient();
  const [cursors, setCursors] = useState<number[]>([]);
  const [form, setForm] = useState(empty);
  const [requestId, setRequestId] = useState(() => crypto.randomUUID());

  const msg = (key: string) => t(`inventory.recall.supplierReceipt.${key}`);
  const path = `/inventory/stock/${stockId}/recall-supplier-receipts/${movementId}`;

  const history = useQuery({
    queryKey: [...recallKey, "supplier-receipts", movementId, cursors.at(-1)],
    queryFn: async () =>
      (
        await apiClient.get<History>(path, {
          params: { before: cursors.at(-1) },
        })
      ).data,
    gcTime: 0,
    retry: false,
    refetchOnWindowFocus: false,
  });

  const data = history.data;
  const validQuantity =
    /^(0|[1-9]\d{0,14})(\.\d{1,3})?$/.test(form.quantity) &&
    Money.decimal(form.quantity).gt(0) &&
    Money.decimal(form.quantity).lte(data?.outstandingQuantity ?? "0");
  const receivedAt = new Date(form.receivedAt);
  const valid =
    validQuantity &&
    form.evidenceReference.trim().length >= 3 &&
    form.receivedBy.trim().length >= 2 &&
    Number.isFinite(receivedAt.getTime()) &&
    receivedAt <= new Date();

  const save = useMutation({
    mutationFn: () =>
      apiClient.post(path, {
        ...form,
        evidenceReference: form.evidenceReference.trim(),
        receivedBy: form.receivedBy.trim(),
        receivedAt: receivedAt.toISOString(),
        requestId,
      }),
    onSuccess: async () => {
      setForm(empty);
      setRequestId(crypto.randomUUID());
      await client.invalidateQueries({
        queryKey: [...recallKey, "supplier-receipts", movementId],
      });
    },
  });

  const change = (field: keyof typeof empty, value: string) => {
    setForm((previous) => ({ ...previous, [field]: value }));
    setRequestId(crypto.randomUUID());
  };

  return (
    <section className="mt-3 space-y-3 rounded-xl border border-slate-700 bg-slate-900 p-4">
      <div className="flex items-center justify-between gap-2 pb-2 border-b border-slate-800">
        <h6 className="font-bold text-xs text-slate-100">{msg("title")}</h6>
        <button
          type="button"
          disabled={save.isPending}
          onClick={onClose}
          className="rounded-lg border border-slate-700 bg-slate-800 hover:bg-slate-700 px-2.5 py-1 text-xs font-semibold text-slate-200 transition cursor-pointer disabled:opacity-50"
        >
          {t("common.close", "إغلاق")}
        </button>
      </div>

      {history.isPending && (
        <p role="status" className="text-xs text-slate-400">
          {msg("loading")}
        </p>
      )}
      {history.isError && (
        <p
          role="alert"
          className="rounded-lg border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-xs text-rose-300 flex items-center justify-between gap-2"
        >
          <span>{msg("loadFailed")}</span>
          <button
            type="button"
            className="underline font-semibold cursor-pointer"
            onClick={() => void history.refetch()}
          >
            {msg("refresh")}
          </button>
        </p>
      )}

      {data && (
        <>
          <div className="rounded-xl border border-slate-800 bg-slate-950/40 p-3 space-y-1 text-xs">
            <p className="font-semibold text-slate-200">
              {data.supplier} · {msg("returnNumber")}{" "}
              <bdi className="font-mono text-sky-400">#{data.returnId}</bdi>
            </p>
            <p className="text-slate-300 font-mono tabular-nums">
              {msg("returned")} <bdi>{data.returnedQuantity}</bdi> ·{" "}
              {msg("acknowledged")} <bdi>{data.acknowledgedQuantity}</bdi> ·{" "}
              {msg("outstanding")}{" "}
              <bdi className="text-amber-400 font-bold">
                {data.outstandingQuantity}
              </bdi>
            </p>
          </div>

          <ol className="divide-y divide-slate-800 text-xs">
            {data.records.map((item) => (
              <li key={item.id} className="py-2.5 space-y-1">
                <p className="font-medium text-slate-200">
                  <bdi>
                    {item.evidenceReference} · {item.receivedBy} ·{" "}
                    <span className="font-mono text-emerald-400">
                      {item.quantity}
                    </span>
                  </bdi>
                </p>
                <p className="text-slate-400">
                  <bdi>
                    {new Date(item.receivedAt).toLocaleString(i18n.language)}
                  </bdi>{" "}
                  · {msg("actor")} <bdi>#{item.recordedById}</bdi>
                </p>
              </li>
            ))}
          </ol>

          {(cursors.length > 0 || data.nextBefore !== null) && (
            <div className="flex gap-2">
              {cursors.length > 0 && (
                <button
                  type="button"
                  className="rounded-lg border border-slate-700 bg-slate-800 hover:bg-slate-700 px-3 py-1 text-xs font-semibold text-slate-200 transition cursor-pointer"
                  onClick={() => setCursors((items) => items.slice(0, -1))}
                >
                  {t("inventory.recall.previous")}
                </button>
              )}
              {data.nextBefore !== null && (
                <button
                  type="button"
                  disabled={save.isPending}
                  className="rounded-lg border border-slate-700 bg-slate-800 hover:bg-slate-700 px-3 py-1 text-xs font-semibold text-slate-200 transition cursor-pointer disabled:opacity-50"
                  onClick={() =>
                    setCursors((items) => [...items, data.nextBefore!])
                  }
                >
                  {msg("older")}
                </button>
              )}
            </div>
          )}

          {cursors.length === 0 &&
            Money.decimal(data.outstandingQuantity).gt(0) && (
              <form
                className="space-y-3 pt-2 border-t border-slate-800"
                onSubmit={(event) => {
                  event.preventDefault();
                  if (valid && !save.isPending) save.mutate();
                }}
              >
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <label className="block text-xs font-medium text-slate-300">
                    {msg("quantity")}
                    <input
                      required
                      inputMode="decimal"
                      value={form.quantity}
                      disabled={save.isPending}
                      onChange={(event) =>
                        change("quantity", event.target.value)
                      }
                      className={`${FIELD_CLS} font-mono tabular-nums`}
                    />
                  </label>
                  {(["evidenceReference", "receivedBy"] as const).map(
                    (field) => (
                      <label
                        key={field}
                        className="block text-xs font-medium text-slate-300"
                      >
                        {msg(field)}
                        <input
                          required
                          maxLength={200}
                          value={form[field]}
                          disabled={save.isPending}
                          onChange={(event) =>
                            change(field, event.target.value)
                          }
                          className={FIELD_CLS}
                        />
                      </label>
                    ),
                  )}
                  <label className="block text-xs font-medium text-slate-300">
                    {msg("receivedAt")}
                    <input
                      required
                      type="datetime-local"
                      value={form.receivedAt}
                      disabled={save.isPending}
                      onChange={(event) =>
                        change("receivedAt", event.target.value)
                      }
                      className={FIELD_CLS}
                    />
                    <span className="mt-1 block text-[11px] text-slate-400">
                      {Intl.DateTimeFormat().resolvedOptions().timeZone}
                    </span>
                  </label>
                </div>

                {save.isError && (
                  <p
                    role="alert"
                    className="rounded-lg border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-xs text-rose-300 flex items-center justify-between gap-2"
                  >
                    <span>{msg("saveFailed")}</span>
                    <button
                      type="button"
                      className="underline font-semibold cursor-pointer"
                      onClick={() => void history.refetch()}
                    >
                      {msg("refresh")}
                    </button>
                  </p>
                )}

                <div className="flex justify-end">
                  <button
                    type="submit"
                    disabled={!valid || save.isPending}
                    className="rounded-xl bg-sky-600 hover:bg-sky-500 px-4 py-2 text-xs font-semibold text-white transition cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
                  >
                    {msg("save")}
                  </button>
                </div>
              </form>
            )}
        </>
      )}
    </section>
  );
}
