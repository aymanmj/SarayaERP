// client/src/pages/ShiftsPage.tsx
import { useEffect, useMemo, useRef, useState, type MouseEvent as ReactMouseEvent } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import {
  AlertTriangle,
  CalendarDays,
  CalendarRange,
  CheckCircle2,
  Clock,
  Eraser,
  Info,
  Loader2,
  Paintbrush,
  Pencil,
  Plus,
  Search,
  Trash2,
  Upload,
  X,
} from "lucide-react";
import {
  hrService,
  type EmployeeShiftDayItem,
  type RosterCsvPreviewResult,
  type RosterDayType,
  type ShiftType,
  type WorkShiftItem,
} from "../services/hr.service";
import {
  SarayaFilterSelect,
  SarayaLtrBadge,
  SarayaPageHeader,
} from "../components/ui/SarayaPrimitives";

type ShiftTab = "grid" | "types";

type QuickBrush =
  | { kind: "SHIFT"; shiftId: number; label: string }
  | { kind: "DAY_TYPE"; dayType: Exclude<RosterDayType, "WORK">; label: string }
  | { kind: "CLEAR"; label: string }
  | null;

interface CellMenuState {
  employeeId: number;
  employeeName: string;
  rosterDate: string;
  weekdayAr: string;
  existingDayId?: number;
  top: number;
  left: number;
}

const DAY_TYPE_LABELS: Record<RosterDayType, string> = {
  WORK: "عمل",
  REST: "راحة (REST)",
  OFF: "غير مكلف (OFF)",
  LEAVE: "إجازة (LEAVE)",
  HOLIDAY: "عطلة رسمية (HOL)",
};

const SHIFT_TYPE_LABELS: Record<ShiftType, string> = {
  MORNING: "صباحي",
  EVENING: "مسائي",
  NIGHT: "ليلي",
  FULL_DAY: "يوم كامل (24س)",
};

const WEEKDAY_AR = ["أحد", "إثنين", "ثلاثاء", "أربعاء", "خميس", "جمعة", "سبت"];
const WEEKDAY_FULL_AR = [
  "الأحد",
  "الإثنين",
  "الثلاثاء",
  "الأربعاء",
  "الخميس",
  "الجمعة",
  "السبت",
];

function getMonthBounds(ym: string): { start: string; end: string } {
  const [y, m] = ym.split("-").map(Number);
  if (!y || !m) {
    const now = new Date().toISOString().slice(0, 7);
    return getMonthBounds(now);
  }
  const lastDay = new Date(Date.UTC(y, m, 0)).getUTCDate();
  const mm = String(m).padStart(2, "0");
  const dd = String(lastDay).padStart(2, "0");
  return { start: `${y}-${mm}-01`, end: `${y}-${mm}-${dd}` };
}

function enumerateIsoDates(fromDate: string, toDate: string): string[] {
  const startMs = Date.parse(`${fromDate}T00:00:00.000Z`);
  const endMs = Date.parse(`${toDate}T00:00:00.000Z`);
  if (Number.isNaN(startMs) || Number.isNaN(endMs) || endMs < startMs) return [];
  const days: string[] = [];
  for (let cur = startMs; cur <= endMs && days.length <= 63; cur += 86_400_000) {
    days.push(new Date(cur).toISOString().slice(0, 10));
  }
  return days;
}

function getShiftDotClass(shift: WorkShiftItem): string {
  const code = (shift.code || "").toUpperCase();
  if (code === "N" || shift.type === "NIGHT") return "bg-indigo-400";
  if (code === "24" || shift.type === "FULL_DAY") return "bg-amber-400";
  if (shift.type === "EVENING") return "bg-cyan-400";
  return "bg-sky-400";
}

function getPillStyle(day?: EmployeeShiftDayItem) {
  if (!day) {
    return "text-slate-500 hover:bg-slate-800/60 border border-dashed border-transparent hover:border-slate-700";
  }
  if (day.dayType === "REST") {
    return "bg-emerald-500/15 text-emerald-300 border border-emerald-500/35";
  }
  if (day.dayType === "OFF") {
    return "bg-slate-700/40 text-slate-300 border border-slate-600/40";
  }
  if (day.dayType === "LEAVE") {
    return "bg-rose-500/15 text-rose-300 border border-rose-500/35";
  }
  if (day.dayType === "HOLIDAY") {
    return "bg-violet-500/15 text-violet-300 border border-violet-500/35";
  }
  const code = (day.shift?.code || "").toUpperCase();
  if (code === "N" || day.shift?.type === "NIGHT") {
    return "bg-indigo-500/20 text-indigo-300 border border-indigo-500/40";
  }
  if (code === "24" || day.shift?.type === "FULL_DAY") {
    return "bg-amber-500/20 text-amber-300 border border-amber-500/40";
  }
  return "bg-sky-500/20 text-sky-300 border border-sky-500/40";
}

function getPillLabel(day?: EmployeeShiftDayItem) {
  if (!day) return "—";
  if (day.dayType === "REST") return "REST";
  if (day.dayType === "OFF") return "OFF";
  if (day.dayType === "LEAVE") return "LEAVE";
  if (day.dayType === "HOLIDAY") return "HOL";
  return day.shift?.code || day.shift?.name?.slice(0, 3) || "WORK";
}

