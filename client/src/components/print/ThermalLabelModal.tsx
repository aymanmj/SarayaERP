import { useEffect, useState } from "react";
import { toast } from "sonner";
import {
  Check,
  Code2,
  Copy,
  Download,
  Loader2,
  Printer,
  Send,
  Tag,
  X,
} from "lucide-react";
import { apiClient } from "@/api/apiClient";

export type ThermalLabelKind =
  | "SPECIMEN"
  | "WRISTBAND"
  | "PHARMACY"
  | "CRYO_STRAW";

interface ThermalLabelResponse {
  kind: ThermalLabelKind;
  sizeMm: { width: number; height: number };
  title: string;
  zpl: string;
  qrDataUrl: string;
  barcodeValue: string;
  fields: Record<string, string | number | null>;
}

export interface ThermalLabelModalProps {
  kind: ThermalLabelKind;
  entityId: number;
  onClose: () => void;
}

const KIND_PATH: Record<ThermalLabelKind, string> = {
  SPECIMEN: "specimen",
  WRISTBAND: "wristband",
  PHARMACY: "pharmacy",
  CRYO_STRAW: "cryo-straw",
};

export function ThermalLabelModal({
  kind,
  entityId,
  onClose,
}: ThermalLabelModalProps) {
  const [data, setData] = useState<ThermalLabelResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [showZpl, setShowZpl] = useState(false);
  const [showNetwork, setShowNetwork] = useState(false);
  const [printerIp, setPrinterIp] = useState("");
  const [printerPort, setPrinterPort] = useState("9100");
  const [sending, setSending] = useState(false);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);
    apiClient
      .get<ThermalLabelResponse>(
        `/integration/labels/${KIND_PATH[kind]}/${entityId}`,
      )
      .then((res) => {
        if (!cancelled) setData(res.data);
      })
      .catch(() => {
        if (!cancelled) setError("تعذر تحميل بيانات الملصق الحراري.");
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [kind, entityId]);

  const handleCopyZpl = async () => {
    if (!data) return;
    try {
      await navigator.clipboard.writeText(data.zpl);
      setCopied(true);
      toast.success("تم نسخ أوامر ZPL");
      setTimeout(() => setCopied(false), 1800);
    } catch {
      toast.error("تعذر النسخ تلقائيًا");
    }
  };

  const handleDownloadZpl = () => {
    if (!data) return;
    const blob = new Blob([data.zpl], { type: "text/plain;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `saraya-${kind.toLowerCase()}-${data.barcodeValue}.zpl`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const handlePrintPreview = () => {
    window.print();
  };

  const handleSendToPrinter = async () => {
    if (!data || !printerIp.trim()) {
      toast.warning("أدخل عنوان IP للطابعة الحرارية");
      return;
    }
    setSending(true);
    try {
      await apiClient.post("/integration/labels/send-raw", {
        printerIp: printerIp.trim(),
        port: Number(printerPort) || 9100,
        zpl: data.zpl,
      });
      toast.success("تم إرسال الملصق إلى الطابعة الحرارية بنجاح");
    } catch (err: unknown) {
      const msg =
        (err as { response?: { data?: { message?: string } } })?.response?.data
          ?.message || "تعذر الإرسال إلى الطابعة الحرارية";
      toast.error(msg);
    } finally {
      setSending(false);
    }
  };

  const f = data?.fields ?? {};

  return (
    <div
      className="fixed inset-0 z-[70] flex items-center justify-center bg-black/80 backdrop-blur-sm p-4 saraya-thermal-label-overlay"
      onClick={onClose}
      dir="rtl"
    >
      <div
        className="bg-slate-950 border border-slate-700 rounded-2xl w-full max-w-xl p-5 text-slate-100 space-y-4 shadow-2xl saraya-thermal-label-dialog"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="print:hidden flex items-center justify-between border-b border-slate-800 pb-3">
          <div className="flex items-center gap-2">
            <div className="p-2 rounded-lg bg-sky-500/15 border border-sky-500/30 text-sky-400">
              <Tag className="w-4 h-4" />
            </div>
            <div>
              <h3 className="text-sm font-extrabold text-slate-100">
                {data?.title || "معاينة وطباعة الملصق الحراري (ZPL)"}
              </h3>
              {data && (
                <p className="text-[11px] text-slate-400">
                  المقاس القياسي: {data.sizeMm.width}×{data.sizeMm.height} مم
                  (203 DPI)
                </p>
              )}
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="إغلاق"
            className="p-1.5 rounded-lg bg-slate-900 hover:bg-slate-800 text-slate-400 cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {loading ? (
          <div className="py-12 flex items-center justify-center gap-2 text-slate-400 text-sm">
            <Loader2 className="w-5 h-5 animate-spin text-sky-400" />
            جارِ تجهيز الملصق...
          </div>
        ) : error ? (
          <div className="py-8 text-center text-rose-400 text-sm">{error}</div>
        ) : data ? (
          <>
            {/* Printable High-Contrast Label Card */}
            <div className="flex justify-center py-2">
              <div
                className="saraya-thermal-label-print bg-white text-slate-950 border-2 border-slate-900 rounded-lg p-3 w-full max-w-md shadow-inner flex items-center justify-between gap-3"
                style={{
                  fontFamily:
                    "'Cairo', 'Noto Sans Arabic', system-ui, sans-serif",
                }}
              >
                <div className="min-w-0 flex-1 space-y-0.5 text-right">
                  <div className="text-[10px] font-bold text-slate-700 truncate">
                    {f.hospitalName}
                  </div>
                  <div className="text-sm font-black text-slate-950 truncate">
                    {f.patientName}
                  </div>
                  <div className="text-[11px] font-mono font-bold text-slate-900" dir="ltr">
                    MRN: {f.mrn}
                  </div>

                  {kind === "SPECIMEN" && (
                    <>
                      <div className="text-[11px] font-bold text-slate-900">
                        {f.specimenType} • {f.testName}
                      </div>
                      <div className="text-[10px] font-mono text-slate-700" dir="ltr">
                        {f.collectedAt}
                      </div>
                    </>
                  )}

                  {kind === "WRISTBAND" && (
                    <>
                      <div className="text-[11px] text-slate-800">
                        {f.dob ? `DOB: ${f.dob}` : ""}{" "}
                        {f.gender ? `• ${f.gender}` : ""}
                      </div>
                      {f.allergyAlert ? (
                        <div className="inline-block bg-slate-950 text-white px-2 py-0.5 rounded text-[10px] font-bold mt-1">
                          حساسية: {f.allergyAlert}
                        </div>
                      ) : (
                        <div className="text-[10px] text-slate-600">
                          لا توجد حساسية مسجلة
                        </div>
                      )}
                    </>
                  )}

                  {kind === "PHARMACY" && (
                    <>
                      <div className="text-xs font-extrabold text-slate-950">
                        {f.drugName} {f.strength ?? ""}
                      </div>
                      <div className="text-[11px] font-bold text-slate-800">
                        {f.dose} • {f.route} • {f.frequency}
                      </div>
                      <div className="text-[10px] text-slate-700">
                        {f.durationDays ? `${f.durationDays} أيام` : ""}{" "}
                        {f.quantity ? `• الكمية: ${f.quantity}` : ""}{" "}
                        {f.issuedDate ? `• ${f.issuedDate}` : ""}
                      </div>
                    </>
                  )}

                  {kind === "CRYO_STRAW" && (
                    <>
                      <div className="text-xs font-extrabold text-slate-950">
                        {f.itemType}
                      </div>
                      <div className="text-[11px] font-bold text-slate-800">
                        {[f.tankCode, f.canisterCode, f.caneCode, f.gobletColor]
                          .filter(Boolean)
                          .join(" / ")}
                      </div>
                      <div className="text-[10px] text-slate-700">
                        تاريخ التجميد: {f.freezeDate}
                      </div>
                    </>
                  )}
                </div>

                <div className="shrink-0 flex flex-col items-center gap-1 border-r border-dashed border-slate-400 pr-3">
                  <img
                    src={data.qrDataUrl}
                    alt={data.barcodeValue}
                    className="w-20 h-20 object-contain"
                  />
                  <span
                    dir="ltr"
                    className="font-mono text-[10px] font-bold text-slate-950 tracking-tight"
                  >
                    {data.barcodeValue}
                  </span>
                </div>
              </div>
            </div>

            {/* Action Toolbar */}
            <div className="print:hidden flex flex-wrap gap-2 justify-center">
              <button
                type="button"
                onClick={handlePrintPreview}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-sky-600 hover:bg-sky-500 text-xs font-bold text-slate-50 cursor-pointer"
              >
                <Printer className="w-3.5 h-3.5" />
                طباعة حرارية
              </button>
              <button
                type="button"
                onClick={() => void handleCopyZpl()}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 border border-slate-700 text-xs font-bold text-slate-100 cursor-pointer"
              >
                {copied ? (
                  <Check className="w-3.5 h-3.5 text-emerald-400" />
                ) : (
                  <Copy className="w-3.5 h-3.5" />
                )}
                نسخ ZPL
              </button>
              <button
                type="button"
                onClick={handleDownloadZpl}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 border border-slate-700 text-xs font-bold text-slate-100 cursor-pointer"
              >
                <Download className="w-3.5 h-3.5 text-emerald-400" />
                تنزيل .zpl
              </button>
              <button
                type="button"
                onClick={() => setShowNetwork((v) => !v)}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 border border-slate-700 text-xs font-bold text-amber-300 cursor-pointer"
              >
                <Send className="w-3.5 h-3.5" />
                إرسال لطابعة TCP
              </button>
              <button
                type="button"
                onClick={() => setShowZpl((v) => !v)}
                className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl bg-slate-900 hover:bg-slate-800 border border-slate-800 text-xs font-semibold text-slate-300 cursor-pointer"
              >
                <Code2 className="w-3.5 h-3.5" />
                كود ZPL
              </button>
            </div>

            {showNetwork && (
              <div className="print:hidden rounded-xl border border-slate-800 bg-slate-900/80 p-3 flex flex-wrap gap-2 items-end">
                <div className="flex-1 min-w-[160px]">
                  <label className="text-[11px] font-semibold text-slate-400 block mb-1">
                    عنوان IP للطابعة (شبكة داخلية)
                  </label>
                  <input
                    dir="ltr"
                    value={printerIp}
                    onChange={(e) => setPrinterIp(e.target.value)}
                    placeholder="192.168.1.200"
                    className="w-full rounded-lg bg-slate-950 border border-slate-700 px-3 py-1.5 text-xs font-mono text-slate-100"
                  />
                </div>
                <div className="w-24">
                  <label className="text-[11px] font-semibold text-slate-400 block mb-1">
                    Port
                  </label>
                  <input
                    dir="ltr"
                    type="number"
                    value={printerPort}
                    onChange={(e) => setPrinterPort(e.target.value)}
                    className="w-full rounded-lg bg-slate-950 border border-slate-700 px-3 py-1.5 text-xs font-mono text-slate-100"
                  />
                </div>
                <button
                  type="button"
                  onClick={() => void handleSendToPrinter()}
                  disabled={sending}
                  className="px-4 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-xs font-bold text-slate-50 disabled:opacity-50 cursor-pointer"
                >
                  {sending ? "جارِ الإرسال..." : "إرسال"}
                </button>
              </div>
            )}

            {showZpl && (
              <pre
                dir="ltr"
                className="print:hidden rounded-xl border border-slate-800 bg-black/80 p-3 text-[11px] font-mono text-emerald-300 overflow-x-auto max-h-48"
              >
                {data.zpl}
              </pre>
            )}
          </>
        ) : null}
      </div>
    </div>
  );
}
