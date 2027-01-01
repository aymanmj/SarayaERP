import {ConsentChoice,WitnessQueue} from '@/pages/obgyn/components/ObSafety';
import { useEffect, useState } from "react";
import { apiClient } from "@/api/apiClient";
import { toast } from "sonner";
import {
  AlertTriangle,
  Plus,
  RefreshCw,
  ShieldCheck,
  Snowflake,
  Tag,
  Trash2,
} from "lucide-react";
import { ThermalLabelModal } from "@/components/print/ThermalLabelModal";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";

export interface WitnessCandidate {
  id: number;
  fullName: string;
  jobTitle?: string | null;
}

export interface CryoItemRow {
  id: number;
  itemType: string;
  status: string;
  strawCount: number;
  freezeDate: string;
  storageExpiresAt?: string | null;
  renewalCount?: number;
  lastRenewalInvoiceId?: number | null;
  barcodeCode?: string | null;
  witnessSignatureHash?: string | null;
  patient?: { id: number; fullName: string; mrn: string };
  canister?: { code: string; tank?: { code: string; name: string } };
  freezeWitness?: { id: number; fullName: string } | null;
  expiryInfo?: { status: string; daysRemaining: number | null };
}

export interface CryoTankRow {
  id: number;
  code: string;
  name: string;
  location?: string | null;
  canisters: Array<{
    id: number;
    code: string;
    items: CryoItemRow[];
  }>;
}

