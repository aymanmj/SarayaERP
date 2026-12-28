import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { isAxiosError } from "axios";
import { useTranslation } from "react-i18next";
import { apiClient } from "../../api/apiClient";

type Findings = {
  id: number;
  status: "SUBMITTED" | "RESOLVED" | "ESCALATED";
  countedRemaining: string;
  countReference: string;
  findings: string;
  movementIds: number[];
  submittedById: number;
  reviewedById: number | null;
  decisionNote: string | null;
};

type History = {
  records: Findings[];
  version: number;
  nextBefore: number | null;
  movements: {
    id: number;
    type: string;
    quantity: string;
    referenceType: string | null;
    createdAt: string;
  }[];
};

type Form =
  | {
      kind: "submit";
      requestId: string;
      version: number;
      movementIds: number[];
    }
  | { kind: "review"; id: number; decision: "RESOLVE" | "ESCALATE" };

const empty = {
  countedRemaining: "",
  countReference: "",
  findings: "",
  note: "",
};

const FIELD_CLS =
  "mt-1 block w-full rounded-xl border border-slate-700 bg-slate-800 px-3 py-2 text-xs text-slate-100 outline-none focus:border-sky-500 focus:ring-2 focus:ring-sky-500/30 transition disabled:opacity-60";

export function RecallDisposalInvestigation({
  path,
  recallKey,
  canSubmit,
  canReview,
  actorId,
  onClose,
}: {
  path: string;
  recallKey: readonly unknown[];
  canSubmit: boolean;
  canReview: boolean;
  actorId: number;
  onClose: () => void;
}) {
  const { t, i18n } = useTranslation();
  const client = useQueryClient();
  const [cursors, setCursors] = useState<number[]>([]);
  const [form, setForm] = useState<Form | null>(null);
  const [fields, setFields] = useState(empty);

  const msg = (key: string) =>
    t(`inventory.recall.disposal.investigation.${key}`);
  const query = useQuery({
    queryKey: [...recallKey, "investigation", path, cursors.at(-1)],
    queryFn: async () =>
      (
        await apiClient.get<History>(path, {
          params: { before: cursors.at(-1) },
        })
      ).data,
    gcTime: 0,
    refetchOnWindowFocus: false,
  });

  const save = useMutation({
    mutationFn: async (action: Form): Promise<void> => {
      if (action.kind === "review") {
        await apiClient.post(`${path}/${action.id}/review`, {
          decision: action.decision,
          note: fields.note.trim(),
        });
        return;
      }
      await apiClient.post(path, {
        requestId: action.requestId,
        version: action.version,
        movementIds: action.movementIds,
        countedRemaining: fields.countedRemaining,
        countReference: fields.countReference.trim(),
        findings: fields.findings.trim(),
      });
    },
    onSuccess: async () => {
      setForm(null);
      setCursors([]);
      await client.invalidateQueries({ queryKey: recallKey });
    },
  });

  const data = query.data;
  const open = (action: Form) => {
    save.reset();
    setFields(empty);
    setForm(action);
  };
  const edit = (key: keyof typeof fields, value: string) => {
    setFields((previous) => ({ ...previous, [key]: value }));
    if (form?.kind === "submit") {
      setForm({ ...form, requestId: crypto.randomUUID() });
    }
  };

  const error =
    isAxiosError<{ message?: string }>(save.error) &&
    [400, 409].includes(save.error.response?.status ?? 0) &&
    typeof save.error.response?.data?.message === "string"
      ? save.error.response.data.message
      : t("inventory.recall.saveFailed");

  return (
    <section className="mt-3 space-y-3 rounded-xl border border-slate-700 bg-slate-900 p-4 text-xs">
      <div className="flex items-center justify-between gap-2 pb-2 border-b border-slate-800">
        <h6 className="font-bold text-slate-100">{msg("title")}</h6>
        <button
          type="button"
          disabled={save.isPending}
          className="rounded-lg border border-slate-700 bg-slate-800 hover:bg-slate-700 px-2.5 py-1 text-xs font-semibold text-slate-200 transition cursor-pointer disabled:opacity-50"
          onClick={onClose}
        >
          {t("common.close")}
        </button>
      </div>

      {query.isPending && (
        <p role="status" className="text-slate-400">
          {t("inventory.recall.loading")}
        </p>
      )}
      {query.isError && (
        <p
          role="alert"
          className="rounded-lg border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-rose-300 flex items-center justify-between gap-2"
        >
          <span>{t("inventory.recall.loadFailed")}</span>
          <button
            type="button"
            className="underline font-semibold cursor-pointer"
            onClick={() => void query.refetch()}
          >
            {t("inventory.recall.refresh")}
          </button>
        </p>
      )}

      {data && (
        <>
          <details
            open={form?.kind === "submit" || undefined}
            className="rounded-xl border border-slate-800 bg-slate-950/40 p-3 text-slate-300"
          >
            <summary className="cursor-pointer font-semibold text-slate-200">
              {msg("movements")}
            </summary>
            {data.movements.length === 0 && (
              <p className="mt-2 text-slate-400">
                {t("inventory.recall.noMovements")}
              </p>
            )}
            <ul className="mt-2 divide-y divide-slate-800">
              {data.movements.map((movement) => (
                <li key={movement.id} className="py-1.5">
                  <bdi className="font-mono">
                    #{movement.id} · {movement.quantity} ·{" "}
                    {new Date(movement.createdAt).toLocaleString(i18n.language)}
                  </bdi>
                  {" · "}
                  {movement.referenceType
                    ? t(
                        `inventory.recall.types.${movement.referenceType}`,
                        movement.referenceType,
                      )
                    : msg(movement.type)}
                </li>
              ))}
            </ul>
          </details>

          {canSubmit &&
            !form &&
            cursors.length === 0 &&
            data.records[0]?.status !== "SUBMITTED" && (
              <button
                type="button"
                className="inline-flex items-center rounded-lg border border-sky-500/30 bg-sky-500/10 px-3 py-1.5 text-xs font-semibold text-sky-400 hover:bg-sky-500/20 transition cursor-pointer"
                onClick={() =>
                  open({
                    kind: "submit",
                    requestId: crypto.randomUUID(),
                    version: data.version,
                    movementIds: data.movements.map(({ id }) => id),
                  })
                }
              >
                {msg("submit")}
              </button>
            )}

          {data.records.map((record) => (
            <article
              key={record.id}
              className="space-y-1.5 rounded-xl border border-slate-800 bg-slate-950/40 p-3"
            >
              <p className="font-semibold text-slate-100">
                <bdi className="font-mono text-sky-400">#{record.id}</bdi> ·{" "}
                <span className="inline-flex items-center rounded-md border border-slate-700 bg-slate-800 px-2 py-0.5 text-[11px]">
                  {msg(record.status)}
                </span>{" "}
                · {msg("countedRemaining")}{" "}
                <bdi className="font-mono">{record.countedRemaining}</bdi>
              </p>
              <p className="text-slate-300">
                {msg("reference")} <bdi>{record.countReference}</bdi>
              </p>
              <p className="whitespace-pre-wrap text-slate-300">
                {record.findings}
              </p>
              <p className="text-slate-400">
                {msg("reviewedMovements")}{" "}
                <bdi className="font-mono">
                  {record.movementIds.length
                    ? record.movementIds.map((id) => `#${id}`).join(" · ")
                    : "—"}
                </bdi>
              </p>
              {record.reviewedById && (
                <p className="text-slate-300 border-t border-slate-800 pt-1.5">
                  {msg("reviewer")} <bdi>#{record.reviewedById}</bdi> ·{" "}
                  {record.decisionNote}
                </p>
              )}
              {canReview &&
                record.status === "SUBMITTED" &&
                actorId !== record.submittedById &&
                !form && (
                  <div className="flex gap-2 pt-1">
                    {(["RESOLVE", "ESCALATE"] as const).map((decision) => (
                      <button
                        type="button"
                        key={decision}
                        className={
                          decision === "RESOLVE"
                            ? "rounded-lg bg-emerald-600 hover:bg-emerald-500 px-3 py-1 text-xs font-semibold text-white transition cursor-pointer"
                            : "rounded-lg border border-rose-500/30 bg-rose-600/15 hover:bg-rose-600/25 px-3 py-1 text-xs font-semibold text-rose-400 transition cursor-pointer"
                        }
                        onClick={() =>
                          open({ kind: "review", id: record.id, decision })
                        }
                      >
                        {msg(decision)}
                      </button>
                    ))}
                  </div>
                )}
            </article>
          ))}

          {!form && (cursors.length > 0 || data.nextBefore !== null) && (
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
                  className="rounded-lg border border-slate-700 bg-slate-800 hover:bg-slate-700 px-3 py-1 text-xs font-semibold text-slate-200 transition cursor-pointer"
                  onClick={() =>
                    setCursors((items) => [...items, data.nextBefore!])
                  }
                >
                  {msg("older")}
                </button>
              )}
            </div>
          )}
        </>
      )}

      {form && (
        <form
          className="space-y-3 rounded-xl border border-sky-500/30 bg-slate-950/50 p-3.5"
          onSubmit={(event) => {
            event.preventDefault();
            if (!save.isPending) save.mutate(form);
          }}
        >
          <fieldset disabled={save.isPending} className="space-y-3">
            {form.kind === "submit" ? (
              <>
                <label className="block font-medium text-slate-300">
                  {msg("countedRemaining")}
                  <input
                    className={`${FIELD_CLS} font-mono tabular-nums`}
                    inputMode="decimal"
                    required
                    pattern="(0|[1-9][0-9]{0,14})([.][0-9]{1,3})?"
                    value={fields.countedRemaining}
                    onChange={(event) =>
                      edit("countedRemaining", event.target.value)
                    }
                  />
                </label>
                <label className="block font-medium text-slate-300">
                  {msg("reference")}
                  <input
                    className={FIELD_CLS}
                    required
                    minLength={3}
                    maxLength={200}
                    value={fields.countReference}
                    onChange={(event) =>
                      edit("countReference", event.target.value)
                    }
                  />
                </label>
                <label className="block font-medium text-slate-300">
                  {msg("findings")}
                  <textarea
                    className={FIELD_CLS}
                    required
                    rows={3}
                    minLength={10}
                    maxLength={2000}
                    value={fields.findings}
                    onChange={(event) => edit("findings", event.target.value)}
                  />
                </label>
              </>
            ) : (
              <label className="block font-medium text-slate-300">
                {msg("decisionNote")} <bdi>#{form.id}</bdi>
                <textarea
                  className={FIELD_CLS}
                  required
                  rows={3}
                  minLength={5}
                  maxLength={1000}
                  value={fields.note}
                  onChange={(event) => edit("note", event.target.value)}
                />
              </label>
            )}
            <div className="flex items-center justify-end gap-2">
              <button
                type="button"
                className="rounded-xl border border-slate-700 bg-slate-800 hover:bg-slate-700 px-3.5 py-1.5 text-xs font-semibold text-slate-200 transition cursor-pointer"
                onClick={() => {
                  setForm(null);
                  void query.refetch();
                }}
              >
                {t("common.cancel")}
              </button>
              <button
                type="submit"
                className="rounded-xl bg-sky-600 hover:bg-sky-500 px-4 py-1.5 text-xs font-semibold text-white transition cursor-pointer"
              >
                {msg(form.kind === "submit" ? "submit" : form.decision)}
              </button>
            </div>
          </fieldset>
          {save.isError && (
            <p
              role="alert"
              className="rounded-lg border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-rose-300"
            >
              {error}
            </p>
          )}
        </form>
      )}
    </section>
  );
}
