import React, { useCallback, useEffect, useState } from "react";
import { Network, RefreshCw, Send, ShieldAlert } from "lucide-react";
import { clhApi } from "../api/client";

interface OutboxRow {
  id: number;
  deliveryId: string;
  eventType: string;
  status: string;
  attemptCount: number;
  maxAttempts: number;
  lastError: string | null;
}

export const OperatorConsolePage: React.FC = () => {
  const [providers, setProviders] = useState<Array<{ id: number; code: string; nameAr: string; hisVendor: string }>>([]);
  const [payers, setPayers] = useState<Array<{ id: number; code: string; nameAr: string; payerType: string }>>([]);
  const [outbox, setOutbox] = useState<OutboxRow[]>([]);
  const [auditValid, setAuditValid] = useState<boolean | null>(null);
  const [info, setInfo] = useState<string | null>(null);

  const loadAll = useCallback(async () => {
    const [provRes, payRes, outRes, audRes] = await Promise.all([
      clhApi.get("/operator/providers"),
      clhApi.get("/operator/payers"),
      clhApi.get("/operator/outbox"),
      clhApi.get<{ valid: boolean }>("/operator/audit/verify"),
    ]);
    setProviders(provRes.data);
    setPayers(payRes.data);
    setOutbox(outRes.data);
    setAuditValid(audRes.data.valid);
  }, []);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  const handleDispatch = async () => {
    const res = await clhApi.post("/operator/outbox/dispatch");
    setInfo(
      `تمت معالجة ${res.data.processed} رسائل · تم تسليم ${res.data.delivered}`,
    );
    await loadAll();
  };

  const handleReplay = async (id: number) => {
    await clhApi.post(`/operator/outbox/${id}/replay`);
    setInfo(`تمت إعادة إرسال الرسالة #${id}`);
    await loadAll();
  };

  return (
    <div className="space-y-6">
      <div className="rounded-2xl border border-slate-800 bg-slate-900/70 p-5 flex items-center justify-between">
        <div className="flex items-center gap-3">
          <Network className="h-6 w-6 text-indigo-400" />
          <div>
            <h2 className="text-base font-bold text-slate-100">
              وحدة تحكم مشغّل غرفة المقاصة الوطنية (Clearinghouse Operator)
            </h2>
            <p className="text-xs text-slate-400">
              إدارة المنشآت والضامنين والعقود ومراقبة صندوق الصادر (Transactional Outbox & DLQ)
            </p>
          </div>
        </div>
        <div className="text-xs px-3 py-1.5 rounded-lg border border-slate-700 bg-slate-950">
          سلامة سلسلة التدقيق:{" "}
          <span className={auditValid ? "text-emerald-400 font-bold" : "text-rose-400 font-bold"}>
            {auditValid === null ? "..." : auditValid ? "سليمة (Valid)" : "تالف"}
          </span>
        </div>
      </div>

      {info && (
        <div className="rounded-xl border border-indigo-500/40 bg-indigo-950/50 px-4 py-2 text-xs text-indigo-200">
          {info}
        </div>
      )}

      <div className="grid grid-cols-1 md:grid-cols-2 gap-4 text-xs">
        <div className="rounded-2xl border border-slate-800 bg-slate-900/70 p-4">
          <h3 className="font-semibold text-slate-200 mb-2">
            مقدمو الخدمة المسجلون ({providers.length})
          </h3>
          <ul className="space-y-1.5 text-slate-300">
            {providers.map((p) => (
              <li key={p.id}>
                {p.nameAr} — <span className="font-mono text-sky-300">{p.code}</span> ({p.hisVendor})
              </li>
            ))}
          </ul>
        </div>
        <div className="rounded-2xl border border-slate-800 bg-slate-900/70 p-4">
          <h3 className="font-semibold text-slate-200 mb-2">
            الضامنون وصندوق التأمين العام ({payers.length})
          </h3>
          <ul className="space-y-1.5 text-slate-300">
            {payers.map((p) => (
              <li key={p.id}>
                {p.nameAr} — <span className="font-mono text-emerald-300">{p.code}</span> ({p.payerType})
              </li>
            ))}
          </ul>
        </div>
      </div>

      <div className="rounded-2xl border border-slate-800 bg-slate-900/70 p-5 space-y-3">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2 text-sm font-semibold text-slate-200">
            <ShieldAlert className="h-4 w-4 text-amber-400" />
            <span>طابور صندوق الصادر ({outbox.length})</span>
          </div>
          <button
            onClick={handleDispatch}
            className="inline-flex items-center gap-1.5 rounded-xl bg-indigo-600 hover:bg-indigo-500 px-3 py-1.5 text-xs font-semibold text-white"
          >
            <Send className="h-3.5 w-3.5" /> تشغيل الإرسال الآن
          </button>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-right text-xs">
            <thead className="text-slate-400 border-b border-slate-800">
              <tr>
                <th className="py-2">المعرّف</th>
                <th className="py-2">الحدث</th>
                <th className="py-2">الحالة</th>
                <th className="py-2">المحاولات</th>
                <th className="py-2">إجراء</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-800/70">
              {outbox.map((row) => (
                <tr key={row.id}>
                  <td className="py-2 font-mono">{row.deliveryId.slice(0, 8)}...</td>
                  <td className="py-2">{row.eventType}</td>
                  <td className="py-2">{row.status}</td>
                  <td className="py-2">
                    {row.attemptCount}/{row.maxAttempts}
                  </td>
                  <td className="py-2">
                    {row.status === "DEAD_LETTER" && (
                      <button
                        onClick={() => handleReplay(row.id)}
                        className="inline-flex items-center gap-1 rounded-lg bg-amber-600 px-2 py-1 text-white"
                      >
                        <RefreshCw className="h-3 w-3" /> إعادة إرسال
                      </button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
};
