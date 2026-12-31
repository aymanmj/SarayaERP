// src/layout/MainLayout.tsx

import { Outlet, NavLink, useLocation } from "react-router-dom";
import { useAuthStore } from "../stores/authStore";
import { useSocketStore } from "../stores/socketStore";
import { useLicenseStore } from "../stores/licenseStore";
import { useState, useEffect, useMemo } from "react";
import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { NotificationBell } from "../components/NotificationBell";
import { LanguageSwitcher } from "../components/LanguageSwitcher";
import { ThemeSwitcher } from "../components/ThemeSwitcher";
import { toast } from "sonner";
import {
  AlertTriangle,
  Baby,
  Banknote,
  BarChart3,
  Building2,
  Calculator,
  Check,
  ChevronDown,
  ChevronLeft,
  Clock,
  DollarSign,
  FolderArchive,
  GitBranch,
  Home,
  Loader2,
  Lock,
  LogOut,
  Menu,
  Network,
  Package,
  RefreshCw,
  Scissors,
  Settings,
  Shield,
  ShieldCheck,
  Stethoscope,
  UserCheck,
  Users,
} from "lucide-react";

type MenuItem = {
  label: string;
  path: string;
  access?: string | string[];
  requiredModule?: string;
  translationKey?: string;
  group?: string;
};

type MenuSection = {
  key: string;
  title: string;
  icon: ReactNode;
  allowedRoles: string[];
  items: MenuItem[];
  requiredModule?: string;
  translationKey?: string;
};

