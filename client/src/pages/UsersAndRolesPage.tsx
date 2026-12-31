import { useTranslation } from "react-i18next";
// src/pages/UsersAndRolesPage.tsx
// صفحة إدارة المستخدمين والأدوار والصلاحيات - نسخة محسّنة ومتكاملة

import { useEffect, useState, useMemo } from "react";
import { apiClient } from "../api/apiClient";
import { toast } from "sonner";

// ===== TYPES =====
type Permission = {
  id: number;
  code: string;
  description: string | null;
};

type RolePermission = {
  permission: Permission;
};

type Role = {
  id: number;
  name: string;
  description: string | null;
  isSystem?: boolean;
  rolePermissions?: RolePermission[];
};

type UserRole = {
  role: Role;
};

type Department = {
  id: number;
  name: string;
};

type Specialty = {
  id: number;
  name: string;
};

type JobRank = 'CONSULTANT' | 'SPECIALIST' | 'RESIDENT' | 'GENERAL_PRACTITIONER';

type User = {
  id: number;
  fullName: string;
  username: string;
  email: string | null;
  phone: string | null;
  isActive: boolean;
  isDoctor: boolean;
  jobRank?: JobRank | null;
  department?: Department | null;
  specialty?: Specialty | null;
  basicSalary: string;
  commissionRate: string;
  annualLeaveBalance: number;
  userRoles: UserRole[];
  createdAt?: string;
  lastLogin?: string;
};

type TabType = "users" | "roles";

// ===== ICONS =====
const Icons = {
  users: (
    <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 4.354a4 4 0 110 5.292M15 21H3v-1a6 6 0 0112 0v1zm0 0h6v-1a6 6 0 00-9-5.197M13 7a4 4 0 11-8 0 4 4 0 018 0z" />
    </svg>
  ),
  shield: (
    <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 12l2 2 4-4m5.618-4.016A11.955 11.955 0 0112 2.944a11.955 11.955 0 01-8.618 3.04A12.02 12.02 0 003 9c0 5.591 3.824 10.29 9 11.622 5.176-1.332 9-6.03 9-11.622 0-1.042-.133-2.052-.382-3.016z" />
    </svg>
  ),
  add: (
    <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 6v6m0 0v6m0-6h6m-6 0H6" />
    </svg>
  ),
  search: (
    <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M21 21l-6-6m2-5a7 7 0 11-14 0 7 7 0 0114 0z" />
    </svg>
  ),
  edit: (
    <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M11 5H6a2 2 0 00-2 2v11a2 2 0 002 2h11a2 2 0 002-2v-5m-1.414-9.414a2 2 0 112.828 2.828L11.828 15H9v-2.828l8.586-8.586z" />
    </svg>
  ),
};

// ===== ROLE COLORS =====
const roleColors: Record<string, string> = {
  ADMIN: "bg-rose-500/10 text-rose-400 border-rose-500/30",
  DOCTOR: "bg-sky-500/10 text-sky-400 border-sky-500/30",
  NURSE: "bg-emerald-500/10 text-emerald-400 border-emerald-500/30",
  RECEPTION: "bg-purple-500/10 text-purple-400 border-purple-500/30",
  CASHIER: "bg-amber-500/10 text-amber-400 border-amber-500/30",
  PHARMACIST: "bg-teal-500/10 text-teal-400 border-teal-500/30",
  LAB_TECH: "bg-indigo-500/10 text-indigo-400 border-indigo-500/30",
  RADIOLOGY_TECH: "bg-cyan-500/10 text-cyan-400 border-cyan-500/30",
  QUALITY_MANAGER: "bg-fuchsia-500/10 text-fuchsia-400 border-fuchsia-500/30",
  FINANCE_MANAGER: "bg-emerald-500/15 text-emerald-300 border-emerald-500/40",
  ACCOUNTANT: "bg-amber-500/15 text-amber-300 border-amber-500/40",
  HR_MANAGER: "bg-violet-500/15 text-violet-300 border-violet-500/40",
  HR_OFFICER: "bg-pink-500/15 text-pink-300 border-pink-500/40",
  HR: "bg-fuchsia-500/15 text-fuchsia-300 border-fuchsia-500/40",
  AUDITOR: "bg-slate-500/20 text-slate-200 border-slate-400/40",
};

// ===== PERMISSION GROUP LABELS =====
const getPermissionGroupLabels = (t: any): Record<string, { label: string; icon: string }> => ({
  admin: { label: t("settings.usersAndRoles.key_1316600055", "الإدارة العامة"), icon: "⚙️" },
  clinical: { label: t("settings.usersAndRoles.key_1448491843", "العيادات والاستقبال"), icon: "🩺" },
  nursing: { label: t("settings.usersAndRoles.key_2137149701", "التمريض"), icon: "💉" },
  adt: { label: t("settings.usersAndRoles.key_25913116", "الدخول والخروج (ADT)"), icon: "🏥" },
  lab: { label: t("settings.usersAndRoles.key_2133575507", "المختبر"), icon: "🧪" },
  rad: { label: t("settings.usersAndRoles.key_624021058", "الأشعة"), icon: "💀" },
  pharmacy: { label: t("settings.usersAndRoles.key_2146606406", "الصيدلية"), icon: "💊" },
  surgery: { label: t("settings.usersAndRoles.key_2037831598", "العمليات"), icon: "🔪" },
  hr: { label: t("settings.usersAndRoles.key_1977086292", "الموارد البشرية"), icon: "👥" },
  billing: { label: t("settings.usersAndRoles.key_2136494754", "الفوترة"), icon: "💰" },
  acc: { label: t("settings.usersAndRoles.key_1717332302", "المحاسبة"), icon: "🧮" },
  purchases: { label: t("settings.usersAndRoles.key_1494544582", "المشتريات"), icon: "📦" },
  inventory: { label: t("settings.usersAndRoles.key_2133566806", "المخزون"), icon: "🏭" },
  assets: { label: t("settings.usersAndRoles.key_706667227", "الأصول والصيانة"), icon: "🏗️" },
  integration: { label: t("settings.usersAndRoles.key_94601681", "الربط والأنظمة"), icon: "🔌" },
  payroll: { label: "الرواتب والأجور", icon: "💵" },
  commission: { label: "عمولات الأطباء والزائرين", icon: "🩺" },
  insurance: { label: "التأمين الصحي", icon: "🛡️" },
  claims: { label: "المطالبات الطبية", icon: "📑" },
  quality: { label: "الجودة وسلامة المرضى", icon: "✅" },
  archive: { label: "الأرشيف الطبي", icon: "🗂️" },
  reports: { label: "التقارير الإدارية والمالية", icon: "📊" },
  analytics: { label: "التحليلات ومؤشرات الأداء", icon: "📈" },
  users: { label: "المستخدمون والأدوار", icon: "🔐" },
  departments: { label: "الأقسام والوحدات", icon: "🏢" },
  services: { label: "الخدمات والأسعار", icon: "🧾" },
  system: { label: t("settings.usersAndRoles.key_622975059", "النظام"), icon: "🖥️" },
});

