import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { AlertTriangle, X } from "lucide-react";
import { apiClient } from "../../api/apiClient";
import { useAuth } from "../../hooks/useAuth";
import {
  RecallContactHistory,
  type ContactAudience,
  type ContactOutcome,
} from "./RecallContactHistory";
import { RecallSupplierReceipts } from "./RecallSupplierReceipts";
import { RecallDisposals } from "./RecallDisposals";

type StockRow = {
  id: number;
  version: number;
  quantity: string;
  warehouse: { name: string };
  isolationCurrent: boolean;
  unverifiedQuantity: string;
  latestIsolation: {
    id: number;
    isolatedQuantity: string;
    location: string;
    reason: string;
    recordedAt: string;
  } | null;
};

type Followup = {
  batchNumber: string;
  reason: string;
  recalledAt: string;
  canViewPatientIdentity: boolean;
  stocks: StockRow[];
  movements: {
    id: number;
    createdAt: string;
    quantity: string;
    referenceType: string | null;
    referenceId: number | null;
    sourceWarehouse: string | null;
    targetWarehouse: string | null;
    department: string | null;
    transferStatus: string | null;
    linked: boolean;
    patient: string | null;
    mrn: string | null;
    canContactPatient: boolean;
    canContactDepartment: boolean;
    patientOutcome: ContactOutcome | null;
    departmentOutcome: ContactOutcome | null;
    canRecordSupplierReceipt: boolean;
  }[];
  nextBefore: number | null;
};

const FIELD_CLS =
  "mt-1 block w-full rounded-xl border border-slate-700 bg-slate-800 px-3 py-2 text-sm text-slate-100 outline-none focus:border-sky-500 focus:ring-2 focus:ring-sky-500/30 transition disabled:opacity-60";

const PILL_BTN =
  "inline-flex items-center rounded-lg border border-sky-500/30 bg-sky-500/10 px-2.5 py-1 text-xs font-semibold text-sky-400 hover:bg-sky-500/20 transition cursor-pointer disabled:opacity-50";

