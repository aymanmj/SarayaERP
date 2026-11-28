// src/pages/ActiveInpatientsPage.tsx

import { useEffect, useMemo, useRef, useState } from "react";
import { apiClient } from "../api/apiClient";
import { toast } from "sonner";
import { useNavigate } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { useQuery } from "@tanstack/react-query";
import {
  AlertCircle,
  ArrowRightLeft,
  Baby,
  Bed,
  BedDouble,
  FileText,
  LogOut,
  MoreHorizontal,
  RefreshCw,
  Scissors,
  Search,
  Stethoscope,
  Users,
  X,
} from "lucide-react";
import { formatDate } from "@/lib/utils";
import { RequestTransferModal } from "./clinical/transfers/RequestTransferModal";
import { NicuSeparationModal } from "./clinical/icu/NicuSeparationModal";
import {
  SarayaFilterSelect,
  SarayaKpiCard,
  SarayaLtrBadge,
  SarayaPageHeader,
} from "../components/ui/SarayaPrimitives";

type ActiveInpatient = {
  id: number; // encounterId
  admissionDate: string;
  patient: {
    id: number;
    fullName: string;
    mrn: string;
    gender?: string;
  };
  doctor?: {
    fullName: string;
  };
  bedAssignments: {
    bed: {
      id: number;
      bedNumber: string;
      ward: {
        name: string;
      };
    };
  }[];
  admission?: {
    id: number;
    primaryDiagnosis?: string;
  };
};

type WardTree = {
  id: number;
  name: string;
  rooms: {
    id: number;
    roomNumber: string;
    beds: {
      id: number;
      bedNumber: string;
      status: string;
    }[];
  }[];
};

