import { useTranslation } from "react-i18next";
import React, { useEffect, useRef, useState } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { toast } from "sonner";
import { procurementApi } from "@/api/procurementApi";
import { apiClient } from "@/api/apiClient";

export function CreatePurchaseRequestPage() {
  const { t, i18n } = useTranslation();
  const isRtl = i18n.language === "ar";

  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const prefillApplied = useRef(false);
  const [departmentId, setDepartmentId] = useState<string>("");
  const [notes, setNotes] = useState("");
   
  const [items, setItems] = useState<{ productId: string; quantity: number; uomId?: string; productUoms: any[] }[]>([]);
  const [saving, setSaving] = useState(false);

  // Load Departments
  const { data: departments = [] } = useQuery({
    queryKey: ['departments'],
    queryFn: async () => {
      const res = await apiClient.get('/departments');
      return res.data;
    }
  });

  // Load Products (Simplistic implementation for demo - usually a paginated search or select)
  const { data: products = [] } = useQuery({
    queryKey: ['products'],
    queryFn: async () => {
      const res = await apiClient.get('/inventory/products');
      return res.data;
    }
  });

  useEffect(() => {
    if (prefillApplied.current) return;
    const qpProductId = searchParams.get("productId");
    if (!qpProductId) {
      prefillApplied.current = true;
      return;
    }
    if (products.length === 0) return;
    const selectedProduct = products.find((p: any) => p.id === Number(qpProductId));
    const productUoms = selectedProduct?.productUoms || [];
    const uomId = selectedProduct?.baseUomId
      ? String(selectedProduct.baseUomId)
      : productUoms.length > 0
        ? String(productUoms[0].uomId)
        : "";
    setItems([{ productId: qpProductId, quantity: 1, uomId, productUoms }]);
    prefillApplied.current = true;
  }, [searchParams, products]);

  const addItem = () => {
    setItems([...items, { productId: "", quantity: 1, productUoms: [] }]);
  };

  const removeItem = (index: number) => {
    const newItems = [...items];
    newItems.splice(index, 1);
    setItems(newItems);
  };

  const handleItemChange = (index: number, field: string, value: string | number) => {
    const newItems = [...items];
     
    (newItems[index] as any)[field] = value;

    // Load UOMs if product changes
    if (field === 'productId') {
       
      const selectedProduct = products.find((p: any) => p.id === Number(value));
      if (selectedProduct) {
        newItems[index].productUoms = selectedProduct.productUoms || [];
        // Auto select base UOM or first UOM
        if (selectedProduct.baseUomId) {
          newItems[index].uomId = String(selectedProduct.baseUomId);
        } else if (selectedProduct.productUoms?.length > 0) {
          newItems[index].uomId = String(selectedProduct.productUoms[0].uomId);
        } else {
          newItems[index].uomId = "";
        }
      }
    }
    
    setItems(newItems);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();

    if (items.length === 0) {
      toast.error(t("inventory.materialRequest.create.toast.noItems", "يرجى إضافة صنف واحد على الأقل"));
      return;
    }

    const invalidItems = items.some(i => !i.productId || i.quantity <= 0 || !i.uomId);
    if (invalidItems) {
      toast.error(t("inventory.purchaseRequest.create.toast.invalidItems", "يرجى التأكد من اختيار الصنف والوحدة وتحديد كمية صحيحة لكل سطر"));
      return;
    }

    setSaving(true);
    try {
      const payload = {
        departmentId: departmentId ? Number(departmentId) : undefined,
        notes: notes || undefined,
        items: items.map(i => ({
          productId: Number(i.productId),
          quantity: Number(i.quantity),
          uomId: Number(i.uomId)
        }))
      };

      await procurementApi.createPurchaseRequest(payload);
      toast.success(t("inventory.purchaseRequest.create.toast.success", "تم إنشاء طلب الشراء بنجاح"));
      navigate(`/inventory/dashboard`); // Or go to PR list page when created
     
    } catch (error: any) {
      console.error(error);
      toast.error(error.response?.data?.message || t("inventory.purchaseRequest.create.toast.error", "حدث خطأ أثناء إنشاء الطلب"));
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="flex flex-col h-full text-slate-100 p-4 md:p-6 space-y-6 overflow-y-auto custom-scrollbar" dir={isRtl ? "rtl" : "ltr"}>
      {/* Header */}
      <div className="flex justify-between items-center bg-slate-900 border border-slate-800 rounded-2xl p-5 shadow-sm">
        <div>
          <h1 className="text-2xl font-bold text-white flex items-center gap-3">
            <div className="p-2 bg-emerald-500/20 text-emerald-400 rounded-xl">
               🛒
            </div>
            {t("inventory.purchaseRequest.create.title", "طلب شراء جديد (Purchase Request)")}
          </h1>
          <p className="text-sm text-slate-400 mt-1">
            {t("inventory.purchaseRequest.create.subtitle", "إنشاء طلب جديد لشراء أصناف ومواد للمؤسسة.")}
          </p>
        </div>
        <div className="flex gap-3">
          <button
            onClick={() => navigate("/inventory/dashboard")}
            className="px-5 py-2 bg-slate-800 hover:bg-slate-700 text-slate-300 rounded-xl text-sm font-bold transition-colors"
          >
            {t("common.cancel", "إلغاء")}
          </button>
          <button
            onClick={handleSubmit}
            disabled={saving}
            className="px-6 py-2 bg-emerald-600 hover:bg-emerald-500 text-white rounded-xl text-sm font-bold shadow-lg shadow-emerald-900/20 transition-all disabled:opacity-50"
          >
            {saving ? t("common.saving", "جاري الحفظ...") : t("inventory.purchaseRequest.create.saveBtn", "حفظ الطلب")}
          </button>
        </div>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        {/* Left Column: Form Details */}
        <div className="lg:col-span-1 space-y-6">
          <div className="bg-slate-900/60 border border-slate-800 rounded-2xl p-6">
            <h2 className="text-base font-bold text-slate-200 mb-6 border-b border-slate-800 pb-2">
              {t("inventory.purchaseRequest.create.basicInfo", "البيانات الأساسية")}
            </h2>
            
            <div className="space-y-4">
              <div className="flex flex-col gap-2">
                <label className="text-xs font-bold text-slate-400">{t("inventory.purchaseRequest.create.requestingDepartment", "القسم الطالب")}</label>
                <select
                  value={departmentId}
                  onChange={(e) => setDepartmentId(e.target.value)}
                  className="w-full bg-slate-950 border border-slate-700 rounded-xl py-2.5 px-3 text-sm focus:border-emerald-500 outline-none transition-all"
                >
                  <option value="">{t("inventory.purchaseRequest.create.selectDepartment", "(اختياري) اختر القسم...")}</option>
                  { }
                  {departments.map((d: any) => (
                    <option key={d.id} value={d.id}>{d.name}</option>
                  ))}
                </select>
              </div>

              <div className="flex flex-col gap-2 pt-2">
                <label className="text-xs font-bold text-slate-400">{t("inventory.purchaseRequest.create.notesLabel", "ملاحظات ومبررات الطلب")}</label>
                <textarea
                  value={notes}
                  onChange={(e) => setNotes(e.target.value)}
                  placeholder={t("inventory.purchaseRequest.create.notesPlaceholder", "ملاحظات توضح سبب الشراء...")}
                  className="w-full bg-slate-950 border border-slate-700 rounded-xl py-2.5 px-3 text-sm focus:border-emerald-500 outline-none transition-all min-h-[100px] resize-none"
                />
              </div>
            </div>
          </div>
        </div>

        {/* Right Column: Items */}
        <div className="lg:col-span-2 space-y-6">
          <div className="bg-slate-900/60 border border-slate-800 rounded-2xl p-6">
            <div className="flex justify-between items-center border-b border-slate-800 pb-4 mb-4">
              <h2 className="text-base font-bold text-slate-200">
                {t("inventory.purchaseRequest.create.requestedItems", "الأصناف المطلوبة")}
              </h2>
              <button
                type="button"
                onClick={addItem}
                className="px-4 py-1.5 bg-slate-800 hover:bg-slate-700 text-emerald-400 rounded-lg text-xs font-bold border border-slate-700 transition-all flex items-center gap-1"
              >
                <span>+</span> {t("inventory.purchaseRequest.create.addItemBtn", "إضافة صنف")}
              </button>
            </div>

            {items.length === 0 ? (
              <div className="text-center py-12 text-slate-500 border border-dashed border-slate-800 rounded-xl bg-slate-950/50">
                <p className="text-sm">{t("inventory.purchaseRequest.create.emptyItems", "لم يتم إضافة أي أصناف للطلب")}</p>
                <button
                  type="button"
                  onClick={addItem}
                  className="mt-3 px-4 py-2 bg-slate-800 hover:bg-slate-700 text-white rounded-lg text-xs font-bold transition-all"
                >
                  {t("inventory.purchaseRequest.create.addFirstItemBtn", "إضافة الصنف الأول")}
                </button>
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className={`w-full text-sm ${isRtl ? "text-right" : "text-left"}`}>
                  <thead className="text-[10px] uppercase text-slate-500 bg-slate-950/50">
                    <tr>
                      <th className="px-3 py-3 font-bold rounded-r-xl">{t("inventory.warehouse.tableProduct", "الصنف")}</th>
                      <th className="px-3 py-3 font-bold w-32">{t("inventory.warehouse.tableQuantity", "الكمية")}</th>
                      <th className="px-3 py-3 font-bold w-48">{t("inventory.purchaseRequest.create.uomLabel", "الوحدة (UOM)")}</th>
                      <th className="px-3 py-3 font-bold w-16 text-center rounded-l-xl"></th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-800/50">
                    {items.map((item, index) => (
                      <tr key={index}>
                        <td className="px-2 py-3">
                          <select
                            value={item.productId}
                            onChange={(e) => handleItemChange(index, "productId", e.target.value)}
                            className="w-full bg-slate-950 border border-slate-700 rounded-lg py-2 px-2 text-xs focus:border-emerald-500 outline-none"
                          >
                            <option value="">{t("inventory.purchaseRequest.create.selectProduct", "اختر الصنف...")}</option>
                            { }
                            {products.map((p: any) => (
                              <option key={p.id} value={p.id}>{p.code ? `[${p.code}] ` : ''}{p.name}</option>
                            ))}
                          </select>
                        </td>
                        <td className="px-2 py-3">
                          <input
                            type="number"
                            min="1"
                            value={item.quantity}
                            onChange={(e) => handleItemChange(index, "quantity", e.target.value)}
                            className="w-full bg-slate-950 border border-slate-700 rounded-lg py-2 px-2 text-xs focus:border-emerald-500 outline-none text-center"
                          />
                        </td>
                        <td className="px-2 py-3">
                          <select
                            value={item.uomId || ""}
                            onChange={(e) => handleItemChange(index, "uomId", e.target.value)}
                            className="w-full bg-slate-950 border border-slate-700 rounded-lg py-2 px-2 text-xs focus:border-emerald-500 outline-none"
                            disabled={!item.productId}
                          >
                            <option value="">{t("inventory.purchaseRequest.create.selectUom", "اختر الوحدة...")}</option>
                            { }
                            {item.productUoms?.map((pu: any) => (
                              <option key={pu.id} value={pu.uomId}>
                                {pu.uom?.name || `${t("inventory.purchaseRequest.create.uomIdPrefix", "وحدة رقم")} ${pu.uomId}`} ({t("inventory.purchaseRequest.create.conversionRateLabel", "معامل:")} {pu.conversionRate})
                              </option>
                            ))}
                          </select>
                        </td>
                        <td className="px-2 py-3 text-center">
                          <button
                            type="button"
                            onClick={() => removeItem(index)}
                            className="p-1.5 text-rose-500 hover:bg-rose-500/10 rounded-lg transition-colors"
                            title={t("inventory.purchaseRequest.create.deleteRow", "حذف السطر")}
                          >
                            ❌
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
