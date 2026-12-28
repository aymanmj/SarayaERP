import { useTranslation } from "react-i18next";
import { useState, useEffect } from "react";
import { Plus, Check, X, Printer, Edit, Wallet } from "lucide-react";
import {
  getVouchers,
  createVoucher,
  updateVoucher,
  postVoucher,
  cancelVoucher,
  Voucher,
  VoucherType,
  VoucherStatus,
  CreateVoucherDto,
} from "../../services/vouchersService";
import VoucherModal from "../../components/vouchers/VoucherModal";
import { formatMoney } from "../../utils/money";
import { toast } from "sonner";
import { useNavigate } from "react-router-dom";

export default function VouchersListPage() {
  const { t, i18n } = useTranslation();
  const isRtl = i18n.language.startsWith("ar");

  const [vouchers, setVouchers] = useState<Voucher[]>([]);
  const [loading, setLoading] = useState(true);
  const [tab, setTab] = useState<VoucherType>(VoucherType.PAYMENT);
  const [isModalOpen, setIsModalOpen] = useState(false);
  const [editingVoucher, setEditingVoucher] = useState<Voucher | null>(null);
  const navigate = useNavigate();

  const fetchVouchers = async () => {
    try {
      setLoading(true);
      const data = await getVouchers({ type: tab });
      setVouchers(data || []);
    } catch {
      toast.error(
        t("accounting.vouchers.list.bondLoadingFailed", "فشل تحميل السندات"),
      );
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    fetchVouchers();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tab]);

  const handleSaveVoucher = async (data: CreateVoucherDto) => {
    try {
      if (editingVoucher) {
        await updateVoucher(editingVoucher.id, data);
        toast.success(
          t("accounting.vouchers.list.updatedSuccessfully", "تم التحديث بنجاح"),
        );
      } else {
        await createVoucher(data);
        toast.success(
          t(
            "accounting.vouchers.list.theDraftWasSavedSuccessfully",
            "تم حفظ المسودة بنجاح",
          ),
        );
      }
      fetchVouchers();
    } catch (err: unknown) {
      const msg = (err as { response?: { data?: { message?: string } } })
        ?.response?.data?.message;
      toast.error(
        msg ||
          t(
            "accounting.vouchers.list.anErrorOccurredWhileSaving",
            "حدث خطأ أثناء الحفظ",
          ),
      );
    }
  };

  const handlePost = async (id: number) => {
    if (
      !window.confirm(
        t(
          "accounting.vouchers.list.confirmPost",
          "هل أنت متأكد من ترحيل السند؟ لا يمكن تعديله بعد الترحيل، وسيتم تسجيل القيد المحاسبي.",
        ),
      )
    )
      return;
    try {
      await postVoucher(id);
      toast.success(
        t(
          "accounting.vouchers.list.migrationCompletedSuccessfully",
          "تم الترحيل بنجاح",
        ),
      );
      fetchVouchers();
    } catch (err: unknown) {
      const msg = (err as { response?: { data?: { message?: string } } })
        ?.response?.data?.message;
      toast.error(
        msg ||
          t("accounting.vouchers.list.migrationFailed", "فشل الترحيل"),
      );
    }
  };

  const handleCancel = async (id: number) => {
    if (
      !window.confirm(
        t(
          "accounting.vouchers.list.areYouSureToCancelThisPostedBond",
          "هل أنت متأكد من إلغاء هذا السند المُرَحّل؟",
        ),
      )
    )
      return;
    try {
      await cancelVoucher(id);
      toast.success(t("accounting.vouchers.list.canceled", "تم الإلغاء"));
      fetchVouchers();
    } catch (err: unknown) {
      const msg = (err as { response?: { data?: { message?: string } } })
        ?.response?.data?.message;
      toast.error(
        msg ||
          t("accounting.vouchers.list.cancellationFailed", "فشل الإلغاء"),
      );
    }
  };

  return (
    <div
      className="flex flex-col h-full text-slate-100 p-4 md:p-6 space-y-5"
      dir={isRtl ? "rtl" : "ltr"}
    >
      {/* Unified Header Card */}
      <div className="saraya-card bg-slate-900 border border-slate-800 rounded-2xl p-5 shadow-sm flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div className="flex items-center gap-3.5">
          <div className="p-3 rounded-xl bg-sky-500/15 text-sky-400 border border-sky-500/25">
            <Wallet className="h-6 w-6" />
          </div>
          <div>
            <h1 className="text-xl md:text-2xl font-bold text-slate-100">
              {t(
                "accounting.vouchers.list.disbursementAndReceivablePermits",
                "أذونات الصرف والقبض",
              )}
            </h1>
            <p className="text-sm text-slate-400 mt-0.5">
              {t(
                "accounting.vouchers.list.managementOfSecuritiesAndAssociatedRestr",
                "إدارة السندات المالية والقيود المرتبطة بها",
              )}
            </p>
          </div>
        </div>
        <button
          type="button"
          onClick={() => {
            setEditingVoucher(null);
            setIsModalOpen(true);
          }}
          className="inline-flex items-center justify-center gap-2 px-5 py-2.5 rounded-xl bg-sky-600 hover:bg-sky-500 text-sm font-semibold text-white shadow-sm transition cursor-pointer"
        >
          <Plus className="h-4 w-4" />
          {t("accounting.vouchers.list.newVoucher", "سند جديد")}
        </button>
      </div>

      {/* Tabs Card */}
      <div className="saraya-card bg-slate-900 border border-slate-800 rounded-2xl overflow-hidden shadow-sm">
        <div className="flex border-b border-slate-800">
          <button
            type="button"
            onClick={() => setTab(VoucherType.PAYMENT)}
            className={`flex-1 py-3.5 text-center text-sm font-semibold transition-colors cursor-pointer ${
              tab === VoucherType.PAYMENT
                ? "border-b-2 border-sky-500 text-sky-400 bg-sky-500/10"
                : "text-slate-400 hover:text-slate-200 hover:bg-slate-800/40"
            }`}
          >
            {t(
              "accounting.vouchers.list.disbursementPermitsPayments",
              "أذونات الصرف (Payments)",
            )}
          </button>
          <button
            type="button"
            onClick={() => setTab(VoucherType.RECEIPT)}
            className={`flex-1 py-3.5 text-center text-sm font-semibold transition-colors cursor-pointer ${
              tab === VoucherType.RECEIPT
                ? "border-b-2 border-sky-500 text-sky-400 bg-sky-500/10"
                : "text-slate-400 hover:text-slate-200 hover:bg-slate-800/40"
            }`}
          >
            {t(
              "accounting.vouchers.list.receivablePermitsReceipts",
              "أذونات القبض (Receipts)",
            )}
          </button>
        </div>
      </div>

      {/* Table Card */}
      <div className="saraya-card bg-slate-900 border border-slate-800 rounded-2xl shadow-sm flex-1 overflow-hidden flex flex-col">
        {loading ? (
          <div className="p-10 text-center text-slate-400 text-sm">
            {t("accounting.vouchers.list.loading", "جاري التحميل...")}
          </div>
        ) : vouchers.length === 0 ? (
          <div className="p-12 text-center flex flex-col items-center text-slate-400">
            <div className="p-3 rounded-2xl bg-slate-800/70 text-slate-400 mb-3">
              <Wallet className="h-6 w-6" />
            </div>
            <p className="text-sm font-medium">
              {t(
                "accounting.vouchers.list.thereAreNoBondsInThisSection",
                "لا توجد سندات في هذا القسم",
              )}
            </p>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-start text-sm">
              <thead className="bg-slate-800/60 border-b border-slate-800 text-slate-400 text-xs font-semibold whitespace-nowrap">
                <tr>
                  <th className="py-3.5 px-4 text-start">
                    {t("accounting.vouchers.list.bondNumber", "رقم السند")}
                  </th>
                  <th className="py-3.5 px-4 text-start">
                    {t("accounting.vouchers.list.theDate", "التاريخ")}
                  </th>
                  <th className="py-3.5 px-4 text-start">
                    {t(
                      "accounting.vouchers.list.theNameOfTheCorrespondingAccount",
                      "اسم الحساب المقابل",
                    )}
                  </th>
                  <th className="py-3.5 px-4 text-start">
                    {t(
                      "accounting.vouchers.list.beneficiarypayer",
                      "المستفيد / الدافع",
                    )}
                  </th>
                  <th className="py-3.5 px-4 text-start">
                    {t("accounting.vouchers.list.amount", "المبلغ")}
                  </th>
                  <th className="py-3.5 px-4 text-start">
                    {t("accounting.vouchers.list.theCondition", "الحالة")}
                  </th>
                  <th className="py-3.5 px-4 text-center">
                    {t("accounting.vouchers.list.procedures", "إجراءات")}
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/60">
                {vouchers.map((v) => (
                  <tr
                    key={v.id}
                    className="hover:bg-slate-800/40 transition-colors"
                  >
                    <td className="py-3.5 px-4 font-mono font-semibold text-sky-400 tabular-nums whitespace-nowrap">
                      {v.code ||
                        t("accounting.vouchers.list.draft", "مسودة")}
                    </td>
                    <td className="py-3.5 px-4 text-slate-300 tabular-nums whitespace-nowrap">
                      {new Date(v.date).toLocaleDateString(
                        isRtl ? "ar-LY" : "en-GB",
                      )}
                    </td>
                    <td className="py-3.5 px-4 text-slate-200 font-medium">
                      {v.account?.name}
                    </td>
                    <td className="py-3.5 px-4 text-slate-300">
                      {v.payeeOrPayer || "—"}
                    </td>
                    <td className="py-3.5 px-4 font-bold font-mono tabular-nums text-emerald-400 whitespace-nowrap">
                      {formatMoney(v.amount, false, 3)}{" "}
                      <span className="text-xs font-normal text-slate-400">
                        {t("accounting.vouchers.print.lyd", "LYD")}
                      </span>
                    </td>
                    <td className="py-3.5 px-4 whitespace-nowrap">
                      {v.status === VoucherStatus.DRAFT && (
                        <span className="inline-flex items-center bg-slate-800 text-slate-300 px-2.5 py-1 rounded-lg text-xs font-semibold border border-slate-700">
                          {t("accounting.vouchers.list.draft", "مسودة")}
                        </span>
                      )}
                      {v.status === VoucherStatus.POSTED && (
                        <span className="inline-flex items-center bg-emerald-500/15 text-emerald-400 px-2.5 py-1 rounded-lg text-xs font-semibold border border-emerald-500/30">
                          {t("accounting.vouchers.list.deported", "مرحّل")}
                        </span>
                      )}
                      {v.status === VoucherStatus.CANCELLED && (
                        <span className="inline-flex items-center bg-rose-500/15 text-rose-400 px-2.5 py-1 rounded-lg text-xs font-semibold border border-rose-500/30">
                          {t("accounting.vouchers.list.canceled", "ملغى")}
                        </span>
                      )}
                    </td>
                    <td className="py-3.5 px-4">
                      <div className="flex items-center justify-center gap-2">
                        {v.status === VoucherStatus.DRAFT && (
                          <>
                            <button
                              type="button"
                              onClick={() => {
                                setEditingVoucher(v);
                                setIsModalOpen(true);
                              }}
                              className="text-sky-400 hover:text-sky-300 p-2 bg-sky-500/10 hover:bg-sky-500/20 border border-sky-500/25 rounded-lg transition cursor-pointer"
                              title={t(
                                "accounting.vouchers.list.amendment",
                                "تعديل",
                              )}
                            >
                              <Edit className="h-4 w-4" />
                            </button>
                            <button
                              type="button"
                              onClick={() => handlePost(v.id)}
                              className="text-emerald-400 hover:text-emerald-300 p-2 bg-emerald-500/10 hover:bg-emerald-500/20 border border-emerald-500/25 rounded-lg transition cursor-pointer"
                              title={t(
                                "accounting.vouchers.list.postingTheEntry",
                                "ترحيل القيد",
                              )}
                            >
                              <Check className="h-4 w-4" />
                            </button>
                          </>
                        )}
                        {v.status === VoucherStatus.POSTED && (
                          <>
                            <button
                              type="button"
                              onClick={() =>
                                navigate(`/accounting/vouchers/${v.id}/print`)
                              }
                              className="text-slate-300 hover:text-slate-100 p-2 bg-slate-800 hover:bg-slate-700 border border-slate-700 rounded-lg transition cursor-pointer"
                              title={t(
                                "accounting.vouchers.list.print",
                                "طباعة",
                              )}
                            >
                              <Printer className="h-4 w-4" />
                            </button>
                            <button
                              type="button"
                              onClick={() => handleCancel(v.id)}
                              className="text-rose-400 hover:text-rose-300 p-2 bg-rose-500/10 hover:bg-rose-500/20 border border-rose-500/25 rounded-lg transition cursor-pointer"
                              title={t(
                                "accounting.vouchers.list.cancellation",
                                "إلغاء",
                              )}
                            >
                              <X className="h-4 w-4" />
                            </button>
                          </>
                        )}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {isModalOpen && (
        <VoucherModal
          isOpen={isModalOpen}
          initialData={editingVoucher}
          onClose={() => setIsModalOpen(false)}
          onSave={handleSaveVoucher}
        />
      )}
    </div>
  );
}
