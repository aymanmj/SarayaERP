import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { apiClient } from "../../api/apiClient";

export type ContactAudience = "PATIENT" | "DEPARTMENT";
export type ContactOutcome = "ATTEMPTED" | "NOTIFIED" | "RESOLVED";
type ContactChannel =
  | "PHONE"
  | "IN_PERSON"
  | "SECURE_MESSAGE"
  | "INTERNAL_HANDOFF";
type History = {
  records: {
    id: number;
    movementId: number;
    outcome: ContactOutcome;
    channel: ContactChannel;
    note: string;
    recordedAt: string;
    recordedById: number;
  }[];
  nextBefore: number | null;
};

const FIELD_CLS =
  "mt-1 block w-full rounded-xl border border-slate-700 bg-slate-800 px-3 py-2 text-xs text-slate-100 outline-none focus:border-sky-500 focus:ring-2 focus:ring-sky-500/30 transition disabled:opacity-60";

export function RecallContactHistory({
  stockId,
  movementId,
  audience,
  recallKey,
  onClose,
}: {
  stockId: number;
  movementId: number;
  audience: ContactAudience;
  recallKey: readonly unknown[];
  onClose: () => void;
}) {
  const { t, i18n } = useTranslation();
  const client = useQueryClient();
  const [cursors, setCursors] = useState<number[]>([]);
  const [note, setNote] = useState("");
  const [channel, setChannel] = useState<ContactChannel>();
  const [chosenOutcome, setChosenOutcome] = useState<ContactOutcome>();
  const [requestId, setRequestId] = useState(() => crypto.randomUUID());

  const path = `/inventory/stock/${stockId}/recall-contacts/${movementId}`;
  const msg = (key: string) => t(`inventory.recall.contact.${key}`);
  const history = useQuery({
    queryKey: [...recallKey, "contacts", movementId, audience, cursors.at(-1)],
    queryFn: async () =>
      (
        await apiClient.get<History>(path, {
          params: { audience, before: cursors.at(-1) },
        })
      ).data,
    gcTime: 0,
    retry: false,
    refetchOnWindowFocus: false,
  });

  const previous = history.data?.records[0]?.outcome;
  const outcomes: ContactOutcome[] =
    previous === "RESOLVED"
      ? []
      : previous === "NOTIFIED"
        ? ["RESOLVED"]
        : ["ATTEMPTED", "NOTIFIED"];
  const outcome =
    chosenOutcome && outcomes.includes(chosenOutcome)
      ? chosenOutcome
      : undefined;
  const channels: ContactChannel[] = ["PHONE", "IN_PERSON", "SECURE_MESSAGE"];
  if (audience === "DEPARTMENT") channels.push("INTERNAL_HANDOFF");

  const save = useMutation({
    mutationFn: () =>
      apiClient.post(path, {
        audience,
        outcome,
        channel,
        note: note.trim(),
        requestId,
      }),
    onSuccess: async () => {
      setNote("");
      setChosenOutcome(undefined);
      setChannel(undefined);
      setRequestId(crypto.randomUUID());
      await client.invalidateQueries({ queryKey: recallKey });
    },
  });

  return (
    <section className="mt-3 space-y-3 rounded-xl border border-slate-700 bg-slate-900 p-4">
      <div className="flex items-center justify-between gap-2 pb-2 border-b border-slate-800">
        <h6 className="font-bold text-xs text-slate-100">{msg(audience)}</h6>
        <button
          type="button"
          disabled={save.isPending}
          className="rounded-lg border border-slate-700 bg-slate-800 hover:bg-slate-700 px-2.5 py-1 text-xs font-semibold text-slate-200 transition cursor-pointer disabled:opacity-50"
          onClick={onClose}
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

      {history.data && (
        <>
          {!history.data.records.length && (
            <p className="text-xs text-slate-400">{msg("empty")}</p>
          )}
          <ol className="divide-y divide-slate-800 text-xs">
            {history.data.records.map((entry) => (
              <li key={entry.id} className="py-2.5 space-y-1">
                <p className="font-medium text-slate-200">
                  {msg(`outcomes.${entry.outcome}`)} ·{" "}
                  {msg(`channels.${entry.channel}`)} ·{" "}
                  <bdi className="font-mono text-slate-400">
                    {new Date(entry.recordedAt).toLocaleString(i18n.language)}
                  </bdi>
                </p>
                <p className="text-slate-400">
                  {msg("actor")} <bdi>#{entry.recordedById}</bdi> ·{" "}
                  {msg("movement")} <bdi>#{entry.movementId}</bdi>
                </p>
                <bdi className="block break-words text-slate-300">
                  {entry.note}
                </bdi>
              </li>
            ))}
          </ol>

          {(cursors.length > 0 || history.data.nextBefore !== null) && (
            <div className="flex gap-2">
              {cursors.length > 0 && (
                <button
                  type="button"
                  className="rounded-lg border border-slate-700 bg-slate-800 hover:bg-slate-700 px-3 py-1 text-xs font-semibold text-slate-200 transition cursor-pointer"
                  onClick={() => setCursors((current) => current.slice(0, -1))}
                >
                  {t("inventory.recall.previous")}
                </button>
              )}
              {history.data.nextBefore !== null && (
                <button
                  type="button"
                  disabled={save.isPending}
                  className="rounded-lg border border-slate-700 bg-slate-800 hover:bg-slate-700 px-3 py-1 text-xs font-semibold text-slate-200 transition cursor-pointer disabled:opacity-50"
                  onClick={() =>
                    setCursors((current) => [
                      ...current,
                      history.data.nextBefore!,
                    ])
                  }
                >
                  {msg("older")}
                </button>
              )}
            </div>
          )}

          {cursors.length === 0 && outcomes.length > 0 && (
            <form
              className="space-y-3 pt-2 border-t border-slate-800"
              onSubmit={(event) => {
                event.preventDefault();
                if (
                  outcome &&
                  channel &&
                  note.trim().length >= 5 &&
                  !save.isPending
                ) {
                  save.mutate();
                }
              }}
            >
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <label className="block text-xs font-medium text-slate-300">
                  {msg("outcome")}
                  <select
                    required
                    value={outcome ?? ""}
                    disabled={save.isPending}
                    className={FIELD_CLS}
                    onChange={(event) => {
                      setChosenOutcome(event.target.value as ContactOutcome);
                      setRequestId(crypto.randomUUID());
                    }}
                  >
                    <option value="" disabled>
                      {msg("select")}
                    </option>
                    {outcomes.map((option) => (
                      <option key={option} value={option}>
                        {msg(`outcomes.${option}`)}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="block text-xs font-medium text-slate-300">
                  {msg("channel")}
                  <select
                    required
                    value={channel ?? ""}
                    disabled={save.isPending}
                    className={FIELD_CLS}
                    onChange={(event) => {
                      setChannel(event.target.value as ContactChannel);
                      setRequestId(crypto.randomUUID());
                    }}
                  >
                    <option value="" disabled>
                      {msg("select")}
                    </option>
                    {channels.map((option) => (
                      <option key={option} value={option}>
                        {msg(`channels.${option}`)}
                      </option>
                    ))}
                  </select>
                </label>
              </div>

              <label className="block text-xs font-medium text-slate-300">
                {msg("note")}
                <textarea
                  required
                  minLength={5}
                  maxLength={1000}
                  rows={2}
                  disabled={save.isPending}
                  value={note}
                  className={FIELD_CLS}
                  onChange={(event) => {
                    setNote(event.target.value);
                    setRequestId(crypto.randomUUID());
                  }}
                />
              </label>

              {audience === "DEPARTMENT" && (
                <p className="text-xs text-slate-400">
                  {msg("departmentPrivacy")}
                </p>
              )}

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
                  disabled={
                    save.isPending ||
                    !outcome ||
                    !channel ||
                    note.trim().length < 5
                  }
                  className="rounded-xl bg-sky-600 hover:bg-sky-500 px-4 py-2 text-xs font-semibold text-white transition cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
                >
                  {msg("record")}
                </button>
              </div>
            </form>
          )}
        </>
      )}
    </section>
  );
}