export default function UsersAndRolesPage() {
  const { t, i18n } = useTranslation();
  const isRtl = i18n.language === "ar";

  // ===== STATE =====
  const [activeTab, setActiveTab] = useState<TabType>("users");
  const [loading, setLoading] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");
  
  // Users Tab State
  const [users, setUsers] = useState<User[]>([]);
  const [departments, setDepartments] = useState<Department[]>([]);
  const [specialties, setSpecialties] = useState<Specialty[]>([]);
  const [availableRoles, setAvailableRoles] = useState<Role[]>([]);
  const [showUserModal, setShowUserModal] = useState(false);
  const [editingUserId, setEditingUserId] = useState<number | null>(null);
  const [userFormData, setUserFormData] = useState({
    fullName: "",
    username: "",
    password: "",
    email: "",
    phone: "",
    isDoctor: false,
    isActive: true,
    departmentId: "",
    specialtyId: "",
    jobRank: "" as string,
    roles: [] as string[],
    basicSalary: "0",
    commissionRate: "0",
    annualLeaveBalance: "30",
  });

  // Roles Tab State
  const [roles, setRoles] = useState<Role[]>([]);
  const [allPermissions, setAllPermissions] = useState<Permission[]>([]);
  const [selectedRole, setSelectedRole] = useState<Role | null>(null);
  const [selectedPermissionIds, setSelectedPermissionIds] = useState<number[]>([]);
  const [saving, setSaving] = useState(false);
  const [syncingCatalog, setSyncingCatalog] = useState(false);
  const [showCreateRoleModal, setShowCreateRoleModal] = useState(false);
  const [newRoleName, setNewRoleName] = useState("");
  const [newRoleDesc, setNewRoleDesc] = useState("");
  const [creatingRole, setCreatingRole] = useState(false);
  const [deletingRole, setDeletingRole] = useState(false);

  // ===== DATA LOADING =====
  const loadUsersData = async () => {
    setLoading(true);
    try {
      const [usersRes, deptsRes, specsRes, rolesRes] = await Promise.all([
        apiClient.get<User[]>("/users"),
        apiClient.get<Department[]>("/departments"),
        apiClient.get<Specialty[]>("/specialties"),
        apiClient.get<Role[]>("/users/roles"),
      ]);
      setUsers(usersRes.data);
      setDepartments(deptsRes.data);
      setSpecialties(specsRes.data);
      setAvailableRoles(rolesRes.data);
    } catch {
      toast.error(t("settings.usersAndRoles.key_663549642", "فشل تحميل بيانات المستخدمين"));
    } finally {
      setLoading(false);
    }
  };

  const loadRolesData = async () => {
    setLoading(true);
    try {
      const [rolesRes, permsRes] = await Promise.all([
        apiClient.get<Role[]>("/users/roles-permissions"),
        apiClient.get<Permission[]>("/users/permissions"),
      ]);
      setRoles(rolesRes.data);
      setAllPermissions(permsRes.data);
      setSelectedRole((prev) => {
        if (!prev) return prev;
        const updated = rolesRes.data.find((r) => r.id === prev.id);
        if (updated) {
          setSelectedPermissionIds(updated.rolePermissions?.map((rp) => rp.permission.id) || []);
          return updated;
        }
        return null;
      });
    } catch {
      toast.error(t("settings.usersAndRoles.key_711151424", "فشل تحميل بيانات الأدوار"));
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (activeTab === "users") {
      loadUsersData();
    } else {
      loadRolesData();
    }
  }, [activeTab]);

  // ===== USERS TAB HANDLERS =====
  const filteredUsers = useMemo(() => {
    if (!searchQuery) return users;
    const q = searchQuery.toLowerCase();
    return users.filter(
      (u) =>
        u.fullName.toLowerCase().includes(q) ||
        u.username.toLowerCase().includes(q) ||
        u.email?.toLowerCase().includes(q) ||
        u.phone?.includes(q)
    );
  }, [users, searchQuery]);

  const handleOpenCreateUser = () => {
    setEditingUserId(null);
    setUserFormData({
      fullName: "",
      username: "",
      password: "",
      email: "",
      phone: "",
      isDoctor: false,
      isActive: true,
      departmentId: "",
      specialtyId: "",
      jobRank: "",
      roles: [],
      basicSalary: "0",
      commissionRate: "0",
      annualLeaveBalance: "30",
    });
    setShowUserModal(true);
  };

  const handleOpenEditUser = (user: User) => {
    setEditingUserId(user.id);
    setUserFormData({
      fullName: user.fullName,
      username: user.username,
      password: "",
      email: user.email || "",
      phone: user.phone || "",
      isDoctor: user.isDoctor,
      isActive: user.isActive,
      departmentId: user.department ? String(user.department.id) : "",
      specialtyId: user.specialty ? String(user.specialty.id) : "",
      jobRank: user.jobRank || "",
      roles: user.userRoles.map((r) => r.role.name),
      basicSalary: user.basicSalary,
      commissionRate: String(user.commissionRate ?? 0),
      annualLeaveBalance: String(user.annualLeaveBalance ?? 30),
    });
    setShowUserModal(true);
  };

  const handleSubmitUser = async () => {
    if (!userFormData.fullName || !userFormData.username) {
      toast.warning(t("settings.usersAndRoles.key_413724417", "الاسم واسم المستخدم مطلوبان"));
      return;
    }
    if (userFormData.roles.length === 0) {
      toast.warning(t("settings.usersAndRoles.key_1175258222", "يجب تعيين دور واحد على الأقل"));
      return;
    }

    try {
      const payload = {
        ...userFormData,
        basicSalary: Number(userFormData.basicSalary),
        commissionRate: Number(userFormData.commissionRate),
        annualLeaveBalance: Number(userFormData.annualLeaveBalance),
        departmentId: userFormData.departmentId ? Number(userFormData.departmentId) : null,
        specialtyId: userFormData.specialtyId ? Number(userFormData.specialtyId) : null,
        jobRank: userFormData.isDoctor && userFormData.jobRank ? userFormData.jobRank : null,
      };

      if (editingUserId) {
        await apiClient.patch(`/users/${editingUserId}`, payload);
        toast.success(t("settings.usersAndRoles.key_2119224337", "تم تحديث المستخدم بنجاح"));
      } else {
        await apiClient.post("/users", payload);
        toast.success(t("settings.usersAndRoles.key_230198737", "تم إنشاء المستخدم بنجاح"));
      }
      setShowUserModal(false);
      loadUsersData();
     
    } catch (err: any) {
      toast.error(err.response?.data?.message || t("settings.usersAndRoles.key_1774916189", "حدث خطأ"));
    }
  };

  const toggleUserRole = (roleName: string) => {
    setUserFormData((prev) => ({
      ...prev,
      roles: prev.roles.includes(roleName)
        ? prev.roles.filter((r) => r !== roleName)
        : [...prev.roles, roleName],
    }));
  };

  // ===== ROLES TAB HANDLERS =====
  const handleSelectRole = (role: Role) => {
    setSelectedRole(role);
    setSelectedPermissionIds(role.rolePermissions?.map((rp) => rp.permission.id) || []);
  };

  const togglePermission = (permId: number) => {
    setSelectedPermissionIds((prev) =>
      prev.includes(permId) ? prev.filter((id) => id !== permId) : [...prev, permId]
    );
  };

  const sodWarnings = useMemo(() => {
    const selectedCodes = new Set(
      allPermissions
        .filter((p) => selectedPermissionIds.includes(p.id))
        .map((p) => p.code)
    );
    const conflictPairs: Array<[string, string, string]> = [
      [
        "payroll:prepare",
        "payroll:approve",
        "تعارض فصل المهام (SoD): الجمع بين إعداد مسودة الرواتب (payroll:prepare) واعتمادها مالياً (payroll:approve) في نفس الدور.",
      ],
      [
        "payroll:prepare",
        "payroll:disburse",
        "تعارض فصل المهام (SoD): الجمع بين إعداد مسودة الرواتب (payroll:prepare) وصرفها (payroll:disburse) في نفس الدور.",
      ],
      [
        "payroll:prepare",
        "payroll:reverse",
        "تعارض فصل المهام (SoD): الجمع بين إعداد مسودة الرواتب (payroll:prepare) وعكسها (payroll:reverse) في نفس الدور.",
      ],
      [
        "payroll:prepare",
        "payroll:hold:release",
        "تعارض فصل المهام (SoD): الجمع بين إعداد مسودة الرواتب (payroll:prepare) وفك تجميد القسائم (payroll:hold:release) في نفس الدور.",
      ],
      [
        "payroll:prepare",
        "payroll:close",
        "تعارض فصل المهام (SoD): الجمع بين إعداد مسودة الرواتب (payroll:prepare) وإقفال الكشف نهائياً (payroll:close) في نفس الدور.",
      ],
    ];
    return conflictPairs
      .filter(([a, b]) => selectedCodes.has(a) && selectedCodes.has(b))
      .map(([, , message]) => message);
  }, [allPermissions, selectedPermissionIds]);

  const handleSyncCatalog = async () => {
    setSyncingCatalog(true);
    try {
      await apiClient.post("/users/roles/sync-catalog");
      toast.success("تمت مزامنة الصلاحيات والأدوار القياسية بنجاح");
      await loadRolesData();
    } catch (err: any) {
      toast.error(err.response?.data?.message || "فشل مزامنة الصلاحيات والأدوار القياسية");
    } finally {
      setSyncingCatalog(false);
    }
  };

  const handleCreateRole = async () => {
    const trimmedName = newRoleName.trim();
    if (!trimmedName) {
      toast.warning("يرجى إدخال اسم الدور المخصّص");
      return;
    }
    setCreatingRole(true);
    try {
      const res = await apiClient.post<Role>("/users/roles", {
        name: trimmedName,
        description: newRoleDesc.trim() || undefined,
      });
      toast.success(`تم إنشاء الدور المخصّص "${res.data?.name || trimmedName}" بنجاح`);
      setNewRoleName("");
      setNewRoleDesc("");
      setShowCreateRoleModal(false);
      await loadRolesData();
      if (res.data?.id) {
        setSelectedRole(res.data);
        setSelectedPermissionIds(res.data.rolePermissions?.map((rp) => rp.permission.id) || []);
      }
    } catch (err: any) {
      toast.error(err.response?.data?.message || "فشل إنشاء الدور المخصّص");
    } finally {
      setCreatingRole(false);
    }
  };

  const handleDeleteRole = async () => {
    if (!selectedRole || selectedRole.isSystem) return;
    const confirmed = window.confirm(`هل أنت متأكد من حذف الدور المخصّص "${selectedRole.name}"؟`);
    if (!confirmed) return;
    setDeletingRole(true);
    try {
      await apiClient.delete(`/users/roles/${selectedRole.id}`);
      toast.success(`تم حذف الدور "${selectedRole.name}" بنجاح`);
      setSelectedRole(null);
      setSelectedPermissionIds([]);
      await loadRolesData();
    } catch (err: any) {
      toast.error(err.response?.data?.message || "فشل حذف الدور المخصّص");
    } finally {
      setDeletingRole(false);
    }
  };

  const handleSaveRolePermissions = async () => {
    if (!selectedRole) return;
    setSaving(true);
    try {
      await apiClient.patch(`/users/roles/${selectedRole.id}/permissions`, {
        permissionIds: selectedPermissionIds,
      });
      toast.success(`تم تحديث صلاحيات ${selectedRole.name}`);
      loadRolesData();
     
    } catch (err: any) {
      toast.error(err.response?.data?.message || t("settings.usersAndRoles.key_1774916189", "حدث خطأ"));
    } finally {
      setSaving(false);
    }
  };

  const selectAllInGroup = (perms: Permission[]) => {
    const ids = perms.map((p) => p.id);
    setSelectedPermissionIds((prev) => [...new Set([...prev, ...ids])]);
  };

  const deselectAllInGroup = (perms: Permission[]) => {
    const ids = perms.map((p) => p.id);
    setSelectedPermissionIds((prev) => prev.filter((id) => !ids.includes(id)));
  };

  const groupedPermissions = useMemo(() => {
    return allPermissions.reduce((acc, perm) => {
      // Split by colon to get the module prefix (e.g., 'lab:view' -> 'lab')
      const prefix = perm.code.split(":")[0] || "other"; 
      if (!acc[prefix]) acc[prefix] = [];
      acc[prefix].push(perm);
      return acc;
    }, {} as Record<string, Permission[]>);
  }, [allPermissions]);

  // ===== RENDER =====
  return (
    <div className="p-6 h-full flex flex-col text-slate-100" dir={isRtl ? "rtl" : "ltr"}>
      {/* Header */}
      <div className="flex justify-between items-start mb-6">
        <div>
          <h1 className="text-3xl font-bold bg-gradient-to-r from-white to-slate-400 bg-clip-text text-transparent">
           {t("settings.usersAndRoles.key_2123066873", "إدارة المستخدمين والصلاحيات")}
          </h1>
          <p className="text-sm text-slate-400 mt-1">
           {t("settings.usersAndRoles.key_1884731562", "إدارة حسابات المستخدمين، الأدوار، والصلاحيات التفصيلية")}
          </p>
        </div>

        {activeTab === "users" && (
          <button
            onClick={handleOpenCreateUser}
            className="flex items-center gap-2 px-5 py-2.5 bg-gradient-to-r from-emerald-600 to-emerald-500 hover:from-emerald-500 hover:to-emerald-400 text-white rounded-xl font-bold shadow-lg shadow-emerald-900/30 transition-all"
          >
            {Icons.add}
            <span>{t("settings.usersAndRoles.key_1818744000", "مستخدم جديد")}</span>
          </button>
        )}
      </div>

      {/* Tabs */}
      <div className="flex gap-2 mb-6">
        <button
          onClick={() => setActiveTab("users")}
          className={`flex items-center gap-2 px-6 py-3 rounded-xl font-bold transition-all ${
            activeTab === "users"
              ? "bg-sky-600 text-white shadow-lg shadow-sky-600/30"
              : "bg-slate-800 text-slate-400 hover:bg-slate-700 hover:text-white"
          }`}
        >
          {Icons.users}
          <span>{t("settings.usersAndRoles.key_22710979", "المستخدمون")}</span>
          <span className="text-[10px] bg-white/20 px-2 py-0.5 rounded-full">{users.length}</span>
        </button>
        <button
          onClick={() => setActiveTab("roles")}
          className={`flex items-center gap-2 px-6 py-3 rounded-xl font-bold transition-all ${
            activeTab === "roles"
              ? "bg-purple-600 text-white shadow-lg shadow-purple-600/30"
              : "bg-slate-800 text-slate-400 hover:bg-slate-700 hover:text-white"
          }`}
        >
          {Icons.shield}
          <span>{t("settings.usersAndRoles.key_311835158", "الأدوار والصلاحيات")}</span>
          <span className="text-[10px] bg-white/20 px-2 py-0.5 rounded-full">{roles.length}</span>
        </button>
      </div>

      {/* Tab Content */}
      <div className="flex-1 overflow-hidden">
        {/* ===== USERS TAB ===== */}
        {activeTab === "users" && (
          <div className="h-full flex flex-col">
            {/* Search */}
            <div className="relative mb-4">
              <span className="absolute left-4 top-1/2 -translate-y-1/2 text-slate-500">{Icons.search}</span>
              <input
                type="text"
                placeholder={t("settings.usersAndRoles.key_1823887933", "البحث بالاسم، اسم المستخدم، البريد، أو الهاتف...")}
                className="w-full bg-slate-900/50 border border-slate-800 rounded-xl pl-12 pr-4 py-3 outline-none focus:border-sky-500 transition"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
              />
            </div>

            {/* Users Grid */}
            <div className="flex-1 overflow-y-auto custom-scrollbar">
              <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
                {filteredUsers.map((user) => (
                  <div
                    key={user.id}
                    className={`bg-slate-900/50 border rounded-2xl p-5 hover:border-slate-600 transition-all group ${
                      user.isActive ? "border-slate-800" : "border-rose-500/20 bg-rose-500/5"
                    }`}
                  >
                    {/* User Header */}
                    <div className="flex justify-between items-start mb-4">
                      <div className="flex items-center gap-3">
                        <div className={`w-12 h-12 rounded-xl flex items-center justify-center text-lg font-bold ${
                          user.isDoctor 
                            ? "bg-sky-500/20 text-sky-400" 
                            : "bg-slate-700 text-slate-300"
                        }`}>
                          {user.isDoctor ? "👨‍⚕️" : user.fullName.charAt(0)}
                        </div>
                        <div>
                          <div className="font-bold text-white text-lg">{user.fullName}</div>
                          <div className="text-xs text-slate-500 font-mono">@{user.username}</div>
                        </div>
                      </div>
                      <button
                        onClick={() => handleOpenEditUser(user)}
                        className="opacity-0 group-hover:opacity-100 p-2 bg-slate-800 hover:bg-sky-600 rounded-lg transition-all"
                      >
                        {Icons.edit}
                      </button>
                    </div>

                    {/* User Info */}
                    <div className="space-y-2 text-sm mb-4">
                      {user.department && (
                        <div className="flex items-center gap-2 text-slate-400">
                          <span>📍</span>
                          <span>{user.department.name}</span>
                        </div>
                      )}
                      {user.specialty && (
                        <div className="flex items-center gap-2 text-purple-400">
                          <span>🩺</span>
                          <span>{user.specialty.name}</span>
                        </div>
                      )}
                      {user.email && (
                        <div className="flex items-center gap-2 text-slate-500 text-xs">
                          <span>✉️</span>
                          <span>{user.email}</span>
                        </div>
                      )}
                    </div>

                    {/* Roles */}
                    <div className="flex flex-wrap gap-1.5">
                      {user.userRoles.map((ur) => (
                        <span
                          key={ur.role.id}
                          className={`text-[10px] px-2.5 py-1 rounded-lg border font-semibold ${
                            roleColors[ur.role.name] || "bg-slate-700 text-slate-300 border-slate-600"
                          }`}
                        >
                          {ur.role.name}
                        </span>
                      ))}
                    </div>

                    {/* Status Badge */}
                    {!user.isActive && (
                      <div className="mt-3 text-[10px] text-rose-400 bg-rose-500/10 border border-rose-500/20 px-2 py-1 rounded-lg inline-block">
                       {t("settings.usersAndRoles.key_2107878889", "⛔ حساب معطّل")}
                      </div>
                    )}
                  </div>
                ))}
              </div>

              {filteredUsers.length === 0 && !loading && (
                <div className="flex flex-col items-center justify-center py-16 text-slate-500">
                  <div className="text-5xl mb-4">🔍</div>
                  <div>{t("settings.usersAndRoles.key_578658811", "لا يوجد مستخدمون مطابقون للبحث")}</div>
                </div>
              )}
            </div>
          </div>
        )}

        {/* ===== ROLES TAB ===== */}
        {activeTab === "roles" && (
          <div className="h-full flex gap-6">
            {/* Roles Sidebar */}
            <div className="w-72 flex-shrink-0 bg-slate-900/50 border border-slate-800 rounded-2xl p-4 overflow-y-auto custom-scrollbar">
              <div className="text-xs text-slate-500 uppercase tracking-wider mb-3 flex items-center justify-between">
                <span>{t("settings.usersAndRoles.key_316572214", "الأدوار المتاحة")}</span>
                <span className="bg-purple-500/20 text-purple-400 px-2 py-0.5 rounded-full">{roles.length}</span>
              </div>
              <div className="flex flex-col gap-2 mb-4">
                <button
                  type="button"
                  onClick={() => setShowCreateRoleModal(true)}
                  className="w-full py-2 px-3 rounded-xl bg-purple-600/20 hover:bg-purple-600/35 border border-purple-500/40 text-purple-200 text-xs font-bold transition"
                >
                  + إنشاء دور مخصّص
                </button>
                <button
                  type="button"
                  onClick={handleSyncCatalog}
                  disabled={syncingCatalog}
                  className="w-full py-2 px-3 rounded-xl bg-sky-600/15 hover:bg-sky-600/30 disabled:opacity-60 border border-sky-500/30 text-sky-300 text-xs font-semibold transition"
                >
                  {syncingCatalog ? "جاري المزامنة..." : "↻ مزامنة الصلاحيات والأدوار القياسية"}
                </button>
              </div>
              <div className="space-y-2">
                {roles.map((role) => (
                  <button
                    key={role.id}
                    onClick={() => handleSelectRole(role)}
                    className={`w-full text-right p-4 rounded-xl border transition-all ${
                      selectedRole?.id === role.id
                        ? "bg-purple-600 border-purple-500 text-white shadow-lg shadow-purple-600/30"
                        : "bg-slate-950 border-slate-700 text-slate-300 hover:bg-slate-800 hover:border-slate-600"
                    }`}
                  >
                    <div className="flex items-center justify-between mb-1">
                      <span className="font-bold">{role.name}</span>
                      {role.isSystem && (
                        <span className="text-[9px] bg-amber-500/20 text-amber-400 px-1.5 py-0.5 rounded">{t("settings.usersAndRoles.key_49424688", "نظام")}</span>
                      )}
                    </div>
                    <div className="text-[11px] opacity-70 mb-2">{role.description || "---"}</div>
                    <div className="flex items-center gap-2 text-[10px]">
                      <span className={`px-2 py-0.5 rounded ${
                        selectedRole?.id === role.id ? "bg-white/20" : "bg-slate-800"
                      }`}>
                        🔐 {role.rolePermissions?.length || 0} {t("settings.usersAndRoles.key_223099980", "صلاحية")}
                      </span>
                    </div>
                  </button>
                ))}
              </div>
            </div>

            {/* Permissions Panel */}
            <div className="flex-1 bg-slate-900/50 border border-slate-800 rounded-2xl p-6 flex flex-col overflow-hidden">
              {!selectedRole ? (
                <div className="flex-1 flex items-center justify-center text-slate-500">
                  <div className="text-center">
                    <div className="text-6xl mb-4">🔐</div>
                    <div className="text-lg">{t("settings.usersAndRoles.key_1889008120", "اختر دوراً لإدارة صلاحياته")}</div>
                    <div className="text-sm mt-2 opacity-70">
                     {t("settings.usersAndRoles.key_72105503", "يمكنك تحديد الصلاحيات التي يمتلكها كل دور")}
                    </div>
                  </div>
                </div>
              ) : (
                <>
                  {/* Role Header */}
                  <div className="flex justify-between items-center border-b border-slate-800 pb-4 mb-4">
                    <div className="flex items-center gap-4">
                      <div className="w-14 h-14 bg-purple-500/20 rounded-xl flex items-center justify-center text-2xl">
                        {Icons.shield}
                      </div>
                      <div>
                        <h2 className="text-2xl font-bold text-white">{selectedRole.name}</h2>
                        <p className="text-sm text-slate-400">{selectedRole.description}</p>
                      </div>
                    </div>
                    <div className="flex items-center gap-2">
                      {!selectedRole.isSystem && (
                        <button
                          type="button"
                          onClick={handleDeleteRole}
                          disabled={deletingRole}
                          className="flex items-center gap-2 px-4 py-3 bg-rose-600/20 hover:bg-rose-600/35 disabled:opacity-60 border border-rose-500/40 text-rose-300 rounded-xl text-sm font-bold transition-all"
                        >
                          {deletingRole ? "جاري الحذف..." : "حذف الدور"}
                        </button>
                      )}
                      <button
                        onClick={handleSaveRolePermissions}
                        disabled={saving}
                        className="flex items-center gap-2 px-6 py-3 bg-gradient-to-r from-emerald-600 to-emerald-500 hover:from-emerald-500 hover:to-emerald-400 disabled:from-slate-700 disabled:to-slate-700 text-white rounded-xl font-bold shadow-lg transition-all"
                      >
                        {saving ? t("settings.usersAndRoles.key_1833166381", "جاري الحفظ...") : t("settings.usersAndRoles.key_34990796", "💾 حفظ التغييرات")}
                      </button>
                    </div>
                  </div>

                  {/* Stats Bar */}
                  <div className="flex items-center gap-6 bg-slate-950 rounded-xl p-3 mb-4">
                    <div className="text-sm">
                      <span className="text-slate-500">{t("settings.usersAndRoles.key_1530921170", "محدد:")} </span>
                      <span className="text-emerald-400 font-bold">{selectedPermissionIds.length}</span>
                    </div>
                    <div className="text-sm">
                      <span className="text-slate-500">{t("settings.usersAndRoles.key_300899221", "إجمالي:")} </span>
                      <span className="text-slate-300">{allPermissions.length}</span>
                    </div>
                    <div className="h-2 flex-1 bg-slate-800 rounded-full overflow-hidden">
                      <div
                        className="h-full bg-gradient-to-r from-emerald-500 to-emerald-400 transition-all"
                        style={{ width: `${(selectedPermissionIds.length / Math.max(allPermissions.length, 1)) * 100}%` }}
                      />
                    </div>
                  </div>

                  {/* Live SoD Conflict Warning Banner */}
                  {sodWarnings.length > 0 && (
                    <div
                      role="alert"
                      className="mb-4 p-3.5 rounded-xl bg-amber-500/10 border border-amber-500/40 text-amber-200 text-xs space-y-1.5"
                    >
                      <div className="font-bold text-amber-300 flex items-center gap-2">
                        <span>⚠️</span>
                        <span>تحذير تعارض فصل المهام (Segregation of Duties)</span>
                      </div>
                      <ul className="list-disc list-inside space-y-1">
                        {sodWarnings.map((warning, idx) => (
                          <li key={idx}>{warning}</li>
                        ))}
                      </ul>
                      <div className="text-[11px] text-amber-300/80">
                        يُنصح بإبقاء صلاحيات إدارة الموارد البشرية منفصلة عن صلاحيات الاعتماد والصرف في الإدارة المالية لحماية رقابة المؤسسة.
                      </div>
                    </div>
                  )}

                  {/* Permissions Grid */}
                  <div className="flex-1 overflow-y-auto custom-scrollbar space-y-6">
                    {Object.entries(groupedPermissions).map(([prefix, perms]) => {
                      const groupInfo = getPermissionGroupLabels(t)[prefix] || { label: prefix, icon: "📌" };
                      const selectedInGroup = perms.filter((p) => selectedPermissionIds.includes(p.id)).length;
                      // eslint-disable-next-line @typescript-eslint/no-unused-vars
                      const allSelected = selectedInGroup === perms.length;

                      return (
                        <div key={prefix} className="bg-slate-950/50 rounded-xl p-4">
                          <div className="flex items-center justify-between mb-3">
                            <div className="flex items-center gap-2 text-sm font-bold">
                              <span>{groupInfo.icon}</span>
                              <span className="text-white">{groupInfo.label}</span>
                              <span className="text-xs text-slate-500">({selectedInGroup}/{perms.length})</span>
                            </div>
                            <div className="flex gap-2">
                              <button
                                onClick={() => selectAllInGroup(perms)}
                                className="text-[10px] px-2 py-1 bg-emerald-500/10 text-emerald-400 hover:bg-emerald-500/20 rounded transition"
                              >
                               {t("settings.usersAndRoles.key_311992685", "تحديد الكل")}
                              </button>
                              <button
                                onClick={() => deselectAllInGroup(perms)}
                                className="text-[10px] px-2 py-1 bg-slate-700 text-slate-400 hover:bg-slate-600 rounded transition"
                              >
                               {t("settings.usersAndRoles.key_1029808151", "إلغاء الكل")}
                              </button>
                            </div>
                          </div>
                          <div className="grid grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-2">
                            {perms.map((perm) => {
                              const isChecked = selectedPermissionIds.includes(perm.id);
                              return (
                                <label
                                  key={perm.id}
                                  className={`flex items-start gap-2 p-3 rounded-xl border cursor-pointer transition-all ${
                                    isChecked
                                      ? "bg-emerald-500/10 border-emerald-500/30 shadow-sm shadow-emerald-500/10"
                                      : "bg-slate-900 border-slate-800 hover:border-slate-700"
                                  }`}
                                >
                                  <input
                                    type="checkbox"
                                    checked={isChecked}
                                    onChange={() => togglePermission(perm.id)}
                                    className="w-4 h-4 mt-0.5 rounded accent-emerald-500"
                                  />
                                  <div className="flex-1 min-w-0">
                                    <div className="text-xs font-mono text-slate-300 truncate">
                                      {perm.code}
                                    </div>
                                    <div className="text-[10px] text-slate-500 truncate">
                                      {perm.description || "---"}
                                    </div>
                                  </div>
                                </label>
                              );
                            })}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </>
              )}
            </div>
          </div>
        )}
      </div>

      {/* ===== CREATE CUSTOM ROLE MODAL ===== */}
      {showCreateRoleModal && (
        <div
          className="fixed inset-0 bg-black/80 flex items-center justify-center z-50 p-4 backdrop-blur-sm"
          role="dialog"
          aria-modal="true"
          aria-label="إنشاء دور مخصّص"
        >
          <div className="bg-slate-950 border border-slate-700 rounded-2xl p-6 w-full max-w-md space-y-5 shadow-2xl">
            <div className="flex justify-between items-center border-b border-slate-800 pb-3">
              <h3 className="text-lg font-bold text-white">إنشاء دور مخصّص جديد</h3>
              <button
                type="button"
                onClick={() => setShowCreateRoleModal(false)}
                className="text-slate-500 hover:text-white text-xl"
              >
                ✕
              </button>
            </div>
            <div className="space-y-4">
              <div>
                <label className="text-slate-400 text-xs block mb-1">اسم الدور (بالإنجليزية) *</label>
                <input
                  type="text"
                  dir="ltr"
                  placeholder="مثال: PAYROLL_REVIEWER"
                  className="w-full bg-slate-900 border border-slate-700 rounded-xl px-4 py-2.5 outline-none focus:border-purple-500 font-mono text-sm"
                  value={newRoleName}
                  onChange={(e) => setNewRoleName(e.target.value)}
                />
              </div>
              <div>
                <label className="text-slate-400 text-xs block mb-1">الوصف</label>
                <input
                  type="text"
                  placeholder="وصف موجز لمهام الدور داخل المؤسسة"
                  className="w-full bg-slate-900 border border-slate-700 rounded-xl px-4 py-2.5 outline-none focus:border-purple-500 text-sm"
                  value={newRoleDesc}
                  onChange={(e) => setNewRoleDesc(e.target.value)}
                />
              </div>
            </div>
            <div className="flex justify-end gap-2 pt-3 border-t border-slate-800">
              <button
                type="button"
                onClick={() => setShowCreateRoleModal(false)}
                className="px-4 py-2 rounded-xl bg-slate-800 text-slate-300 hover:bg-slate-700 text-xs"
              >
                إلغاء
              </button>
              <button
                type="button"
                onClick={handleCreateRole}
                disabled={creatingRole}
                className="px-5 py-2 rounded-xl bg-purple-600 hover:bg-purple-500 disabled:opacity-60 text-white text-xs font-bold"
              >
                {creatingRole ? "جاري الإنشاء..." : "إنشاء الدور"}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ===== USER MODAL ===== */}
      {showUserModal && (
        <div className="fixed inset-0 bg-black/80 flex items-center justify-center z-50 p-4 backdrop-blur-sm">
          <div className="bg-slate-950 border border-slate-700 rounded-3xl p-6 w-full max-w-3xl max-h-[90vh] overflow-y-auto space-y-6 shadow-2xl animate-in zoom-in-95 duration-200 custom-scrollbar">
            <div className="flex justify-between items-center border-b border-slate-800 pb-4">
              <h3 className="text-xl font-bold text-white">
                {editingUserId ? t("settings.usersAndRoles.key_269451973", "تعديل بيانات المستخدم") : t("settings.usersAndRoles.key_744641474", "إضافة مستخدم جديد")}
              </h3>
              <button onClick={() => setShowUserModal(false)} className="text-slate-500 hover:text-white text-2xl">
                ✕
              </button>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
              {/* Right Column */}
              <div className="space-y-4">
                <div className="text-sky-400 font-bold text-xs uppercase tracking-wider border-b border-slate-800 pb-2">
                 {t("settings.usersAndRoles.key_1144856800", "بيانات الحساب")}
                </div>

                <div>
                  <label className="text-slate-400 text-xs block mb-1">{t("settings.usersAndRoles.key_320557390", "الاسم الكامل *")}</label>
                  <input
                    className="w-full bg-slate-900 border border-slate-700 rounded-xl px-4 py-2.5 outline-none focus:border-sky-500 transition"
                    value={userFormData.fullName}
                    onChange={(e) => setUserFormData({ ...userFormData, fullName: e.target.value })}
                  />
                </div>

                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label className="text-slate-400 text-xs block mb-1">{t("settings.usersAndRoles.key_209104246", "اسم المستخدم *")}</label>
                    <input
                      className="w-full bg-slate-900 border border-slate-700 rounded-xl px-4 py-2.5 outline-none focus:border-sky-500 transition font-mono"
                      value={userFormData.username}
                      onChange={(e) => setUserFormData({ ...userFormData, username: e.target.value })}
                      disabled={!!editingUserId}
                      dir="ltr"
                    />
                  </div>
                  <div>
                    <label className="text-slate-400 text-xs block mb-1">{t("settings.usersAndRoles.key_486378291", "كلمة المرور")}</label>
                    <input
                      type="password"
                      className="w-full bg-slate-900 border border-slate-700 rounded-xl px-4 py-2.5 outline-none focus:border-sky-500 transition"
                      value={userFormData.password}
                      onChange={(e) => setUserFormData({ ...userFormData, password: e.target.value })}
                      placeholder={editingUserId ? t("settings.usersAndRoles.key_1286811834", "اتركه فارغاً للإبقاء") : ""}
                    />
                  </div>
                </div>

                <div>
                  <label className="text-slate-400 text-xs block mb-2">{t("settings.usersAndRoles.key_1720710093", "الأدوار *")}</label>
                  <div className="flex flex-wrap gap-2 bg-slate-900/50 p-3 rounded-xl border border-slate-800 min-h-[80px] content-start">
                    {availableRoles.map((role) => {
                      const isSelected = userFormData.roles.includes(role.name);
                      return (
                        <button
                          key={role.id}
                          type="button"
                          onClick={() => toggleUserRole(role.name)}
                          className={`px-3 py-1.5 rounded-lg border text-xs font-semibold transition-all ${
                            isSelected
                              ? roleColors[role.name] || "bg-sky-600 border-sky-500 text-white"
                              : "bg-slate-950 border-slate-700 text-slate-400 hover:bg-slate-800"
                          }`}
                        >
                          {role.name}
                        </button>
                      );
                    })}
                  </div>
                </div>

                <div className="flex items-center gap-4 bg-slate-900/30 p-3 rounded-xl border border-slate-800">
                  <label className="flex items-center gap-2 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={userFormData.isActive}
                      onChange={(e) => setUserFormData({ ...userFormData, isActive: e.target.checked })}
                      className="w-4 h-4 rounded accent-emerald-500"
                    />
                    <span className="text-slate-300 text-xs">{t("settings.usersAndRoles.key_1332460720", "حساب نشط")}</span>
                  </label>
                  <label className="flex items-center gap-2 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={userFormData.isDoctor}
                      onChange={(e) => setUserFormData({ ...userFormData, isDoctor: e.target.checked })}
                      className="w-4 h-4 rounded accent-purple-500"
                    />
                    <span className="text-slate-300 text-xs">{t("settings.usersAndRoles.key_48963503", "طبيب")}</span>
                  </label>
                </div>
              </div>

              {/* Left Column */}
              <div className="space-y-4">
                <div className="text-emerald-400 font-bold text-xs uppercase tracking-wider border-b border-slate-800 pb-2">
                 {t("settings.usersAndRoles.key_219559806", "البيانات الوظيفية")}
                </div>

                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label className="text-slate-400 text-xs block mb-1">{t("settings.usersAndRoles.key_1503920663", "القسم")}</label>
                    <select
                      className="w-full bg-slate-900 border border-slate-700 rounded-xl px-4 py-2.5 outline-none focus:border-emerald-500 text-xs"
                      value={userFormData.departmentId}
                      onChange={(e) => setUserFormData({ ...userFormData, departmentId: e.target.value })}
                    >
                      <option value="">{t("settings.usersAndRoles.key_1894222629", "-- بدون --")}</option>
                      {departments.map((d) => (
                        <option key={d.id} value={d.id}>{d.name}</option>
                      ))}
                    </select>
                  </div>
                  <div className={userFormData.isDoctor ? "" : "opacity-50 pointer-events-none"}>
                    <label className="text-slate-400 text-xs block mb-1">{t("settings.usersAndRoles.key_623818399", "التخصص")}</label>
                    <select
                      className="w-full bg-slate-900 border border-slate-700 rounded-xl px-4 py-2.5 outline-none focus:border-emerald-500 text-xs"
                      value={userFormData.specialtyId}
                      onChange={(e) => setUserFormData({ ...userFormData, specialtyId: e.target.value })}
                      disabled={!userFormData.isDoctor}
                    >
                      <option value="">{t("settings.usersAndRoles.key_1894222629", "-- بدون --")}</option>
                      {specialties.map((s) => (
                        <option key={s.id} value={s.id}>{s.name}</option>
                      ))}
                    </select>
                  </div>
                </div>

                {/* 🏷️ الرتبة الوظيفية (للأطباء فقط) */}
                <div className={userFormData.isDoctor ? "" : "hidden"}>
                  <label className="text-slate-400 text-xs block mb-1">{t("settings.usersAndRoles.key_1637438993", "الرتبة الوظيفية (لتسعير الكشف)")}</label>
                  <select
                    className="w-full bg-slate-900 border border-slate-700 rounded-xl px-4 py-2.5 outline-none focus:border-purple-500 text-xs"
                    value={userFormData.jobRank}
                    onChange={(e) => setUserFormData({ ...userFormData, jobRank: e.target.value })}
                    disabled={!userFormData.isDoctor}
                  >
                    <option value="">{t("settings.usersAndRoles.key_554471337", "-- اختر الرتبة --")}</option>
                    <option value="CONSULTANT">{t("settings.usersAndRoles.key_1649937322", "استشاري")}</option>
                    <option value="SPECIALIST">{t("settings.usersAndRoles.key_643815331", "اخصائي")}</option>
                    <option value="GENERAL_PRACTITIONER">{t("settings.usersAndRoles.key_1410096390", "طبيب عام")}</option>
                    <option value="RESIDENT">{t("settings.usersAndRoles.key_714796782", "مقيم / طبيب تدريب")}</option>
                  </select>
                </div>

                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label className="text-slate-400 text-xs block mb-1">{t("settings.usersAndRoles.key_1015255870", "الراتب الأساسي")}</label>
                    <input
                      type="number"
                      className="w-full bg-slate-900 border border-slate-700 rounded-xl px-4 py-2.5 outline-none focus:border-emerald-500"
                      value={userFormData.basicSalary}
                      onChange={(e) => setUserFormData({ ...userFormData, basicSalary: e.target.value })}
                    />
                  </div>
                  <div>
                    <label className="text-slate-400 text-xs block mb-1">{t("settings.usersAndRoles.key_1591325545", "رصيد الإجازات")}</label>
                    <input
                      type="number"
                      className="w-full bg-slate-900 border border-slate-700 rounded-xl px-4 py-2.5 outline-none focus:border-emerald-500 text-center"
                      value={userFormData.annualLeaveBalance}
                      onChange={(e) => setUserFormData({ ...userFormData, annualLeaveBalance: e.target.value })}
                    />
                  </div>
                </div>

                <div>
                  <label className="text-slate-400 text-xs block mb-1">{t("settings.usersAndRoles.key_71265138", "نسبة العمولة")}</label>
                  <div className="flex items-center gap-3">
                    <input
                      type="number"
                      step="0.01"
                      max="1"
                      className="w-24 bg-slate-900 border border-slate-700 rounded-xl px-4 py-2.5 outline-none focus:border-emerald-500 text-center"
                      value={userFormData.commissionRate}
                      onChange={(e) => setUserFormData({ ...userFormData, commissionRate: e.target.value })}
                    />
                    <span className="text-sm text-slate-500">
                      = {(Number(userFormData.commissionRate) * 100).toFixed(1)}%
                    </span>
                  </div>
                </div>

                <div className="grid grid-cols-2 gap-3 pt-2">
                  <div>
                    <label className="text-slate-400 text-xs block mb-1">{t("settings.usersAndRoles.key_622961516", "الهاتف")}</label>
                    <input
                      className="w-full bg-slate-900 border border-slate-700 rounded-xl px-4 py-2.5 outline-none focus:border-slate-500"
                      value={userFormData.phone}
                      onChange={(e) => setUserFormData({ ...userFormData, phone: e.target.value })}
                    />
                  </div>
                  <div>
                    <label className="text-slate-400 text-xs block mb-1">{t("settings.usersAndRoles.key_520479827", "البريد الإلكتروني")}</label>
                    <input
                      className="w-full bg-slate-900 border border-slate-700 rounded-xl px-4 py-2.5 outline-none focus:border-slate-500"
                      value={userFormData.email}
                      onChange={(e) => setUserFormData({ ...userFormData, email: e.target.value })}
                    />
                  </div>
                </div>
              </div>
            </div>

            <div className="flex justify-end gap-3 pt-4 border-t border-slate-800">
              <button
                onClick={() => setShowUserModal(false)}
                className="px-6 py-2.5 rounded-xl bg-slate-800 text-slate-300 hover:bg-slate-700 text-sm transition"
              >
               {t("settings.usersAndRoles.key_1502065525", "إلغاء")}
              </button>
              <button
                onClick={handleSubmitUser}
                className="px-8 py-2.5 rounded-xl bg-gradient-to-r from-emerald-600 to-emerald-500 text-white hover:from-emerald-500 hover:to-emerald-400 text-sm font-bold shadow-lg transition"
              >
                {editingUserId ? t("settings.usersAndRoles.key_1341330268", "حفظ التعديلات") : t("settings.usersAndRoles.key_1063640088", "إنشاء المستخدم")}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