export default function ActiveInpatientsPage() {
  const { t, i18n } = useTranslation();
  const isRtl = i18n.language === "ar";
  const navigate = useNavigate();

  const [searchQuery, setSearchQuery] = useState("");
  const [wardFilter, setWardFilter] = useState("");
  const [openMenuId, setOpenMenuId] = useState<number | null>(null);
  const menuContainerRef = useRef<HTMLDivElement | null>(null);

  // Bed Assignment Modal
  const [showBedModal, setShowBedModal] = useState(false);
  const [selectedPatient, setSelectedPatient] = useState<ActiveInpatient | null>(null);
  const [selectedWard, setSelectedWard] = useState("");
  const [selectedBed, setSelectedBed] = useState("");
  const [assigningBed, setAssigningBed] = useState(false);

  // Transfer Request Modal
  const [showTransferModal, setShowTransferModal] = useState(false);
  const [transferPatient, setTransferPatient] = useState<{
    id: number;
    name: string;
    fromBedId: number | null;
  }>({ id: 0, name: "", fromBedId: null });

  // NICU Separation Modal
  const [showNicuModal, setShowNicuModal] = useState(false);
  const [nicuMother, setNicuMother] = useState<{ id: number; name: string }>({
    id: 0,
    name: "",
  });

  useEffect(() => {
    const handleOutside = (e: MouseEvent) => {
      if (
        menuContainerRef.current &&
        !menuContainerRef.current.contains(e.target as Node)
      ) {
        setOpenMenuId(null);
      }
    };
    const handleEscape = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpenMenuId(null);
    };
    document.addEventListener("mousedown", handleOutside);
    document.addEventListener("keydown", handleEscape);
    return () => {
      document.removeEventListener("mousedown", handleOutside);
      document.removeEventListener("keydown", handleEscape);
    };
  }, []);

  const {
    data: patients = [],
    isLoading: loading,
    refetch: loadData,
  } = useQuery({
    queryKey: ["active-inpatients"],
    queryFn: async () => {
      const res = await apiClient.get<ActiveInpatient[]>(
        "/encounters/list/active-inpatients",
      );
      return res.data;
    },
    meta: {
      errorMessage: t("inpatients.loadFailed", "فشل تحميل قائمة المنومين."),
    },
  });

  const { data: wardTree = [], refetch: loadWardTree } = useQuery({
    queryKey: ["beds-tree"],
    queryFn: async () => {
      const res = await apiClient.get<WardTree[]>("/beds/tree");
      return res.data;
    },
  });

  const wardNames = useMemo(() => {
    const set = new Set<string>();
    for (const p of patients) {
      const w = p.bedAssignments[0]?.bed?.ward?.name;
      if (w) set.add(w);
    }
    return Array.from(set);
  }, [patients]);

  const filteredPatients = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return patients.filter((p) => {
      if (wardFilter && p.bedAssignments[0]?.bed?.ward?.name !== wardFilter) {
        return false;
      }
      if (!q) return true;
      return (
        p.patient.fullName.toLowerCase().includes(q) ||
        p.patient.mrn.toLowerCase().includes(q) ||
        String(p.id).includes(q) ||
        (p.doctor?.fullName || "").toLowerCase().includes(q)
      );
    });
  }, [patients, searchQuery, wardFilter]);

  const kpis = useMemo(() => {
    const assignedCount = patients.filter((p) => p.bedAssignments.length > 0).length;
    return {
      total: patients.length,
      assigned: assignedCount,
      unassigned: patients.length - assignedCount,
    };
  }, [patients]);

  const handleDischarge = async (
    encounterId: number,
    patientName: string,
    admissionId?: number,
  ) => {
    if (!admissionId) {
      toast.error(
        t(
          "inpatients.dischargeNoAdmission",
          "بيانات الدخول (الإيواء) غير متوفرة لهذا المريض.",
        ),
      );
      return;
    }

    const confirmDischargeMsg = t("inpatients.dischargeConfirm", {
      defaultValue:
        "هل أنت متأكد من إجراء خروج للمريض: {{patientName}}؟\nسيتم مراجعة خطة الخروج الطبية والموقف المالي.",
      patientName,
    });
    if (!confirm(confirmDischargeMsg)) return;

    try {
      await apiClient.post(`/admissions/${admissionId}/discharge`, {});
      toast.success(
        t(
          "inpatients.dischargeSuccess",
          "تم إجراء الخروج بنجاح. السرير الآن في حالة 'تنظيف'.",
        ),
      );
      loadData();
    } catch (err: any) {
      console.error(err);
      const msg =
        err?.response?.data?.message ||
        t("inpatients.dischargeError", "فشل إجراء الخروج.");
      if (
        msg.includes("خطة الخروج الطبية غير مكتملة") ||
        msg.includes("discharge plan")
      ) {
        toast.error(
          t(
            "inpatients.dischargeIncompletePlan",
            "خطة الخروج الطبية غير مكتملة. سيتم تحويلك لصفحة تخطيط الخروج.",
          ),
        );
        navigate("/discharge-planning");
      } else {
        toast.error(msg);
      }
    }
  };

  const openBedModal = (patient: ActiveInpatient) => {
    setSelectedPatient(patient);
    setSelectedWard("");
    setSelectedBed("");
    setShowBedModal(true);
  };

  const handleAssignBed = async () => {
    if (!selectedPatient || !selectedBed) return;
    setAssigningBed(true);
    try {
      await apiClient.post("/beds/assign", {
        encounterId: selectedPatient.id,
        bedId: Number(selectedBed),
      });
      toast.success(t("inpatients.assignBedSuccess", "تم تعيين السرير بنجاح!"));
      setShowBedModal(false);
      loadData();
      loadWardTree();
    } catch (err: any) {
      toast.error(
        err?.response?.data?.message ||
          t("inpatients.assignBedFailed", "فشل تعيين السرير"),
      );
    } finally {
      setAssigningBed(false);
    }
  };

  const openTransferModal = (patient: ActiveInpatient) => {
    setTransferPatient({
      id: patient.id,
      name: patient.patient.fullName,
      fromBedId: patient.bedAssignments[0]?.bed.id || null,
    });
    setShowTransferModal(true);
  };

  const openNicuModal = (patient: ActiveInpatient) => {
    setNicuMother({
      id: patient.patient.id,
      name: patient.patient.fullName,
    });
    setShowNicuModal(true);
  };

  const availableBeds = selectedWard
    ? wardTree
        .find((w) => w.id === Number(selectedWard))
        ?.rooms.flatMap((room) =>
          room.beds
            .filter((b) => b.status === "AVAILABLE")
            .map((b) => ({
              ...b,
              roomNumber: room.roomNumber,
            })),
        ) || []
    : [];

  return (
    <div
      className="flex flex-col h-full text-slate-100 p-4 md:p-6 space-y-5"
      dir={isRtl ? "rtl" : "ltr"}
    >
      {/* Header */}
      <SarayaPageHeader
        icon={<BedDouble className="w-5 h-5" />}
        title={t("inpatients.title", "حالات الإيواء (Inpatients)")}
        subtitle={t(
          "inpatients.description",
          "قائمة المرضى المتواجدين حالياً في غرف الإيواء.",
        )}
        actions={
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => navigate("/doctor-rounds")}
              className="px-4 py-2 bg-sky-600 hover:bg-sky-500 text-white rounded-xl text-xs md:text-sm font-bold shadow-sm inline-flex items-center gap-2 transition-colors cursor-pointer"
            >
              <Stethoscope className="w-4 h-4" />
              {t("inpatients.roundsBtn", "المرور الطبي (My Rounds)")}
            </button>
            <button
              type="button"
              onClick={() => loadData()}
              className="px-4 py-2 bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-100 rounded-xl text-xs md:text-sm font-semibold inline-flex items-center gap-2 transition-colors cursor-pointer"
            >
              <RefreshCw className="w-4 h-4" />
              {t("inpatients.refreshBtn", "تحديث")}
            </button>
          </div>
        }
      />

      {/* 3 KPI Strip */}
      <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
        <SarayaKpiCard
          label={t("inpatients.kpiTotal", "إجمالي المنومين")}
          value={kpis.total}
          accent="sky"
          icon={<Users className="w-5 h-5" />}
        />
        <SarayaKpiCard
          label={t("inpatients.kpiAssigned", "مُسكّنون على أسرّة")}
          value={kpis.assigned}
          accent="emerald"
          icon={<Bed className="w-5 h-5" />}
        />
        <SarayaKpiCard
          label={t("inpatients.kpiUnassigned", "بانتظار تعيين سرير")}
          value={kpis.unassigned}
          accent="amber"
          icon={<AlertCircle className="w-5 h-5" />}
        />
      </div>

      {/* Filters Bar */}
      <div className="saraya-card bg-slate-900/60 border border-slate-800 p-3.5 rounded-2xl flex flex-wrap gap-3 items-center shadow-sm">
        <div className="flex-1 min-w-[240px] relative">
          <Search
            className={`w-4 h-4 absolute top-1/2 -translate-y-1/2 text-slate-500 pointer-events-none ${
              isRtl ? "right-3.5" : "left-3.5"
            }`}
          />
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder={t(
              "inpatients.searchPlaceholder",
              "بحث باسم المريض، رقم الملف MRN، أو الطبيب...",
            )}
            className={`w-full bg-slate-950 border border-slate-800 rounded-xl py-2 text-sm focus:border-sky-500 outline-none ${
              isRtl ? "pr-10 pl-4" : "pl-10 pr-4"
            }`}
          />
        </div>
        <div className="w-52">
          <SarayaFilterSelect
            value={wardFilter}
            onChange={setWardFilter}
            placeholder={t("inpatients.allWards", "كل العنابر")}
            allLabel={t("inpatients.allWards", "كل العنابر")}
            options={wardNames.map((w) => ({ value: w, label: w }))}
          />
        </div>
      </div>

      {/* Table */}
      <div
        ref={menuContainerRef}
        className="flex-1 saraya-card rounded-2xl border border-slate-800 bg-slate-900/50 overflow-auto shadow-sm"
      >
        <table className={`w-full text-sm ${isRtl ? "text-right" : "text-left"}`}>
          <thead className="bg-slate-950/60 text-slate-400 border-b border-slate-800 text-xs sticky top-0 z-10">
            <tr>
              <th className="px-5 py-3.5 font-semibold">
                {t("inpatients.table.admissionNumber")}
              </th>
              <th className="px-5 py-3.5 font-semibold">
                {t("inpatients.table.admissionDate")}
              </th>
              <th className="px-5 py-3.5 font-semibold">
                {t("inpatients.table.patient")}
              </th>
              <th className="px-5 py-3.5 font-semibold">
                {t("inpatients.table.doctor")}
              </th>
              <th className="px-5 py-3.5 font-semibold">
                {t("inpatients.table.location")}
              </th>
              <th className="px-5 py-3.5 font-semibold text-center">
                {t("inpatients.table.actions")}
              </th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-800/50 text-xs">
            {loading && (
              <tr>
                <td colSpan={6} className="text-center py-12 text-slate-500">
                  {t("common.loading")}
                </td>
              </tr>
            )}
            {!loading && filteredPatients.length === 0 && (
              <tr>
                <td colSpan={6} className="text-center py-12 text-slate-500">
                  {t("inpatients.emptyList")}
                </td>
              </tr>
            )}

            {filteredPatients.map((p) => {
              const bedInfo = p.bedAssignments[0]?.bed;
              const wardName = p.bedAssignments[0]?.bed.ward.name;
              const isMenuOpen = openMenuId === p.id;
              return (
                <tr key={p.id} className="hover:bg-white/[0.02] transition-colors">
                  <td className="px-5 py-3.5">
                    <SarayaLtrBadge className="px-2 py-0.5 rounded-md bg-sky-500/15 text-sky-400 border border-sky-500/25 font-bold">
                      #{p.id}
                    </SarayaLtrBadge>
                  </td>
                  <td className="px-5 py-3.5 text-slate-300 tabular-nums">
                    <div>{formatDate(p.admissionDate || "")}</div>
                    <div className="text-[11px] text-slate-500">
                      {new Date(p.admissionDate).toLocaleTimeString(
                        isRtl ? "ar-LY" : "en-US",
                        { hour: "2-digit", minute: "2-digit" },
                      )}
                    </div>
                  </td>
                  <td className="px-5 py-3.5">
                    <div className="flex flex-col items-start gap-1">
                      <span className="font-semibold text-slate-100 text-sm">
                        {p.patient.fullName}
                      </span>
                      <SarayaLtrBadge className="text-[11px] text-slate-400">
                        {p.patient.mrn}
                      </SarayaLtrBadge>
                    </div>
                  </td>
                  <td className="px-5 py-3.5 text-slate-300 font-medium">
                    {p.doctor?.fullName || "—"}
                  </td>
                  <td className="px-5 py-3.5">
                    {bedInfo ? (
                      <div className="flex items-center gap-2 flex-wrap">
                        <span className="px-2.5 py-1 rounded-lg bg-slate-800/80 border border-slate-700 text-xs font-medium text-slate-200 inline-flex items-center gap-1.5">
                          <Bed className="w-3.5 h-3.5 text-sky-400" />
                          {wardName} — {bedInfo.bedNumber}
                        </span>
                        <button
                          type="button"
                          onClick={() => openBedModal(p)}
                          className="text-[11px] text-sky-400 hover:underline font-semibold cursor-pointer"
                          title={t("inpatients.transferTooltip")}
                        >
                          {t("inpatients.transferLink")}
                        </button>
                      </div>
                    ) : (
                      <button
                        type="button"
                        onClick={() => openBedModal(p)}
                        className="px-3 py-1.5 bg-amber-500/15 border border-amber-500/35 text-amber-400 rounded-lg text-xs font-semibold hover:bg-amber-500/25 inline-flex items-center gap-1.5 transition-colors cursor-pointer"
                      >
                        <Bed className="w-3.5 h-3.5" />
                        {t("inpatients.assignBedBtn", "تعيين سرير")}
                      </button>
                    )}
                  </td>
                  <td className="px-5 py-3.5">
                    <div className="flex items-center justify-center gap-2 relative">
                      <button
                        type="button"
                        onClick={() => navigate(`/encounters/${p.id}`)}
                        className="px-3.5 py-1.5 bg-sky-600 hover:bg-sky-500 text-white rounded-lg text-xs font-bold shadow-sm inline-flex items-center gap-1.5 transition-colors cursor-pointer"
                      >
                        <FileText className="w-3.5 h-3.5" />
                        {t("inpatients.medicalRecordBtn", "الملف الطبي")}
                      </button>

                      <div className="relative">
                        <button
                          type="button"
                          onClick={() => setOpenMenuId(isMenuOpen ? null : p.id)}
                          aria-expanded={isMenuOpen}
                          className="px-2.5 py-1.5 bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-200 rounded-lg text-xs font-semibold inline-flex items-center gap-1 transition-colors cursor-pointer"
                        >
                          <MoreHorizontal className="w-4 h-4" />
                          <span>{t("common.more", "المزيد")}</span>
                        </button>

                        {isMenuOpen && (
                          <div
                            className={`absolute ${
                              isRtl ? "left-0" : "right-0"
                            } top-full mt-1.5 w-48 rounded-xl border border-slate-700 bg-slate-900 shadow-2xl z-30 overflow-hidden py-1`}
                          >
                            <button
                              type="button"
                              onClick={() => {
                                setOpenMenuId(null);
                                openTransferModal(p);
                              }}
                              className="w-full px-3.5 py-2 text-right text-xs font-semibold text-slate-200 hover:bg-slate-800/70 flex items-center gap-2 cursor-pointer"
                            >
                              <ArrowRightLeft className="w-3.5 h-3.5 text-indigo-400" />
                              {t("inpatients.transferBtn", "نقل")}
                            </button>
                            <button
                              type="button"
                              onClick={() => {
                                setOpenMenuId(null);
                                navigate(`/surgery?encounterId=${p.id}`);
                              }}
                              className="w-full px-3.5 py-2 text-right text-xs font-semibold text-slate-200 hover:bg-slate-800/70 flex items-center gap-2 cursor-pointer"
                            >
                              <Scissors className="w-3.5 h-3.5 text-purple-400" />
                              {t("inpatients.surgeryBtn", "حجز عملية")}
                            </button>
                            {p.patient.gender === "FEMALE" && (
                              <button
                                type="button"
                                onClick={() => {
                                  setOpenMenuId(null);
                                  openNicuModal(p);
                                }}
                                className="w-full px-3.5 py-2 text-right text-xs font-semibold text-slate-200 hover:bg-slate-800/70 flex items-center gap-2 cursor-pointer"
                              >
                                <Baby className="w-3.5 h-3.5 text-pink-400" />
                                {t("inpatients.maternityBtn", "تسجيل مولود (NICU)")}
                              </button>
                            )}
                            <div className="my-1 border-t border-slate-800" />
                            <button
                              type="button"
                              onClick={() => {
                                setOpenMenuId(null);
                                handleDischarge(p.id, p.patient.fullName, p.admission?.id);
                              }}
                              className="w-full px-3.5 py-2 text-right text-xs font-bold text-rose-400 hover:bg-rose-500/10 flex items-center gap-2 cursor-pointer"
                            >
                              <LogOut className="w-3.5 h-3.5" />
                              {t("inpatients.dischargeBtn", "استخراج")}
                            </button>
                          </div>
                        )}
                      </div>
                    </div>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      {/* Bed Assignment / Transfer Modal */}
      {showBedModal && selectedPatient && (
        <div className="fixed inset-0 bg-black/75 flex items-center justify-center z-50 p-4 backdrop-blur-sm">
          <div className="bg-slate-950 border border-slate-700 rounded-2xl w-full max-w-md p-6 shadow-2xl">
            <div className="flex items-center justify-between mb-1">
              <h3 className="text-lg font-bold text-slate-100 flex items-center gap-2">
                <BedDouble className="w-5 h-5 text-sky-400" />
                {t("inpatients.bedModal.title", "تعيين / نقل سرير")}
              </h3>
              <button
                type="button"
                onClick={() => setShowBedModal(false)}
                className="p-1 rounded-lg text-slate-400 hover:bg-slate-800 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <p className="text-xs text-slate-400 mb-4">
              {t("inpatients.bedModal.patient")}{" "}
              <span className="text-sky-400 font-semibold">
                {selectedPatient.patient.fullName}
              </span>
              {selectedPatient.bedAssignments[0]?.bed && (
                <span className="text-amber-400 mr-2">
                  {t("inpatients.bedModal.current", {
                    defaultValue: "(حالياً: {{wardName}} - {{bedNumber}})",
                    wardName: selectedPatient.bedAssignments[0].bed.ward.name,
                    bedNumber: selectedPatient.bedAssignments[0].bed.bedNumber,
                  })}
                </span>
              )}
            </p>

            <div className="space-y-4 mb-6">
              <div>
                <label className="text-xs text-slate-400 mb-1 block">
                  {t("inpatients.bedModal.ward")}
                </label>
                <select
                  className="w-full bg-slate-900 border border-slate-700 rounded-xl px-3 py-2.5 text-sm outline-none focus:border-sky-500"
                  value={selectedWard}
                  onChange={(e) => {
                    setSelectedWard(e.target.value);
                    setSelectedBed("");
                  }}
                >
                  <option value="">{t("inpatients.bedModal.selectWard")}</option>
                  {wardTree.map((w) => (
                    <option key={w.id} value={w.id}>
                      {w.name} (
                      {w.rooms.flatMap((r) => r.beds.filter((b) => b.status === "AVAILABLE")).length}{" "}
                      {t("admissions.status.available")})
                    </option>
                  ))}
                </select>
              </div>

              {selectedWard && (
                <div>
                  <label className="text-xs text-slate-400 mb-1 block">
                    {t("inpatients.bedModal.bed")}
                  </label>
                  {availableBeds.length === 0 ? (
                    <p className="text-xs text-rose-400 bg-rose-950/30 border border-rose-800/30 rounded-xl p-3">
                      {t("inpatients.bedModal.noBeds")}
                    </p>
                  ) : (
                    <select
                      className="w-full bg-slate-900 border border-slate-700 rounded-xl px-3 py-2.5 text-sm outline-none focus:border-sky-500"
                      value={selectedBed}
                      onChange={(e) => setSelectedBed(e.target.value)}
                    >
                      <option value="">{t("inpatients.bedModal.selectBed")}</option>
                      {availableBeds.map((b) => (
                        <option key={b.id} value={b.id}>
                          {t("admissions.room")} {b.roomNumber} — {t("inpatients.bedModal.bed")}{" "}
                          {b.bedNumber}
                        </option>
                      ))}
                    </select>
                  )}
                </div>
              )}
            </div>

            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setShowBedModal(false)}
                className="px-4 py-2 bg-slate-800 rounded-xl text-xs text-slate-300 cursor-pointer"
              >
                {t("common.cancel")}
              </button>
              <button
                type="button"
                onClick={handleAssignBed}
                disabled={!selectedBed || assigningBed}
                className="px-6 py-2 bg-emerald-600 hover:bg-emerald-500 rounded-xl text-xs text-white font-bold disabled:opacity-50 cursor-pointer"
              >
                {assigningBed
                  ? t("inpatients.bedModal.assigning")
                  : t("inpatients.bedModal.assignBtn")}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Request Transfer Modal */}
      <RequestTransferModal
        isOpen={showTransferModal}
        onClose={() => setShowTransferModal(false)}
        encounterId={transferPatient.id}
        patientName={transferPatient.name}
        fromBedId={transferPatient.fromBedId}
        onSuccess={() => {}}
      />

      {/* NICU Separation Modal */}
      <NicuSeparationModal
        isOpen={showNicuModal}
        onClose={() => setShowNicuModal(false)}
        motherPatientId={nicuMother.id}
        motherName={nicuMother.name}
        onSuccess={() => loadData()}
      />
    </div>
  );
}
