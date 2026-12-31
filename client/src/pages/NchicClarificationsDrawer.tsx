import React, { useCallback, useEffect, useState } from "react";
import { apiClient } from "../api/apiClient";
import { toast } from "sonner";
import {
  CheckCircle2,
  Clock,
  FileText,
  Loader2,
  MessageSquareMore,
  Paperclip,
  RefreshCw,
  Send,
  X,
} from "lucide-react";

type CommStatus = "OPEN" | "RESPONDED" | "CLOSED";
type FilterStatus = "OPEN" | "RESPONDED" | "CLOSED" | "ALL";

export type NchicCommunicationItem = {
  id: number;
  communicationNumber: string;
  status: CommStatus;
  targetType: string;
  category: string;
  questionText: string;
  responseText?: string | null;
  dueAt?: string | null;
  respondedAt?: string | null;
  createdAt: string;
  payer?: { id: number; code: string; nameAr: string } | null;
  preAuthCase?: { id: number; caseNumber: string } | null;
  claimEnvelope?: {
    id: number;
    claimNumber: string;
    externalClaimId?: string | null;
  } | null;
  appeal?: { id: number; appealNumber: string } | null;
  localMatch?: {
    entity: "PreAuthorization" | "Claim";
    entityId: number;
    reference: string;
  } | null;
};

type EncodedAttachment = {
  filename: string;
  contentType: "application/pdf" | "image/png" | "image/jpeg";
  contentBase64: string;
};

const ALLOWED_TYPES = new Set([
  "application/pdf",
  "image/png",
  "image/jpeg",
]);
const MAX_FILE_BYTES = 2_097_152;
const MAX_FILES = 5;

function readFileAsBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const result = String(reader.result || "");
      const idx = result.indexOf(",");
      resolve(idx >= 0 ? result.slice(idx + 1) : result);
    };
    reader.onerror = () => reject(new Error(`تعذرت قراءة الملف ${file.name}`));
    reader.readAsDataURL(file);
  });
}

function targetLabel(item: NchicCommunicationItem): string {
  if (item.preAuthCase?.caseNumber) {
    return `موافقة مسبقة: ${item.preAuthCase.caseNumber}`;
  }
  if (item.claimEnvelope?.claimNumber) {
    return `مطالبة: ${item.claimEnvelope.claimNumber}`;
  }
  if (item.appeal?.appealNumber) {
    return `طعن: ${item.appeal.appealNumber}`;
  }
  return item.targetType || "طلب تأمين";
}

function statusBadge(status: CommStatus): { text: string; cls: string } {
  if (status === "OPEN") {
    return {
      text: "مفتوح بانتظار الرد",
      cls: "bg-amber-900/40 text-amber-300 border-amber-500/30",
    };
  }
  if (status === "RESPONDED") {
    return {
      text: "تم إرسال الرد",
      cls: "bg-sky-900/40 text-sky-300 border-sky-500/30",
    };
  }
  return {
    text: "مغلق",
    cls: "bg-emerald-900/40 text-emerald-300 border-emerald-500/30",
  };
}

