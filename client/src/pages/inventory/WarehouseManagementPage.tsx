import { useState, useCallback, useMemo } from "react";
import { useTranslation } from "react-i18next";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import {
  Box,
  Check,
  ChevronDown,
  ChevronUp,
  LayoutGrid,
  Package,
  Pencil,
  Plus,
  ShieldCheck,
  Trash2,
  Warehouse as WarehouseLucideIcon,
  X,
} from "lucide-react";
import {
  inventoryApi,
  Warehouse,
  WarehouseZone,
  WarehouseBin,
  type InventoryBatchStatus,
  type ProductStock,
} from "../../api/inventoryApi";
import { useAuth } from "@/hooks/useAuth";
import { RecallFollowupPanel } from "../../components/inventory/RecallFollowupPanel";
import { RecallDisposals } from "../../components/inventory/RecallDisposals";
import {
  SarayaKpiCard,
  SarayaLtrBadge,
  SarayaPageHeader,
} from "@/components/ui/SarayaPrimitives";

function Modal({
  open,
  onClose,
  title,
  children,
}: {
  open: boolean;
  onClose: () => void;
  title: string;
  children: React.ReactNode;
}) {
  if (!open) return null;
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
      <div
        className="absolute inset-0 bg-slate-950/70 backdrop-blur-sm"
        onClick={onClose}
      />
      <div className="relative bg-slate-900 border border-slate-800 rounded-2xl shadow-2xl w-full max-w-lg overflow-hidden">
        <div className="flex items-center justify-between px-5 py-4 border-b border-slate-800">
          <h3 className="text-base font-bold text-slate-100">{title}</h3>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded-lg hover:bg-slate-800 text-slate-400 hover:text-slate-200 transition-colors"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
        <div className="p-5">{children}</div>
      </div>
    </div>
  );
}

function FormField({
  label,
  required,
  children,
}: {
  label: string;
  required?: boolean;
  children: React.ReactNode;
}) {
  return (
    <div className="space-y-1.5">
      <label className="block text-xs font-semibold text-slate-300">
        {label} {required && <span className="text-rose-400">*</span>}
      </label>
      {children}
    </div>
  );
}

const inputClass =
  "w-full bg-slate-950 border border-slate-700 rounded-lg px-3.5 py-2 text-sm text-slate-100 placeholder:text-slate-500 focus:border-sky-500 focus:outline-none transition-all";
const btnPrimary =
  "inline-flex items-center gap-1.5 px-4 py-2 bg-sky-600 hover:bg-sky-500 text-slate-50 rounded-lg text-xs md:text-sm font-bold shadow-sm transition-colors disabled:opacity-50";
const btnSecondary =
  "inline-flex items-center gap-1.5 px-4 py-2 bg-slate-800 hover:bg-slate-700 text-slate-200 rounded-lg text-xs md:text-sm font-semibold border border-slate-700 transition-colors";
const btnSmall =
  "inline-flex items-center gap-1 px-2.5 py-1 bg-slate-950/60 hover:bg-slate-800 text-slate-200 border border-slate-700 rounded-lg text-xs font-semibold transition-colors";

function WarehouseCard({
  warehouse,
  onEdit,
  onSelect,
  isSelected,
}: {
  warehouse: Warehouse;
  onEdit: () => void;
  onSelect: () => void;
  isSelected: boolean;
}) {
  const { t } = useTranslation();

  return (
    <div
      onClick={onSelect}
      className={`group relative p-4 rounded-xl border cursor-pointer transition-all ${
        isSelected
          ? "border-sky-500/60 bg-sky-500/10 shadow-sm ring-1 ring-sky-500/25"
          : "border-slate-800 bg-slate-900/80 hover:border-slate-700 hover:bg-slate-800/50"
      }`}
    >
      <div className="flex items-start justify-between gap-2">
        <div className="flex items-center gap-3 min-w-0">
          <div
            className={`p-2.5 rounded-xl border shrink-0 ${
              isSelected
                ? "bg-sky-500/15 border-sky-500/30 text-sky-400"
                : "bg-slate-950/60 border-slate-800 text-slate-400 group-hover:text-sky-400"
            }`}
          >
            <WarehouseLucideIcon className="w-5 h-5" />
          </div>
          <div className="min-w-0">
            <h3 className="font-bold text-slate-100 text-sm md:text-base truncate">
              {warehouse.name}
            </h3>
            {warehouse.code && (
              <SarayaLtrBadge className="text-[11px] text-slate-400 bg-slate-950 border border-slate-800 px-1.5 py-0.5 rounded mt-0.5">
                {warehouse.code}
              </SarayaLtrBadge>
            )}
          </div>
        </div>

        <div className="flex items-center gap-1 shrink-0">
          <span
            className={`px-2 py-0.5 rounded-full text-[11px] font-semibold border ${
              warehouse.isActive
                ? "bg-emerald-500/15 text-emerald-300 border-emerald-500/30"
                : "bg-slate-800 text-slate-400 border-slate-700"
            }`}
          >
            {warehouse.isActive
              ? t("inventory.warehouse.active", "نشط")
              : t("inventory.warehouse.inactive", "معطل")}
          </span>
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onEdit();
            }}
            className="p-1.5 rounded-lg opacity-70 group-hover:opacity-100 hover:bg-slate-800 text-slate-400 hover:text-sky-400 transition-all"
            title={t("inventory.warehouse.editWarehouse", "تعديل المستودع")}
          >
            <Pencil className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>

      <div className="mt-3 pt-2.5 border-t border-slate-800/70 flex items-center gap-4 text-xs text-slate-400">
        <div className="flex items-center gap-1.5">
          <LayoutGrid className="w-3.5 h-3.5 text-indigo-400" />
          <span>
            {t("inventory.warehouse.zonesCount", "{{count}} مناطق", {
              count: warehouse._count?.zones ?? 0,
            })}
          </span>
        </div>
        <div className="flex items-center gap-1.5">
          <Box className="w-3.5 h-3.5 text-teal-400" />
          <span>
            {t("inventory.warehouse.stockItemsCount", "{{count}} صنف مخزني", {
              count: warehouse._count?.productStocks ?? 0,
            })}
          </span>
        </div>
      </div>
    </div>
  );
}

