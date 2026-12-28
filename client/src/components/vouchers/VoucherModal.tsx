import { useTranslation } from "react-i18next";
import React, { useState, useEffect } from "react";
import { X, Save, AlertCircle, Receipt } from "lucide-react";
import { CreateVoucherDto, VoucherType } from "../../services/vouchersService";
import { apiClient } from "../../api/apiClient";
import { toast } from "sonner";

interface VoucherAccountOption {
  id: number;
  code: string;
  name: string;
}

interface VoucherInitialData {
  type: VoucherType;
  date: string;
  amount: number | string;
  accountId: number;
  cashAccountId: number;
  notes?: string | null;
  payeeOrPayer?: string | null;
  reference?: string | null;
}

interface VoucherModalProps {
  isOpen: boolean;
  onClose: () => void;
  onSave: (data: CreateVoucherDto) => Promise<void>;
  initialData?: VoucherInitialData | null;
}

const fieldClass =
  "w-full bg-slate-800 border border-slate-700 text-slate-100 rounded-xl px-3 py-2.5 text-sm shadow-sm focus:ring-2 focus:ring-sky-500/30 focus:border-sky-500 outline-none transition disabled:opacity-60 disabled:cursor-not-allowed";

export default function VoucherModal({
  isOpen,
  onClose,
  onSave,
  initialData,
}: VoucherModalProps) {
  const { i18n } = useTranslation();
  const isRtl = i18n.language.startsWith("ar");

  const [formData, setFormData] = useState<CreateVoucherDto>({
    type: VoucherType.PAYMENT,
    date: new Date().toISOString().split("T")[0],
    amount: 0,
    accountId: 0,
    cashAccountId: 0,
    notes: "",
    payeeOrPayer: "",
    reference: "",
  });
  const [amountInput, setAmountInput] = useState("");
  const [accounts, setAccounts] = useState<VoucherAccountOption[]>([]);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (isOpen) {
      apiClient
        .get<VoucherAccountOption[]>("/accounting/accounts-lite")
        .then((res) => setAccounts(Array.isArray(res.data) ? res.data : []))
        .catch(console.error);
    }
  }, [isOpen]);

  useEffect(() => {
    if (initialData) {
      const numericAmount = Number(initialData.amount);
      setFormData({
        type: initialData.type,
        date: initialData.date.split("T")[0],
        amount: numericAmount,
        accountId: initialData.accountId,
        cashAccountId: initialData.cashAccountId,
        notes: initialData.notes || "",
        payeeOrPayer: initialData.payeeOrPayer || "",
        reference: initialData.reference || "",
      });
      setAmountInput(numericAmount > 0 ? String(initialData.amount) : "");
    } else {
      setFormData({
        type: VoucherType.PAYMENT,
        date: new Date().toISOString().split("T")[0],
        amount: 0,
        accountId: 0,
        cashAccountId: 0,
        notes: "",
        payeeOrPayer: "",
        reference: "",
      });
      setAmountInput("");
    }
  }, [initialData, isOpen]);

  const cashAccounts = accounts.filter(
    (a) =>
      a.name.includes("صندوق") ||
      a.name.includes("خزينة") ||
      a.name.includes("بنك") ||
      a.code.startsWith("10"),
  );
  const offsetAccounts = accounts.filter(
    (a) => a.id !== formData.cashAccountId,
  );

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const parsedAmount = Number(amountInput);
    if (!Number.isFinite(parsedAmount) || parsedAmount <= 0) {
      toast.error(
        isRtl
          ? "يرجى إدخال مبلغ صحيح أكبر من صفر"
          : "Please enter a valid amount greater than zero",
      );
      return;
    }
    if (!formData.cashAccountId || formData.cashAccountId <= 0) {
      toast.error(
        isRtl
          ? "يرجى اختيار حساب الصندوق أو البنك"
          : "Please select a cash or bank account",
      );
      return;
    }
    if (!formData.accountId || formData.accountId <= 0) {
      toast.error(
        isRtl
          ? "يرجى اختيار الحساب المقابل"
          : "Please select an offset account",
      );
      return;
    }

    setSaving(true);
    try {
      await onSave({
        ...formData,
        amount: parsedAmount,
        accountId: Number(formData.accountId),
        cashAccountId: Number(formData.cashAccountId),
      });
      onClose();
    } finally {
      setSaving(false);
    }
  };

  if (!isOpen) return null;

  return (
    <div className="relative z-50" role="dialog" aria-modal="true">
      {/* Backdrop */}
      <div
        className="fixed inset-0 bg-black/60 backdrop-blur-sm transition-opacity"
        aria-hidden="true"
        onClick={onClose}
      />

      {/* Modal Wrapping Box */}
      <div className="fixed inset-0 flex items-center justify-center p-4 pointer-events-none">
        <div
          className="mx-auto w-full max-w-2xl rounded-2xl bg-slate-900 border border-slate-700 shadow-2xl pointer-events-auto overflow-hidden flex flex-col max-h-[88vh]"
          dir={isRtl ? "rtl" : "ltr"}
        >
          {/* Pinned Header */}
          <div className="shrink-0 flex justify-between items-center bg-slate-900 px-6 py-4 border-b border-slate-800">
            <div className="flex items-center gap-3">
              <div className="p-2.5 rounded-xl bg-sky-500/15 text-sky-400 border border-sky-500/25">
                <Receipt className="h-5 w-5" />
              </div>
              <div>
                <h2 className="text-lg font-bold text-slate-100">
                  {initialData
                    ? isRtl
                      ? "تعديل السند المالي"
                      : "Edit Financial Voucher"
                    : isRtl
                      ? "إنشاء سند مالي جديد"
                      : "Create Financial Voucher"}
                </h2>
                <p className="text-xs text-slate-400 mt-0.5">
                  {isRtl
                    ? "يُحفظ السند كمسودة أولاً ويمكن مراجعته وترحيله لاحقاً"
                    : "Saved as a draft first for review before posting"}
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={onClose}
              aria-label={isRtl ? "إغلاق" : "Close"}
              className="text-slate-400 hover:text-slate-100 p-2 rounded-xl hover:bg-slate-800 border border-transparent hover:border-slate-700 transition cursor-pointer"
            >
              <X className="h-5 w-5" />
            </button>
          </div>

          {/* Form with Scrollable Body + Pinned Footer */}
          <form
            onSubmit={handleSubmit}
            className="flex flex-col flex-1 min-h-0"
          >
            <div className="flex-1 overflow-y-auto px-6 py-5 space-y-5 custom-scrollbar text-slate-300">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                {/* Type */}
                <div className="space-y-1.5">
                  <label
                    htmlFor="voucher-type"
                    className="block text-sm font-medium text-slate-300"
                  >
                    {isRtl ? "نوع السند" : "Voucher Type"}
                  </label>
                  <select
                    id="voucher-type"
                    value={formData.type}
                    onChange={(e) =>
                      setFormData({
                        ...formData,
                        type: e.target.value as VoucherType,
                      })
                    }
                    className={fieldClass}
                    required
                    disabled={!!initialData}
                  >
                    <option value={VoucherType.PAYMENT}>
                      سند صرف نقدية (Payment)
                    </option>
                    <option value={VoucherType.RECEIPT}>
                      سند قبض نقدية (Receipt)
                    </option>
                  </select>
                </div>

                {/* Date */}
                <div className="space-y-1.5">
                  <label
                    htmlFor="voucher-date"
                    className="block text-sm font-medium text-slate-300"
                  >
                    {isRtl ? "تاريخ السند" : "Voucher Date"}
                  </label>
                  <input
                    id="voucher-date"
                    type="date"
                    value={formData.date}
                    onChange={(e) =>
                      setFormData({ ...formData, date: e.target.value })
                    }
                    className={fieldClass}
                    required
                  />
                </div>

                {/* Amount */}
                <div className="space-y-1.5">
                  <label
                    htmlFor="voucher-amount"
                    className="block text-sm font-medium text-slate-300"
                  >
                    {isRtl ? "المبلغ (دينار ليبي)" : "Amount (LYD)"}
                  </label>
                  <input
                    id="voucher-amount"
                    type="number"
                    step="0.001"
                    min="0.001"
                    value={amountInput}
                    onChange={(e) => setAmountInput(e.target.value)}
                    className={`${fieldClass} tabular-nums font-mono`}
                    required
                    placeholder="0.000"
                  />
                </div>

                {/* Reference */}
                <div className="space-y-1.5">
                  <label
                    htmlFor="voucher-reference"
                    className="block text-sm font-medium text-slate-300"
                  >
                    {isRtl ? "رقم المرجع" : "Reference No."}{" "}
                    <span className="text-slate-400 text-xs font-normal">
                      {isRtl
                        ? "(شيك / إيصال إيداع)"
                        : "(Cheque / Deposit slip)"}
                    </span>
                  </label>
                  <input
                    id="voucher-reference"
                    type="text"
                    value={formData.reference}
                    onChange={(e) =>
                      setFormData({ ...formData, reference: e.target.value })
                    }
                    className={fieldClass}
                    placeholder={
                      isRtl ? "رقم مرجعي اختياري..." : "Optional reference..."
                    }
                  />
                </div>

                {/* Cash Account */}
                <div className="sm:col-span-2 space-y-1.5">
                  <label
                    htmlFor="voucher-cash-account"
                    className="block text-sm font-medium text-slate-300"
                  >
                    {isRtl
                      ? "حساب الصندوق أو البنك المرتبط"
                      : "Cash or Bank Account"}
                  </label>
                  <select
                    id="voucher-cash-account"
                    value={formData.cashAccountId}
                    onChange={(e) =>
                      setFormData({
                        ...formData,
                        cashAccountId: Number(e.target.value),
                      })
                    }
                    className={fieldClass}
                    required
                  >
                    <option value={0} disabled>
                      -- الرجاء اختيار الصندوق / البنك --
                    </option>
                    {cashAccounts.map((a) => (
                      <option key={a.id} value={a.id}>
                        {a.code} - {a.name}
                      </option>
                    ))}
                  </select>
                  {formData.cashAccountId > 0 && (
                    <p className="text-xs text-sky-400 mt-1 flex items-center gap-1.5">
                      <AlertCircle className="w-3.5 h-3.5 shrink-0" />
                      {isRtl
                        ? "سيتم تسجيل قيمة القيد على هذا الحساب."
                        : "The entry will be posted against this account."}
                    </p>
                  )}
                </div>

                {/* Offset Account */}
                <div className="sm:col-span-2 space-y-1.5">
                  <label
                    htmlFor="voucher-offset-account"
                    className="block text-sm font-medium text-slate-300"
                  >
                    {isRtl
                      ? "حساب التسوية / الحساب المقابل"
                      : "Offset Account"}{" "}
                    <span className="text-slate-400 text-xs font-normal">
                      {isRtl
                        ? "(مصروف، إيراد، مورد، عميل)"
                        : "(Expense, revenue, supplier, customer)"}
                    </span>
                  </label>
                  <select
                    id="voucher-offset-account"
                    value={formData.accountId}
                    onChange={(e) =>
                      setFormData({
                        ...formData,
                        accountId: Number(e.target.value),
                      })
                    }
                    className={fieldClass}
                    required
                  >
                    <option value={0} disabled>
                      -- الرجاء البحث عن واختيار الحساب المقابل --
                    </option>
                    {offsetAccounts.map((a) => (
                      <option key={a.id} value={a.id}>
                        {a.code} - {a.name}
                      </option>
                    ))}
                  </select>
                </div>

                {/* Payee/Payer */}
                <div className="sm:col-span-2 space-y-1.5">
                  <label
                    htmlFor="voucher-payee"
                    className="block text-sm font-medium text-slate-300"
                  >
                    {formData.type === VoucherType.PAYMENT
                      ? isRtl
                        ? "يصرف للسيد/ة / الجهة"
                        : "Payee"
                      : isRtl
                        ? "استلمنا من السيد/ة / الجهة"
                        : "Received From"}
                  </label>
                  <input
                    id="voucher-payee"
                    type="text"
                    value={formData.payeeOrPayer}
                    onChange={(e) =>
                      setFormData({ ...formData, payeeOrPayer: e.target.value })
                    }
                    className={fieldClass}
                    placeholder={
                      isRtl
                        ? "اسم الشخص أو الجهة المعنية في الإيصال..."
                        : "Person or entity name..."
                    }
                  />
                </div>

                {/* Notes */}
                <div className="sm:col-span-2 space-y-1.5">
                  <label
                    htmlFor="voucher-notes"
                    className="block text-sm font-medium text-slate-300"
                  >
                    {isRtl
                      ? "البيان (تفاصيل العملية المالية)"
                      : "Description (Transaction details)"}
                  </label>
                  <textarea
                    id="voucher-notes"
                    value={formData.notes}
                    onChange={(e) =>
                      setFormData({ ...formData, notes: e.target.value })
                    }
                    rows={3}
                    className={`${fieldClass} resize-none leading-relaxed`}
                    placeholder={isRtl ? "وذلك عن..." : "Being payment for..."}
                  />
                </div>
              </div>
            </div>

            {/* Pinned Footer Buttons */}
            <div className="shrink-0 flex items-center justify-end gap-3 px-6 py-4 border-t border-slate-800 bg-slate-900">
              <button
                type="button"
                onClick={onClose}
                disabled={saving}
                className="px-5 py-2.5 border border-slate-700 bg-slate-800/60 text-slate-200 rounded-xl hover:bg-slate-800 transition text-sm font-semibold cursor-pointer disabled:opacity-50"
              >
                {isRtl ? "إلغاء الأمر" : "Cancel"}
              </button>
              <button
                type="submit"
                disabled={saving}
                className="px-5 py-2.5 bg-sky-600 text-white rounded-xl shadow-sm hover:bg-sky-500 transition flex items-center gap-2 text-sm font-semibold cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
              >
                <Save className="w-4 h-4" />
                {saving
                  ? isRtl
                    ? "جارٍ الحفظ..."
                    : "Saving..."
                  : isRtl
                    ? "حفظ كمسودة"
                    : "Save Draft"}
              </button>
            </div>
          </form>
        </div>
      </div>
    </div>
  );
}