export function MainLayout() {
  const { t, i18n } = useTranslation();
  const isRtl = i18n.language === "ar";

  const user = useAuthStore((s) => s.user);
  const logout = useAuthStore((s) => s.logout);
  const accessibleBranches = useAuthStore((s) => s.accessibleBranches);
  const currentBranchId = useAuthStore((s) => s.currentBranchId);
  const switchBranch = useAuthStore((s) => s.switchBranch);
  const isSwitchingBranch = useAuthStore((s) => s.isSwitchingBranch);

  const location = useLocation();
  const [openSection, setOpenSection] = useState<string | null>(null);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [branchMenuOpen, setBranchMenuOpen] = useState(false);
  const [isOnline, setIsOnline] = useState(() =>
    typeof navigator !== "undefined" ? navigator.onLine : true,
  );

  useEffect(() => {
    const goOnline = () => setIsOnline(true);
    const goOffline = () => setIsOnline(false);
    window.addEventListener("online", goOnline);
    window.addEventListener("offline", goOffline);
    return () => {
      window.removeEventListener("online", goOnline);
      window.removeEventListener("offline", goOffline);
    };
  }, []);

  const currentBranchName = useMemo(() => {
    const branch = accessibleBranches.find((b) => b.id === currentBranchId);
    return branch?.name || t("common.mainBranch", "الفرع الرئيسي");
  }, [accessibleBranches, currentBranchId, t]);

  const fetchLicenseStatus = useLicenseStore((s) => s.fetchLicenseStatus);
  const refreshPermissions = useAuthStore((s) => s.refreshPermissions);
  const isModuleEnabled = useLicenseStore((s) => s.isModuleEnabled);
  const licenseDetails = useLicenseStore((s) => s.details);
  const licenseState = useLicenseStore((s) => s.licenseState);
  const licenseFeatures = useLicenseStore((s) => s.features);
  const isReadOnly = useLicenseStore((s) => s.isReadOnly);
  const syncLicense = useLicenseStore((s) => s.syncLicense);
  const [syncingLicense, setSyncingLicense] = useState(false);

  const toggleSection = (key: string) => {
    setOpenSection((prev) => (prev === key ? null : key));
  };

  const { connect, disconnect } = useSocketStore();

  useEffect(() => {
    if (!user) return;
    connect();
    fetchLicenseStatus();
    void refreshPermissions();

    let lastRefresh = Date.now();
    const onVisibility = () => {
      if (document.visibilityState === "visible" && Date.now() - lastRefresh >= 30_000) {
        lastRefresh = Date.now();
        void refreshPermissions();
      }
    };
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      document.removeEventListener("visibilitychange", onVisibility);
      disconnect();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user?.id]);

  useEffect(() => {
    setMobileMenuOpen(false);
  }, [location.pathname]);

  const hasAccess = (item: MenuItem, allowedRoles: string[]) => {
    if (!user) return false;

    if (item.requiredModule && !isModuleEnabled(item.requiredModule)) {
      return false;
    }

    if (user.roles?.includes("ADMIN")) return true;

    const permissionCode = item.access;
    if (permissionCode) {
      if (!user.permissions) return false;
      return Array.isArray(permissionCode)
        ? permissionCode.some((code) => user.permissions.includes(code))
        : user.permissions.includes(permissionCode);
    }

    if (allowedRoles && allowedRoles.length > 0) {
      return allowedRoles.some((r) => user.roles.includes(r));
    }

    return false;
  };

  const menuStructure: MenuSection[] = [
    {
      key: "home",
      title: "الرئيسية",
      translationKey: "home",
      icon: <Home size={18} strokeWidth={1.75} />,
      allowedRoles: [],
      items: [{ label: "لوحة المتابعة", path: "/", translationKey: "dashboard" }],
    },
    {
      key: "selfService",
      title: "الخدمة الذاتية",
      translationKey: "selfServiceSection",
      icon: <UserCheck size={18} strokeWidth={1.75} />,
      allowedRoles: [],
      requiredModule: "HR",
      items: [
        {
          label: "بوابتي الذاتية (My HR)",
          path: "/my-hr",
          access: "hr:self:view",
          requiredModule: "HR",
          translationKey: "myHrPortal",
        },
      ],
    },
    {
      key: "clinical",
      title: "التشغيل السريري",
      translationKey: "clinical",
      icon: <Stethoscope size={18} strokeWidth={1.75} />,
      allowedRoles: [],
      items: [
        {
          label: "فرز الطوارئ (Triage)",
          path: "/triage",
          access: "nursing:triage:manage",
          translationKey: "triage",
        },
        {
          label: "المواعيد",
          path: "/appointments",
          access: "clinical:appointments:view",
          translationKey: "appointments",
        },
        {
          label: "المرضى",
          path: "/patients",
          access: "clinical:patients:view",
          translationKey: "patients",
        },
        {
          label: "سجل الحالات",
          path: "/encounters",
          access: "clinical:encounters:view",
          translationKey: "encounters",
        },
        {
          label: "الإيواء (Admissions)",
          path: "/admissions",
          access: "adt:admissions:create",
          requiredModule: "INPATIENT_ADT",
          translationKey: "admissions",
        },
        {
          label: "حالات الإيواء",
          path: "/active-inpatients",
          access: "adt:bed:view",
          requiredModule: "INPATIENT_ADT",
          translationKey: "activeInpatients",
        },
        {
          label: "محطة التمريض (Ward)",
          path: "/nursing",
          access: "nursing:station:view",
          requiredModule: "INPATIENT_ADT",
          translationKey: "nursing",
        },
        {
          label: "جولات الأطباء",
          path: "/doctor-rounds",
          access: "clinical:doctor:view",
          requiredModule: "INPATIENT_ADT",
          translationKey: "rounds",
        },
        {
          label: "تخطيط الخروج",
          path: "/discharge-planning",
          access: "clinical:encounters:view",
          requiredModule: "INPATIENT_ADT",
          translationKey: "discharge",
        },
        {
          label: "إدارة الأسرة (Dashboard)",
          path: "/bed-management",
          access: "adt:bed:manage",
          requiredModule: "INPATIENT_ADT",
          translationKey: "beds",
        },
        {
          label: "الصيدلية",
          path: "/pharmacy",
          access: "pharmacy:dashboard:view",
          requiredModule: "PHARMACY",
          translationKey: "pharmacy",
        },
        {
          label: "مختبر التحاليل",
          path: "/lab",
          access: "lab:dashboard:view",
          requiredModule: "LAB",
          translationKey: "labs",
        },
        {
          label: "الأشعة",
          path: "/radiology",
          access: "rad:dashboard:view",
          requiredModule: "RADIOLOGY",
          translationKey: "radiology",
        },
        {
          label: "تجهيز الأسرة",
          path: "/housekeeping",
          access: "adt:bed:manage",
          requiredModule: "INPATIENT_ADT",
          translationKey: "housekeeping",
        },
        {
          label: "نظام الإحالات",
          path: "/referrals",
          access: "clinical:encounters:view",
          requiredModule: "ARCHIVE_DMS",
          translationKey: "referrals",
        },
        {
          label: "العناية المركزة (ICU)",
          path: "/clinical/icu",
          access: "adt:bed:view",
          requiredModule: "ICU",
          translationKey: "icu",
        },
        {
          label: "مجموعات الطلبات (Order Sets)",
          path: "/clinical/order-sets",
          access: "clinical:encounters:view",
          translationKey: "orderSets",
        },
        {
          label: "المسارات العلاجية (Pathways)",
          path: "/clinical/pathways",
          access: "clinical:encounters:view",
          translationKey: "pathways",
        },
        {
          label: "لوحة السجلات وفجوات الرعاية",
          path: "/clinical/registries",
          access: "clinical:encounters:view",
          translationKey: "registries",
        },
        {
          label: "الجدولة المتقدمة للموارد",
          path: "/clinical/scheduling",
          access: "clinical:appointments:view",
          translationKey: "scheduling",
        },
        {
          label: "قوائم الانتظار الذكية",
          path: "/clinical/waitlist",
          access: "clinical:appointments:view",
          translationKey: "waitlist",
        },
      ],
    },
    {
      key: "obgyn",
      title: "النساء والولادة والخصوبة",
      translationKey: "obgynSection",
      icon: <Baby size={18} strokeWidth={1.75} />,
      allowedRoles: ["ADMIN", "DOCTOR", "NURSE"],
      requiredModule: "OBGYN",
      items: [
        {
          label: "متابعة الحمل (ANC)",
          path: "/obgyn/anc",
          access: "obgyn:view",
          requiredModule: "OBGYN",
          translationKey: "anc",
        },
        {
          label: "تسجيل ولادة (OB/GYN)",
          path: "/obgyn/deliveries/new",
          access: "obgyn:manage",
          requiredModule: "OBGYN",
          translationKey: "obgyn",
        },
        {
          label: "الحقن المجهري (IVF)",
          path: "/obgyn/fertility",
          access: "obgyn:view",
          requiredModule: "OBGYN",
          translationKey: "ivf",
        },
        {
          label: "أمراض الذكورة والعقم",
          path: "/andrology",
          access: "obgyn:view",
          requiredModule: "OBGYN",
          translationKey: "andrology",
        },
      ],
    },
    {
      key: "surgery",
      title: "العمليات الجراحية",
      translationKey: "surgery",
      icon: <Scissors size={18} strokeWidth={1.75} />,
      allowedRoles: [],
      requiredModule: "SURGERY",
      items: [
        {
          label: "جدول العمليات",
          path: "/surgery",
          access: "surgery:dashboard:view",
          requiredModule: "SURGERY",
          translationKey: "surgerySchedule",
        },
      ],
    },
    {
      key: "humanResources",
      title: "الموارد البشرية",
      translationKey: "hr",
      icon: <Users size={18} strokeWidth={1.75} />,
      allowedRoles: [],
      requiredModule: "HR",
      items: [
        { label: "شؤون الموظفين", path: "/hr/employees", access: "hr:employees:view", translationKey: "hrEmployees" },
        { label: "الهيكل الوظيفي والشُعب", path: "/hr/org", access: "hr:employees:view", translationKey: "hrOrgStructure" },
        { label: "الورديات والمناوبات", path: "/hr/shifts", access: "hr:shifts:manage", translationKey: "shifts" },
        { label: "جدول المناوبات والتراخيص", path: "/hr/roster", access: "hr:shifts:manage", translationKey: "roster" },
        { label: "الحضور وساعات البصمة", path: "/attendance", access: "hr:attendance:manage", translationKey: "attendance" },
        { label: "إدارة الإجازات", path: "/hr/leaves", access: "hr:leave:manage", translationKey: "leaves" },
      ],
    },
    {
      key: "payroll",
      title: "الرواتب والأجور",
      translationKey: "payrollSection",
      icon: <Banknote size={18} strokeWidth={1.75} />,
      allowedRoles: [],
      requiredModule: "HR",
      items: [
        {
          label: "كشوفات الرواتب والأجور",
          path: "/payroll",
          access: [
            "payroll:view",
            "payroll:prepare",
            "payroll:approve",
            "payroll:disburse",
            "payroll:reverse",
            "payroll:close",
            "hr:payroll:manage",
          ],
          translationKey: "payrollRuns",
        },
        {
          label: "تسويات الأطباء المتعاونين",
          path: "/hr/doctor-settlements",
          access: [
            "commission:view",
            "commission:manage",
            "payroll:prepare",
            "payroll:approve",
            "payroll:disburse",
          ],
          translationKey: "doctorSettlements",
        },
      ],
    },
    {
      key: "revenue",
      title: "الإيرادات والخزينة",
      translationKey: "revenue",
      icon: <DollarSign size={18} strokeWidth={1.75} />,
      allowedRoles: [],
      items: [
        { label: "الخزينة (POS)", path: "/cashier", access: "billing:payments:collect", translationKey: "cashier" },
        { label: "سجل الفواتير", path: "/invoices", access: "billing:invoices:view", translationKey: "invoices" },
        { label: "سجل الاستردادات والمرتجعات", path: "/billing/refunds", access: "billing:invoices:view", translationKey: "patientRefunds" },
        { label: "تقرير الكاشير اليومي", path: "/cashier/reports/daily", access: "billing:payments:collect", translationKey: "cashierReport" },
        { label: "تقرير المستخدمين", path: "/cashier/reports/by-cashier", access: "billing:payments:collect", translationKey: "userReport" },
        { label: "الشفتات المقفولة", path: "/cashier/shifts", access: "billing:payments:collect", translationKey: "closedShifts" },
        { label: "تحليل ذمم المرضى", path: "/accounting/patients-aging", access: "acc:reports:view", requiredModule: "ACCOUNTS", translationKey: "patientsAging" },
      ],
    },
    {
      key: "insurance",
      title: "التأمين الصحي والمطالبات",
      translationKey: "insuranceSection",
      icon: <ShieldCheck size={18} strokeWidth={1.75} />,
      allowedRoles: ["ADMIN", "ACCOUNTANT", "RCM_MANAGER", "CASHIER"],
      requiredModule: "INSURANCE_INTEGRATION",
      items: [
        { label: "شركات التأمين", path: "/insurance/providers", access: "billing:insurance:manage", translationKey: "insurance" },
        { label: "الموافقات المسبقة", path: "/insurance/pre-auth", access: "billing:insurance:manage", translationKey: "preAuth" },
        { label: "مطالبات التأمين", path: "/insurance/claims", access: "billing:insurance:manage", translationKey: "claims" },
      ],
    },
    {
      key: "analytics",
      title: "التحليلات والتقارير",
      translationKey: "analytics",
      icon: <BarChart3 size={18} strokeWidth={1.75} />,
      allowedRoles: ["ADMIN", "CEO", "QUALITY_MANAGER"],
      items: [
        { label: "اللوحة التنفيذية (KPIs)", path: "/analytics/executive", requiredModule: "ADVANCED_ANALYTICS", translationKey: "executive" },
        { label: "مؤشرات الجودة (HIMSS)", path: "/analytics/clinical-kpis", requiredModule: "ADVANCED_ANALYTICS", translationKey: "himss" },
        { label: "لوحة التقارير والتحليلات", path: "/reports", access: "acc:reports:view", translationKey: "reports" },
        { label: "تقارير المخزون والصيدلية", path: "/reports/inventory-pharmacy", access: "inventory:view", requiredModule: "INVENTORY_PROCUREMENT", translationKey: "inventoryPharmacyReports" },
        { label: "تقارير أداء الأطباء", path: "/reports/doctor-performance", translationKey: "doctorPerf" },
        { label: "إيرادات الأقسام", path: "/reports/revenue-department", translationKey: "revDept" },
      ],
    },
    {
      key: "purchases",
      title: "المخازن وسلاسل الإمداد",
      translationKey: "purchases",
      icon: <Package size={18} strokeWidth={1.75} />,
      allowedRoles: [],
      items: [
        { label: "لوحة تحكم المخزون", path: "/inventory/dashboard", access: "inventory:stock:view", requiredModule: "INVENTORY_PROCUREMENT", translationKey: "stockDashboard", group: "المخزون والمراقبة" },
        { label: "تنبيهات المخزون والنواقص", path: "/inventory/alerts", access: "inventory:stock:view", requiredModule: "INVENTORY_PROCUREMENT", translationKey: "inventoryAlerts", group: "المخزون والمراقبة" },
        { label: "مخزون الصيدلية", path: "/pharmacy/stock", access: "pharmacy:inventory:view", requiredModule: "PHARMACY", translationKey: "pharmacyStock", group: "المخزون والمراقبة" },
        { label: "مرتجعات العنابر والأدوية (JCI)", path: "/inventory/ward-returns", access: "inventory:view", requiredModule: "INVENTORY_PROCUREMENT", translationKey: "wardReturns", group: "المخزون والمراقبة" },
        { label: "تقارير المخزون والصيدلية", path: "/reports/inventory-pharmacy", access: "inventory:view", requiredModule: "INVENTORY_PROCUREMENT", translationKey: "inventoryPharmacyReports", group: "المخزون والمراقبة" },
        { label: "تقرير حركات الصيدلية", path: "/pharmacy/stock-report", access: "pharmacy:inventory:view", requiredModule: "PHARMACY", translationKey: "stockReport", group: "المخزون والمراقبة" },

        { label: "إدارة المستودعات", path: "/inventory/warehouses", access: "inventory:stock:manage", requiredModule: "INVENTORY_PROCUREMENT", translationKey: "warehouses", group: "المستودعات والعمليات والجرد" },
        { label: "طلبات المواد", path: "/inventory/material-requests", access: "inventory:stock:manage", requiredModule: "INVENTORY_PROCUREMENT", translationKey: "materialRequests", group: "المستودعات والعمليات والجرد" },
        { label: "التحويلات المخزنية", path: "/inventory/transfers", access: "inventory:transfers:manage", requiredModule: "INVENTORY_PROCUREMENT", translationKey: "transfers", group: "المستودعات والعمليات والجرد" },
        { label: "جرد المخزون", path: "/inventory/counts", access: "inventory:stock:manage", requiredModule: "INVENTORY_PROCUREMENT", translationKey: "counts", group: "المستودعات والعمليات والجرد" },
        {
          label: i18n.language.startsWith("ar") ? "متابعة استهلاك المواد" : "Material consumption operations",
          path: "/inventory/consumption-operations",
          access: "inventory:view",
          requiredModule: "INVENTORY_PROCUREMENT",
          translationKey: "consumptionOperations",
          group: "المستودعات والعمليات والجرد",
        },

        { label: "إنشاء طلب شراء (PR)", path: "/inventory/procurement/pr/new", access: "inventory:stock:manage", requiredModule: "INVENTORY_PROCUREMENT", translationKey: "pr", group: "المشتريات والموردون" },
        { label: "أوامر الشراء (PO)", path: "/purchases/orders", access: "purchases:manage", requiredModule: "INVENTORY_PROCUREMENT", translationKey: "po", group: "المشتريات والموردون" },
        { label: "استلام بضاعة (GRN)", path: "/inventory/procurement/grn/new", access: "inventory:stock:manage", requiredModule: "INVENTORY_PROCUREMENT", translationKey: "grn", group: "المشتريات والموردون" },
        { label: "الموردون", path: "/suppliers", access: "purchases:suppliers:manage", requiredModule: "INVENTORY_PROCUREMENT", translationKey: "suppliers", group: "المشتريات والموردون" },
        { label: "فواتير المشتريات", path: "/purchases/invoices", access: "purchases:invoices:manage", requiredModule: "INVENTORY_PROCUREMENT", translationKey: "purchaseInvoices", group: "المشتريات والموردون" },
        { label: "مرتجعات المشتريات", path: "/purchases/returns", access: "purchases:invoices:manage", requiredModule: "INVENTORY_PROCUREMENT", translationKey: "purchaseReturns", group: "المشتريات والموردون" },
        { label: "تحليل ذمم الموردين", path: "/suppliers/aging", access: "purchases:dashboard:view", requiredModule: "INVENTORY_PROCUREMENT", translationKey: "supplierAging", group: "المشتريات والموردون" },

        { label: "البيانات الأساسية (الأصناف)", path: "/inventory/master-data/products", access: "inventory:stock:manage", requiredModule: "INVENTORY_PROCUREMENT", translationKey: "products", group: "البيانات الأساسية والإعدادات" },
        { label: "فئات الأصناف للتقييم", path: "/inventory/master-data/categories", access: "inventory:stock:manage", requiredModule: "INVENTORY_PROCUREMENT", translationKey: "categories", group: "البيانات الأساسية والإعدادات" },
        { label: "إدارة وحدات القياس (UOMs)", path: "/inventory/master-data/uoms", access: "inventory:stock:manage", requiredModule: "INVENTORY_PROCUREMENT", translationKey: "uoms", group: "البيانات الأساسية والإعدادات" },
        { label: "إعدادات معاملات التحويل", path: "/inventory/settings/product-uoms", access: "inventory:stock:manage", requiredModule: "INVENTORY_PROCUREMENT", translationKey: "uomConversion", group: "البيانات الأساسية والإعدادات" },
      ],
    },
    {
      key: "assets",
      title: "الأصول والصيانة",
      translationKey: "assets",
      icon: <Building2 size={18} strokeWidth={1.75} />,
      allowedRoles: [],
      requiredModule: "ASSETS",
      items: [
        { label: "سجل الأصول", path: "/assets", access: "assets:dashboard:view", translationKey: "assetsRegistry" },
        { label: "إدارة الصيانة", path: "/assets/maintenance", access: "assets:maintenance:manage", translationKey: "maintenance" },
        { label: "احتساب الإهلاك", path: "/assets/depreciation", access: "assets:manage", translationKey: "depreciation" },
      ],
    },
    {
      key: "accounting",
      title: "المحاسبة العامة",
      translationKey: "accounting",
      icon: <Calculator size={18} strokeWidth={1.75} />,
      allowedRoles: [],
      requiredModule: "ACCOUNTS",
      items: [
        { label: "السنوات المالية", path: "/financial-years", access: "acc:settings:manage", translationKey: "years" },
        { label: "دليل الحسابات", path: "/accounting/chart-of-accounts", access: "acc:dashboard:view", translationKey: "coa" },
        { label: "الأرصدة الافتتاحية", path: "/accounting/opening-balances", access: "acc:opening-balances", translationKey: "openingBalances" },
        { label: "قيد يدوي", path: "/accounting/manual-entry", access: "acc:entries:create", translationKey: "manualEntry" },
        { label: "دفتر اليومية العامة", path: "/accounting/journal", access: "acc:entries:view", translationKey: "journal" },
        { label: "سجل القيود المحاسبية (Entries)", path: "/accounting/entries", access: "acc:entries:view", translationKey: "entries" },
        { label: "دفتر الأستاذ", path: "/accounting/ledger", access: "acc:reports:view", translationKey: "ledger" },
        { label: "ميزان المراجعة", path: "/accounting/trial-balance", access: "acc:reports:view", translationKey: "trialBalance" },
        { label: "قائمة الدخل", path: "/accounting/income-statement", access: "acc:reports:view", translationKey: "incomeStatement" },
        { label: "مراكز التكلفة", path: "/accounting/cost-centers", access: "acc:cost_centers:manage", translationKey: "costCenters" },
        { label: "أذونات الصرف والقبض", path: "/accounting/vouchers", access: "acc:entries:create", translationKey: "vouchers" },
        { label: "الميزانية العمومية", path: "/accounting/balance-sheet", access: "acc:reports:view", translationKey: "balanceSheet" },
        { label: "إقفال السنة", path: "/accounting/year-closing", access: "acc:year:close", translationKey: "closing" },
      ],
    },
    {
      key: "quality",
      title: "الجودة وسلامة المريض",
      translationKey: "quality",
      icon: <Shield size={18} strokeWidth={1.75} />,
      allowedRoles: ["ADMIN", "QUALITY_MANAGER", "MEDICAL_DIRECTOR"],
      requiredModule: "QUALITY",
      items: [
        { label: "لوحة الجودة والحوادث", path: "/quality", access: "quality:incidents:view", requiredModule: "QUALITY", translationKey: "qualityDashboard" },
        { label: "الإبلاغ عن حادثة / Near Miss", path: "/quality?tab=report", access: "quality:incidents:report", requiredModule: "QUALITY", translationKey: "incidentReport" },
        { label: "مهام CAPA المسندة إليّ", path: "/quality?tab=my-capa", requiredModule: "QUALITY", translationKey: "myCapa" },
      ],
    },
    {
      key: "archive",
      title: "الأرشيف الإلكتروني",
      translationKey: "archiveSection",
      icon: <FolderArchive size={18} strokeWidth={1.75} />,
      allowedRoles: [],
      requiredModule: "ARCHIVE_DMS",
      items: [
        { label: "الأرشيف والصادر والوارد", path: "/archive", access: "archive:view", requiredModule: "ARCHIVE_DMS", translationKey: "archiveDocs" },
        { label: "صندوق إحالات المراسلات", path: "/archive?tab=inbox", access: "archive:view", requiredModule: "ARCHIVE_DMS", translationKey: "archiveInbox" },
      ],
    },
    {
      key: "integration",
      title: "الربط والتكامل",
      translationKey: "integration",
      icon: <Network size={18} strokeWidth={1.75} />,
      allowedRoles: [],
      items: [
        { label: "السجل الوطني (MPI)", path: "/settings", access: "admin:settings:manage", translationKey: "mpi" },
        { label: "إدارة الأجهزة (LIS/PACS)", path: "/integration", access: "integration:manage", requiredModule: "DEVICE_INTEGRATION", translationKey: "gateway" },
      ],
    },
    {
      key: "settings",
      title: "الإعدادات",
      translationKey: "settings",
      icon: <Settings size={18} strokeWidth={1.75} />,
      allowedRoles: [],
      items: [
        { label: "المؤسسة والفروع", path: "/settings", access: "admin:settings:manage", translationKey: "branches" },
        { label: "الشبكة والمؤسسات", path: "/settings/organizations", access: "admin:settings:manage", translationKey: "tenants" },
        { label: "وصول الفروع", path: "/settings/branch-access", access: "admin:users:manage", translationKey: "branchAccess" },
        { label: "إعدادات النظام", path: "/settings/system", access: "admin:settings:manage", translationKey: "system" },
        {
          label: "بوابات الدفع الإلكتروني",
          path: "/settings/payment-gateways",
          access: "admin:settings:manage",
          translationKey: "paymentGateways",
          requiredModule: "PAYMENT_GATEWAY",
        },
        { label: "الأقسام (Departments)", path: "/settings/departments", access: "admin:settings:manage", translationKey: "departments" },
        { label: "التخصصات (Specialties)", path: "/settings/specialties", access: "admin:settings:manage", translationKey: "specialties" },
        { label: "قوائم الأسعار", path: "/settings/price-lists", access: "admin:settings:manage", translationKey: "priceLists" },
        { label: "الخدمات والأسعار", path: "/services", access: "admin:settings:manage", translationKey: "services" },
        { label: "المستخدمون والصلاحيات", path: "/users", access: "admin:users:manage", translationKey: "users" },
        { label: "إدارة الأسرة", path: "/settings/bed-management", access: "adt:bed:manage", requiredModule: "INPATIENT_ADT", translationKey: "bedConfig" },
        { label: "لوحة تدقيق الامتثال (ISO/SOC2)", path: "/settings/compliance", access: "admin:audit:view", translationKey: "compliance" },
        { label: "سجل التدقيق (Audit Logs)", path: "/audit/logs", access: "admin:audit:view", translationKey: "auditLogs" },
        { label: "جداول الأطباء", path: "/settings/doctor-schedules", access: "admin:settings:manage", translationKey: "doctorSchedules" },
        { label: "النسخ الاحتياطي والاستعادة", path: "/settings/backup", access: "admin:settings:manage", translationKey: "backups" },
        { label: "قوالب الملاحظات الطبية", path: "/settings/note-templates", access: "admin:settings:manage", translationKey: "noteTemplates" },
        { label: "إعدادات العمولات", path: "/settings/commissions", access: "admin:settings:manage", translationKey: "commissions" },
        { label: "حول النظام", path: "/about", translationKey: "about" },
      ],
    },
  ];

  const authorizedMenu = useMemo(() => {
    if (!user) return [];

    return menuStructure
      .map((section) => {
        if (section.requiredModule && !isModuleEnabled(section.requiredModule)) {
          return null;
        }

        const validItems = section.items.filter((item) =>
          hasAccess(item, section.allowedRoles),
        );

        if (validItems.length === 0) return null;

        return { ...section, items: validItems };
      })
      .filter((section): section is MenuSection => section !== null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user, isModuleEnabled, licenseState, licenseDetails, licenseFeatures]);

  useEffect(() => {
    const activeSection = authorizedMenu.find((section) =>
      section.items.some(
        (item) =>
          item.path === location.pathname ||
          (item.path !== "/" &&
            location.pathname.startsWith(item.path.split("?")[0])),
      ),
    );
    if (activeSection) {
      setOpenSection(activeSection.key);
    }
  }, [location.pathname, authorizedMenu]);

  const allMenuPaths = useMemo(
    () =>
      authorizedMenu.flatMap((section) =>
        section.items.map((item) => item.path),
      ),
    [authorizedMenu],
  );

  const navLinkClasses = ({ isActive }: { isActive: boolean }) =>
    `saraya-sidebar-link block w-full px-3.5 py-2 rounded-lg text-xs md:text-[13px] transition-all duration-150 ${
      isRtl ? "border-r-[3px]" : "border-l-[3px]"
    } ${isActive ? "saraya-sidebar-link-active" : ""}`;

  const userInitials = useMemo(() => {
    const raw = (user?.fullName || "س").trim();
    const parts = raw.split(/\s+/).filter(Boolean);
    if (parts.length >= 2) {
      return `${parts[0][0]}${parts[1][0]}`.toUpperCase();
    }
    return raw.slice(0, 2).toUpperCase();
  }, [user?.fullName]);

  return (
    <div className="h-screen w-screen flex bg-slate-950 text-slate-100 overflow-hidden print:block print:h-auto print:w-auto print:overflow-visible print:bg-white">
      {mobileMenuOpen && (
        <div
          className="fixed inset-0 bg-black/60 backdrop-blur-sm z-40 md:hidden print:hidden"
          onClick={() => setMobileMenuOpen(false)}
        />
      )}

      <aside
        className={`saraya-exec-sidebar print:hidden w-64 flex flex-col h-full flex-shrink-0 z-50
        fixed md:relative top-0
        ${isRtl ? "right-0 border-l" : "left-0 border-r"}
        transition-transform duration-300 ease-in-out
        ${mobileMenuOpen ? "translate-x-0" : isRtl ? "translate-x-full md:translate-x-0" : "-translate-x-full md:translate-x-0"}
        md:flex`}
      >
        <div className="saraya-sidebar-brand px-4 py-3.5 border-b flex-shrink-0 flex items-center gap-3">
          <div className="w-10 h-10 rounded-xl border border-[#c5a044]/35 bg-white/5 p-0.5 flex items-center justify-center shrink-0">
            <img
              src="/sarayalogo.png"
              alt="السرايا"
              className="w-full h-full rounded-lg object-contain"
            />
          </div>
          <div className="min-w-0">
            <div className="saraya-sidebar-brand-eyebrow text-[10px] uppercase tracking-[0.2em] font-bold mb-0.5">
              HOSPITAL SUITE
            </div>
            <div className="saraya-sidebar-brand-title font-extrabold text-sm leading-tight truncate">
              {t("common.appName", "نظام السرايا الطبي")}
            </div>
          </div>
        </div>

        <nav className="flex-1 px-3 py-3 space-y-1 overflow-y-auto custom-scrollbar">
          {authorizedMenu.map((section) => {
            const isOpen = openSection === section.key;
            return (
              <div key={section.key} className="mb-0.5">
                <button
                  type="button"
                  onClick={() => toggleSection(section.key)}
                  data-testid={`menu-section-${section.key}`}
                  data-open={isOpen ? "true" : "false"}
                  className="saraya-sidebar-section-btn flex items-center justify-between w-full px-3 py-2.5 text-[13px] font-semibold rounded-xl transition-colors duration-150 cursor-pointer"
                >
                  <div className="flex items-center gap-2.5 min-w-0">
                    <span className="saraya-sidebar-section-icon shrink-0">
                      {section.icon}
                    </span>
                    <span className="truncate">
                      {t("menu." + (section.translationKey || section.key), section.title)}
                    </span>
                  </div>
                  <span
                    className={`transition-transform duration-200 opacity-60 shrink-0 ${
                      isOpen ? (isRtl ? "-rotate-90" : "rotate-90") : "rotate-0"
                    }`}
                  >
                    <ChevronLeft size={15} strokeWidth={1.75} className={isRtl ? "" : "scale-x-[-1]"} />
                  </span>
                </button>

                <div
                  className={`overflow-hidden transition-all duration-300 ease-in-out ${
                    isOpen ? "max-h-[2000px] opacity-100 mt-1" : "max-h-0 opacity-0"
                  }`}
                >
                  <div
                    className={`saraya-sidebar-rail space-y-0.5 py-0.5 ${
                      isRtl
                        ? "pr-3.5 pl-1 mr-2.5 border-r"
                        : "pl-3.5 pr-1 ml-2.5 border-l"
                    }`}
                  >
                    {section.items.map((item, idx) => {
                      const prevGroup =
                        idx > 0 ? section.items[idx - 1].group : undefined;
                      const showGroupLabel =
                        item.group && item.group !== prevGroup;
                      const hasMoreSpecificSibling = allMenuPaths.some(
                        (p) =>
                          p !== item.path && p.startsWith(`${item.path}/`),
                      );
                      return (
                        <div key={item.path}>
                          {showGroupLabel && (
                            <div className="text-[10px] font-bold uppercase tracking-wider opacity-60 px-2 pt-2.5 pb-1">
                              {item.group}
                            </div>
                          )}
                          <NavLink
                            to={item.path}
                            end={item.path === "/" || hasMoreSpecificSibling}
                            className={navLinkClasses}
                          >
                            {t(
                              "menu." + (item.translationKey || item.label),
                              item.label,
                            )}
                          </NavLink>
                        </div>
                      );
                    })}
                  </div>
                </div>
              </div>
            );
          })}
        </nav>

        <div className="saraya-sidebar-footer p-3.5 border-t flex-shrink-0">
          {user && (
            <div className="mb-2.5">
              <div className="saraya-sidebar-user-name font-semibold text-xs truncate">
                {user.fullName}
              </div>
              <div
                dir="ltr"
                className={`saraya-sidebar-user-meta text-[10px] truncate mt-0.5 ${
                  isRtl ? "text-right" : "text-left"
                }`}
              >
                {user.roles?.join(" | ")}
              </div>
              <NavLink
                to="/account/sessions"
                className="saraya-sidebar-sessions-link mt-1.5 inline-block text-[11px] underline-offset-4 hover:underline"
              >
                {t("deviceSessions.title")}
              </NavLink>
            </div>
          )}
          <button
            onClick={logout}
            className="saraya-sidebar-logout w-full flex items-center justify-center gap-2 rounded-xl text-xs font-semibold py-2 transition border cursor-pointer"
          >
            <LogOut size={14} strokeWidth={1.75} />
            <span>{t("common.logout", "تسجيل الخروج")}</span>
          </button>
        </div>
      </aside>

      <main className="flex-1 flex flex-col h-full overflow-hidden bg-slate-950 relative print:block print:h-auto print:overflow-visible print:bg-white">
        {isReadOnly && (
          <div
            data-testid="license-read-only-banner"
            style={{ color: "#ffffff" }}
            className="saraya-solid-bg bg-[#78350f] text-center text-sm py-2.5 px-4 shadow-lg z-50 border-b border-[#f59e0b]/60 flex items-center justify-center gap-3 flex-wrap"
          >
            <Lock size={16} className="text-[#fde68a] shrink-0" />
            <span style={{ color: "#ffffff" }}>
              <strong>وضع القراءة فقط (اشتراك معلّق):</strong> يُمنع الإضافة
              والتعديل والحذف والاستيراد والتصدير والطباعة مؤقتاً.
              {licenseDetails?.reason ? ` (${licenseDetails.reason})` : ""}
            </span>
            <button
              type="button"
              disabled={syncingLicense}
              style={{ color: "#ffffff" }}
              onClick={async () => {
                setSyncingLicense(true);
                const result = await syncLicense();
                setSyncingLicense(false);
                if (result.success) {
                  toast.success(result.message);
                } else {
                  toast.error(result.message);
                }
              }}
              className="inline-flex items-center gap-1.5 bg-[#451a03] hover:bg-[#5c2507] text-xs font-bold px-3.5 py-1.5 rounded-lg transition-colors border border-[#fcd34d]/40 disabled:opacity-50"
            >
              <RefreshCw
                size={12}
                className={syncingLicense ? "animate-spin" : ""}
              />
              <span>مزامنة الاشتراك</span>
            </button>
            <a
              href="/activation"
              style={{ color: "#ffffff" }}
              className="inline-flex items-center gap-1.5 bg-[#059669] hover:bg-[#047857] text-xs font-bold px-3.5 py-1.5 rounded-lg transition-colors"
            >
              تفعيل / إدخال مفتاح
            </a>
          </div>
        )}

        {licenseDetails?.isGracePeriod && (
          <div
            style={{ color: "#ffffff" }}
            className="saraya-solid-bg bg-[#881337] text-center text-sm py-2 px-4 shadow-lg z-50 border-b border-[#fb7185]/50 flex items-center justify-center gap-3 flex-wrap"
          >
            <AlertTriangle size={16} className="text-[#fde68a] shrink-0" />
            <span style={{ color: "#ffffff" }}>
              <strong>تنبيه:</strong> انتهت فترة الاشتراك. متبقي{" "}
              <strong className="text-[#fde68a]">
                {licenseDetails.graceDaysRemaining ?? "?"} يوم
              </strong>{" "}
              من فترة السماح. سيتوقف النظام بعدها.
            </span>
            <a
              href="/activation"
              style={{ color: "#ffffff" }}
              className="inline-flex items-center gap-1.5 bg-[#4c0519] hover:bg-[#6b0a26] text-xs font-bold px-4 py-1.5 rounded-lg transition-colors border border-white/25"
            >
              <RefreshCw size={12} />
              <span>تجديد الاشتراك الآن</span>
            </a>
          </div>
        )}

        {!licenseDetails?.isGracePeriod &&
          licenseDetails?.daysRemaining !== undefined &&
          licenseDetails.daysRemaining <= 7 &&
          licenseDetails.daysRemaining > 0 && (
            <div
              style={{ color: "#ffffff" }}
              className="saraya-solid-bg bg-[#92400e] text-center text-sm py-2 px-4 shadow-lg z-50 border-b border-[#fbbf24]/50 flex items-center justify-center gap-3 flex-wrap"
            >
              <Clock size={16} className="text-[#fde68a] shrink-0" />
              <span style={{ color: "#ffffff" }}>
                ينتهي اشتراكك خلال{" "}
                <strong className="text-[#fde68a]">{licenseDetails.daysRemaining} يوم</strong>.
                جدّد مبكراً للاحتفاظ بالأيام المتبقية!
              </span>
              <a
                href="/activation"
                style={{ color: "#ffffff" }}
                className="inline-block bg-[#451a03] hover:bg-[#5c2507] text-xs font-bold px-4 py-1.5 rounded-lg transition-colors border border-white/25"
              >
                تجديد مبكر
              </a>
            </div>
          )}

        <header className="saraya-exec-header print:hidden flex-shrink-0 h-14 flex items-center justify-between px-4 md:px-5 border-b border-slate-800 bg-slate-950/90 backdrop-blur z-30">
          <div className="flex items-center gap-3 min-w-0">
            <button
              onClick={() => setMobileMenuOpen(true)}
              className="md:hidden p-2 rounded-lg hover:bg-slate-800 text-slate-400 hover:text-white transition-colors"
              aria-label={t("common.openMenu", "فتح القائمة")}
            >
              <Menu size={20} strokeWidth={1.75} />
            </button>
            <div className="hidden md:flex items-center gap-2.5 min-w-0">
              <span
                className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[11px] font-semibold border ${
                  isOnline
                    ? "bg-emerald-500/10 text-emerald-400 border-emerald-500/25"
                    : "bg-rose-500/10 text-rose-400 border-rose-500/25"
                }`}
              >
                <span
                  className={`w-1.5 h-1.5 rounded-full ${
                    isOnline ? "bg-emerald-500 animate-pulse" : "bg-rose-500"
                  }`}
                />
                <span>{isOnline ? "متصل" : "غير متصل"}</span>
              </span>
              <span className="text-slate-400 text-xs font-medium truncate">
                {t("common.welcomeMsg", "مرحباً بك في نظام السرايا الطبي - النسخة التشغيلية")}
              </span>
            </div>
          </div>

          <div className="flex items-center gap-2.5">
            <ThemeSwitcher />
            <LanguageSwitcher />
            <NotificationBell />
            {accessibleBranches.length > 1 && (
              <div className="relative">
                <button
                  onClick={() => setBranchMenuOpen(!branchMenuOpen)}
                  className="flex items-center gap-2 px-3 py-1.5 rounded-lg bg-sky-500/10 hover:bg-sky-500/20 border border-sky-500/25 text-sky-400 text-xs font-semibold transition-all duration-150 cursor-pointer"
                  title={t("common.switchBranch", "تبديل الفرع")}
                >
                  <GitBranch size={14} strokeWidth={1.75} />
                  <span className="hidden sm:inline max-w-[240px] truncate">
                    {currentBranchName}
                  </span>
                  {isSwitchingBranch ? (
                    <Loader2 size={12} className="animate-spin text-sky-400" />
                  ) : (
                    <ChevronDown size={12} strokeWidth={2} />
                  )}
                </button>
                {branchMenuOpen && (
                  <>
                    <div
                      className="fixed inset-0 z-40"
                      onClick={() => setBranchMenuOpen(false)}
                    />
                    <div className="absolute left-0 top-full mt-2 w-60 bg-slate-900 border border-slate-700/70 rounded-xl shadow-2xl shadow-black/40 z-50 overflow-hidden backdrop-blur-xl">
                      <div className="px-3 py-2 border-b border-slate-800">
                        <div className="text-[10px] uppercase tracking-widest text-slate-400 font-bold">
                          {t("common.switchBranch", "تبديل الفرع")}
                        </div>
                      </div>
                      <div className="py-1 max-h-60 overflow-y-auto custom-scrollbar">
                        {accessibleBranches.map((branch) => (
                          <button
                            key={branch.id}
                            onClick={() => {
                              setBranchMenuOpen(false);
                              switchBranch(branch.id);
                            }}
                            disabled={isSwitchingBranch || branch.id === currentBranchId}
                            className={`w-full text-right px-4 py-2.5 text-sm transition-all duration-150 flex items-center justify-between gap-2 ${
                              branch.id === currentBranchId
                                ? "bg-sky-500/15 text-sky-400 font-semibold"
                                : "text-slate-300 hover:bg-slate-800/80"
                            }`}
                          >
                            <span className="truncate">{branch.name}</span>
                            {branch.id === currentBranchId && (
                              <Check size={14} strokeWidth={2.5} className="text-sky-400 flex-shrink-0" />
                            )}
                          </button>
                        ))}
                      </div>
                    </div>
                  </>
                )}
              </div>
            )}
            {user && (
              <div className="hidden md:flex items-center gap-2.5 ps-2 border-s border-slate-800">
                <div className="w-8 h-8 rounded-lg bg-sky-500/15 border border-sky-500/30 text-sky-400 font-extrabold text-[11px] flex items-center justify-center shrink-0">
                  {userInitials}
                </div>
                <div className="text-right text-[11px] leading-tight">
                  <div className="text-slate-100 font-bold truncate max-w-[160px]">
                    {user.fullName}
                  </div>
                  <div className="text-slate-400 text-[10px] font-mono">
                    {user.roles?.[0]}
                  </div>
                </div>
              </div>
            )}
          </div>
        </header>

        <div className="flex-1 overflow-y-auto overflow-x-hidden p-4 md:p-5 custom-scrollbar print:overflow-visible print:p-0">
          <div className="max-w-[1600px] mx-auto min-h-full print:min-h-0">
            <Outlet />
          </div>
        </div>
      </main>
    </div>
  );
}