function ZoneBinTree({
  warehouse,
  onRefresh,
}: {
  warehouse: Warehouse;
  onRefresh: () => void;
}) {
  const { t } = useTranslation();
  const [expandedZones, setExpandedZones] = useState<Set<number>>(new Set());
  const [addingZone, setAddingZone] = useState(false);
  const [addingBinForZone, setAddingBinForZone] = useState<number | null>(null);
  const [editingZone, setEditingZone] = useState<WarehouseZone | null>(null);
  const [editingBin, setEditingBin] = useState<WarehouseBin | null>(null);

  const [zoneCode, setZoneCode] = useState("");
  const [zoneName, setZoneName] = useState("");
  const [zoneDesc, setZoneDesc] = useState("");

  const [binCode, setBinCode] = useState("");
  const [binName, setBinName] = useState("");
  const [binDesc, setBinDesc] = useState("");

  const createZoneMut = useMutation({
    mutationFn: () => {
      if (!warehouse) throw new Error("Warehouse not loaded");
      return inventoryApi.createZone(warehouse.id, {
        code: zoneCode,
        name: zoneName,
        description: zoneDesc || undefined,
      });
    },
    onSuccess: () => {
      toast.success(
        t("inventory.warehouse.toast.zoneAdded", "تم إضافة المنطقة بنجاح"),
      );
      resetZoneForm();
      onRefresh();
    },
    onError: (e: any) =>
      toast.error(
        e?.response?.data?.message ||
          t("inventory.warehouse.error.addZone", "فشل في إضافة المنطقة"),
      ),
  });

  const updateZoneMut = useMutation({
    mutationFn: () =>
      inventoryApi.updateZone(editingZone!.id, {
        code: zoneCode,
        name: zoneName,
        description: zoneDesc || undefined,
      }),
    onSuccess: () => {
      toast.success(
        t("inventory.warehouse.toast.zoneUpdated", "تم تعديل المنطقة"),
      );
      resetZoneForm();
      onRefresh();
    },
    onError: (e: any) =>
      toast.error(
        e?.response?.data?.message ||
          t("inventory.warehouse.error.editZone", "فشل في تعديل المنطقة"),
      ),
  });

  const deleteZoneMut = useMutation({
    mutationFn: (id: number) => inventoryApi.deleteZone(id),
    onSuccess: () => {
      toast.success(
        t("inventory.warehouse.toast.zoneDeleted", "تم حذف المنطقة"),
      );
      onRefresh();
    },
    onError: (e: any) =>
      toast.error(
        e?.response?.data?.message ||
          t("inventory.warehouse.error.deleteZone", "فشل في حذف المنطقة"),
      ),
  });

  const createBinMut = useMutation({
    mutationFn: () =>
      inventoryApi.createBin(addingBinForZone!, {
        code: binCode,
        name: binName,
        description: binDesc || undefined,
      }),
    onSuccess: () => {
      toast.success(
        t("inventory.warehouse.toast.binAdded", "تم إضافة الرف بنجاح"),
      );
      resetBinForm();
      onRefresh();
    },
    onError: (e: any) =>
      toast.error(
        e?.response?.data?.message ||
          t("inventory.warehouse.error.addBin", "فشل في إضافة الرف"),
      ),
  });

  const updateBinMut = useMutation({
    mutationFn: () =>
      inventoryApi.updateBin(editingBin!.id, {
        code: binCode,
        name: binName,
        description: binDesc || undefined,
      }),
    onSuccess: () => {
      toast.success(
        t("inventory.warehouse.toast.binUpdated", "تم تعديل الرف"),
      );
      resetBinForm();
      onRefresh();
    },
    onError: (e: any) =>
      toast.error(
        e?.response?.data?.message ||
          t("inventory.warehouse.error.editBin", "فشل في تعديل الرف"),
      ),
  });

  const deleteBinMut = useMutation({
    mutationFn: (id: number) => inventoryApi.deleteBin(id),
    onSuccess: () => {
      toast.success(t("inventory.warehouse.toast.binDeleted", "تم حذف الرف"));
      onRefresh();
    },
    onError: (e: any) =>
      toast.error(
        e?.response?.data?.message ||
          t("inventory.warehouse.error.deleteBin", "فشل في حذف الرف"),
      ),
  });

  if (!warehouse) {
    return (
      <div className="text-center p-4 text-slate-400 text-sm">
        {t("inventory.warehouse.loadingWarehouseData", "جاري تحميل بيانات المستودع...")}
      </div>
    );
  }

  const toggleZone = (id: number) => {
    setExpandedZones((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const resetZoneForm = (closeForm: boolean | React.MouseEvent = true) => {
    const shouldClose = typeof closeForm === "boolean" ? closeForm : true;
    setZoneCode("");
    setZoneName("");
    setZoneDesc("");
    if (shouldClose) setAddingZone(false);
    setEditingZone(null);
  };

  const resetBinForm = (closeForm: boolean | React.MouseEvent = true) => {
    const shouldClose = typeof closeForm === "boolean" ? closeForm : true;
    setBinCode("");
    setBinName("");
    setBinDesc("");
    if (shouldClose) setAddingBinForZone(null);
    setEditingBin(null);
  };

  const startEditZone = (z: WarehouseZone) => {
    setEditingZone(z);
    setZoneCode(z.code);
    setZoneName(z.name);
    setZoneDesc(z.description || "");
  };

  const startEditBin = (b: WarehouseBin) => {
    setEditingBin(b);
    setBinCode(b.code);
    setBinName(b.name);
    setBinDesc(b.description || "");
  };

  const zones = warehouse.zones || [];

  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between">
        <h4 className="text-sm font-bold text-slate-200 flex items-center gap-2">
          <LayoutGrid className="w-4 h-4 text-indigo-400" />
          {t("inventory.warehouse.zonesAndBins", "المناطق والأرفف")}
          <span className="text-xs text-slate-400 font-normal">
            {t("inventory.warehouse.zonesLength", "({{count}} منطقة)", {
              count: zones.length,
            })}
          </span>
        </h4>
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            resetZoneForm(false);
            setAddingZone(true);
          }}
          className={btnSmall}
        >
          <Plus className="w-3.5 h-3.5" />{" "}
          {t("inventory.warehouse.addZone", "إضافة منطقة")}
        </button>
      </div>

      {addingZone && (
        <div className="p-4 rounded-xl border border-sky-500/30 bg-sky-500/10 space-y-3">
          <div className="grid grid-cols-2 gap-3">
            <input
              value={zoneCode}
              onChange={(e) => setZoneCode(e.target.value)}
              placeholder={t(
                "inventory.warehouse.zoneCodePlaceholder",
                "كود المنطقة (مثل: Z01)",
              )}
              className={inputClass}
            />
            <input
              value={zoneName}
              onChange={(e) => setZoneName(e.target.value)}
              placeholder={t(
                "inventory.warehouse.zoneNamePlaceholder",
                "اسم المنطقة",
              )}
              className={inputClass}
            />
          </div>
          <input
            value={zoneDesc}
            onChange={(e) => setZoneDesc(e.target.value)}
            placeholder={t(
              "inventory.warehouse.descriptionOptional",
              "وصف (اختياري)",
            )}
            className={inputClass}
          />
          <div className="flex gap-2 justify-end">
            <button
              type="button"
              onClick={resetZoneForm}
              className={btnSecondary}
            >
              {t("common.cancel", "إلغاء")}
            </button>
            <button
              type="button"
              onClick={() => createZoneMut.mutate()}
              disabled={!zoneCode || !zoneName || createZoneMut.isPending}
              className={btnPrimary}
            >
              <Check className="w-4 h-4" /> {t("common.save", "حفظ")}
            </button>
          </div>
        </div>
      )}

      <Modal
        open={!!editingZone}
        onClose={resetZoneForm}
        title={t("inventory.warehouse.editZone", "تعديل المنطقة")}
      >
        <div className="space-y-4">
          <FormField
            label={t("inventory.warehouse.zoneCode", "كود المنطقة")}
            required
          >
            <input
              value={zoneCode}
              onChange={(e) => setZoneCode(e.target.value)}
              className={inputClass}
            />
          </FormField>
          <FormField
            label={t("inventory.warehouse.zoneNamePlaceholder", "اسم المنطقة")}
            required
          >
            <input
              value={zoneName}
              onChange={(e) => setZoneName(e.target.value)}
              className={inputClass}
            />
          </FormField>
          <FormField label={t("inventory.warehouse.description", "وصف")}>
            <input
              value={zoneDesc}
              onChange={(e) => setZoneDesc(e.target.value)}
              className={inputClass}
            />
          </FormField>
          <div className="flex gap-2 justify-end pt-2">
            <button
              type="button"
              onClick={resetZoneForm}
              className={btnSecondary}
            >
              {t("common.cancel", "إلغاء")}
            </button>
            <button
              type="button"
              onClick={() => updateZoneMut.mutate()}
              disabled={!zoneCode || !zoneName || updateZoneMut.isPending}
              className={btnPrimary}
            >
              <Check className="w-4 h-4" />{" "}
              {t("inventory.warehouse.saveChanges", "حفظ التعديلات")}
            </button>
          </div>
        </div>
      </Modal>

      <Modal
        open={!!editingBin}
        onClose={resetBinForm}
        title={t("inventory.warehouse.editBin", "تعديل الرف")}
      >
        <div className="space-y-4">
          <FormField
            label={t("inventory.warehouse.binCode", "كود الرف")}
            required
          >
            <input
              value={binCode}
              onChange={(e) => setBinCode(e.target.value)}
              className={inputClass}
            />
          </FormField>
          <FormField
            label={t("inventory.warehouse.binName", "اسم الرف")}
            required
          >
            <input
              value={binName}
              onChange={(e) => setBinName(e.target.value)}
              className={inputClass}
            />
          </FormField>
          <FormField label={t("inventory.warehouse.description", "وصف")}>
            <input
              value={binDesc}
              onChange={(e) => setBinDesc(e.target.value)}
              className={inputClass}
            />
          </FormField>
          <div className="flex gap-2 justify-end pt-2">
            <button
              type="button"
              onClick={resetBinForm}
              className={btnSecondary}
            >
              {t("common.cancel", "إلغاء")}
            </button>
            <button
              type="button"
              onClick={() => updateBinMut.mutate()}
              disabled={!binCode || !binName || updateBinMut.isPending}
              className={btnPrimary}
            >
              <Check className="w-4 h-4" />{" "}
              {t("inventory.warehouse.saveChanges", "حفظ التعديلات")}
            </button>
          </div>
        </div>
      </Modal>

      {zones.length === 0 ? (
        <div className="text-center py-8 text-slate-400 text-sm flex flex-col items-center">
          <LayoutGrid className="w-6 h-6 text-slate-500 mb-2" />
          <p>
            {t(
              "inventory.warehouse.noZonesYet",
              "لا توجد مناطق بعد. أضف أول منطقة للمستودع.",
            )}
          </p>
        </div>
      ) : (
        <div className="space-y-2">
          {zones.map((zone) => (
            <div
              key={zone.id}
              className="rounded-xl border border-slate-800 bg-slate-950/50 overflow-hidden"
            >
              <div
                className="flex items-center justify-between px-4 py-3 cursor-pointer hover:bg-slate-800/40 transition-colors"
                onClick={() => toggleZone(zone.id)}
              >
                <div className="flex items-center gap-3">
                  <span className="text-slate-400">
                    {expandedZones.has(zone.id) ? (
                      <ChevronUp className="w-4 h-4" />
                    ) : (
                      <ChevronDown className="w-4 h-4" />
                    )}
                  </span>
                  <div className="flex items-center gap-2">
                    <SarayaLtrBadge className="text-xs bg-sky-500/15 text-sky-300 border border-sky-500/25 px-2 py-0.5 rounded-md">
                      {zone.code}
                    </SarayaLtrBadge>
                    <span className="text-sm font-semibold text-slate-100">
                      {zone.name}
                    </span>
                    <span className="text-xs text-slate-400">
                      {t("inventory.warehouse.binsCount", "({{count}} رف)", {
                        count: zone.bins?.length || 0,
                      })}
                    </span>
                  </div>
                </div>
                <div
                  className="flex items-center gap-1"
                  onClick={(e) => e.stopPropagation()}
                >
                  <button
                    type="button"
                    onClick={() => {
                      resetBinForm();
                      setAddingBinForZone(zone.id);
                    }}
                    className={btnSmall}
                  >
                    <Plus className="w-3.5 h-3.5" />{" "}
                    {t("inventory.warehouse.bin", "رف")}
                  </button>
                  <button
                    type="button"
                    onClick={() => startEditZone(zone)}
                    className="p-1.5 rounded-lg hover:bg-slate-800 text-slate-400 hover:text-sky-400 transition-all"
                  >
                    <Pencil className="w-3.5 h-3.5" />
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      if (
                        confirm(
                          t(
                            "inventory.warehouse.confirmDeleteZone",
                            "هل أنت متأكد من حذف هذه المنطقة؟",
                          ),
                        )
                      )
                        deleteZoneMut.mutate(zone.id);
                    }}
                    className="p-1.5 rounded-lg hover:bg-rose-500/15 text-slate-400 hover:text-rose-400 transition-all"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>

              {expandedZones.has(zone.id) && (
                <div className="border-t border-slate-800 bg-slate-900/40">
                  {addingBinForZone === zone.id && (
                    <div className="p-3 mx-3 mt-3 rounded-lg border border-emerald-500/30 bg-emerald-500/10 space-y-2">
                      <div className="grid grid-cols-2 gap-2">
                        <input
                          value={binCode}
                          onChange={(e) => setBinCode(e.target.value)}
                          placeholder={t(
                            "inventory.warehouse.binCodePlaceholder",
                            "كود الرف (مثل: B01)",
                          )}
                          className={inputClass}
                        />
                        <input
                          value={binName}
                          onChange={(e) => setBinName(e.target.value)}
                          placeholder={t(
                            "inventory.warehouse.binNamePlaceholder",
                            "اسم الرف",
                          )}
                          className={inputClass}
                        />
                      </div>
                      <input
                        value={binDesc}
                        onChange={(e) => setBinDesc(e.target.value)}
                        placeholder={t(
                          "inventory.warehouse.descriptionOptional",
                          "وصف (اختياري)",
                        )}
                        className={inputClass}
                      />
                      <div className="flex gap-2 justify-end">
                        <button
                          type="button"
                          onClick={resetBinForm}
                          className={btnSecondary}
                        >
                          {t("common.cancel", "إلغاء")}
                        </button>
                        <button
                          type="button"
                          onClick={() => createBinMut.mutate()}
                          disabled={
                            !binCode || !binName || createBinMut.isPending
                          }
                          className={btnPrimary}
                        >
                          <Check className="w-4 h-4" />{" "}
                          {t("common.save", "حفظ")}
                        </button>
                      </div>
                    </div>
                  )}

                  {zone.bins && zone.bins.length > 0 ? (
                    <div className="p-3 space-y-1.5">
                      {zone.bins.map((bin) => (
                        <div
                          key={bin.id}
                          className="group flex items-center justify-between px-3 py-2 rounded-lg hover:bg-slate-800/40 transition-colors"
                        >
                          <div className="flex items-center gap-2.5">
                            <Box className="w-3.5 h-3.5 text-slate-400" />
                            <SarayaLtrBadge className="text-xs bg-emerald-500/15 text-emerald-300 border border-emerald-500/25 px-1.5 py-0.5 rounded">
                              {bin.code}
                            </SarayaLtrBadge>
                            <span className="text-sm text-slate-200">
                              {bin.name}
                            </span>
                            {bin.description && (
                              <span className="text-xs text-slate-400">
                                — {bin.description}
                              </span>
                            )}
                          </div>
                          <div className="flex items-center gap-1 opacity-70 group-hover:opacity-100 transition-opacity">
                            <button
                              type="button"
                              onClick={() => startEditBin(bin)}
                              className="p-1 rounded hover:bg-slate-800 text-slate-400 hover:text-sky-400"
                            >
                              <Pencil className="w-3.5 h-3.5" />
                            </button>
                            <button
                              type="button"
                              onClick={() => {
                                if (
                                  confirm(
                                    t(
                                      "inventory.warehouse.confirmDeleteBin",
                                      "هل أنت متأكد من حذف هذا الرف؟",
                                    ),
                                  )
                                )
                                  deleteBinMut.mutate(bin.id);
                              }}
                              className="p-1 rounded hover:bg-rose-500/15 text-slate-400 hover:text-rose-400"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          </div>
                        </div>
                      ))}
                    </div>
                  ) : (
                    <div className="py-4 text-center text-xs text-slate-400">
                      {t(
                        "inventory.warehouse.noBinsInZone",
                        "لا يوجد أرفف في هذه المنطقة",
                      )}
                    </div>
                  )}
                </div>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

export function WarehouseManagementPage() {
  const { t, i18n } = useTranslation();
  const isRtl = i18n.language === "ar";
  const queryClient = useQueryClient();
  const [selectedWarehouseId, setSelectedWarehouseId] = useState<number | null>(
    null,
  );
  const [showAddWarehouse, setShowAddWarehouse] = useState(false);
  const [editingWarehouse, setEditingWarehouse] = useState<Warehouse | null>(
    null,
  );
  const { user, hasPermission } = useAuth();
  const canManage =
    hasPermission("inventory:manage") ||
    user?.permissions.includes("ADMIN_FULL_ACCESS") === true ||
    user?.roles.includes("ADMIN") === true;
  const canReviewDisposal =
    hasPermission("inventory:recall-disposal:review") ||
    hasPermission("inventory:recall-disposal:post");
  const [stockSearch, setStockSearch] = useState("");
  const [recallStock, setRecallStock] = useState<ProductStock | null>(null);
  const [batchAction, setBatchAction] = useState<{
    stock: ProductStock;
    status: InventoryBatchStatus;
  } | null>(null);
  const [batchReason, setBatchReason] = useState("");

  const changeBatch = useMutation({
    mutationFn: ({
      stock,
      status,
      reason,
    }: {
      stock: ProductStock;
      status: InventoryBatchStatus;
      reason: string;
    }) => inventoryApi.changeBatchRestriction(stock.id, status, reason),
    onSuccess: async () => {
      setBatchAction(null);
      setBatchReason("");
      await queryClient.invalidateQueries({ queryKey: ["warehouse-stock"] });
      toast.success(t("inventory.warehouse.batchSaved"));
    },
    onError: () => toast.error(t("inventory.warehouse.batchSaveFailed")),
  });

  const [whName, setWhName] = useState("");
  const [whCode, setWhCode] = useState("");
  const [whActive, setWhActive] = useState(true);

  const warehousesQuery = useQuery({
    queryKey: ["warehouses-detailed"],
    queryFn: inventoryApi.listWarehousesDetailed,
  });

  const selectedWarehouseQuery = useQuery({
    queryKey: ["warehouse-details", selectedWarehouseId],
    queryFn: () => inventoryApi.getWarehouseDetails(selectedWarehouseId!),
    enabled: !!selectedWarehouseId,
  });

  const stockQuery = useQuery({
    queryKey: ["warehouse-stock", selectedWarehouseId],
    queryFn: () => inventoryApi.getWarehouseStock(selectedWarehouseId!),
    enabled: !!selectedWarehouseId,
  });

  const createMut = useMutation({
    mutationFn: () =>
      inventoryApi.createWarehouse({
        name: whName,
        code: whCode || undefined,
        isActive: whActive,
      }),
    onSuccess: () => {
      toast.success(
        t("inventory.warehouse.toast.warehouseCreated", "تم إنشاء المستودع بنجاح"),
      );
      resetForm();
      void queryClient.invalidateQueries({ queryKey: ["warehouses-detailed"] });
    },
    onError: (e: any) =>
      toast.error(
        e?.response?.data?.message ||
          t("inventory.warehouse.error.createWarehouse", "فشل في إنشاء المستودع"),
      ),
  });

  const updateMut = useMutation({
    mutationFn: () =>
      inventoryApi.updateWarehouse(editingWarehouse!.id, {
        name: whName,
        code: whCode || undefined,
        isActive: whActive,
      }),
    onSuccess: () => {
      toast.success(
        t("inventory.warehouse.toast.warehouseUpdated", "تم تعديل المستودع بنجاح"),
      );
      resetForm();
      void queryClient.invalidateQueries({ queryKey: ["warehouses-detailed"] });
    },
    onError: (e: any) =>
      toast.error(
        e?.response?.data?.message ||
          t("inventory.warehouse.error.updateWarehouse", "فشل في تعديل المستودع"),
      ),
  });

  const resetForm = (closeModal: boolean | React.MouseEvent = true) => {
    const shouldClose = typeof closeModal === "boolean" ? closeModal : true;
    setWhName("");
    setWhCode("");
    setWhActive(true);
    if (shouldClose) setShowAddWarehouse(false);
    setEditingWarehouse(null);
  };

  const startEdit = (wh: Warehouse) => {
    setEditingWarehouse(wh);
    setWhName(wh.name);
    setWhCode(wh.code || "");
    setWhActive(wh.isActive);
  };

  const refreshSelected = useCallback(() => {
    void queryClient.invalidateQueries({
      queryKey: ["warehouse-details", selectedWarehouseId],
    });
    void queryClient.invalidateQueries({
      queryKey: ["warehouse-stock", selectedWarehouseId],
    });
    void queryClient.invalidateQueries({ queryKey: ["warehouses-detailed"] });
  }, [selectedWarehouseId, queryClient]);

  const warehouses = useMemo(
    () => warehousesQuery.data || [],
    [warehousesQuery.data],
  );

  const summary = useMemo(() => {
    const total = warehouses.length;
    const active = warehouses.filter((w) => w.isActive).length;
    const zones = warehouses.reduce(
      (sum, w) => sum + (w._count?.zones ?? 0),
      0,
    );
    const items = warehouses.reduce(
      (sum, w) => sum + (w._count?.productStocks ?? 0),
      0,
    );
    return { total, active, zones, items };
  }, [warehouses]);

  return (
    <div
      className="space-y-5 p-4 md:p-6 h-full overflow-y-auto text-slate-100"
      dir={isRtl ? "rtl" : "ltr"}
    >
      <SarayaPageHeader
        icon={<WarehouseLucideIcon className="w-5 h-5" />}
        title={t("inventory.warehouse.title", "إدارة المستودعات وسلاسل التخزين")}
        subtitle={t(
          "inventory.warehouse.subtitle",
          "تنظيم المستودعات والمناطق والأرفف والرقابة على التشغيلات والحجر والسحب.",
        )}
        actions={
          <button
            type="button"
            onClick={() => {
              resetForm(false);
              setShowAddWarehouse(true);
            }}
            className={btnPrimary}
          >
            <Plus className="w-4 h-4" />
            {t("inventory.warehouse.addNewWarehouse", "إضافة مستودع جديد")}
          </button>
        }
      />

      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <SarayaKpiCard
          label="إجمالي المستودعات"
          value={summary.total}
          subtext="جميع المستودعات المعرفة بالمنشأة"
          accent="sky"
          icon={<WarehouseLucideIcon className="w-5 h-5" />}
          loading={warehousesQuery.isLoading}
        />
        <SarayaKpiCard
          label="المستودعات النشطة"
          value={summary.active}
          subtext="متاحة للصرف والتحويل والتوريد"
          accent="emerald"
          icon={<ShieldCheck className="w-5 h-5" />}
          loading={warehousesQuery.isLoading}
        />
        <SarayaKpiCard
          label="المناطق التخزينية"
          value={summary.zones}
          subtext="توزيع المواقع عبر المستودعات"
          accent="indigo"
          icon={<LayoutGrid className="w-5 h-5" />}
          loading={warehousesQuery.isLoading}
        />
        <SarayaKpiCard
          label="تشغيلات وأصناف مخزنة"
          value={summary.items}
          subtext="سجلات الأرصدة التشغيلية"
          accent="teal"
          icon={<Package className="w-5 h-5" />}
          loading={warehousesQuery.isLoading}
        />
      </div>

      {/* Add/Edit Warehouse Modal */}
      <Modal
        open={showAddWarehouse || !!editingWarehouse}
        onClose={resetForm}
        title={
          editingWarehouse
            ? t("inventory.warehouse.editWarehouse", "تعديل المستودع")
            : t("inventory.warehouse.addNewWarehouse", "إضافة مستودع جديد")
        }
      >
        <div className="space-y-4">
          <FormField
            label={t("inventory.warehouse.warehouseName", "اسم المستودع")}
            required
          >
            <input
              value={whName}
              onChange={(e) => setWhName(e.target.value)}
              placeholder={t(
                "inventory.warehouse.warehouseNameExample",
                "مثال: المستودع الرئيسي",
              )}
              className={inputClass}
              autoFocus
            />
          </FormField>
          <FormField
            label={t("inventory.warehouse.warehouseCode", "كود المستودع")}
          >
            <input
              value={whCode}
              onChange={(e) => setWhCode(e.target.value)}
              placeholder={t(
                "inventory.warehouse.warehouseCodeExample",
                "مثال: WH-MAIN",
              )}
              className={inputClass}
              dir="ltr"
            />
          </FormField>
          <FormField label={t("inventory.warehouse.statusLabel", "الحالة")}>
            <div className="flex items-center gap-3">
              <button
                type="button"
                onClick={() => setWhActive(true)}
                className={`px-4 py-2 rounded-lg text-xs font-bold transition-all border ${
                  whActive
                    ? "bg-emerald-500/20 text-emerald-300 border-emerald-500/30"
                    : "bg-slate-950 text-slate-400 border-slate-800"
                }`}
              >
                {t("inventory.warehouse.activeState", "نشط")}
              </button>
              <button
                type="button"
                onClick={() => setWhActive(false)}
                className={`px-4 py-2 rounded-lg text-xs font-bold transition-all border ${
                  !whActive
                    ? "bg-rose-500/20 text-rose-300 border-rose-500/30"
                    : "bg-slate-950 text-slate-400 border-slate-800"
                }`}
              >
                {t("inventory.warehouse.inactiveState", "معطل")}
              </button>
            </div>
          </FormField>
          <div className="flex gap-2 justify-end pt-3 border-t border-slate-800">
            <button
              type="button"
              onClick={resetForm}
              className={btnSecondary}
            >
              {t("common.cancel", "إلغاء")}
            </button>
            <button
              type="button"
              onClick={() =>
                editingWarehouse ? updateMut.mutate() : createMut.mutate()
              }
              disabled={!whName || createMut.isPending || updateMut.isPending}
              className={btnPrimary}
            >
              <Check className="w-4 h-4" />
              {editingWarehouse
                ? t("inventory.warehouse.saveChanges", "حفظ التعديلات")
                : t("inventory.warehouse.createWarehouse", "إنشاء المستودع")}
            </button>
          </div>
        </div>
      </Modal>

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-5">
        <div className="space-y-3">
          <h2 className="text-xs font-bold text-slate-400 uppercase tracking-wider px-1">
            {t("inventory.warehouse.warehousesList", "المستودعات")} (
            {warehouses.length})
          </h2>
          {warehousesQuery.isLoading ? (
            <div className="space-y-3">
              {[1, 2, 3].map((i) => (
                <div
                  key={i}
                  className="h-24 rounded-xl bg-slate-900/60 border border-slate-800 animate-pulse"
                />
              ))}
            </div>
          ) : warehouses.length === 0 ? (
            <div className="text-center py-12 text-slate-400 rounded-xl border border-slate-800 bg-slate-900/60">
              <WarehouseLucideIcon className="w-8 h-8 mx-auto text-slate-500" />
              <p className="mt-3 text-sm">
                {t("inventory.warehouse.noWarehousesYet", "لا توجد مستودعات بعد")}
              </p>
              <button
                type="button"
                onClick={() => setShowAddWarehouse(true)}
                className={`${btnPrimary} mt-4`}
              >
                <Plus className="w-4 h-4" />
                {t("inventory.warehouse.addFirstWarehouse", "إضافة أول مستودع")}
              </button>
            </div>
          ) : (
            warehouses.map((wh) => (
              <WarehouseCard
                key={wh.id}
                warehouse={wh}
                isSelected={selectedWarehouseId === wh.id}
                onSelect={() => setSelectedWarehouseId(wh.id)}
                onEdit={() => startEdit(wh)}
              />
            ))
          )}
        </div>

        <div className="lg:col-span-2">
          {selectedWarehouseId && selectedWarehouseQuery.data ? (
            <div className="space-y-5">
              <div className="p-5 rounded-xl border border-slate-800 bg-slate-900/80 shadow-sm">
                <div className="flex items-center justify-between mb-4">
                  <h2 className="text-lg font-bold text-slate-100">
                    {selectedWarehouseQuery.data.name}
                  </h2>
                  {selectedWarehouseQuery.data.code && (
                    <SarayaLtrBadge className="text-xs bg-slate-950 border border-slate-800 text-slate-300 px-3 py-1 rounded-lg">
                      {selectedWarehouseQuery.data.code}
                    </SarayaLtrBadge>
                  )}
                </div>

                <div className="grid grid-cols-3 gap-3">
                  <div className="p-3 rounded-xl bg-slate-950/60 border border-slate-800 text-center">
                    <div className="text-2xl font-black text-sky-400 font-mono">
                      {selectedWarehouseQuery.data.zones?.length || 0}
                    </div>
                    <div className="text-xs text-slate-400 mt-1">
                      {t("inventory.warehouse.statsZones", "مناطق")}
                    </div>
                  </div>
                  <div className="p-3 rounded-xl bg-slate-950/60 border border-slate-800 text-center">
                    <div className="text-2xl font-black text-emerald-400 font-mono">
                      {selectedWarehouseQuery.data.zones?.reduce(
                        (acc, z) => acc + (z.bins?.length || 0),
                        0,
                      ) || 0}
                    </div>
                    <div className="text-xs text-slate-400 mt-1">
                      {t("inventory.warehouse.statsBins", "أرفف")}
                    </div>
                  </div>
                  <div className="p-3 rounded-xl bg-slate-950/60 border border-slate-800 text-center">
                    <div className="text-2xl font-black text-amber-400 font-mono">
                      {stockQuery.data?.length || 0}
                    </div>
                    <div className="text-xs text-slate-400 mt-1">
                      {t("inventory.warehouse.statsItems", "أصناف مخزنة")}
                    </div>
                  </div>
                </div>
              </div>

              <div className="p-5 rounded-xl border border-slate-800 bg-slate-900/80 shadow-sm">
                <ZoneBinTree
                  warehouse={selectedWarehouseQuery.data}
                  onRefresh={refreshSelected}
                />
              </div>

              {stockQuery.data && stockQuery.data.length > 0 && (
                <div className="p-5 rounded-xl border border-slate-800 bg-slate-900/80 shadow-sm space-y-3">
                  <h4 className="text-sm font-bold text-slate-200 flex items-center gap-2">
                    <Box className="w-4 h-4 text-teal-400" />
                    {t(
                      "inventory.warehouse.storedItemsCount",
                      "الأصناف المخزنة ({{count}})",
                      { count: stockQuery.data.length },
                    )}
                  </h4>
                  <input
                    type="search"
                    aria-label={t("inventory.warehouse.batchSearch")}
                    placeholder={t(
                      "inventory.warehouse.batchSearch",
                      "بحث بالصنف أو الكود أو رقم التشغيلة...",
                    )}
                    value={stockSearch}
                    onChange={(event) => setStockSearch(event.target.value)}
                    className={inputClass}
                  />

                  {batchAction &&
                    batchAction.stock.warehouseId === selectedWarehouseId && (
                      <form
                        className="space-y-2 rounded-xl border border-slate-700 bg-slate-950/60 p-3.5"
                        onSubmit={(event) => {
                          event.preventDefault();
                          if (batchReason.trim().length >= 5) {
                            changeBatch.mutate({
                              ...batchAction,
                              reason: batchReason.trim(),
                            });
                          }
                        }}
                      >
                        <p className="text-sm font-bold text-slate-100">
                          {t(
                            `inventory.warehouse.batchAction.${batchAction.status}`,
                          )}{" "}
                          · {batchAction.stock.product?.name} ·{" "}
                          <bdi>{batchAction.stock.batchNumber}</bdi>
                        </p>
                        <p className="text-xs text-slate-400">
                          {t("inventory.warehouse.batchScope")}
                        </p>
                        <label className="block text-xs font-semibold text-slate-300">
                          {t("inventory.warehouse.batchReason")}
                          <textarea
                            required
                            minLength={5}
                            maxLength={1000}
                            value={batchReason}
                            disabled={changeBatch.isPending}
                            onChange={(event) =>
                              setBatchReason(event.target.value)
                            }
                            className="mt-1 block w-full rounded-lg border border-slate-700 bg-slate-900 p-2 text-sm text-slate-100"
                          />
                        </label>
                        <div className="flex gap-2">
                          <button
                            type="submit"
                            disabled={
                              changeBatch.isPending ||
                              batchReason.trim().length < 5
                            }
                            className="rounded-lg bg-sky-600 hover:bg-sky-500 px-3 py-1.5 text-xs font-bold text-slate-50 disabled:opacity-50"
                          >
                            {t("common.save")}
                          </button>
                          <button
                            type="button"
                            disabled={changeBatch.isPending}
                            onClick={() => setBatchAction(null)}
                            className="rounded-lg border border-slate-700 px-3 py-1.5 text-xs font-semibold text-slate-300"
                          >
                            {t("common.cancel")}
                          </button>
                        </div>
                      </form>
                    )}

                  {canManage &&
                    recallStock?.warehouseId === selectedWarehouseId && (
                      <RecallFollowupPanel
                        key={recallStock.id}
                        stockId={recallStock.id}
                        onClose={() => setRecallStock(null)}
                      />
                    )}
                  {!canManage &&
                    canReviewDisposal &&
                    recallStock?.warehouseId === selectedWarehouseId && (
                      <section className="space-y-2 rounded-xl border border-slate-700 bg-slate-950/60 p-3 text-sm">
                        <div className="flex justify-between">
                          <p>
                            {t("inventory.recall.disposal.title")} ·{" "}
                            {recallStock.product?.name} ·{" "}
                            <bdi>{recallStock.batchNumber}</bdi>
                          </p>
                          <button
                            type="button"
                            className="underline text-sky-400"
                            onClick={() => setRecallStock(null)}
                          >
                            {t("common.close")}
                          </button>
                        </div>
                        <RecallDisposals
                          key={recallStock.id}
                          stockId={recallStock.id}
                          isolationId={null}
                          recallKey={[
                            "warehouse-disposal",
                            user?.hospitalId,
                            user?.id,
                            recallStock.id,
                          ]}
                        />
                      </section>
                    )}

                  <div className="overflow-x-auto">
                    <table
                      className={`w-full text-sm ${isRtl ? "text-right" : "text-left"}`}
                    >
                      <thead>
                        <tr className="text-xs text-slate-400 border-b border-slate-800 bg-slate-950/60">
                          <th className="py-2.5 px-3 font-semibold">
                            {t("inventory.warehouse.tableProduct", "الصنف")}
                          </th>
                          <th className="py-2.5 px-2 font-semibold">
                            {t("inventory.warehouse.tableCode", "الكود")}
                          </th>
                          <th className="text-center py-2.5 px-2 font-semibold">
                            {t("inventory.warehouse.tableQuantity", "الكمية")}
                          </th>
                          <th className="text-center py-2.5 px-2 font-semibold">
                            {t(
                              "inventory.warehouse.tableMinStock",
                              "الحد الأدنى",
                            )}
                          </th>
                          <th className="text-center py-2.5 px-2 font-semibold">
                            {t("inventory.warehouse.tableBatch", "التشغيلة")}
                          </th>
                          <th className="text-center py-2.5 px-2 font-semibold">
                            {t("inventory.warehouse.tableExpiry", "الصلاحية")}
                          </th>
                          <th className="text-center py-2.5 px-2 font-semibold">
                            {t("inventory.warehouse.batchSafety")}
                          </th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-800/60">
                        {stockQuery.data
                          .filter((stock) =>
                            [
                              stock.product?.name,
                              stock.product?.code,
                              stock.batchNumber,
                            ].some((value) =>
                              value
                                ?.toLowerCase()
                                .includes(stockSearch.trim().toLowerCase()),
                            ),
                          )
                          .slice(0, 20)
                          .map((stock) => (
                            <tr
                              key={stock.id}
                              className="hover:bg-slate-800/35 transition-colors"
                            >
                              <td className="py-2.5 px-3 font-semibold text-slate-100">
                                {stock.product?.name}
                              </td>
                              <td className="py-2.5 px-2 text-slate-400 font-mono text-xs">
                                {stock.product?.code || "-"}
                              </td>
                              <td
                                className={`py-2.5 px-2 text-center font-mono font-bold ${
                                  Number(stock.quantity) <=
                                  Number(stock.minStock)
                                    ? "text-rose-400"
                                    : "text-emerald-400"
                                }`}
                              >
                                {Number(stock.quantity).toFixed(3)}
                              </td>
                              <td className="py-2.5 px-2 text-center font-mono text-slate-400">
                                {Number(stock.minStock).toFixed(3)}
                              </td>
                              <td className="py-2.5 px-2 text-center font-mono text-slate-300 text-xs">
                                {stock.batchNumber || "-"}
                              </td>
                              <td className="py-2.5 px-2 text-center font-mono text-slate-300 text-xs">
                                {stock.expiryDate?.endsWith("T00:00:00.000Z")
                                  ? new Date(
                                      stock.expiryDate,
                                    ).toLocaleDateString(
                                      isRtl ? "ar-LY-u-nu-latn" : "en-US",
                                      { timeZone: "UTC" },
                                    )
                                  : stock.expiryDate
                                    ? new Date(
                                        stock.expiryDate,
                                      ).toLocaleString(
                                        isRtl ? "ar-LY-u-nu-latn" : "en-US",
                                      )
                                    : "-"}
                              </td>
                              <td className="py-2.5 px-2 text-center text-xs">
                                {stock.batchRestriction && (
                                  <p className="text-amber-300 font-semibold">
                                    {t(
                                      `inventory.warehouse.batchStatus.${stock.batchRestriction.status}`,
                                    )}{" "}
                                    · {stock.batchRestriction.reason}
                                  </p>
                                )}
                                {(canManage || canReviewDisposal) &&
                                  stock.batchRestriction?.status ===
                                    "RECALLED" && (
                                    <button
                                      type="button"
                                      className="px-2 py-1 text-sky-400 underline font-semibold"
                                      onClick={() => setRecallStock(stock)}
                                    >
                                      {t(
                                        canManage
                                          ? "inventory.recall.title"
                                          : "inventory.recall.disposal.title",
                                      )}
                                    </button>
                                  )}
                                {canManage &&
                                  stock.batchNumber?.trim() &&
                                  stock.batchNumber.trim() !== "GENERAL" &&
                                  stock.batchRestriction?.status !==
                                    "RECALLED" &&
                                  (stock.batchRestriction?.status ===
                                  "QUARANTINED"
                                    ? (["RELEASED", "RECALLED"] as const)
                                    : (["QUARANTINED", "RECALLED"] as const)
                                  ).map((status) => (
                                    <button
                                      key={status}
                                      type="button"
                                      disabled={changeBatch.isPending}
                                      className="px-2 py-1 text-sky-400 underline font-semibold"
                                      onClick={() => {
                                        setBatchAction({ stock, status });
                                        setBatchReason("");
                                      }}
                                    >
                                      {t(
                                        `inventory.warehouse.batchAction.${status}`,
                                      )}
                                    </button>
                                  ))}
                              </td>
                            </tr>
                          ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}
            </div>
          ) : (
            <div className="flex items-center justify-center h-64 text-slate-400 text-sm rounded-xl border border-dashed border-slate-800 bg-slate-900/40">
              <div className="text-center space-y-2">
                <WarehouseLucideIcon className="w-8 h-8 mx-auto text-slate-500" />
                <p>
                  {t(
                    "inventory.warehouse.selectWarehouseToView",
                    "اختر مستودعاً من القائمة لعرض التفاصيل",
                  )}
                </p>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
