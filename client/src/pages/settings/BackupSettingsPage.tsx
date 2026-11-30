import { useTranslation } from "react-i18next";

import { useEffect, useState } from "react";
import { apiClient } from "../../api/apiClient";
import { toast } from "sonner";
import {
  Archive,
  RotateCcw,
  Trash2,
  HardDriveDownload,
  Clock,
  AlertTriangle,
  RefreshCw,
  HardDrive,
  Usb,
  Globe,
  FolderOpen,
  Settings2,
  Save,
  Search,
  ChevronDown,
  Check,
  Database,
} from "lucide-react";

// ==========================================
// Types
// ==========================================

interface BackupFile {
  filename: string;
  size: number;
  createdAt: string;
  storagePath: string;
}

interface WorkerStatus {
  status: "idle" | "busy" | "error" | "unknown";
  operation?: string;
  message?: string;
  lastResult?: "success" | "error";
  lastOperation?: string;
  timestamp?: string;
  targetPath?: string;
}

interface StoragePath {
  path: string;
  label: string;
  type: "default" | "usb" | "disk" | "network" | "custom";
  totalSpace: number;
  freeSpace: number;
  usedPercent: number;
  isWritable: boolean;
  backupCount: number;
}

// ==========================================
// Storage Path Dropdown Component
// ==========================================

function StoragePathDropdown({
  paths,
  selected,
  onSelect,
  loading,
  label,
  t,
}: {
  paths: StoragePath[];
  selected: string;
  onSelect: (path: string) => void;
  loading: boolean;
  label: string;
  t: any;
}) {
  const [open, setOpen] = useState(false);

  const selectedInfo = paths.find((p) => p.path === selected);

  const getTypeIcon = (type: StoragePath["type"]) => {
    switch (type) {
      case "usb":
        return <Usb className="w-4 h-4" />;
      case "network":
        return <Globe className="w-4 h-4" />;
      case "disk":
        return <HardDrive className="w-4 h-4" />;
      default:
        return <FolderOpen className="w-4 h-4" />;
    }
  };

  return (
    <div className="relative">
      <label className="block text-xs text-slate-400 mb-1.5">{label}</label>
      <button
        onClick={() => setOpen(!open)}
        disabled={loading}
        className="w-full flex items-center justify-between gap-2 px-4 py-2.5 bg-slate-900/70 border border-slate-700 rounded-xl text-slate-200 hover:border-sky-600 transition-colors text-right disabled:opacity-50"
      >
        <div className="flex items-center gap-2 flex-1">
          {selectedInfo ? getTypeIcon(selectedInfo.type) : <FolderOpen className="w-4 h-4" />}
          <span className="text-sm truncate">
            {selectedInfo?.label || selected || t("settings.backup.defaultPath", "المسار الافتراضي")}
          </span>
          {selectedInfo && (
            <span className="text-xs text-slate-500 mr-auto" dir="ltr">
              {formatBytesStatic(selectedInfo.freeSpace)} {t("settings.backupSettings.key_49381419", "متاح")}
            </span>
          )}
        </div>
        <ChevronDown className={`w-4 h-4 text-slate-500 transition-transform ${open ? "rotate-180" : ""}`} />
      </button>

      {open && (
        <div className="absolute z-50 top-full mt-1 w-full bg-slate-800 border border-slate-700 rounded-xl shadow-2xl overflow-hidden">
          {paths.length === 0 ? (
            <div className="p-4 text-center text-slate-500 text-sm">
             {t("settings.backupSettings.key_2016078546", "لا توجد أماكن تخزين متاحة")}
            </div>
          ) : (
            paths.map((p) => (
              <button
                key={p.path}
                onClick={() => {
                  onSelect(p.path);
                  setOpen(false);
                }}
                disabled={!p.isWritable}
                className={`w-full flex items-center gap-3 px-4 py-3 hover:bg-slate-700/50 transition-colors text-right ${
                  p.path === selected ? "bg-sky-900/30 border-r-2 border-sky-500" : ""
                } ${!p.isWritable ? "opacity-40 cursor-not-allowed" : ""}`}
              >
                <div className="text-slate-400">{getTypeIcon(p.type)}</div>
                <div className="flex-1 min-w-0">
                  <div className="text-sm text-slate-200 truncate">{p.label}</div>
                  <div className="text-xs text-slate-500 flex items-center gap-2" dir="ltr">
                    <span>{p.path}</span>
                    {p.backupCount > 0 && (
                      <span className="text-sky-500">• {p.backupCount} {t("settings.backupSettings.key_49420072", "نسخة")}</span>
                    )}
                  </div>
                  {/* شريط المساحة */}
                  {p.totalSpace > 0 && (
                    <div className="mt-1.5 flex items-center gap-2">
                      <div className="flex-1 h-1.5 bg-slate-700 rounded-full overflow-hidden">
                        <div
                          className={`h-full rounded-full ${
                            p.usedPercent > 90
                              ? "bg-rose-500"
                              : p.usedPercent > 70
                              ? "bg-amber-500"
                              : "bg-emerald-500"
                          }`}
                          style={{ width: `${p.usedPercent}%` }}
                        />
                      </div>
                      <span className="text-[10px] text-slate-500" dir="ltr">
                        {formatBytesStatic(p.freeSpace)} / {formatBytesStatic(p.totalSpace)}
                      </span>
                    </div>
                  )}
                </div>
                {p.path === selected && <Check className="w-4 h-4 text-sky-500 shrink-0" />}
                {!p.isWritable && (
                  <span className="text-[10px] text-rose-400">{t("settings.backup.readonly", "للقراءة فقط")}</span>
                )}
              </button>
            ))
          )}
        </div>
      )}
    </div>
  );
}