export function RecallFollowupPanel({
  stockId,
  onClose,
}: {
  stockId: number;
  onClose: () => void;
}) {
  const { t, i18n } = useTranslation();
  const { user, hasPermission } = useAuth();
  const client = useQueryClient();
  const [cursors, setCursors] = useState<number[]>([]);
  const [contact, setContact] = useState<{
    movementId: number;
    audience: ContactAudience;
  } | null>(null);
  const [supplierMovement, setSupplierMovement] = useState<number | null>(null);
  const [disposalStock, setDisposalStock] = useState<number | null>(null);
  const [draft, setDraft] = useState<{
    stock: StockRow;
    isolatedQuantity: string;
    location: string;
    reason: string;
    requestId: string;
  } | null>(null);

  const canReadPatient =
    hasPermission("patients:view") ||
    user?.permissions.includes("ADMIN_FULL_ACCESS") === true;
  const baseKey = [
    "inventory-recall",
    user?.hospitalId,
    user?.id,
    canReadPatient,
    stockId,
  ];

  const query = useQuery({
    queryKey: [...baseKey, cursors.at(-1)],
    queryFn: async () =>
      (
        await apiClient.get<Followup>(
          `/inventory/stock/${stockId}/recall-followup`,
          {
            params: { before: cursors.at(-1) },
          },
        )
      ).data,
    gcTime: 0,
    retry: false,
    refetchOnWindowFocus: false,
  });

  const record = useMutation({
    mutationFn: () => {
      if (!draft) throw new Error("No isolation evidence");
      return apiClient.post(
        `/inventory/stock/${draft.stock.id}/recall-isolation`,
        {
          stockVersion: draft.stock.version,
          isolatedQuantity: draft.isolatedQuantity,
          location: draft.location.trim(),
          reason: draft.reason.trim(),
          requestId: draft.requestId,
        },
      );
    },
    onSuccess: async () => {
      setDraft(null);
      await client.invalidateQueries({ queryKey: baseKey });
    },
  });

  const data = query.data;
  const msg = (key: string) => t(`inventory.recall.${key}`);
  const typeLabel = (value: string | null) =>
    value ? t(`inventory.recall.types.${value}`, value) : "—";
  const localDate = (value: string) =>
    new Date(value).toLocaleString(i18n.language);

  return (
    <section className="saraya-card mb-4 space-y-5 rounded-2xl border border-amber-500/40 bg-slate-900 p-5 shadow-sm">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-3 pb-3 border-b border-slate-800">
        <div className="flex items-center gap-3">
          <div className="p-2 rounded-xl bg-amber-500/15 text-amber-400 border border-amber-500/30">
            <AlertTriangle className="h-5 w-5" />
          </div>
          <h4 className="font-bold text-base text-slate-100">
            {msg("title")}{" "}
            {data && (
              <bdi className="ms-1 inline-flex items-center rounded-lg border border-amber-500/30 bg-amber-500/10 px-2 py-0.5 font-mono text-xs text-amber-400">
                {data.batchNumber}
              </bdi>
            )}
          </h4>
        </div>
        <button
          type="button"
          onClick={onClose}
          disabled={record.isPending}
          className="inline-flex items-center gap-1.5 rounded-xl border border-slate-700 bg-slate-800 hover:bg-slate-700 px-3 py-1.5 text-xs font-semibold text-slate-200 transition cursor-pointer disabled:opacity-50"
        >
          <X className="h-3.5 w-3.5" />
          {t("common.close", "إغلاق")}
        </button>
      </div>

      {query.isPending && (
        <p role="status" className="text-sm text-slate-400">
          {msg("loading")}
        </p>
      )}
      {query.isError && (
        <p
          role="alert"
          className="rounded-xl border border-rose-500/30 bg-rose-500/10 px-4 py-2.5 text-sm text-rose-300 flex flex-wrap items-center justify-between gap-2"
        >
          <span>{msg("loadFailed")}</span>
          <button
            type="button"
            onClick={() => void query.refetch()}
            className="rounded-lg border border-rose-500/40 bg-slate-900 px-3 py-1 text-xs font-semibold text-rose-300 hover:bg-rose-500/15 transition cursor-pointer"
          >
            {msg("refresh")}
          </button>
        </p>
      )}

      {data && (
        <>
          <p className="rounded-xl border border-slate-800 bg-slate-950/40 px-3.5 py-2.5 text-sm text-slate-300">
            <span className="font-mono text-xs text-slate-400">
              {localDate(data.recalledAt)}
            </span>{" "}
            · <bdi>{data.reason}</bdi>
          </p>

          {/* Isolation Balances */}
          <div className="space-y-2.5">
            <h5 className="font-bold text-sm text-slate-200">
              {msg("isolation")}
            </h5>
            <ul className="space-y-2.5 text-sm">
              {data.stocks.map((stock) => (
                <li
                  key={stock.id}
                  className="rounded-xl border border-slate-800 bg-slate-950/40 p-3.5 space-y-2"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <p className="text-slate-200">
                      <span className="font-semibold">
                        {stock.warehouse.name}
                      </span>{" "}
                      · {msg("onHand")}{" "}
                      <bdi className="font-mono text-sky-400 tabular-nums">
                        {stock.quantity}
                      </bdi>
                      {stock.unverifiedQuantity !== "0" && (
                        <>
                          {" "}
                          · {msg("unverified")}{" "}
                          <bdi className="font-mono text-amber-400 tabular-nums">
                            {stock.unverifiedQuantity}
                          </bdi>
                        </>
                      )}
                    </p>
                    <button
                      type="button"
                      disabled={record.isPending}
                      className={PILL_BTN}
                      onClick={() => {
                        record.reset();
                        setDraft({
                          stock,
                          isolatedQuantity: "",
                          location: "",
                          reason: "",
                          requestId: crypto.randomUUID(),
                        });
                      }}
                    >
                      {msg("recordIsolation")}
                    </button>
                  </div>

                  {stock.latestIsolation && (
                    <p className="text-xs text-slate-400 rounded-lg border border-slate-800 bg-slate-900/60 px-3 py-2">
                      {msg("isolated")}{" "}
                      <bdi className="font-mono text-slate-200">
                        {stock.latestIsolation.isolatedQuantity}
                      </bdi>{" "}
                      · <bdi>{stock.latestIsolation.location}</bdi> ·{" "}
                      {localDate(stock.latestIsolation.recordedAt)}
                      {!stock.isolationCurrent && (
                        <span className="ms-2 inline-flex items-center rounded-md border border-amber-500/30 bg-amber-500/15 px-2 py-0.5 text-[11px] font-semibold text-amber-400">
                          {msg("stale")}
                        </span>
                      )}
                      <bdi className="block mt-1 text-slate-300">
                        {stock.latestIsolation.reason}
                      </bdi>
                    </p>
                  )}

                  <div className="pt-1">
                    <button
                      type="button"
                      className="inline-flex items-center rounded-lg border border-slate-700 bg-slate-800 hover:bg-slate-700 px-3 py-1 text-xs font-semibold text-slate-200 transition cursor-pointer"
                      aria-expanded={disposalStock === stock.id}
                      onClick={() =>
                        setDisposalStock(
                          disposalStock === stock.id ? null : stock.id,
                        )
                      }
                    >
                      {msg("disposal.title")}
                    </button>
                  </div>

                  {disposalStock === stock.id && (
                    <RecallDisposals
                      key={stock.id}
                      stockId={stock.id}
                      recallKey={baseKey}
                      isolationId={
                        stock.isolationCurrent
                          ? stock.latestIsolation?.id ?? null
                          : null
                      }
                    />
                  )}
                </li>
              ))}
            </ul>
          </div>

          {/* Record Isolation Form */}
          {draft && (
            <form
              className="space-y-3 rounded-xl border border-sky-500/30 bg-slate-950/50 p-4 text-sm"
              onSubmit={(event) => {
                event.preventDefault();
                if (
                  !record.isPending &&
                  draft.location.trim().length >= 2 &&
                  draft.reason.trim().length >= 5
                ) {
                  record.mutate();
                }
              }}
            >
              <p className="font-bold text-slate-100">
                {msg("recordIsolation")} · {draft.stock.warehouse.name}
              </p>
              <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                <label className="block text-xs font-medium text-slate-300">
                  {msg("isolated")}
                  <input
                    className={`${FIELD_CLS} font-mono tabular-nums`}
                    required
                    inputMode="decimal"
                    pattern="(0|[1-9][0-9]{0,14})([.][0-9]{1,3})?"
                    disabled={record.isPending}
                    value={draft.isolatedQuantity}
                    onChange={(event) =>
                      setDraft({
                        ...draft,
                        isolatedQuantity: event.target.value,
                        requestId: crypto.randomUUID(),
                      })
                    }
                  />
                </label>
                {(["location", "reason"] as const).map((field) => (
                  <label
                    key={field}
                    className="block text-xs font-medium text-slate-300"
                  >
                    {msg(field)}
                    <input
                      className={FIELD_CLS}
                      required
                      minLength={field === "location" ? 2 : 5}
                      maxLength={field === "location" ? 200 : 1000}
                      disabled={record.isPending}
                      value={draft[field]}
                      onChange={(event) =>
                        setDraft({
                          ...draft,
                          [field]: event.target.value,
                          requestId: crypto.randomUUID(),
                        })
                      }
                    />
                  </label>
                ))}
              </div>
              {record.isError && (
                <p
                  role="alert"
                  className="rounded-lg border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-xs text-rose-300 flex flex-wrap items-center justify-between gap-2"
                >
                  <span>{msg("saveFailed")}</span>
                  <button
                    type="button"
                    className="underline font-semibold cursor-pointer"
                    onClick={() => {
                      setDraft(null);
                      void query.refetch();
                    }}
                  >
                    {msg("refresh")}
                  </button>
                </p>
              )}
              <div className="flex items-center justify-end gap-2">
                <button
                  type="button"
                  disabled={record.isPending}
                  onClick={() => setDraft(null)}
                  className="rounded-xl border border-slate-700 bg-slate-800 hover:bg-slate-700 px-4 py-2 text-xs font-semibold text-slate-200 transition cursor-pointer disabled:opacity-50"
                >
                  {t("common.cancel")}
                </button>
                <button
                  type="submit"
                  disabled={record.isPending}
                  className="rounded-xl bg-sky-600 hover:bg-sky-500 px-4 py-2 text-xs font-semibold text-white transition cursor-pointer disabled:opacity-50"
                >
                  {t("common.save")}
                </button>
              </div>
            </form>
          )}

          {/* Movements History */}
          <div className="space-y-2.5">
            <h5 className="font-bold text-sm text-slate-200">
              {msg("movements")}
            </h5>
            {!data.canViewPatientIdentity && (
              <p className="rounded-xl border border-slate-800 bg-slate-950/40 px-3.5 py-2 text-xs text-slate-400">
                {msg("identityRestricted")}
              </p>
            )}
            {data.movements.length === 0 && (
              <p className="rounded-xl border border-dashed border-slate-700 px-4 py-6 text-center text-xs text-slate-400">
                {msg("noMovements")}
              </p>
            )}
            <ul className="space-y-2.5 text-sm">
              {data.movements.map((movement) => (
                <li
                  key={movement.id}
                  className="rounded-xl border border-slate-800 bg-slate-950/40 p-3.5 space-y-2"
                >
                  <p className="text-slate-200">
                    <span className="font-mono text-xs text-slate-400">
                      {localDate(movement.createdAt)}
                    </span>{" "}
                    · {typeLabel(movement.referenceType)}{" "}
                    <bdi className="font-mono text-sky-400">
                      #{movement.referenceId ?? movement.id}
                    </bdi>{" "}
                    ·{" "}
                    <bdi className="font-mono font-semibold tabular-nums">
                      {movement.quantity}
                    </bdi>
                  </p>
                  <p className="text-xs text-slate-400">
                    {[
                      movement.sourceWarehouse,
                      movement.targetWarehouse,
                      movement.department,
                      movement.transferStatus &&
                        t(
                          `inventory.recall.transfer.${movement.transferStatus}`,
                          movement.transferStatus,
                        ),
                    ]
                      .filter(Boolean)
                      .join(" · ")}
                  </p>
                  {movement.patient && (
                    <p className="text-xs font-medium text-slate-200">
                      <bdi>
                        {movement.patient} · {movement.mrn}
                      </bdi>
                    </p>
                  )}
                  {!movement.linked && (
                    <p className="text-xs font-medium text-amber-400">
                      {msg("unlinked")}
                    </p>
                  )}
                  <div className="flex flex-wrap gap-2 pt-1">
                    {movement.canContactPatient && (
                      <button
                        type="button"
                        className={PILL_BTN}
                        onClick={() =>
                          setContact({
                            movementId: movement.id,
                            audience: "PATIENT",
                          })
                        }
                      >
                        {msg("contact.PATIENT")} ·{" "}
                        {msg(
                          `contact.outcomes.${movement.patientOutcome ?? "PENDING"}`,
                        )}
                      </button>
                    )}
                    {movement.canContactDepartment && (
                      <button
                        type="button"
                        className={PILL_BTN}
                        onClick={() =>
                          setContact({
                            movementId: movement.id,
                            audience: "DEPARTMENT",
                          })
                        }
                      >
                        {msg("contact.DEPARTMENT")} ·{" "}
                        {msg(
                          `contact.outcomes.${movement.departmentOutcome ?? "PENDING"}`,
                        )}
                      </button>
                    )}
                    {movement.canRecordSupplierReceipt && (
                      <button
                        type="button"
                        className={PILL_BTN}
                        onClick={() => setSupplierMovement(movement.id)}
                      >
                        {msg("supplierReceipt.title")}
                      </button>
                    )}
                  </div>
                  {contact?.movementId === movement.id &&
                    (contact.audience === "DEPARTMENT"
                      ? movement.canContactDepartment
                      : movement.canContactPatient) && (
                      <RecallContactHistory
                        key={`${contact.movementId}:${contact.audience}`}
                        stockId={stockId}
                        movementId={movement.id}
                        audience={contact.audience}
                        recallKey={baseKey}
                        onClose={() => setContact(null)}
                      />
                    )}
                  {supplierMovement === movement.id &&
                    movement.canRecordSupplierReceipt && (
                      <RecallSupplierReceipts
                        stockId={stockId}
                        movementId={movement.id}
                        recallKey={baseKey}
                        onClose={() => setSupplierMovement(null)}
                      />
                    )}
                </li>
              ))}
            </ul>
          </div>

          {(cursors.length > 0 || data.nextBefore !== null) && (
            <div className="flex items-center gap-2 pt-2 border-t border-slate-800">
              {cursors.length > 0 && (
                <button
                  type="button"
                  className="rounded-xl border border-slate-700 bg-slate-800 hover:bg-slate-700 px-3.5 py-1.5 text-xs font-semibold text-slate-200 transition cursor-pointer"
                  onClick={() => {
                    setContact(null);
                    setSupplierMovement(null);
                    setCursors((current) => current.slice(0, -1));
                  }}
                >
                  {msg("previous")}
                </button>
              )}
              {data.nextBefore !== null && (
                <button
                  type="button"
                  className="rounded-xl border border-slate-700 bg-slate-800 hover:bg-slate-700 px-3.5 py-1.5 text-xs font-semibold text-slate-200 transition cursor-pointer"
                  onClick={() => {
                    setContact(null);
                    setSupplierMovement(null);
                    setCursors((current) => [...current, data.nextBefore!]);
                  }}
                >
                  {msg("older")}
                </button>
              )}
            </div>
          )}
        </>
      )}
    </section>
  );
}