export function NchicClarificationsDrawer({
  open,
  onClose,
  onCountChange,
}: {
  open: boolean;
  onClose: () => void;
  onCountChange?: (openCount: number) => void;
}) {
  const [filter, setFilter] = useState<FilterStatus>("OPEN");
  const [configured, setConfigured] = useState<boolean>(true);
  const [items, setItems] = useState<NchicCommunicationItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [replyDrafts, setReplyDrafts] = useState<Record<number, string>>({});
  const [replyFiles, setReplyFiles] = useState<Record<number, File[]>>({});
  const [submittingId, setSubmittingId] = useState<number | null>(null);

  const loadItems = useCallback(
    async (selectedFilter: FilterStatus) => {
      setLoading(true);
      setError(null);
      try {
        const res = await apiClient.get("/claims/clearinghouse/communications", {
          params:
            selectedFilter === "ALL" ? undefined : { status: selectedFilter },
        });
        const data = res.data as {
          configured?: boolean;
          items?: NchicCommunicationItem[];
        };
        const list = Array.isArray(data?.items) ? data.items : [];
        setConfigured(data?.configured !== false);
        setItems(list);
        if (selectedFilter === "OPEN" && onCountChange) {
          onCountChange(list.length);
        }
      } catch (err: unknown) {
        const msg =
          (err as { response?: { data?: { message?: string } } })?.response?.data
            ?.message || "تعذر تحميل طلبات الاستيضاح من المنصة الوطنية";
        setError(msg);
      } finally {
        setLoading(false);
      }
    },
    [onCountChange],
  );

  useEffect(() => {
    if (open) {
      void loadItems(filter);
    }
  }, [open, filter, loadItems]);

  if (!open) return null;

  const handleFileChange = (commId: number, fileList: FileList | null) => {
    if (!fileList) return;
    const picked = Array.from(fileList);
    if (picked.length > MAX_FILES) {
      toast.error(`الحد الأقصى للمرفقات هو ${MAX_FILES} ملفات`);
      return;
    }
    for (const file of picked) {
      if (!ALLOWED_TYPES.has(file.type)) {
        toast.error(
          `نوع الملف غير مدعوم (${file.name}) — المسموح PDF أو PNG أو JPEG`,
        );
        return;
      }
      if (file.size === 0 || file.size > MAX_FILE_BYTES) {
        toast.error(`حجم الملف يجب ألا يتجاوز 2MB (${file.name})`);
        return;
      }
    }
    setReplyFiles((prev) => ({ ...prev, [commId]: picked }));
  };

  const handleSendReply = async (item: NchicCommunicationItem) => {
    const text = (replyDrafts[item.id] || "").trim();
    if (text.length < 3) {
      toast.warning("يرجى كتابة رد واضح لا يقل عن 3 أحرف");
      return;
    }

    setSubmittingId(item.id);
    try {
      const files = replyFiles[item.id] || [];
      const attachments: EncodedAttachment[] = [];
      for (const file of files) {
        const contentBase64 = await readFileAsBase64(file);
        attachments.push({
          filename: file.name,
          contentType: file.type as EncodedAttachment["contentType"],
          contentBase64,
        });
      }

      await apiClient.post(
        `/claims/clearinghouse/communications/${item.id}/respond`,
        {
          responseText: text,
          ...(attachments.length > 0 ? { attachments } : {}),
        },
      );

      toast.success(
        `تم إرسال الرد على الاستيضاح ${item.communicationNumber} إلى المنصة الوطنية`,
      );
      setReplyDrafts((prev) => ({ ...prev, [item.id]: "" }));
      setReplyFiles((prev) => ({ ...prev, [item.id]: [] }));
      await loadItems(filter);
    } catch (err: unknown) {
      const msg =
        (err as { response?: { data?: { message?: string | string[] } } })
          ?.response?.data?.message;
      const errText = Array.isArray(msg)
        ? msg.join("، ")
        : typeof msg === "string" && msg.trim()
          ? msg
          : "تعذر إرسال الرد على الاستيضاح";
      toast.error(errText);
    } finally {
      setSubmittingId(null);
    }
  };

  const tabs: Array<{ key: FilterStatus; label: string }> = [
    { key: "OPEN", label: "مفتوحة بانتظار الرد" },
    { key: "RESPONDED", label: "تم الرد" },
    { key: "CLOSED", label: "مغلقة" },
    { key: "ALL", label: "الكل" },
  ];

  return (
    <div
      data-testid="nchic-clarifications-drawer"
      className="fixed inset-0 z-50 bg-slate-950/80 backdrop-blur-sm flex justify-end"
      role="dialog"
      aria-modal="true"
      aria-label="صندوق استيضاحات المنصة الوطنية (NCHIC)"
    >
      <div className="w-full max-w-2xl h-full bg-slate-900 border-s border-slate-700 flex flex-col shadow-2xl text-slate-100">
        {/* Header */}
        <div className="p-5 border-b border-slate-800 flex items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <div className="p-2 rounded-xl bg-amber-500/15 text-amber-400">
              <MessageSquareMore className="w-5 h-5" />
            </div>
            <div>
              <h2 className="text-base font-bold">
                استيضاحات المنصة الوطنية (NCHIC)
              </h2>
              <p className="text-xs text-slate-400">
                متابعة طلبات الاستيضاح الطبي والمالي والرد عليها مباشرةً بالمرفقات
              </p>
            </div>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => void loadItems(filter)}
              className="p-2 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200"
              aria-label="تحديث الاستيضاحات"
            >
              <RefreshCw className={`w-4 h-4 ${loading ? "animate-spin" : ""}`} />
            </button>
            <button
              type="button"
              onClick={onClose}
              className="p-2 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200"
              aria-label="إغلاق"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Filter Tabs */}
        <div className="px-5 py-3 border-b border-slate-800 flex flex-wrap gap-2">
          {tabs.map((tab) => (
            <button
              key={tab.key}
              type="button"
              onClick={() => setFilter(tab.key)}
              className={`px-3 py-1.5 rounded-lg text-xs font-bold border transition ${
                filter === tab.key
                  ? "bg-sky-600/25 text-sky-300 border-sky-500/40"
                  : "bg-slate-950/60 text-slate-400 border-slate-800 hover:text-slate-200"
              }`}
            >
              {tab.label}
            </button>
          ))}
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto p-5 space-y-4">
          {!configured && !loading && (
            <div className="rounded-xl border border-slate-700 bg-slate-950/60 p-4 text-sm text-slate-300">
              ربط المنصة الوطنية (`NCHIC`) غير مفعّل في إعدادات هذا الخادم حاليًا.
            </div>
          )}

          {error && (
            <div className="rounded-xl border border-rose-500/40 bg-rose-950/30 p-3 text-xs text-rose-300">
              {error}
            </div>
          )}

          {loading && (
            <div className="flex items-center justify-center gap-2 py-12 text-slate-400 text-sm">
              <Loader2 className="w-4 h-4 animate-spin" />
              جارٍ تحميل طلبات الاستيضاح...
            </div>
          )}

          {!loading && configured && !error && items.length === 0 && (
            <div className="text-center py-12 text-slate-400 text-sm space-y-2">
              <CheckCircle2 className="w-8 h-8 mx-auto text-emerald-500/70" />
              <div>لا توجد طلبات استيضاح ضمن هذا الفلتر حاليًا.</div>
            </div>
          )}

          {!loading &&
            items.map((item) => {
              const badge = statusBadge(item.status);
              const isOverdue =
                item.status === "OPEN" &&
                item.dueAt &&
                new Date(item.dueAt).getTime() < Date.now();
              const selectedFiles = replyFiles[item.id] || [];
              const draft = replyDrafts[item.id] || "";
              const isBusy = submittingId === item.id;

              return (
                <div
                  key={item.id}
                  data-testid={`nchic-comm-card-${item.id}`}
                  className="rounded-2xl border border-slate-800 bg-slate-950/60 p-4 space-y-3"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-mono text-xs font-bold text-sky-300">
                        {item.communicationNumber}
                      </span>
                      <span
                        className={`px-2 py-0.5 rounded-full border text-[11px] font-bold ${badge.cls}`}
                      >
                        {badge.text}
                      </span>
                      <span className="px-2 py-0.5 rounded-full bg-slate-800 text-slate-300 text-[11px]">
                        {item.category}
                      </span>
                    </div>
                    {item.dueAt && (
                      <span
                        className={`flex items-center gap-1 text-[11px] ${
                          isOverdue ? "text-rose-400 font-bold" : "text-slate-400"
                        }`}
                      >
                        <Clock className="w-3.5 h-3.5" />
                        المهلة: {new Date(item.dueAt).toLocaleDateString("ar-LY")}
                      </span>
                    )}
                  </div>

                  <div className="flex flex-wrap items-center gap-2 text-xs text-slate-300">
                    <span className="flex items-center gap-1 bg-slate-900 border border-slate-800 px-2 py-1 rounded-lg">
                      <FileText className="w-3.5 h-3.5 text-slate-400" />
                      {targetLabel(item)}
                    </span>
                    {item.payer?.nameAr && (
                      <span className="text-slate-400">
                        الضامن: {item.payer.nameAr}
                      </span>
                    )}
                    {item.localMatch && (
                      <span className="px-2 py-0.5 rounded-lg bg-emerald-950/50 border border-emerald-500/30 text-emerald-300 text-[11px]">
                        مرتبط محليًا ({item.localMatch.entity} #
                        {item.localMatch.entityId})
                      </span>
                    )}
                  </div>

                  <div className="rounded-xl bg-slate-900 border border-slate-800 p-3 text-xs leading-relaxed text-slate-200">
                    <div className="text-[11px] font-bold text-amber-300 mb-1">
                      سؤال شركة التأمين / الضامن:
                    </div>
                    {item.questionText}
                  </div>

                  {item.responseText && (
                    <div className="rounded-xl bg-emerald-950/20 border border-emerald-500/30 p-3 text-xs leading-relaxed text-emerald-200">
                      <div className="text-[11px] font-bold text-emerald-300 mb-1">
                        الرد المرسل سابقًا:
                      </div>
                      {item.responseText}
                    </div>
                  )}

                  {item.status !== "CLOSED" && (
                    <div className="space-y-2 pt-1 border-t border-slate-800/80">
                      <textarea
                        data-testid={`nchic-comm-reply-${item.id}`}
                        rows={3}
                        value={draft}
                        onChange={(e) =>
                          setReplyDrafts((prev) => ({
                            ...prev,
                            [item.id]: e.target.value,
                          }))
                        }
                        placeholder="اكتب الرد الطبي أو المالي التفصيلي (3 أحرف على الأقل)..."
                        className="w-full rounded-xl bg-slate-900 border border-slate-700 px-3 py-2 text-xs text-slate-100 outline-none focus:border-sky-500"
                      />

                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <label className="inline-flex items-center gap-1.5 text-xs text-slate-300 cursor-pointer hover:text-sky-300">
                          <Paperclip className="w-3.5 h-3.5" />
                          <span>
                            {selectedFiles.length > 0
                              ? `${selectedFiles.length} مرفق جاهز`
                              : "إرفاق ملفات (PDF/PNG/JPEG ≤ 2MB)"}
                          </span>
                          <input
                            type="file"
                            multiple
                            accept="application/pdf,image/png,image/jpeg"
                            className="hidden"
                            onChange={(e) =>
                              handleFileChange(item.id, e.target.files)
                            }
                          />
                        </label>

                        <button
                          type="button"
                          data-testid={`nchic-comm-send-${item.id}`}
                          disabled={isBusy}
                          onClick={() => void handleSendReply(item)}
                          className="px-4 py-1.5 rounded-xl bg-sky-600 hover:bg-sky-500 disabled:opacity-50 text-white text-xs font-bold flex items-center gap-1.5"
                        >
                          {isBusy ? (
                            <Loader2 className="w-3.5 h-3.5 animate-spin" />
                          ) : (
                            <Send className="w-3.5 h-3.5" />
                          )}
                          إرسال الرد إلى NCHIC
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              );
            })}
        </div>
      </div>
    </div>
  );
}