// ==========================================
// Helpers
// ==========================================

function formatBytesStatic(bytes: number) {
  if (!bytes || bytes === 0) return "0 B";
  const k = 1024;
  const sizes = ["B", "KB", "MB", "GB", "TB"];
  const i = Math.floor(Math.log(bytes) / Math.log(k));
  return parseFloat((bytes / Math.pow(k, i)).toFixed(1)) + " " + sizes[i];
}

function formatTime(seconds: number) {
  const mins = Math.floor(seconds / 60);
  const secs = seconds % 60;
  return `${mins}:${secs.toString().padStart(2, "0")}`;
}

// ==========================================
// Main Page
// ==========================================

import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";

export default function BackupSettingsPage() {
  const { t, i18n } = useTranslation();
  const isRtl = i18n.language === "ar";
  const queryClient = useQueryClient();

  // إعدادات المسار التلقائي
  const [autoPath, setAutoPath] = useState("/backups");
  const [secondaryPath, setSecondaryPath] = useState<string | null>(null);
  const [dualBackupEnabled, setDualBackupEnabled] = useState(false);
  const [configDirty, setConfigDirty] = useState(false);

  // مسار النسخ اليدوي
  const [manualPath, setManualPath] = useState("/backups");

  // مؤقت
  const [elapsed, setElapsed] = useState(0);

  // ==========================================
  // Queries
  // ==========================================

  const { data: backups = [], isLoading: loadingBackups, refetch: refetchBackups } = useQuery({
    queryKey: ["backups"],
    queryFn: async () => {
      const res = await apiClient.get<BackupFile[]>("/backup");
      return res.data;
    },
    refetchInterval: 5000,
  });

  const { data: status = { status: "unknown" as const }, isError: statusError, isPending: loadingStatus } = useQuery({
    queryKey: ["backupStatus"],
    queryFn: async () => {
      const res = await apiClient.get<WorkerStatus>("/backup/status");
      return res.data;
    },
    refetchInterval: 5000,
  });

  const { data: storagePaths = [], isLoading: loadingPaths, refetch: refetchPaths } = useQuery({
    queryKey: ["storagePaths"],
    queryFn: async () => {
      try {
        const res = await apiClient.get<StoragePath[]>("/backup/storage-paths");
        return res.data;
      } catch {
        return [{
          path: "/backups",
          label: t("settings.backup.defaultPath", "المسار الافتراضي"),
          type: "default",
          totalSpace: 0,
          freeSpace: 0,
          usedPercent: 0,
          isWritable: true,
          backupCount: 0,
        } as StoragePath];
      }
    }
  });

  useQuery({
    queryKey: ["backupConfig"],
    queryFn: async () => {
      const res = await apiClient.get<{
        autoBackupPath: string;
        secondaryPath: string | null;
        dualBackupEnabled: boolean;
      }>("/backup/auto-path");
      
      setAutoPath(res.data.autoBackupPath);
      setManualPath(res.data.autoBackupPath);
      setSecondaryPath(res.data.secondaryPath);
      setDualBackupEnabled(res.data.dualBackupEnabled);
      
      return res.data;
    },
    refetchOnWindowFocus: false, // Don't override local un-saved state when refocusing
  });

  // مؤقت العملية الجارية
  useEffect(() => {
    let timer: ReturnType<typeof setInterval>;
    if (status.status === "busy") {
      timer = setInterval(() => setElapsed((p) => p + 1), 1000);
    } else {
      timer = setTimeout(() => setElapsed(0), 0);
    }
    return () => clearInterval(timer);
  }, [status.status]);

  // ==========================================
  // Mutations
  // ==========================================

  const createBackupMutation = useMutation({
    mutationFn: async (body: { targetPath: string; secondaryPath?: string }) => apiClient.post("/backup", body),
    onSuccess: (_, variables) => {
      const msg = variables.secondaryPath
        ? t("settings.backup.duplexStartedManualpathSecondarypath", { defaultValue: "أُرسل طلب النسخ المزدوج إلى {{primary}} و{{secondary}}", primary: variables.targetPath, secondary: variables.secondaryPath })
        : t("settings.backup.backupStartedToManualpath", { defaultValue: "أُرسل طلب النسخ إلى {{path}}", path: variables.targetPath });
      toast.success(msg);
    },
    onError: (err: any) => {
      toast.error(err?.response?.data?.message || t("settings.backup.backupFailedToStart", "فشل بدء النسخ الاحتياطي"));
    }
  });

  const workerAvailable = !statusError && (status.status === "idle" || status.status === "busy");

  const handleCreateBackup = () => {
    if (status.status === "busy") {
      toast.error(t("settings.backup.thereIsAProcessAlreadyUnderway", "هناك عملية جارية بالفعل"));
      return;
    }

    const body: { targetPath: string; secondaryPath?: string } = { targetPath: manualPath };
    if (dualBackupEnabled && secondaryPath && secondaryPath !== manualPath) {
      body.secondaryPath = secondaryPath;
    }
    if (workerAvailable) createBackupMutation.mutate(body);
  };

  const restoreMutation = useMutation({
    mutationFn: async (backup: BackupFile) => apiClient.post(`/backup/${backup.filename}/restore`, {
      storagePath: backup.storagePath,
    }),
    onSuccess: () => {
      toast.success(t("settings.backup.theRestoreProcessHasBeenStarted", "تم بدء عملية الاستعادة. النظام قد يتوقف قليلاً."));
    },
    onError: (err: any) => {
      toast.error(err?.response?.data?.message || t("settings.backup.failedToStartRestore", "فشل بدء الاستعادة"));
    }
  });

  const handleRestore = (backup: BackupFile) => {
    if (status.status !== "idle" || !workerAvailable) return;
    if (
      !confirm(
        t("settings.backup.dangerousWarningnnareYouSureToRestoreThe", {
          defaultValue: "هل أنت متأكد من استعادة النسخة {{filename}} من {{path}}؟ ستستبدل الاستعادة قاعدة البيانات الحالية.",
          filename: backup.filename,
          path: backup.storagePath,
        })
      )
    )
      return;

    const input = prompt(t("settings.backupSettings.key_1285058332", "للتأكيد، اكتب \"RESTORE\" في المربع أدناه:"));
    if (input !== "RESTORE") return;

    restoreMutation.mutate(backup);
  };

  const deleteMutation = useMutation({
    mutationFn: async (backup: BackupFile) => apiClient.delete(`/backup/${backup.filename}`, {
      data: { storagePath: backup.storagePath },
    }),
    onSuccess: () => {
      toast.success(t("settings.backup.deletedSuccessfully", "تم الحذف بنجاح"));
      queryClient.invalidateQueries({ queryKey: ["backups"] });
    },
    onError: () => {
      toast.error(t("settings.backup.deletionFailed", "فشل الحذف"));
    }
  });

  const handleDelete = (backup: BackupFile) => {
    if (!confirm(t("settings.backup.areYouSureYouWantToDeleteTheCopyBackupfi", { defaultValue: "هل أنت متأكد من حذف النسخة {{filename}}؟", filename: backup.filename }))) return;
    deleteMutation.mutate(backup);
  };

  const scanMutation = useMutation({
    mutationFn: async () => apiClient.post<BackupFile[]>("/backup/scan"),
    onSuccess: (res) => {
      queryClient.setQueryData(["backups"], res.data);
      const count = res.data.length;
      if (count === 0) {
        toast.info(t("settings.backup.noBackupsFound", "لم يعثر البحث على نسخ احتياطية."));
      } else {
        toast.success(t("settings.backup.resdatalengthBackupFound", { defaultValue: "عدد النسخ الاحتياطية التي عُثر عليها: {{count}}", count }));
      }
    },
    onError: () => {
      toast.error(t("settings.backup.searchFailed", "فشل البحث"));
    }
  });

  const handleScanAll = () => scanMutation.mutate();

  const saveConfigMutation = useMutation({
    mutationFn: async () => apiClient.post("/backup/config", {
      autoBackupPath: autoPath,
      secondaryPath: dualBackupEnabled ? secondaryPath : null,
      dualBackupEnabled,
    }),
    onSuccess: () => {
      toast.success(t("settings.backup.yourBackupSettingsHaveBeenSavedSuccessfu", "تم حفظ إعدادات النسخ الاحتياطي بنجاح"));
      setConfigDirty(false);
    },
    onError: (err: any) => {
      toast.error(err?.response?.data?.message || t("settings.backup.failedToSaveSettings", "فشل حفظ الإعدادات"));
    }
  });

  const handleSaveConfig = () => saveConfigMutation.mutate();

  const getPathLabel = (storagePath: string) => {
    const found = storagePaths.find((p) => p.path === storagePath);
    return found?.label || storagePath;
  };

  // ==========================================
  // Render
  // ==========================================


  return (
    <div className="p-6 max-w-6xl mx-auto space-y-6">
      {/* Header */}
      <div className="flex items-center justify-between flex-wrap gap-4">
        <div>
          <h1 className="text-2xl font-bold text-slate-100 flex items-center gap-2">
            <Archive className="text-sky-500 w-8 h-8" />
           {t("settings.backupSettings.key_192885658", "النسخ الاحتياطي والاستعادة")}
          </h1>
          <p className="text-slate-400 mt-1">
           {t("settings.backupSettings.key_692550525", "إدارة النسخ الاحتياطية لقاعدة البيانات وأماكن التخزين")}
          </p>
        </div>

        {status.status === "busy" && (
          <div className="flex items-center gap-3 px-6 py-3 bg-amber-500/10 text-amber-500 rounded-xl border border-amber-500/20 shadow-lg animate-pulse">
            <RefreshCw className="w-5 h-5 animate-spin" />
            <div className="flex flex-col">
              <span className="text-sm font-bold">{status.message || t("settings.backup.processing", "جارِ المعالجة...")}</span>
              <span className="text-xs opacity-80 font-mono" dir="ltr">
                {formatTime(elapsed)} elapsed
              </span>
            </div>
          </div>
        )}
      </div>

      {/* Progress Bar */}
      {status.status === "busy" && (
        <div className="bg-slate-800/80 p-6 rounded-2xl border border-amber-500/30 shadow-2xl relative overflow-hidden">
          <div className="absolute top-0 left-0 w-full h-1 bg-amber-500/20">
            <div className="h-full bg-amber-500 animate-progress-indeterminate" />
          </div>
          <div className="flex items-center gap-4 mb-4">
            <div className="p-3 bg-amber-500/10 rounded-full text-amber-500">
              <HardDriveDownload className="w-6 h-6 animate-bounce" />
            </div>
            <div>
              <h3 className="text-lg font-bold text-slate-100">
                {status.operation === "backup" ? t("settings.backup.creatingABackup", "جاري إنشاء نسخة احتياطية...") : t("settings.backup.systemIsBeingRestored", "جاري استعادة النظام...")}
              </h3>
              <p className="text-slate-400 text-sm">
               {t("settings.backupSettings.key_746981527", "يرجى الانتظار، هذه العملية قد تستغرق عدة دقائق حسب حجم البيانات.")}
              </p>
            </div>
          </div>
          <div className="space-y-2">
            <div className="flex justify-between text-xs text-slate-400">
              <span>{t("settings.backup.progress", "التقدم")}</span>
              <span>{formatTime(elapsed)}</span>
            </div>
            <div className="w-full bg-slate-700/50 rounded-full h-3 overflow-hidden">
              <div className="bg-gradient-to-r from-amber-600 to-amber-400 h-full rounded-full animate-pulse w-full" />
            </div>
          </div>
        </div>
      )}

      {/* بطاقات الإحصائيات + الإعدادات */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        {/* بطاقة 1: إعدادات النسخ التلقائي */}
        <div className="lg:col-span-2 bg-slate-800/50 p-5 rounded-2xl border border-slate-700">
          <div className="flex items-center gap-3 mb-4">
            <div className="p-2 bg-sky-500/10 rounded-lg text-sky-500">
              <Settings2 className="w-5 h-5" />
            </div>
            <div className="flex-1">
              <h3 className="text-slate-200 font-semibold">{t("settings.backup.autoCopySettings", "إعدادات النسخ التلقائي")}</h3>
              <p className="text-xs text-slate-500">{t("settings.backup.scheduledBackupManagedOnServer", "يُضبط موعد النسخ التلقائي على الخادم.")}</p>
            </div>
          </div>

          {/* المسار الأساسي */}
          <div className="mb-4">
            <StoragePathDropdown
              paths={storagePaths}
              selected={autoPath}
              onSelect={(p) => {
                setAutoPath(p);
                setConfigDirty(true);
              }}
              loading={loadingPaths}
              label={t("settings.backup.primaryPath", "المسار الأساسي")}
              t={t}
            />
          </div>

          {/* تفعيل النسخ المزدوج */}
          <div className="mb-4 p-4 bg-slate-900/50 rounded-xl border border-slate-700/50">
            <div className="flex items-center justify-between mb-3">
              <div className="flex items-center gap-2">
                <div className="p-1.5 bg-amber-500/10 rounded-lg text-amber-500">
                  <HardDrive className="w-4 h-4" />
                </div>
                <div>
                  <h4 className="text-sm text-slate-200 font-medium">{t("settings.backup.dualBackup", "النسخ المزدوج (Dual Backup)")}</h4>
                  <p className="text-[11px] text-slate-500">
                   {t("settings.backupSettings.key_758057121", "حفظ النسخة في مكانين مختلفين لضمان الأمان")}
                  </p>
                </div>
              </div>
              <label className="relative inline-flex items-center cursor-pointer">
                <input
                  type="checkbox"
                  className="sr-only peer"
                  checked={dualBackupEnabled}
                  onChange={(e) => {
                    setDualBackupEnabled(e.target.checked);
                    setConfigDirty(true);
                  }}
                />
                <div className="w-11 h-6 bg-slate-700/50 peer-focus:outline-none peer-focus:ring-4 peer-focus:ring-sky-800 rounded-full peer peer-checked:after:translate-x-full peer-checked:after:border-white after:content-[''] after:absolute after:top-[2px] after:left-[2px] after:bg-white after:border-gray-300 after:border after:rounded-full after:h-5 after:w-5 after:transition-all peer-checked:bg-emerald-600" />
              </label>
            </div>

            {dualBackupEnabled && (
              <div className="mt-3 pt-3 border-t border-slate-700/50">
                <StoragePathDropdown
                  paths={storagePaths.filter((p) => p.path !== autoPath)}
                  selected={secondaryPath || ""}
                  onSelect={(p) => {
                    setSecondaryPath(p);
                    setConfigDirty(true);
                  }}
                  loading={loadingPaths}
                  label={t("settings.backup.secondaryPathExternalDiskusb", "المسار الثانوي (قرص خارجي / USB)")}
                  t={t}
                />
                {!secondaryPath && storagePaths.length <= 1 && (
                  <p className="mt-2 text-xs text-amber-400/80 flex items-center gap-1">
                    <AlertTriangle className="w-3 h-3" />
                   {t("settings.backupSettings.key_1370866011", "لا توجد أقراص خارجية متصلة. قم بتوصيل قرص USB ثم اضغط تحديث.")}
                  </p>
                )}
              </div>
            )}
          </div>

          {/* زر الحفظ */}
          <div className="flex justify-end">
            <button
              onClick={handleSaveConfig}
              disabled={!configDirty || saveConfigMutation.isPending}
              className="flex items-center gap-2 px-5 py-2.5 bg-emerald-600 hover:bg-emerald-500 disabled:bg-slate-700 disabled:opacity-50 text-white rounded-xl shadow-lg transition-all text-sm font-medium"
            >
              <Save className="w-4 h-4" />
              {saveConfigMutation.isPending ? t("settings.backup.save", "حفظ...") : t("settings.backup.saveSettings", "حفظ الإعدادات")}
            </button>
          </div>
        </div>

        {/* بطاقة 2: إحصائيات مختصرة */}
        <div className="bg-slate-800/50 p-5 rounded-2xl border border-slate-700 space-y-4">
          <div className="flex items-center gap-3">
            <div className="p-2 bg-emerald-500/10 rounded-lg text-emerald-500">
              <Clock className="w-5 h-5" />
            </div>
            <div>
              <h3 className="text-slate-400 text-xs">{t("settings.backup.lastCopyOperation", "آخر عملية نسخ")}</h3>
              <p className="text-slate-200 font-semibold text-sm">
                {status.lastOperation === "backup" && status.lastResult === "error"
                  ? t("settings.backup.lastBackupFailed", "فشلت آخر عملية نسخ احتياطي.")
                  : status.lastOperation === "backup" && status.lastResult === "success" && status.timestamp
                    ? new Date(Number(status.timestamp) * 1000).toLocaleString(isRtl ? "ar-LY" : "en")
                    : t("settings.backup.unavailable", "غير متوفر")}
              </p>
            </div>
          </div>

          <div className="flex items-center gap-3">
            <div className="p-2 bg-purple-500/10 rounded-lg text-purple-500">
              <Database className="w-5 h-5" />
            </div>
            <div>
              <h3 className="text-slate-400 text-xs">{t("settings.backup.totalCopies", "إجمالي النسخ")}</h3>
              <p className="text-slate-200 font-semibold text-sm">{backups.length} {t("settings.backupSettings.key_49420072", "نسخة")}</p>
            </div>
          </div>

          <div className="flex items-center gap-3">
            <div className="p-2 bg-blue-500/10 rounded-lg text-blue-500">
              <HardDrive className="w-5 h-5" />
            </div>
            <div>
              <h3 className="text-slate-400 text-xs">{t("settings.backup.storagePlaces", "أماكن التخزين")}</h3>
              <p className="text-slate-200 font-semibold text-sm">{storagePaths.length} {t("settings.backupSettings.key_49405469", "مكان")}</p>
            </div>
          </div>
        </div>
      </div>

      {/* قسم النسخ اليدوي */}
      <div className="bg-slate-800/50 p-5 rounded-2xl border border-slate-700">
        <h3 className="text-slate-200 font-semibold mb-4 flex items-center gap-2">
          <HardDriveDownload className="w-5 h-5 text-sky-500" />
         {t("settings.backupSettings.key_2079232850", "نسخ احتياطي يدوي")}
        </h3>
        {!loadingStatus && !workerAvailable && (
          <p role="status" className="mb-3 text-sm text-amber-600">
            {t("settings.backup.workerUnavailable", "خدمة النسخ الاحتياطي غير متاحة حاليًا.")}
          </p>
        )}
        <div className="flex items-end gap-3 flex-wrap">
          <div className="flex-1 min-w-[250px]">
            <StoragePathDropdown
              paths={storagePaths}
              selected={manualPath}
              onSelect={setManualPath}
              loading={loadingPaths}
              label={t("settings.backup.savePath", "مسار الحفظ")}
              t={t}
            />
          </div>
          <button
            onClick={handleCreateBackup}
            disabled={createBackupMutation.isPending || status.status === "busy" || !workerAvailable}
            className="flex items-center gap-2 px-6 py-2.5 bg-sky-600 hover:bg-sky-500 disabled:bg-slate-700 disabled:opacity-50 text-white rounded-xl shadow-lg transition-all font-medium"
          >
            <HardDriveDownload className="w-5 h-5" />
            {status.status === "busy" ? t("settings.backup.theProcessIsInProgress", "العملية جارية...") : t("settings.backup.backUpInstantly", "نسخ احتياطي فوراً")}
          </button>
        </div>
      </div>

      {/* قائمة النسخ الاحتياطية */}
      <div className="bg-slate-800/40 rounded-2xl border border-slate-700 overflow-hidden">
        <div className="flex items-center justify-between px-5 py-4 border-b border-slate-700">
          <h3 className="text-slate-200 font-semibold flex items-center gap-2">
            <Archive className="w-5 h-5 text-sky-500" />
           {t("settings.backupSettings.key_312162735", "النسخ المتوفرة")}
          </h3>
          <div className="flex items-center gap-2">
            <button
              onClick={handleScanAll}
              disabled={scanMutation.isPending || loadingBackups}
              className="flex items-center gap-2 px-3 py-1.5 text-sm bg-slate-700 hover:bg-slate-600 text-slate-300 rounded-lg transition-colors"
            >
              <Search className="w-4 h-4" />
              {t("settings.backup.searchDisks", "بحث في الأقراص")}
            </button>
            <button
              onClick={() => {
                refetchBackups();
                refetchPaths();
              }}
              className="flex items-center gap-2 px-3 py-1.5 text-sm bg-slate-700 hover:bg-slate-600 text-slate-300 rounded-lg transition-colors"
            >
              <RefreshCw className="w-4 h-4" />
             {t("settings.backupSettings.key_1505988461", "تحديث")}
            </button>
          </div>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-right">
            <thead className="bg-slate-800/60 text-slate-300 text-sm">
              <tr>
                <th className="p-4 font-medium">{t("settings.backup.fileName", "اسم الملف")}</th>
                <th className="p-4 font-medium">{t("settings.backup.storagePlace", "مكان التخزين")}</th>
                <th className="p-4 font-medium">{t("settings.backup.size", "الحجم")}</th>
                <th className="p-4 font-medium">{t("settings.backup.creationDate", "تاريخ الإنشاء")}</th>
                <th className="p-4 font-medium text-center">{t("settings.backup.procedures", "إجراءات")}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-700/50">
              {backups.length === 0 ? (
                <tr>
                  <td colSpan={5} className="p-8 text-center text-slate-500">
                   {t("settings.backup.noBackupsListed", "لا توجد نسخ احتياطية في مواقع التخزين المتاحة. يمكنك البحث في الأقراص أو إنشاء نسخة جديدة.")}
                  </td>
                </tr>
              ) : (
                backups.map((backup, idx) => (
                  <tr
                    key={`${backup.storagePath}-${backup.filename}-${idx}`}
                    className="hover:bg-slate-800/40 transition-colors group"
                  >
                    <td className="p-4 text-slate-200 font-mono text-sm" dir="ltr">
                      {backup.filename}
                    </td>
                    <td className="p-4">
                      <span className="inline-flex items-center gap-1.5 px-2.5 py-1 bg-slate-700/50 text-slate-300 rounded-lg text-xs">
                        {backup.storagePath === "/backups" ? (
                          <>
                            <FolderOpen className="w-3 h-3" />
                           {t("settings.backupSettings.key_2050656218", "افتراضي")}
                          </>
                        ) : (
                          <>
                            <HardDrive className="w-3 h-3" />
                            {getPathLabel(backup.storagePath)}
                          </>
                        )}
                      </span>
                    </td>
                    <td className="p-4 text-slate-300 text-sm" dir="ltr">
                      {formatBytesStatic(backup.size)}
                    </td>
                    <td className="p-4 text-slate-300 text-sm">
                      {new Date(backup.createdAt).toLocaleString("ar-LY")}
                    </td>
                    <td className="p-4">
                      <div className="flex items-center justify-center gap-2 opacity-60 group-hover:opacity-100 transition-opacity">
                        <button
                          onClick={() => handleRestore(backup)}
                          disabled={status.status !== "idle" || !workerAvailable || restoreMutation.isPending}
                          title={t("settings.backup.restore", "استعادة (Restore)")}
                          className="p-2 hover:bg-amber-500/10 text-slate-400 hover:text-amber-500 rounded-lg transition-colors"
                        >
                          <RotateCcw className="w-4 h-4" />
                        </button>
                        <button
                          onClick={() => handleDelete(backup)}
                          title={t("settings.backup.delete", "حذف")}
                          className="p-2 hover:bg-rose-500/10 text-slate-400 hover:text-rose-500 rounded-lg transition-colors"
                        >
                          <Trash2 className="w-4 h-4" />
                        </button>
                      </div>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* تنبيه */}
      <div className="bg-amber-900/10 border border-amber-900/20 p-4 rounded-xl flex gap-3">
        <AlertTriangle className="w-6 h-6 text-amber-500 shrink-0" />
        <div className="space-y-1">
          <h4 className="text-amber-500 font-semibold text-sm">{t("settings.backup.importantWarning", "تنبيه هام")}</h4>
          <p className="text-amber-400/80 text-xs leading-relaxed">
           {t("settings.backupSettings.key_2096262403", "• عملية الاستعادة ستمسح قاعدة البيانات الحالية بالكامل واستبدالها بالنسخة المختارة.")}
            <br />
           {t("settings.backupSettings.key_80341442", "• عند النسخ إلى قرص خارجي، يتم حفظ نسخة ثانية في المسار الافتراضي تلقائياً (للأمان).")}
            <br />
           {t("settings.backupSettings.key_163834957", "• لاستخدام أقراص خارجية، تأكد من توصيلها وتركيبها (mount) على السيرفر أولاً.")}
          </p>
        </div>
      </div>
    </div>
  );
}