export default function ShiftsPage() {
  const queryClient = useQueryClient();
  const [activeTab, setActiveTab] = useState<ShiftTab>("grid");

  // --- Tab 1: Monthly Grid ---
  const [month, setMonth] = useState(new Date().toISOString().slice(0, 7));
  const [departmentId, setDepartmentId] = useState<string>("");
  const [employeeQuery, setEmployeeQuery] = useState<string>("");
  const [brush, setBrush] = useState<QuickBrush>(null);
  const [cellMenu, setCellMenu] = useState<CellMenuState | null>(null);
  const [savingCellKey, setSavingCellKey] = useState<string | null>(null);
  const cellMenuRef = useRef<HTMLDivElement | null>(null);
  const isPaintingRef = useRef(false);

  // CSV Modal
  const [showCsvModal, setShowCsvModal] = useState(false);
  const [csvContent, setCsvContent] = useState(
    "employeeNo,date,code,notes\nEMP-0001,2026-11-28,D,دوام صباحي\n",
  );
  const [csvPreview, setCsvPreview] =
    useState<RosterCsvPreviewResult | null>(null);
  const [csvBusy, setCsvBusy] = useState(false);

  // --- Bulk Period Fill Modal (Daily Roster Generator) ---
  const [showFillModal, setShowFillModal] = useState(false);
  const [fillScope, setFillScope] = useState<"employee" | "department">("department");
  const [fillBusy, setFillBusy] = useState(false);
  const [fillForm, setFillForm] = useState(() => {
    const bounds = getMonthBounds(new Date().toISOString().slice(0, 7));
    return {
      employeeId: "",
      departmentId: "",
      shiftId: "",
      fromDate: bounds.start,
      toDate: bounds.end,
      restWeekdays: [5] as number[],
      restDayType: "REST" as "REST" | "OFF",
      skipExisting: true,
    };
  });

  // --- Tab 2: WorkShift Modal ---
  const [showShiftModal, setShowShiftModal] = useState(false);
  const [editingShiftId, setEditingShiftId] = useState<number | null>(null);
  const [shiftForm, setShiftForm] = useState({
    code: "",
    name: "",
    nameEn: "",
    type: "MORNING" as ShiftType,
    startTime: "08:00",
    endTime: "16:00",
    workHours: "8",
    graceMinutes: "15",
    breakMinutes: "0",
    nightAllowance: "0",
    overtimeMultiplier: "1.5",
    holidayMultiplier: "2.0",
    isOvernight: false,
    isFlexible: false,
    isScrubShift: false,
  });

  useEffect(() => {
    const handleMouseUp = () => {
      isPaintingRef.current = false;
    };
    const handleMouseDownOutside = (e: MouseEvent) => {
      if (cellMenuRef.current && !cellMenuRef.current.contains(e.target as Node)) {
        setCellMenu(null);
      }
    };
    const handleEscape = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setCellMenu(null);
        setBrush(null);
      }
    };
    window.addEventListener("mouseup", handleMouseUp);
    document.addEventListener("mousedown", handleMouseDownOutside);
    document.addEventListener("keydown", handleEscape);
    return () => {
      window.removeEventListener("mouseup", handleMouseUp);
      document.removeEventListener("mousedown", handleMouseDownOutside);
      document.removeEventListener("keydown", handleEscape);
    };
  }, []);

  const { data: departments = [] } = useQuery({
    queryKey: ["departments"],
    queryFn: hrService.listDepartments,
  });

  const { data: grid, isLoading: loadingGrid } = useQuery({
    queryKey: ["hr-monthly-grid", month, departmentId],
    queryFn: () =>
      hrService.getMonthlyShiftGrid({
        month,
        departmentId: departmentId ? Number(departmentId) : undefined,
      }),
  });

  const { data: shifts = [] } = useQuery({
    queryKey: ["hr-shifts"],
    queryFn: hrService.listShifts,
  });

  const { data: allEmployeesRes } = useQuery({
    queryKey: ["hr-employees-all-for-shifts"],
    queryFn: () => hrService.listEmployees({ isActive: "true", limit: 500 }),
  });
  const allEmployees = allEmployeesRes?.items ?? [];

  const monthDays = useMemo(() => {
    const [y, m] = month.split("-").map(Number);
    if (!y || !m) return [];
    const total = new Date(Date.UTC(y, m, 0)).getUTCDate();
    return Array.from({ length: total }, (_, idx) => {
      const dayNum = idx + 1;
      const d = new Date(Date.UTC(y, m - 1, dayNum));
      const iso = d.toISOString().slice(0, 10);
      return {
        dayNum,
        iso,
        weekdayAr: WEEKDAY_AR[d.getUTCDay()],
        isFriday: d.getUTCDay() === 5,
      };
    });
  }, [month]);

  const filteredEmployees = useMemo(() => {
    const list = grid?.employees ?? [];
    const q = employeeQuery.trim().toLowerCase();
    if (!q) return list;
    return list.filter(
      (e) =>
        e.fullName.toLowerCase().includes(q) ||
        e.employeeNo.toLowerCase().includes(q),
    );
  }, [grid?.employees, employeeQuery]);

  const dayLookup = useMemo(() => {
    const map = new Map<string, EmployeeShiftDayItem>();
    for (const d of grid?.days ?? []) {
      const key = `${d.employeeId}|${d.rosterDate.slice(0, 10)}`;
      map.set(key, d);
    }
    return map;
  }, [grid]);

  const invalidateShiftsAll = () => {
    queryClient.invalidateQueries({ queryKey: ["hr-monthly-grid"] });
    queryClient.invalidateQueries({ queryKey: ["hr-shifts"] });
  };

  const applyCellAssignment = async (
    employeeId: number,
    rosterDate: string,
    payload:
      | { action: "WORK"; shiftId: number }
      | { action: "STATUS"; dayType: Exclude<RosterDayType, "WORK"> }
      | { action: "CLEAR"; existingDayId?: number },
  ) => {
    const key = `${employeeId}|${rosterDate}`;
    setSavingCellKey(key);
    setCellMenu(null);
    try {
      if (payload.action === "CLEAR") {
        if (!payload.existingDayId) return;
        await hrService.deleteShiftDay(payload.existingDayId);
      } else if (payload.action === "WORK") {
        await hrService.upsertShiftDay({
          employeeId,
          rosterDate,
          dayType: "WORK",
          shiftId: payload.shiftId,
        });
      } else {
        await hrService.upsertShiftDay({
          employeeId,
          rosterDate,
          dayType: payload.dayType,
        });
      }
      await queryClient.invalidateQueries({ queryKey: ["hr-monthly-grid"] });
    } catch (err: any) {
      toast.error(err?.response?.data?.message || "تعذر تحديث خلية المناوبة.");
    } finally {
      setSavingCellKey(null);
    }
  };

  const applyBrushToCell = (
    employeeId: number,
    rosterDate: string,
    existingDay?: EmployeeShiftDayItem,
  ) => {
    if (!brush) return;
    if (brush.kind === "SHIFT") {
      void applyCellAssignment(employeeId, rosterDate, {
        action: "WORK",
        shiftId: brush.shiftId,
      });
    } else if (brush.kind === "DAY_TYPE") {
      void applyCellAssignment(employeeId, rosterDate, {
        action: "STATUS",
        dayType: brush.dayType,
      });
    } else if (brush.kind === "CLEAR" && existingDay?.id) {
      void applyCellAssignment(employeeId, rosterDate, {
        action: "CLEAR",
        existingDayId: existingDay.id,
      });
    }
  };

  const handleCellClick = (
    e: ReactMouseEvent<HTMLButtonElement>,
    emp: { id: number; fullName: string },
    day: { iso: string; weekdayAr: string },
    existingDay?: EmployeeShiftDayItem,
  ) => {
    if (brush) {
      applyBrushToCell(emp.id, day.iso, existingDay);
      return;
    }
    const rect = e.currentTarget.getBoundingClientRect();
    const menuWidth = 264;
    const menuHeight = 360;
    const clampedLeft = Math.min(
      Math.max(12, rect.left + rect.width / 2 - menuWidth / 2),
      window.innerWidth - menuWidth - 12,
    );
    const openUpward = rect.bottom + menuHeight > window.innerHeight - 12;
    const clampedTop = openUpward
      ? Math.max(12, rect.top - menuHeight - 6)
      : Math.min(rect.bottom + 6, window.innerHeight - menuHeight - 12);

    setCellMenu({
      employeeId: emp.id,
      employeeName: emp.fullName,
      rosterDate: day.iso,
      weekdayAr: day.weekdayAr,
      existingDayId: existingDay?.id,
      top: clampedTop,
      left: clampedLeft,
    });
  };

  const openBulkFillModal = () => {
    const bounds = getMonthBounds(month);
    setFillForm((prev) => ({
      ...prev,
      departmentId: prev.departmentId || departmentId,
      shiftId: prev.shiftId || (shifts[0]?.id ? String(shifts[0].id) : ""),
      fromDate: bounds.start,
      toDate: bounds.end,
    }));
    setShowFillModal(true);
  };

  const toggleRestWeekday = (dayIdx: number) => {
    setFillForm((prev) => {
      const exists = prev.restWeekdays.includes(dayIdx);
      return {
        ...prev,
        restWeekdays: exists
          ? prev.restWeekdays.filter((d) => d !== dayIdx)
          : [...prev.restWeekdays, dayIdx],
      };
    });
  };

  const handleBulkFillSubmit = async () => {
    if (!fillForm.shiftId) {
      toast.warning("اختر الوردية الأساسية للفترة.");
      return;
    }
    const dates = enumerateIsoDates(fillForm.fromDate, fillForm.toDate);
    if (dates.length === 0) {
      toast.warning("تحقق من صلاحية نطاق التواريخ (من تاريخ <= إلى تاريخ).");
      return;
    }
    if (dates.length > 62) {
      toast.warning("الحد الأقصى للتعبئة الجماعية في المرة الواحدة 62 يوماً.");
      return;
    }

    setFillBusy(true);
    try {
      let targetEmployeeIds: number[] = [];
      if (fillScope === "employee") {
        if (!fillForm.employeeId) {
          toast.warning("اختر الموظف.");
          return;
        }
        targetEmployeeIds = [Number(fillForm.employeeId)];
      } else {
        if (!fillForm.departmentId) {
          toast.warning("اختر القسم.");
          return;
        }
        const deptEmpRes = await hrService.listEmployees({
          departmentId: Number(fillForm.departmentId),
          isActive: "true",
          limit: 500,
        });
        targetEmployeeIds = (deptEmpRes.items ?? []).map((e) => e.id);
      }

      if (targetEmployeeIds.length === 0) {
        toast.warning("لا يوجد موظفون نشطون في النطاق المختار.");
        return;
      }

      const existingKeys = new Set<string>();
      if (fillForm.skipExisting) {
        const existingGrid = await hrService.getMonthlyShiftGrid({
          fromDate: fillForm.fromDate,
          toDate: fillForm.toDate,
          departmentId:
            fillScope === "department" && fillForm.departmentId
              ? Number(fillForm.departmentId)
              : undefined,
          employeeId:
            fillScope === "employee" && fillForm.employeeId
              ? Number(fillForm.employeeId)
              : undefined,
        });
        for (const d of existingGrid.days ?? []) {
          existingKeys.add(`${d.employeeId}|${d.rosterDate.slice(0, 10)}`);
        }
      }

      const daysPayload: Array<{
        employeeId: number;
        rosterDate: string;
        dayType: RosterDayType;
        shiftId?: number;
      }> = [];
      let skippedCount = 0;

      for (const empId of targetEmployeeIds) {
        for (const iso of dates) {
          if (fillForm.skipExisting && existingKeys.has(`${empId}|${iso}`)) {
            skippedCount += 1;
            continue;
          }
          const weekday = new Date(`${iso}T00:00:00.000Z`).getUTCDay();
          if (fillForm.restWeekdays.includes(weekday)) {
            daysPayload.push({
              employeeId: empId,
              rosterDate: iso,
              dayType: fillForm.restDayType,
            });
          } else {
            daysPayload.push({
              employeeId: empId,
              rosterDate: iso,
              dayType: "WORK",
              shiftId: Number(fillForm.shiftId),
            });
          }
        }
      }

      if (daysPayload.length === 0) {
        toast.info("جميع الأيام في الفترة المختارة معينة مسبقاً.");
        setShowFillModal(false);
        return;
      }

      const CHUNK_SIZE = 200;
      for (let i = 0; i < daysPayload.length; i += CHUNK_SIZE) {
        await hrService.bulkUpsertShiftDays(daysPayload.slice(i, i + CHUNK_SIZE));
      }

      toast.success(
        `تمت تعبئة ${daysPayload.length} يوم مناوبة بنجاح${
          skippedCount > 0 ? ` (وتم تجاوز ${skippedCount} يوم معدّل مسبقاً)` : ""
        }.`,
      );
      setShowFillModal(false);
      await queryClient.invalidateQueries({ queryKey: ["hr-monthly-grid"] });
    } catch (err: any) {
      toast.error(err?.response?.data?.message || "تعذر تنفيذ التعبئة الجماعية.");
    } finally {
      setFillBusy(false);
    }
  };

  const handleCsvPreview = async () => {
    setCsvBusy(true);
    try {
      const res = await hrService.previewRosterCsv(csvContent);
      setCsvPreview(res);
    } catch (err: any) {
      toast.error(err?.response?.data?.message || "تعذر قراءة ملف CSV.");
    } finally {
      setCsvBusy(false);
    }
  };

  const handleCsvApply = async () => {
    setCsvBusy(true);
    try {
      await hrService.applyRosterCsv(csvContent);
      toast.success("تم تطبيق جدول المناوبات بنجاح.");
      setShowCsvModal(false);
      setCsvPreview(null);
      invalidateShiftsAll();
    } catch (err: any) {
      toast.error(err?.response?.data?.message || "فشل تطبيق الجدول.");
    } finally {
      setCsvBusy(false);
    }
  };

  const openCreateShift = () => {
    setEditingShiftId(null);
    setShiftForm({
      code: "",
      name: "",
      nameEn: "",
      type: "MORNING",
      startTime: "08:00",
      endTime: "16:00",
      workHours: "8",
      graceMinutes: "15",
      breakMinutes: "0",
      nightAllowance: "0",
      overtimeMultiplier: "1.5",
      holidayMultiplier: "2.0",
      isOvernight: false,
      isFlexible: false,
      isScrubShift: false,
    });
    setShowShiftModal(true);
  };

  const openEditShift = (s: WorkShiftItem) => {
    setEditingShiftId(s.id);
    setShiftForm({
      code: s.code || "",
      name: s.name,
      nameEn: s.nameEn || "",
      type: s.type,
      startTime: s.startTime,
      endTime: s.endTime,
      workHours: String(s.workHours ?? "8"),
      graceMinutes: String(s.graceMinutes ?? "15"),
      breakMinutes: String(s.breakMinutes ?? "0"),
      nightAllowance: String(s.nightAllowance ?? "0"),
      overtimeMultiplier: String(s.overtimeMultiplier ?? "1.5"),
      holidayMultiplier: String(s.holidayMultiplier ?? "2.0"),
      isOvernight: Boolean(s.isOvernight),
      isFlexible: Boolean(s.isFlexible),
      isScrubShift: Boolean(s.isScrubShift),
    });
    setShowShiftModal(true);
  };

  const handleSaveShiftType = async () => {
    if (!shiftForm.name.trim()) {
      toast.warning("أدخل اسم الوردية.");
      return;
    }
    const payload = {
      code: shiftForm.code.trim() || undefined,
      name: shiftForm.name.trim(),
      nameEn: shiftForm.nameEn.trim() || undefined,
      type: shiftForm.type,
      startTime: shiftForm.startTime,
      endTime: shiftForm.endTime,
      workHours: Number(shiftForm.workHours) || 8,
      graceMinutes: Number(shiftForm.graceMinutes) || 0,
      breakMinutes: Number(shiftForm.breakMinutes) || 0,
      nightAllowance: Number(shiftForm.nightAllowance) || 0,
      overtimeMultiplier: Number(shiftForm.overtimeMultiplier) || 1.5,
      holidayMultiplier: Number(shiftForm.holidayMultiplier) || 2.0,
      isOvernight: shiftForm.isOvernight,
      isFlexible: shiftForm.isFlexible,
      isScrubShift: shiftForm.isScrubShift,
    };
    try {
      if (editingShiftId) {
        await hrService.updateShift(editingShiftId, payload);
        toast.success("تم تحديث نوع الوردية.");
      } else {
        await hrService.createShift(payload);
        toast.success("تم إنشاء الوردية الجديدة.");
      }
      setShowShiftModal(false);
      invalidateShiftsAll();
    } catch (err: any) {
      toast.error(err?.response?.data?.message || "تعذر حفظ الوردية.");
    }
  };

  return (
    <div className="text-slate-100 h-full flex flex-col space-y-4" dir="rtl">
      {/* Header */}
      <SarayaPageHeader
        title="إدارة الورديات وجدول المناوبات (Shift Rostering)"
        subtitle="انقر على أي خلية في الجدول الشهري لتعيين الوردية أو الراحة مباشرة، أو استخدم التعبئة الجماعية لفترة محددة"
        icon={<Clock className="w-6 h-6" />}
        actions={
          <>
            <button
              type="button"
              onClick={() => setShowCsvModal(true)}
              className="px-3.5 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 border border-slate-700 text-xs font-bold flex items-center gap-2 transition-colors cursor-pointer"
            >
              <Upload className="w-4 h-4 text-sky-400" />
              استيراد CSV
            </button>
            <button
              type="button"
              onClick={openBulkFillModal}
              className="px-3.5 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-bold flex items-center gap-2 shadow-sm transition-colors cursor-pointer"
            >
              <CalendarRange className="w-4 h-4" />
              تعبئة جدول فترة (جماعي)
            </button>
            <button
              type="button"
              onClick={openCreateShift}
              className="px-4 py-2 rounded-xl bg-sky-600 hover:bg-sky-500 text-white text-xs font-extrabold flex items-center gap-2 shadow-sm transition-colors cursor-pointer"
            >
              <Plus className="w-4 h-4" />
              إضافة وردية جديدة
            </button>
          </>
        }
      />

      {/* Tabs (2 clean operational tabs) */}
      <div className="flex flex-wrap gap-1.5 bg-slate-900/70 p-1.5 rounded-xl border border-slate-800 w-fit">
        <button
          type="button"
          onClick={() => setActiveTab("grid")}
          className={`px-3.5 py-2 rounded-lg text-xs font-bold flex items-center gap-2 transition-colors cursor-pointer ${
            activeTab === "grid"
              ? "bg-sky-600 text-white shadow-sm"
              : "text-slate-400 hover:bg-slate-800/70"
          }`}
        >
          <CalendarDays className="w-4 h-4" />
          الجدول اليومي وأيام الراحة ({grid?.days.length ?? 0})
        </button>
        <button
          type="button"
          onClick={() => setActiveTab("types")}
          className={`px-3.5 py-2 rounded-lg text-xs font-bold flex items-center gap-2 transition-colors cursor-pointer ${
            activeTab === "types"
              ? "bg-sky-600 text-white shadow-sm"
              : "text-slate-400 hover:bg-slate-800/70"
          }`}
        >
          <Clock className="w-4 h-4" />
          أنواع الورديات والدوام ({shifts.length})
        </button>
      </div>

      {activeTab === "grid" && (
        <div className="space-y-3 flex-1 flex flex-col min-h-0">
          {/* Operational Guidance Banner */}
          <div className="bg-sky-500/10 border border-sky-500/30 rounded-xl px-4 py-2.5 text-xs text-sky-200 flex items-start gap-2.5">
            <Info className="w-4 h-4 text-sky-400 shrink-0 mt-0.5" />
            <div>
              <span className="font-bold">الجدول اليومي هو المرجع الفعلي للحضور والرواتب: </span>
              انقر على أي خلية لفتح قائمة الورديات السريعة (مع خيارات راحة / غير مكلف / إجازة والحفظ الفوري)، أو فعّل فرشاة التعبئة للتمرير بالماوس على عدة أيام متتالية.
            </div>
          </div>

          {/* Filter & Optional Quick-Paint Brush Bar */}
          <div className="saraya-card bg-slate-900/80 border border-slate-800 rounded-2xl p-3.5 space-y-3 text-xs shadow-sm">
            <div className="grid grid-cols-1 md:grid-cols-3 gap-3 items-end">
              <div>
                <label className="text-slate-400 block mb-1 font-semibold">الشهر</label>
                <input
                  type="month"
                  dir="ltr"
                  value={month}
                  onChange={(e) => setMonth(e.target.value)}
                  className="w-full bg-slate-950 border border-slate-700 rounded-xl px-3 py-2 font-mono tabular-nums"
                />
              </div>
              <div>
                <label className="text-slate-400 block mb-1 font-semibold">القسم</label>
                <SarayaFilterSelect
                  value={departmentId}
                  onChange={setDepartmentId}
                  options={departments.map((d) => ({
                    value: String(d.id),
                    label: d.name,
                  }))}
                  placeholder="كل الأقسام"
                  allLabel="كل الأقسام"
                  searchPlaceholder="ابحث عن قسم..."
                  ariaLabel="تصفية المناوبات حسب القسم"
                />
              </div>
              <div>
                <label className="text-slate-400 block mb-1 font-semibold">بحث عن موظف</label>
                <div className="relative">
                  <Search className="w-3.5 h-3.5 text-slate-500 absolute right-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <input
                    type="text"
                    value={employeeQuery}
                    onChange={(e) => setEmployeeQuery(e.target.value)}
                    placeholder="الاسم أو الرقم الوظيفي..."
                    className="w-full bg-slate-950 border border-slate-700 rounded-xl pr-9 pl-3 py-2"
                  />
                </div>
              </div>
            </div>

            {/* Optional Quick-Paint Brush Strip */}
            <div className="flex flex-wrap items-center gap-1.5 pt-2 border-t border-slate-800/70">
              <span className="text-[11px] font-bold text-slate-400 inline-flex items-center gap-1.5 ml-1">
                <Paintbrush className="w-3.5 h-3.5 text-sky-400" />
                وضع النقر:
              </span>
              <button
                type="button"
                onClick={() => setBrush(null)}
                className={`px-2.5 py-1 rounded-lg text-[11px] font-bold border transition-colors cursor-pointer ${
                  brush === null
                    ? "bg-sky-600 text-white border-sky-500"
                    : "bg-slate-950 text-slate-300 border-slate-700 hover:border-slate-600"
                }`}
              >
                قائمة الخلية (افتراضي)
              </button>
              {shifts.map((s) => {
                const active = brush?.kind === "SHIFT" && brush.shiftId === s.id;
                const codeLabel = s.code || s.name.slice(0, 6);
                return (
                  <button
                    key={s.id}
                    type="button"
                    onClick={() =>
                      setBrush(
                        active
                          ? null
                          : { kind: "SHIFT", shiftId: s.id, label: codeLabel },
                      )
                    }
                    className={`px-2.5 py-1 rounded-lg text-[11px] font-bold border inline-flex items-center gap-1.5 transition-colors cursor-pointer ${
                      active
                        ? "bg-sky-600 text-white border-sky-500"
                        : "bg-slate-950 text-slate-300 border-slate-700 hover:border-slate-600"
                    }`}
                    title={`${s.name} (${s.startTime} - ${s.endTime})`}
                  >
                    <span className={`w-2 h-2 rounded-full ${getShiftDotClass(s)}`} />
                    <span>{codeLabel}</span>
                  </button>
                );
              })}
              <button
                type="button"
                onClick={() =>
                  setBrush(
                    brush?.kind === "DAY_TYPE" && brush.dayType === "REST"
                      ? null
                      : { kind: "DAY_TYPE", dayType: "REST", label: "REST" },
                  )
                }
                className={`px-2.5 py-1 rounded-lg text-[11px] font-bold border transition-colors cursor-pointer ${
                  brush?.kind === "DAY_TYPE" && brush.dayType === "REST"
                    ? "bg-emerald-600 text-white border-emerald-500"
                    : "bg-slate-950 text-emerald-400 border-emerald-500/30 hover:bg-emerald-500/10"
                }`}
              >
                REST — راحة
              </button>
              <button
                type="button"
                onClick={() =>
                  setBrush(
                    brush?.kind === "DAY_TYPE" && brush.dayType === "OFF"
                      ? null
                      : { kind: "DAY_TYPE", dayType: "OFF", label: "OFF" },
                  )
                }
                className={`px-2.5 py-1 rounded-lg text-[11px] font-bold border transition-colors cursor-pointer ${
                  brush?.kind === "DAY_TYPE" && brush.dayType === "OFF"
                    ? "bg-slate-600 text-white border-slate-500"
                    : "bg-slate-950 text-slate-300 border-slate-700 hover:bg-slate-800/70"
                }`}
              >
                OFF — غير مكلف
              </button>
              <button
                type="button"
                onClick={() =>
                  setBrush(
                    brush?.kind === "DAY_TYPE" && brush.dayType === "LEAVE"
                      ? null
                      : { kind: "DAY_TYPE", dayType: "LEAVE", label: "LEAVE" },
                  )
                }
                className={`px-2.5 py-1 rounded-lg text-[11px] font-bold border transition-colors cursor-pointer ${
                  brush?.kind === "DAY_TYPE" && brush.dayType === "LEAVE"
                    ? "bg-rose-600 text-white border-rose-500"
                    : "bg-slate-950 text-rose-400 border-rose-500/30 hover:bg-rose-500/10"
                }`}
              >
                LEAVE — إجازة
              </button>
              <button
                type="button"
                onClick={() =>
                  setBrush(
                    brush?.kind === "CLEAR" ? null : { kind: "CLEAR", label: "مسح" },
                  )
                }
                className={`px-2.5 py-1 rounded-lg text-[11px] font-bold border inline-flex items-center gap-1 transition-colors cursor-pointer ${
                  brush?.kind === "CLEAR"
                    ? "bg-rose-600 text-white border-rose-500"
                    : "bg-slate-950 text-rose-400 border-slate-700 hover:border-rose-500/40"
                }`}
              >
                <Eraser className="w-3 h-3" />
                مسح
              </button>
            </div>
          </div>

          {/* Monthly Matrix */}
          <div className="flex-1 saraya-card bg-slate-900/50 border border-slate-800 rounded-2xl overflow-auto shadow-sm">
            <table className="w-full text-[11px] border-collapse select-none">
              <thead className="bg-slate-950 text-slate-400 sticky top-0 z-20">
                <tr>
                  <th className="sticky right-0 z-30 bg-slate-950 px-4 py-3 text-right min-w-[200px] border-b border-l border-slate-800">
                    الموظف
                  </th>
                  {monthDays.map((d) => (
                    <th
                      key={d.iso}
                      className={`px-1.5 py-2 text-center border-b border-slate-800 min-w-[56px] ${
                        d.isFriday ? "bg-emerald-500/5" : ""
                      }`}
                    >
                      <div className="font-mono font-bold text-slate-200 tabular-nums">
                        {d.dayNum}
                      </div>
                      <div className="text-[10px] text-slate-500">
                        {d.weekdayAr}
                      </div>
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/60">
                {loadingGrid ? (
                  <tr>
                    <td
                      colSpan={monthDays.length + 1}
                      className="py-16 text-center text-slate-400"
                    >
                      جارِ تحميل شبكة المناوبات الشهرية...
                    </td>
                  </tr>
                ) : filteredEmployees.length === 0 ? (
                  <tr>
                    <td
                      colSpan={monthDays.length + 1}
                      className="py-16 text-center text-slate-500"
                    >
                      لا يوجد موظفون نشطون في هذا النطاق.
                    </td>
                  </tr>
                ) : (
                  filteredEmployees.map((emp) => (
                    <tr key={emp.id} className="hover:bg-slate-800/20">
                      <td className="sticky right-0 z-10 bg-slate-900 px-4 py-2.5 border-l border-slate-800">
                        <div className="font-bold text-slate-100 truncate max-w-[180px]">
                          {emp.fullName}
                        </div>
                        <SarayaLtrBadge className="text-[10px] text-slate-500 mt-0.5">
                          {emp.employeeNo}
                        </SarayaLtrBadge>
                      </td>
                      {monthDays.map((d) => {
                        const cellKey = `${emp.id}|${d.iso}`;
                        const cell = dayLookup.get(cellKey);
                        const isSaving = savingCellKey === cellKey;
                        const isMenuTarget =
                          cellMenu?.employeeId === emp.id &&
                          cellMenu?.rosterDate === d.iso;

                        return (
                          <td key={d.iso} className="p-1 text-center">
                            <button
                              type="button"
                              onClick={(e) => handleCellClick(e, emp, d, cell)}
                              onMouseDown={() => {
                                if (brush) {
                                  isPaintingRef.current = true;
                                }
                              }}
                              onMouseEnter={() => {
                                if (brush && isPaintingRef.current) {
                                  applyBrushToCell(emp.id, d.iso, cell);
                                }
                              }}
                              disabled={isSaving}
                              title={
                                cell?.shift
                                  ? `${cell.shift.name} (${cell.shift.startTime}-${cell.shift.endTime})`
                                  : cell
                                    ? DAY_TYPE_LABELS[cell.dayType]
                                    : "انقر لاختيار وردية أو حالة"
                              }
                              className={`w-full py-1.5 px-1 rounded-lg font-mono font-bold transition-all cursor-pointer flex items-center justify-center min-h-[28px] ${getPillStyle(
                                cell,
                              )} ${isMenuTarget ? "ring-2 ring-sky-500" : ""}`}
                            >
                              {isSaving ? (
                                <Loader2 className="w-3.5 h-3.5 animate-spin text-sky-400" />
                              ) : (
                                getPillLabel(cell)
                              )}
                            </button>
                          </td>
                        );
                      })}
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {activeTab === "types" && (
        <div className="flex-1 saraya-card bg-slate-900/50 border border-slate-800 rounded-2xl overflow-auto shadow-sm">
          <table className="w-full text-xs text-right">
            <thead className="bg-slate-950/70 text-slate-400 border-b border-slate-800">
              <tr>
                <th className="px-4 py-3.5">الرمز</th>
                <th className="px-4 py-3.5">الاسم</th>
                <th className="px-4 py-3.5">النوع</th>
                <th className="px-4 py-3.5">التوقيت</th>
                <th className="px-4 py-3.5 text-center">ساعات العمل</th>
                <th className="px-4 py-3.5 text-center">السماحية</th>
                <th className="px-4 py-3.5">خصائص</th>
                <th className="px-4 py-3.5 text-center">إجراءات</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-800/60">
              {shifts.map((s) => (
                <tr key={s.id} className="hover:bg-slate-800/25">
                  <td className="px-4 py-3">
                    <SarayaLtrBadge className="px-2 py-0.5 rounded-md bg-sky-500/15 text-sky-400 border border-sky-500/25 font-bold">
                      {s.code || "—"}
                    </SarayaLtrBadge>
                  </td>
                  <td className="px-4 py-3 font-bold text-slate-100">
                    {s.name}
                    {s.nameEn && (
                      <div className="text-[11px] text-slate-500 font-normal">
                        {s.nameEn}
                      </div>
                    )}
                  </td>
                  <td className="px-4 py-3 text-slate-300">
                    {SHIFT_TYPE_LABELS[s.type] || s.type}
                  </td>
                  <td className="px-4 py-3">
                    <SarayaLtrBadge className="text-sky-400 font-semibold">
                      {s.startTime} - {s.endTime}
                    </SarayaLtrBadge>
                  </td>
                  <td className="px-4 py-3 text-center font-mono tabular-nums">
                    {s.workHours} س
                  </td>
                  <td className="px-4 py-3 text-center text-slate-400 tabular-nums">
                    {s.graceMinutes} د
                  </td>
                  <td className="px-4 py-3">
                    <div className="flex flex-wrap gap-1">
                      {s.isOvernight && (
                        <span className="px-2 py-0.5 rounded bg-indigo-500/15 text-indigo-400 border border-indigo-500/30">
                          عابرة لمنتصف الليل
                        </span>
                      )}
                      {s.isScrubShift && (
                        <span className="px-2 py-0.5 rounded bg-amber-500/15 text-amber-400 border border-amber-500/30">
                          عمليات (Scrub)
                        </span>
                      )}
                    </div>
                  </td>
                  <td className="px-4 py-3">
                    <div className="flex justify-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => openEditShift(s)}
                        className="p-1.5 rounded-lg bg-slate-800 text-amber-400 hover:bg-amber-500/20 cursor-pointer"
                        title="تعديل"
                      >
                        <Pencil className="w-4 h-4" />
                      </button>
                      <button
                        type="button"
                        onClick={async () => {
                          await hrService.deleteShift(s.id);
                          toast.success("تم تعطيل الوردية.");
                          invalidateShiftsAll();
                        }}
                        className="p-1.5 rounded-lg bg-slate-800 text-rose-400 hover:bg-rose-500/20 cursor-pointer"
                        title="حذف"
                      >
                        <Trash2 className="w-4 h-4" />
                      </button>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {/* Direct Cell Popover Menu (SarayaManager Style) */}
      {cellMenu && (
        <div
          ref={cellMenuRef}
          style={{ top: cellMenu.top, left: cellMenu.left }}
          className="fixed z-50 w-[264px] rounded-2xl border border-slate-700 bg-slate-900 shadow-2xl overflow-hidden text-xs"
          dir="rtl"
        >
          <div className="px-3.5 py-2.5 border-b border-slate-800 bg-slate-950/70 flex items-center justify-between gap-2">
            <div className="min-w-0">
              <div className="font-bold text-slate-100 truncate">
                {cellMenu.employeeName}
              </div>
              <div className="text-[11px] text-slate-400 tabular-nums" dir="ltr">
                {cellMenu.rosterDate} ({cellMenu.weekdayAr})
              </div>
            </div>
            <button
              type="button"
              onClick={() => setCellMenu(null)}
              className="p-1 rounded-lg text-slate-400 hover:text-slate-100 hover:bg-slate-800 cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          </div>

          <div className="max-h-72 overflow-y-auto py-1.5 custom-scrollbar">
            {shifts.map((s) => (
              <button
                key={s.id}
                type="button"
                onClick={() =>
                  void applyCellAssignment(cellMenu.employeeId, cellMenu.rosterDate, {
                    action: "WORK",
                    shiftId: s.id,
                  })
                }
                className="w-full px-3.5 py-2 text-right flex items-center justify-between gap-2 hover:bg-slate-800/70 transition-colors cursor-pointer"
              >
                <div className="flex items-center gap-2 min-w-0">
                  <span className={`w-2 h-2 rounded-full shrink-0 ${getShiftDotClass(s)}`} />
                  <div className="min-w-0">
                    <div className="font-semibold text-slate-100 truncate">{s.name}</div>
                    <div className="text-[10px] text-slate-400 font-mono" dir="ltr">
                      {s.startTime} - {s.endTime}
                    </div>
                  </div>
                </div>
                {s.code && (
                  <SarayaLtrBadge className="px-1.5 py-0.5 rounded bg-sky-500/15 text-sky-400 border border-sky-500/25 text-[10px] font-bold shrink-0">
                    {s.code}
                  </SarayaLtrBadge>
                )}
              </button>
            ))}

            <div className="my-1.5 border-t border-slate-800" />

            <button
              type="button"
              onClick={() =>
                void applyCellAssignment(cellMenu.employeeId, cellMenu.rosterDate, {
                  action: "STATUS",
                  dayType: "REST",
                })
              }
              className="w-full px-3.5 py-2 text-right flex items-center justify-between hover:bg-emerald-500/10 transition-colors cursor-pointer"
            >
              <span className="font-semibold text-emerald-400">REST — راحة</span>
              <span className="w-2 h-2 rounded-full bg-emerald-400" />
            </button>
            <button
              type="button"
              onClick={() =>
                void applyCellAssignment(cellMenu.employeeId, cellMenu.rosterDate, {
                  action: "STATUS",
                  dayType: "OFF",
                })
              }
              className="w-full px-3.5 py-2 text-right flex items-center justify-between hover:bg-slate-800/70 transition-colors cursor-pointer"
            >
              <span className="font-semibold text-slate-300">OFF — غير مكلف</span>
              <span className="w-2 h-2 rounded-full bg-slate-400" />
            </button>
            <button
              type="button"
              onClick={() =>
                void applyCellAssignment(cellMenu.employeeId, cellMenu.rosterDate, {
                  action: "STATUS",
                  dayType: "LEAVE",
                })
              }
              className="w-full px-3.5 py-2 text-right flex items-center justify-between hover:bg-rose-500/10 transition-colors cursor-pointer"
            >
              <span className="font-semibold text-rose-400">LEAVE — إجازة</span>
              <span className="w-2 h-2 rounded-full bg-rose-400" />
            </button>
            <button
              type="button"
              onClick={() =>
                void applyCellAssignment(cellMenu.employeeId, cellMenu.rosterDate, {
                  action: "STATUS",
                  dayType: "HOLIDAY",
                })
              }
              className="w-full px-3.5 py-2 text-right flex items-center justify-between hover:bg-violet-500/10 transition-colors cursor-pointer"
            >
              <span className="font-semibold text-violet-400">HOL — عطلة رسمية</span>
              <span className="w-2 h-2 rounded-full bg-violet-400" />
            </button>

            {cellMenu.existingDayId && (
              <>
                <div className="my-1.5 border-t border-slate-800" />
                <button
                  type="button"
                  onClick={() =>
                    void applyCellAssignment(cellMenu.employeeId, cellMenu.rosterDate, {
                      action: "CLEAR",
                      existingDayId: cellMenu.existingDayId,
                    })
                  }
                  className="w-full px-3.5 py-2 text-right flex items-center gap-2 text-rose-400 hover:bg-rose-500/10 font-semibold transition-colors cursor-pointer"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                  مسح اليوم من الجدول
                </button>
              </>
            )}
          </div>
        </div>
      )}

      {/* CSV Import Modal */}
      {showCsvModal && (
        <div className="fixed inset-0 z-50 bg-black/75 flex items-center justify-center p-4">
          <div className="bg-slate-900 border border-slate-700 rounded-2xl p-6 w-full max-w-3xl space-y-4 text-xs">
            <h3 className="text-base font-black">استيراد جدول المناوبات الشهري (CSV)</h3>
            <p className="text-slate-400">
              الأعمدة المطلوبة:{" "}
              <code className="text-sky-400">employeeNo,date,code,notes</code> — مثل رمز الوردية
              (D, N, 24) أو REST / OFF / LEAVE.
            </p>
            <textarea
              rows={6}
              value={csvContent}
              onChange={(e) => {
                setCsvContent(e.target.value);
                setCsvPreview(null);
              }}
              dir="ltr"
              className="w-full bg-slate-950 border border-slate-700 rounded-xl p-3 font-mono text-xs"
            />
            {csvPreview && (
              <div className="bg-slate-950/60 border border-slate-800 rounded-2xl p-3 space-y-2 max-h-48 overflow-y-auto">
                <div className="flex items-center gap-4">
                  <span className="text-emerald-400 font-bold flex items-center gap-1">
                    <CheckCircle2 className="w-4 h-4" /> صالحة: {csvPreview.rows.length}
                  </span>
                  {csvPreview.errors.length > 0 && (
                    <span className="text-rose-400 font-bold flex items-center gap-1">
                      <AlertTriangle className="w-4 h-4" /> أخطاء: {csvPreview.errors.length}
                    </span>
                  )}
                </div>
                {csvPreview.errors.map((e, i) => (
                  <div key={i} className="text-rose-300">
                    السطر {e.line}: {e.message}
                  </div>
                ))}
              </div>
            )}
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setShowCsvModal(false)}
                className="px-4 py-2 rounded-xl bg-slate-800 cursor-pointer"
              >
                إغلاق
              </button>
              <button
                type="button"
                disabled={csvBusy}
                onClick={handleCsvPreview}
                className="px-4 py-2 rounded-xl bg-sky-600 text-white font-bold cursor-pointer"
              >
                معاينة وتحقق
              </button>
              <button
                type="button"
                disabled={
                  csvBusy || !csvPreview || csvPreview.errors.length > 0 || csvPreview.rows.length === 0
                }
                onClick={handleCsvApply}
                className="px-5 py-2 rounded-xl bg-emerald-600 disabled:opacity-40 text-white font-black cursor-pointer"
              >
                اعتماد الجدول
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Bulk Period Daily Roster Fill Modal */}
      {showFillModal && (
        <div className="fixed inset-0 z-50 bg-black/75 flex items-center justify-center p-4">
          <div className="bg-slate-900 border border-slate-700 rounded-2xl p-6 w-full max-w-lg space-y-4 text-xs">
            <div className="flex items-center justify-between">
              <h3 className="text-base font-black text-slate-100">
                تعبئة الجدول اليومي لفترة (جماعي)
              </h3>
              <button
                type="button"
                onClick={() => setShowFillModal(false)}
                className="p-1 rounded-lg text-slate-400 hover:bg-slate-800 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="flex gap-2">
              <button
                type="button"
                onClick={() => setFillScope("department")}
                className={`flex-1 py-2 rounded-xl font-bold cursor-pointer ${
                  fillScope === "department"
                    ? "bg-sky-600 text-white"
                    : "bg-slate-800 text-slate-400"
                }`}
              >
                لقسم كامل
              </button>
              <button
                type="button"
                onClick={() => setFillScope("employee")}
                className={`flex-1 py-2 rounded-xl font-bold cursor-pointer ${
                  fillScope === "employee"
                    ? "bg-sky-600 text-white"
                    : "bg-slate-800 text-slate-400"
                }`}
              >
                لموظف محدد
              </button>
            </div>

            {fillScope === "employee" ? (
              <div>
                <label className="text-slate-400 block mb-1">الموظف *</label>
                <SarayaFilterSelect
                  value={fillForm.employeeId}
                  onChange={(val) => setFillForm({ ...fillForm, employeeId: val })}
                  options={allEmployees.map((e) => ({
                    value: String(e.id),
                    label: `${e.fullName} (${e.employeeNo})`,
                  }))}
                  placeholder="اختر الموظف..."
                  allLabel="اختر الموظف..."
                  searchPlaceholder="ابحث عن موظف..."
                />
              </div>
            ) : (
              <div>
                <label className="text-slate-400 block mb-1">القسم *</label>
                <SarayaFilterSelect
                  value={fillForm.departmentId}
                  onChange={(val) => setFillForm({ ...fillForm, departmentId: val })}
                  options={departments.map((d) => ({
                    value: String(d.id),
                    label: d.name,
                  }))}
                  placeholder="اختر القسم..."
                  allLabel="اختر القسم..."
                  searchPlaceholder="ابحث عن قسم..."
                />
              </div>
            )}

            <div>
              <label className="text-slate-400 block mb-1">الوردية الأساسية لأيام العمل *</label>
              <select
                value={fillForm.shiftId}
                onChange={(e) => setFillForm({ ...fillForm, shiftId: e.target.value })}
                className="w-full bg-slate-950 border border-slate-700 rounded-xl px-3 py-2"
              >
                <option value="">اختر الوردية...</option>
                {shifts.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.code ? `[${s.code}] ` : ""}
                    {s.name} ({s.startTime} - {s.endTime})
                  </option>
                ))}
              </select>
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="text-slate-400 block mb-1">من تاريخ</label>
                <input
                  type="date"
                  dir="ltr"
                  value={fillForm.fromDate}
                  onChange={(e) => setFillForm({ ...fillForm, fromDate: e.target.value })}
                  className="w-full bg-slate-950 border border-slate-700 rounded-xl px-3 py-2 tabular-nums"
                />
              </div>
              <div>
                <label className="text-slate-400 block mb-1">إلى تاريخ</label>
                <input
                  type="date"
                  dir="ltr"
                  value={fillForm.toDate}
                  onChange={(e) => setFillForm({ ...fillForm, toDate: e.target.value })}
                  className="w-full bg-slate-950 border border-slate-700 rounded-xl px-3 py-2 tabular-nums"
                />
              </div>
            </div>

            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <label className="text-slate-400 font-semibold">أيام الراحة الأسبوعية</label>
                <select
                  value={fillForm.restDayType}
                  onChange={(e) =>
                    setFillForm({
                      ...fillForm,
                      restDayType: e.target.value as "REST" | "OFF",
                    })
                  }
                  className="bg-slate-950 border border-slate-700 rounded-lg px-2 py-1 text-[11px]"
                >
                  <option value="REST">REST — راحة</option>
                  <option value="OFF">OFF — غير مكلف</option>
                </select>
              </div>
              <div className="flex flex-wrap gap-1.5">
                {WEEKDAY_FULL_AR.map((dayName, idx) => {
                  const selected = fillForm.restWeekdays.includes(idx);
                  return (
                    <button
                      key={idx}
                      type="button"
                      onClick={() => toggleRestWeekday(idx)}
                      className={`px-2.5 py-1.5 rounded-lg text-[11px] font-bold border transition-colors cursor-pointer ${
                        selected
                          ? "bg-emerald-600 text-white border-emerald-500"
                          : "bg-slate-950 text-slate-300 border-slate-700 hover:border-slate-600"
                      }`}
                    >
                      {dayName}
                    </button>
                  );
                })}
              </div>
            </div>

            <label className="flex items-center gap-2 text-slate-300 pt-1 cursor-pointer">
              <input
                type="checkbox"
                checked={fillForm.skipExisting}
                onChange={(e) =>
                  setFillForm({ ...fillForm, skipExisting: e.target.checked })
                }
              />
              <span>تجاوز الأيام المعينة مسبقاً (عدم الكتابة فوق التعديلات اليدوية)</span>
            </label>

            <div className="flex justify-end gap-2 pt-2 border-t border-slate-800">
              <button
                type="button"
                onClick={() => setShowFillModal(false)}
                className="px-4 py-2 rounded-xl bg-slate-800 cursor-pointer"
              >
                إلغاء
              </button>
              <button
                type="button"
                disabled={fillBusy}
                onClick={handleBulkFillSubmit}
                className="px-5 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-500 disabled:opacity-50 text-white font-bold inline-flex items-center gap-2 cursor-pointer"
              >
                {fillBusy && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                تعبئة الجدول الآن
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Create/Edit WorkShift Modal */}
      {showShiftModal && (
        <div className="fixed inset-0 z-50 bg-black/75 flex items-center justify-center p-4">
          <div className="bg-slate-900 border border-slate-700 rounded-2xl p-6 w-full max-w-lg space-y-4 text-xs">
            <h3 className="text-base font-black">
              {editingShiftId ? "تعديل الوردية" : "تعريف وردية جديدة"}
            </h3>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="text-slate-400 block mb-1">الرمز (D / N / 24)</label>
                <input
                  value={shiftForm.code}
                  onChange={(e) =>
                    setShiftForm({ ...shiftForm, code: e.target.value })
                  }
                  placeholder="D"
                  className="w-full bg-slate-950 border border-slate-700 rounded-xl px-3 py-2 font-mono uppercase"
                />
              </div>
              <div>
                <label className="text-slate-400 block mb-1">النوع</label>
                <select
                  value={shiftForm.type}
                  onChange={(e) =>
                    setShiftForm({
                      ...shiftForm,
                      type: e.target.value as ShiftType,
                    })
                  }
                  className="w-full bg-slate-950 border border-slate-700 rounded-xl px-3 py-2"
                >
                  {(Object.keys(SHIFT_TYPE_LABELS) as ShiftType[]).map((st) => (
                    <option key={st} value={st}>
                      {SHIFT_TYPE_LABELS[st]}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="text-slate-400 block mb-1">الاسم بالعربية *</label>
                <input
                  value={shiftForm.name}
                  onChange={(e) =>
                    setShiftForm({ ...shiftForm, name: e.target.value })
                  }
                  className="w-full bg-slate-950 border border-slate-700 rounded-xl px-3 py-2"
                />
              </div>
              <div>
                <label className="text-slate-400 block mb-1">الاسم بالإنجليزية</label>
                <input
                  value={shiftForm.nameEn}
                  onChange={(e) =>
                    setShiftForm({ ...shiftForm, nameEn: e.target.value })
                  }
                  className="w-full bg-slate-950 border border-slate-700 rounded-xl px-3 py-2"
                />
              </div>
              <div>
                <label className="text-slate-400 block mb-1">من</label>
                <input
                  type="time"
                  dir="ltr"
                  value={shiftForm.startTime}
                  onChange={(e) =>
                    setShiftForm({ ...shiftForm, startTime: e.target.value })
                  }
                  className="w-full bg-slate-950 border border-slate-700 rounded-xl px-3 py-2 tabular-nums"
                />
              </div>
              <div>
                <label className="text-slate-400 block mb-1">إلى</label>
                <input
                  type="time"
                  dir="ltr"
                  value={shiftForm.endTime}
                  onChange={(e) =>
                    setShiftForm({ ...shiftForm, endTime: e.target.value })
                  }
                  className="w-full bg-slate-950 border border-slate-700 rounded-xl px-3 py-2 tabular-nums"
                />
              </div>
              <div>
                <label className="text-slate-400 block mb-1">ساعات العمل المعتمدة</label>
                <input
                  type="number"
                  step="0.5"
                  value={shiftForm.workHours}
                  onChange={(e) =>
                    setShiftForm({ ...shiftForm, workHours: e.target.value })
                  }
                  className="w-full bg-slate-950 border border-slate-700 rounded-xl px-3 py-2 font-mono tabular-nums"
                />
              </div>
              <div>
                <label className="text-slate-400 block mb-1">سماحية التأخير (د)</label>
                <input
                  type="number"
                  value={shiftForm.graceMinutes}
                  onChange={(e) =>
                    setShiftForm({ ...shiftForm, graceMinutes: e.target.value })
                  }
                  className="w-full bg-slate-950 border border-slate-700 rounded-xl px-3 py-2 font-mono tabular-nums"
                />
              </div>
              <div>
                <label className="text-slate-400 block mb-1">بدل السهر الليلي (LYD)</label>
                <input
                  type="number"
                  step="0.001"
                  value={shiftForm.nightAllowance}
                  onChange={(e) =>
                    setShiftForm({ ...shiftForm, nightAllowance: e.target.value })
                  }
                  className="w-full bg-slate-950 border border-slate-700 rounded-xl px-3 py-2 font-mono tabular-nums"
                />
              </div>
              <div>
                <label className="text-slate-400 block mb-1">معامل الإضافي</label>
                <input
                  type="number"
                  step="0.1"
                  value={shiftForm.overtimeMultiplier}
                  onChange={(e) =>
                    setShiftForm({
                      ...shiftForm,
                      overtimeMultiplier: e.target.value,
                    })
                  }
                  className="w-full bg-slate-950 border border-slate-700 rounded-xl px-3 py-2 font-mono tabular-nums"
                />
              </div>
            </div>

            <div className="flex flex-wrap gap-4 pt-1">
              <label className="flex items-center gap-2">
                <input
                  type="checkbox"
                  checked={shiftForm.isOvernight}
                  onChange={(e) =>
                    setShiftForm({ ...shiftForm, isOvernight: e.target.checked })
                  }
                />
                عابرة لمنتصف الليل
              </label>
              <label className="flex items-center gap-2">
                <input
                  type="checkbox"
                  checked={shiftForm.isScrubShift}
                  onChange={(e) =>
                    setShiftForm({
                      ...shiftForm,
                      isScrubShift: e.target.checked,
                    })
                  }
                />
                وردية عمليات (Scrub)
              </label>
              <label className="flex items-center gap-2">
                <input
                  type="checkbox"
                  checked={shiftForm.isFlexible}
                  onChange={(e) =>
                    setShiftForm({ ...shiftForm, isFlexible: e.target.checked })
                  }
                />
                دوام مرن
              </label>
            </div>

            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setShowShiftModal(false)}
                className="px-4 py-2 rounded-xl bg-slate-800 cursor-pointer"
              >
                إلغاء
              </button>
              <button
                type="button"
                onClick={handleSaveShiftType}
                className="px-5 py-2 rounded-xl bg-sky-600 text-white font-bold cursor-pointer"
              >
                حفظ
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