export function CryoBankPanel() {
  const [freezeConsent,setFreezeConsent]=useState("");
  const [actionConsent,setActionConsent]=useState("");
  const [freezeBarcode,setFreezeBarcode]=useState("");
  const [cycleId,setCycleId]=useState("");
  const [tanks, setTanks] = useState<CryoTankRow[]>([]);
  const [expiring, setExpiring] = useState<CryoItemRow[]>([]);
  const [witnesses, setWitnesses] = useState<WitnessCandidate[]>([]);
  const [loading, setLoading] = useState(false);

  // Tank quick form
  const [tankCode, setTankCode] = useState("");
  const [tankName, setTankName] = useState("");

  // Canister quick form (OB-Wave 3B)
  const [canisterTankId, setCanisterTankId] = useState("");
  const [canisterCode, setCanisterCode] = useState("");

  // Dual-Witness Freeze form (OB-Wave 3B)
  const [showFreezeForm, setShowFreezeForm] = useState(false);
  const [freezePatientSearch, setFreezePatientSearch] = useState("");
  const [freezePatients, setFreezePatients] = useState<
    Array<{ id: number; fullName: string; mrn: string }>
  >([]);
  const [freezePatient, setFreezePatient] = useState<{
    id: number;
    fullName: string;
    mrn: string;
  } | null>(null);
  const [freezeCanisterId, setFreezeCanisterId] = useState("");
  const [freezeType, setFreezeType] = useState("EMBRYO_D5");
  const [freezeStrawCount, setFreezeStrawCount] = useState(1);
  const [freezeWitnessId, setFreezeWitnessId] = useState("");

  // Active Witness Action Modal state
  const [pendingAction, setPendingAction] = useState<{
    kind: "THAW" | "DISCARD";
    item: CryoItemRow;
  } | null>(null);
  const [selectedWitnessId, setSelectedWitnessId] = useState<string>("");
  const [discardReason, setDiscardReason] = useState("");
  const [scannedBarcode, setScannedBarcode] = useState("");
  const [labelCryoId, setLabelCryoId] = useState<number | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const loadAll = async () => {
    try {
      setLoading(true);
      const [tRes, eRes, wRes] = await Promise.all([
        apiClient.get<CryoTankRow[]>("/obgyn/fertility/cryo/tanks"),
        apiClient.get<CryoItemRow[]>(
          "/obgyn/fertility/cryo/expiring?withinDays=60",
        ),
        apiClient.get<WitnessCandidate[]>("/obgyn/fertility/staff/witnesses"),
      ]);
      setTanks(Array.isArray(tRes.data) ? tRes.data : []);
      setExpiring(Array.isArray(eRes.data) ? eRes.data : []);
      setWitnesses(Array.isArray(wRes.data) ? wRes.data : []);
    } catch {
      toast.error("تعذر تحميل بيانات بنك التجميد");
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadAll();
  }, []);

  const handleCreateTank = async () => {
    if (!tankCode.trim() || !tankName.trim()) {
      toast.error("أدخل رمز واسم خزان النيتروجين");
      return;
    }
    try {
      await apiClient.post("/obgyn/fertility/cryo/tanks", {
        code: tankCode.trim(),
        name: tankName.trim(),
      });
      toast.success("تم إنشاء خزان النيتروجين بنجاح");
      setTankCode("");
      setTankName("");
      await loadAll();
    } catch (err: unknown) {
      const msg =
        (err as { response?: { data?: { message?: string } } })?.response?.data
          ?.message || "تعذر إنشاء الخزان";
      toast.error(msg);
    }
  };

  const handleCreateCanister = async () => {
    if (!canisterTankId || !canisterCode.trim()) {
      toast.error("اختر الخزان وأدخل رمز الحاوية");
      return;
    }
    try {
      await apiClient.post("/obgyn/fertility/cryo/canisters", {
        tankId: Number(canisterTankId),
        code: canisterCode.trim(),
      });
      toast.success("تم إضافة الحاوية بنجاح");
      setCanisterCode("");
      await loadAll();
    } catch {
      toast.error("تعذر إضافة الحاوية");
    }
  };

  const searchFreezePatient = async (q: string) => {
    setFreezePatientSearch(q);
    if (q.trim().length < 2) {
      setFreezePatients([]);
      return;
    }
    try {
      const res = await apiClient.get("/patients", {
        params: { search: q.trim(), limit: 6 },
      });
      const items = res.data?.items || res.data?.data || [];
      setFreezePatients(Array.isArray(items) ? items : []);
    } catch {
      setFreezePatients([]);
    }
  };

  const handleFreezeItem = async () => {
    if (!freezePatient || !freezeCanisterId || !freezeWitnessId) {
      toast.error("اختر المريض والحاوية والشاهد الثاني (4-Eyes)");
      return;
    }
    try {
      setSubmitting(true);
      await apiClient.post("/obgyn/fertility/cryo/items", {
        canisterId: Number(freezeCanisterId),
        patientId: freezePatient.id,
        scannedBarcode:freezeBarcode.trim(),consentFormId:Number(freezeConsent),ivfCycleId:cycleId?Number(cycleId):undefined,itemType: freezeType,
        strawCount: freezeStrawCount,
        witnessUserId: Number(freezeWitnessId),
      });
      toast.success("تم إرسال الطلب. لن ينفذ قبل تأكيد الشاهد من حسابه خلال ١٥ دقيقة");
      setShowFreezeForm(false);
      setFreezeBarcode("");setCycleId("");setFreezePatient(null);
      setFreezePatientSearch("");
      setFreezeWitnessId("");
      await loadAll();
    } catch (err: unknown) {
      const msg =
        (err as { response?: { data?: { message?: string } } })?.response?.data
          ?.message || "تعذر تجميد العيّنة";
      toast.error(msg);
    } finally {
      setSubmitting(false);
    }
  };

  const handleRenew = async (itemId: number,expectedCount=0) => {
    try {
      const res = await apiClient.patch(
        `/obgyn/fertility/cryo/items/${itemId}/renew`,
        { renewalYears: 1,expectedCount,requestId:'cryo-'+itemId+'-'+expectedCount+'-1' },
      );
      const invId = res.data?.renewalInvoiceId as number | null | undefined;
      toast.success(
        invId
          ? `تم تجديد التخزين سنة إضافية وإصدار الفاتورة #${invId}`
          : "تم تجديد مدة التخزين سنة إضافية",
      );
      await loadAll();
    } catch {
      toast.error("تعذر تجديد التخزين");
    }
  };

  const handleConfirmWitnessAction = async () => {
    if (!pendingAction) return;
    if (!selectedWitnessId) {
      toast.error("يجب اختيار الشاهد الثاني (رقابة 4 عيون)");
      return;
    }
    if (pendingAction.kind === "DISCARD" && discardReason.trim().length < 5) {
      toast.error("يجب إدخال سبب الإتلاف (5 أحرف على الأقل)");
      return;
    }
    try {
      setSubmitting(true);
      if(!scannedBarcode.trim()||!actionConsent) return toast.error("أرفق الموافقة وامسح رمز القصبة");
      const barcodePayload = scannedBarcode.trim()
        ? {
            scannedBarcode: scannedBarcode.trim(),
            witnessVerificationMode: "BARCODE_SCAN",
          }
        : {};
      if (pendingAction.kind === "THAW") {
        await apiClient.patch(
          `/obgyn/fertility/cryo/items/${pendingAction.item.id}/thaw`,
          { consentFormId:Number(actionConsent),witnessUserId: Number(selectedWitnessId), ...barcodePayload },
        );
        toast.success("تم إرسال الطلب. لن ينفذ قبل تأكيد الشاهد من حسابه خلال ١٥ دقيقة");
      } else {
        await apiClient.patch(
          `/obgyn/fertility/cryo/items/${pendingAction.item.id}/discard`,
          {
            consentFormId:Number(actionConsent),witnessUserId: Number(selectedWitnessId),
            discardReason: discardReason.trim(),
            ...barcodePayload,
          },
        );
        toast.success("تم إرسال الطلب. لن ينفذ قبل تأكيد الشاهد من حسابه خلال ١٥ دقيقة");
      }
      setPendingAction(null);
      setSelectedWitnessId("");
      setDiscardReason("");
      setScannedBarcode("");
      await loadAll();
    } catch (err: unknown) {
      const msg =
        (err as { response?: { data?: { message?: string } } })?.response?.data
          ?.message || "فشل تنفيذ العملية بشاهدين";
      toast.error(msg);
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="space-y-5" dir="rtl">
      <WitnessQueue onChange={loadAll}/>
      {expiring.length > 0 && (
        <div className="rounded-xl p-4 bg-amber-950/40 border border-amber-500/50 space-y-2">
          <div className="flex items-center gap-2 font-bold text-amber-300 text-sm">
            <AlertTriangle className="w-4 h-4 shrink-0" />
            عيّنات قريبة من انتهاء مدة التخزين السنوي أو منتهية ({expiring.length})
          </div>
          <div className="space-y-2">
            {expiring.map((item) => (
              <div
                key={item.id}
                className="flex flex-wrap items-center justify-between gap-2 bg-slate-950/60 border border-amber-500/30 rounded-lg px-3 py-2 text-xs"
              >
                <div>
                  <strong className="text-slate-100">
                    {item.patient?.fullName || "—"} ({item.itemType})
                  </strong>{" "}
                  —{" "}
                  <span className="text-amber-300">
                    {item.expiryInfo?.status === "EXPIRED"
                      ? `منتهي (${Math.abs(item.expiryInfo.daysRemaining ?? 0)} يوم)`
                      : `متبقّي ${item.expiryInfo?.daysRemaining ?? 0} يوم`}
                  </span>
                </div>
                <Button
                  type="button"
                  size="sm"
                  onClick={() => handleRenew(item.id,item.renewalCount)}
                  className="bg-emerald-600 hover:bg-emerald-500 text-white h-7 px-3 text-[11px]"
                >
                  <RefreshCw className="w-3 h-3 ml-1" />
                  تجديد التخزين (+1 سنة)
                </Button>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Create Tank, Canister & Freeze Controls */}
      <Card className="bg-slate-900/60 border border-slate-800 text-slate-100">
        <CardHeader className="pb-2 flex flex-row items-center justify-between">
          <CardTitle className="text-sm font-bold text-cyan-400 flex items-center gap-2">
            <Snowflake className="w-4 h-4" />
            إدارة خزانات النيتروجين وبنك التجميد بنظام الشاهدين (4-Eyes)
          </CardTitle>
          <Button
            type="button"
            size="sm"
            onClick={() => setShowFreezeForm((v) => !v)}
            className="bg-cyan-600 hover:bg-cyan-500 text-white text-xs h-8"
          >
            <Plus className="w-3.5 h-3.5 ml-1" />
            {showFreezeForm ? "إخفاء نموذج التجميد" : "تجميد عيّنة بشاهدين"}
          </Button>
        </CardHeader>
        <CardContent className="space-y-3">
          <div className="flex flex-wrap gap-2 items-end">
            <div className="space-y-1">
              <Label className="text-xs text-slate-400">رمز الخزان</Label>
              <Input
                value={tankCode}
                onChange={(e) => setTankCode(e.target.value)}
                placeholder="TANK-01"
                className="bg-slate-950 border-slate-700 h-9 w-36"
              />
            </div>
            <div className="space-y-1 flex-1 min-w-[180px]">
              <Label className="text-xs text-slate-400">اسم الخزان</Label>
              <Input
                value={tankName}
                onChange={(e) => setTankName(e.target.value)}
                placeholder="خزان الأجنة الرئيسي"
                className="bg-slate-950 border-slate-700 h-9"
              />
            </div>
            <Button
              type="button"
              onClick={handleCreateTank}
              className="bg-cyan-700 hover:bg-cyan-600 text-white h-9 text-xs"
            >
              + إضافة خزان
            </Button>
          </div>

          {tanks.length > 0 && (
            <div className="flex flex-wrap gap-2 items-end border-t border-slate-800 pt-3">
              <div className="space-y-1">
                <Label className="text-xs text-slate-400">الخزان</Label>
                <Select value={canisterTankId} onValueChange={setCanisterTankId}>
                  <SelectTrigger className="bg-slate-950 border-slate-700 h-9 w-48 text-xs">
                    <SelectValue placeholder="اختر الخزان" />
                  </SelectTrigger>
                  <SelectContent className="bg-slate-900 border-slate-700 text-slate-100">
                    {tanks.map((t) => (
                      <SelectItem key={t.id} value={String(t.id)}>
                        {t.name} ({t.code})
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <div className="space-y-1">
                <Label className="text-xs text-slate-400">رمز الحاوية (Canister)</Label>
                <Input
                  value={canisterCode}
                  onChange={(e) => setCanisterCode(e.target.value)}
                  placeholder="CAN-A"
                  className="bg-slate-950 border-slate-700 h-9 w-36"
                />
              </div>
              <Button
                type="button"
                onClick={handleCreateCanister}
                className="bg-slate-700 hover:bg-slate-600 text-white h-9 text-xs"
              >
                + إضافة حاوية
              </Button>
            </div>
          )}

          {showFreezeForm && (
            <div className="border-t border-cyan-500/30 pt-3 bg-slate-950/60 p-3 rounded-xl space-y-3">
              <div className="grid grid-cols-1 md:grid-cols-4 gap-3">
                <div className="space-y-1 relative md:col-span-2">
                  <Label className="text-xs text-slate-400">المريض/ة *</Label>
                  {freezePatient ? (
                    <div className="flex items-center justify-between bg-slate-900 border border-cyan-500/40 rounded-lg px-3 py-1.5 text-xs">
                      <span>
                        {freezePatient.fullName} ({freezePatient.mrn})
                      </span>
                      <button
                        type="button"
                        onClick={() => setFreezePatient(null)}
                        className="text-rose-400 cursor-pointer"
                      >
                        ✕
                      </button>
                    </div>
                  ) : (
                    <>
                      <Input
                        value={freezePatientSearch}
                        onChange={(e) => searchFreezePatient(e.target.value)}
                        placeholder="ابحث بالاسم أو MRN..."
                        className="bg-slate-900 border-slate-700 h-9 text-xs"
                      />
                      {freezePatients.length > 0 && (
                        <div className="absolute z-40 left-0 right-0 mt-1 bg-slate-900 border border-slate-700 rounded-lg max-h-40 overflow-y-auto">
                          {freezePatients.map((p) => (
                            <button
                              key={p.id}
                              type="button"
                              onClick={() => {
                                setFreezePatient(p);
                                setFreezePatients([]);
                                setFreezePatientSearch("");
                              }}
                              className="w-full text-right px-3 py-1.5 text-xs hover:bg-slate-800 flex justify-between"
                            >
                              <span>{p.fullName}</span>
                              <span className="font-mono text-slate-400">{p.mrn}</span>
                            </button>
                          ))}
                        </div>
                      )}
                    </>
                  )}
                </div>
                <div className="space-y-1">
                  <Label className="text-xs text-slate-400">الحاوية *</Label>
                  <Select value={freezeCanisterId} onValueChange={setFreezeCanisterId}>
                    <SelectTrigger className="bg-slate-900 border-slate-700 h-9 text-xs">
                      <SelectValue placeholder="اختر الحاوية" />
                    </SelectTrigger>
                    <SelectContent className="bg-slate-900 border-slate-700 text-slate-100">
                      {tanks.flatMap((t) =>
                        t.canisters.map((c) => (
                          <SelectItem key={c.id} value={String(c.id)}>
                            {t.code} → {c.code}
                          </SelectItem>
                        )),
                      )}
                    </SelectContent>
                  </Select>
                </div>
                <div className="space-y-1">
                  <Label className="text-xs text-slate-400">نوع العيّنة *</Label>
                  <Select value={freezeType} onValueChange={setFreezeType}>
                    <SelectTrigger className="bg-slate-900 border-slate-700 h-9 text-xs">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent className="bg-slate-900 border-slate-700 text-slate-100">
                      <SelectItem value="EMBRYO_D5">أجنة يوم 5</SelectItem>
                      <SelectItem value="EMBRYO_D3">أجنة يوم 3</SelectItem>
                      <SelectItem value="OOCYTES">بويضات</SelectItem>
                      <SelectItem value="SPERM">حيوانات منوية</SelectItem>
                      <SelectItem value="TESTICULAR_TISSUE">نسيج خصية</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
                <div className="space-y-1">
                  <Label className="text-xs text-slate-400">عدد القصبات</Label>
                  <Input
                    type="number"
                    min={1}
                    value={freezeStrawCount}
                    onChange={(e) => setFreezeStrawCount(Number(e.target.value) || 1)}
                    className="bg-slate-900 border-slate-700 h-9 text-xs"
                  />
                </div>
                <div className="space-y-1 md:col-span-2">
                  <ConsentChoice purpose="CRYO_FREEZE" patientId={freezePatient?.id} value={freezeConsent} onChange={setFreezeConsent}/>
 <input placeholder="امسح رمز القصبة الفريد قبل التجميد" className="w-full bg-slate-950 p-2 text-white" value={freezeBarcode} onChange={e=>setFreezeBarcode(e.target.value)}/>
 <input type="number" min={1} placeholder="رقم دورة الإخصاب (إلزامي للأجنة)" className="w-full bg-slate-950 p-2 text-white" value={cycleId} onChange={e=>setCycleId(e.target.value)}/>
 <Label className="text-xs text-slate-400">الشاهد الثاني (4-Eyes) *</Label>
                  <Select value={freezeWitnessId} onValueChange={setFreezeWitnessId}>
                    <SelectTrigger className="bg-slate-900 border-slate-700 h-9 text-xs">
                      <SelectValue placeholder="اختر الشاهد الثاني" />
                    </SelectTrigger>
                    <SelectContent className="bg-slate-900 border-slate-700 text-slate-100">
                      {witnesses.map((w) => (
                        <SelectItem key={w.id} value={String(w.id)}>
                          {w.fullName}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
                <div className="flex items-end">
                  <Button
                    type="button"
                    disabled={submitting}
                    onClick={handleFreezeItem}
                    className="bg-emerald-600 hover:bg-emerald-500 text-white w-full h-9 text-xs"
                  >
                    {submitting ? "جاري التجميد..." : "اعتماد التجميد بشاهدين"}
                  </Button>
                </div>
              </div>
            </div>
          )}
        </CardContent>
      </Card>

      {/* Tanks & Canisters Explorer */}
      {loading ? (
        <div className="text-center text-xs text-slate-400 py-8">
          جاري تحميل خزانات النيتروجين...
        </div>
      ) : tanks.length === 0 ? (
        <div className="text-center text-xs text-slate-500 py-8 border border-dashed border-slate-800 rounded-xl">
          لا توجد خزانات نيتروجين مسجّلة في هذه المؤسسة بعد.
        </div>
      ) : (
        <div className="space-y-4">
          {tanks.map((tank) => (
            <Card
              key={tank.id}
              className="bg-slate-900/50 border border-slate-800 text-slate-100"
            >
              <CardHeader className="pb-2">
                <CardTitle className="text-sm font-bold text-white flex items-center justify-between">
                  <span>
                    {tank.name} ({tank.code})
                  </span>
                  <span className="text-xs text-slate-400 font-normal">
                    {tank.canisters.length} حاويات
                  </span>
                </CardTitle>
              </CardHeader>
              <CardContent className="space-y-3">
                {tank.canisters.map((can) => (
                  <div
                    key={can.id}
                    className="rounded-xl border border-slate-800 bg-slate-950/50 p-3 space-y-2"
                  >
                    <div className="text-xs font-bold text-cyan-300">
                      حاوية: {can.code} ({can.items.length} عيّنة)
                    </div>
                    {can.items.length === 0 ? (
                      <div className="text-[11px] text-slate-500">
                        فارغة
                      </div>
                    ) : (
                      <div className="space-y-2">
                        {can.items.map((item) => (
                          <div
                            key={item.id}
                            className="flex flex-wrap items-center justify-between gap-2 border border-slate-800 rounded-lg p-2.5 text-xs"
                          >
                            <div className="space-y-0.5">
                              <div className="font-bold text-slate-100">
                                {item.patient?.fullName || "—"} — {item.itemType} ({item.strawCount} قصبة)
                              </div>
                              <div className="text-[10px] text-slate-400 flex flex-wrap gap-3">
                                <span>الحالة: {item.status}</span>
                                {item.barcodeCode && (
                                  <span className="font-mono text-cyan-300" dir="ltr">
                                    {item.barcodeCode}
                                  </span>
                                )}
                                {item.lastRenewalInvoiceId && (
                                  <span className="text-sky-300">
                                    فاتورة تجديد #{item.lastRenewalInvoiceId}
                                  </span>
                                )}
                                {item.witnessSignatureHash && (
                                  <span className="text-emerald-400 inline-flex items-center gap-1">
                                    <ShieldCheck className="w-3 h-3" /> موثّق بشاهدين
                                  </span>
                                )}
                                {item.storageExpiresAt && (
                                  <span>
                                    الانتهاء:{" "}
                                    {new Date(item.storageExpiresAt).toLocaleDateString("ar-LY")}
                                  </span>
                                )}
                              </div>
                            </div>
                            <div className="flex flex-wrap gap-1.5">
                              <Button
                                type="button"
                                size="sm"
                                onClick={() => setLabelCryoId(item.id)}
                                className="bg-slate-800 hover:bg-slate-700 text-sky-300 h-7 px-2 text-[10px]"
                              >
                                <Tag className="w-3 h-3 ml-1" /> ملصق ZPL
                              </Button>
                              {item.status === "FROZEN" && (
                                <>
                                  <Button
                                    type="button"
                                    size="sm"
                                    onClick={() => handleRenew(item.id,item.renewalCount)}
                                    className="bg-emerald-700 hover:bg-emerald-600 text-white h-7 px-2 text-[10px]"
                                  >
                                    <RefreshCw className="w-3 h-3 ml-1" /> تجديد
                                  </Button>
                                  <Button
                                    type="button"
                                    size="sm"
                                    onClick={() =>
                                      setPendingAction({ kind: "THAW", item })
                                    }
                                    className="bg-sky-700 hover:bg-sky-600 text-white h-7 px-2 text-[10px]"
                                  >
                                    إذابة بشاهدين
                                  </Button>
                                </>
                              )}
                              {item.status !== "DISCARDED" && (
                                <Button
                                  type="button"
                                  size="sm"
                                  onClick={() =>
                                    setPendingAction({ kind: "DISCARD", item })
                                  }
                                  className="bg-rose-700 hover:bg-rose-600 text-white h-7 px-2 text-[10px]"
                                >
                                  <Trash2 className="w-3 h-3 ml-1" /> إتلاف بشاهدين
                                </Button>
                              )}
                            </div>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                ))}
              </CardContent>
            </Card>
          ))}
        </div>
      )}

      {/* Dual-Witness Confirmation Dialog */}
      {pendingAction && (
        <div
          className="fixed inset-0 z-[90] flex items-center justify-center bg-black/75 p-4"
          role="dialog"
          aria-modal="true"
          aria-label="تأكيد الشاهد الثاني"
        >
          <div className="bg-slate-900 border border-slate-700 rounded-2xl w-full max-w-md p-5 space-y-4 text-slate-100">
            <h4 className="font-bold text-base text-amber-300">
              {pendingAction.kind === "THAW"
                ? "إذابة العيّنة بتوثيق الشاهدين (4-Eyes)"
                : "إتلاف العيّنة بتوثيق الشاهدين (4-Eyes)"}
            </h4>
            <div className="text-xs text-slate-300">
              العيّنة: {pendingAction.item.patient?.fullName} —{" "}
              {pendingAction.item.itemType}
            </div>
            <div className="space-y-1">
              <Label className="text-xs text-slate-400">
                الشاهد الثاني (موظف مختلف في المؤسسة) *
              </Label>
              <Select
                value={selectedWitnessId}
                onValueChange={setSelectedWitnessId}
              >
                <SelectTrigger className="bg-slate-950 border-slate-700">
                  <SelectValue placeholder="اختر الشاهد الثاني" />
                </SelectTrigger>
                <SelectContent className="bg-slate-900 border-slate-700 text-slate-100">
                  {witnesses.map((w) => (
                    <SelectItem key={w.id} value={String(w.id)}>
                      {w.fullName}
                      {w.jobTitle ? ` — ${w.jobTitle}` : ""}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-1">
              <ConsentChoice purpose={'CRYO_'+pendingAction.kind} patientId={pendingAction.item.patient?.id} value={actionConsent} onChange={setActionConsent}/>
 <Label className="text-xs text-slate-400">
                مسح باركود القصبة (إلزامي)
              </Label>
              <Input
                value={scannedBarcode}
                onChange={(e) => setScannedBarcode(e.target.value)}
                placeholder="امسح رمز القصبة"
                className="bg-slate-950 border-slate-700 font-mono"
              />
            </div>
            {pendingAction.kind === "DISCARD" && (
              <div className="space-y-1">
                <Label className="text-xs text-slate-400">سبب الإتلاف *</Label>
                <Input
                  value={discardReason}
                  onChange={(e) => setDiscardReason(e.target.value)}
                  placeholder="مثال: طلب رسمي من الزوجين / انتهاء المدة القانونية"
                  className="bg-slate-950 border-slate-700"
                />
              </div>
            )}
            <div className="flex justify-end gap-2 pt-2">
              <Button
                type="button"
                variant="secondary"
                onClick={() => {
                  setPendingAction(null);
                  setSelectedWitnessId("");
                  setDiscardReason("");
                }}
                className="bg-slate-800 text-slate-200 text-xs"
              >
                إلغاء
              </Button>
              <Button
                type="button"
                disabled={submitting}
                onClick={handleConfirmWitnessAction}
                className={
                  pendingAction.kind === "DISCARD"
                    ? "bg-rose-600 hover:bg-rose-500 text-white text-xs"
                    : "bg-sky-600 hover:bg-sky-500 text-white text-xs"
                }
              >
                {submitting ? "جاري التوثيق..." : "اعتماد بشاهدين"}
              </Button>
            </div>
          </div>
        </div>
      )}

      {labelCryoId && (
        <ThermalLabelModal
          kind="CRYO_STRAW"
          entityId={labelCryoId}
          onClose={() => setLabelCryoId(null)}
        />
      )}
    </div>
  );
}
