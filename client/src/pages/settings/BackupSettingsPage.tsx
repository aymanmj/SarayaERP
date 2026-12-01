import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import {
  Activity,
  AlertTriangle,
  Archive,
  CalendarClock,
  CheckCircle2,
  Clock,
  Database,
  Download,
  FolderOpen,
  HardDrive,
  HardDriveDownload,
  History,
  RefreshCw,
  RotateCcw,
  Save,
  Search,
  Settings2,
  ShieldAlert,
  ShieldCheck,
  Trash2,
} from "lucide-react";
import { apiClient } from "../../api/apiClient";
import {
  DeleteConfirmModal,
  RestoreConfirmModal,
  StoragePathDropdown,
} from "./BackupModalsAndPaths";
import {
  DEFAULT_BACKUP_CONFIG,
  formatBytesStatic,
  formatTime,
  type BackupConfig,
  type BackupFile,
  type BackupHealthSummary,
  type BackupHistoryEntry,
  type PruneResult,
  type RetentionPolicyMode,
  type ScheduleFrequency,
  type StoragePath,
  type WorkerStatus,
} from "./backupTypes";

type ActiveTab = "backups" | "schedule" | "history";

export default function BackupSettingsPage() {
  const { t, i18n } = useTranslation();
  const isRtl = i18n.language === "ar";
  const locale = isRtl ? "ar-LY" : "en-GB";
  const queryClient = useQueryClient();

  const [activeTab, setActiveTab] = useState<ActiveTab>("backups");
  const [draftConfig, setDraftConfig] = useState<Partial<BackupConfig>>({});
  const [manualPathOverride, setManualPathOverride] = useState<string | null>(
    null,
  );
  const [manualUploadsOverride, setManualUploadsOverride] = useState<
    boolean | null
  >(null);
  const [elapsed, setElapsed] = useState(0);
  const [restoreTarget, setRestoreTarget] = useState<BackupFile | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<BackupFile | null>(null);
  const [prunePreview, setPrunePreview] = useState<PruneResult | null>(null);

  const updateDraft = (patch: Partial<BackupConfig>) => {
    setDraftConfig((prev) => ({ ...prev, ...patch }));
  };

  // ==========================================
  // Queries
  // ==========================================

  const {
    data: backups = [],
    isLoading: loadingBackups,
    refetch: refetchBackups,
  } = useQuery({
    queryKey: ["backups"],
    queryFn: async () => {
      const res = await apiClient.get<BackupFile[]>("/backup");
      return Array.isArray(res.data) ? res.data : [];
    },
    refetchInterval: 5000,
  });

  const {
    data: status = { status: "unknown" as const },
    isError: statusError,
    isPending: loadingStatus,
  } = useQuery({
    queryKey: ["backupStatus"],
    queryFn: async () => {
      const res = await apiClient.get<WorkerStatus>("/backup/status");
      return res.data && typeof res.data === "object"
        ? res.data
        : ({ status: "unknown" as const } as WorkerStatus);
    },
    refetchInterval: 5000,
  });

  const {
    data: storagePaths = [],
    isLoading: loadingPaths,
    refetch: refetchPaths,
  } = useQuery({
    queryKey: ["storagePaths"],
    queryFn: async () => {
      try {
        const res = await apiClient.get<StoragePath[]>("/backup/storage-paths");
        return Array.isArray(res.data) && res.data.length > 0
          ? res.data
          : [
              {
                path: "/backups",
                label: t("settings.backup.defaultPath", "المسار الافتراضي"),
                type: "default",
                totalSpace: 0,
                freeSpace: 0,
                usedPercent: 0,
                isWritable: true,
                backupCount: 0,
              } as StoragePath,
            ];
      } catch {
        return [
          {
            path: "/backups",
            label: t("settings.backup.defaultPath", "المسار الافتراضي"),
            type: "default",
            totalSpace: 0,
            freeSpace: 0,
            usedPercent: 0,
            isWritable: true,
            backupCount: 0,
          } as StoragePath,
        ];
      }
    },
  });

  const { data: rawServerConfig } = useQuery({
    queryKey: ["backupConfig"],
    queryFn: async () => {
      const res = await apiClient.get<Partial<BackupConfig>>(
        "/backup/auto-path",
      );
      return res.data ?? {};
    },
    refetchOnWindowFocus: false,
  });

  const { data: health } = useQuery({
    queryKey: ["backupHealth"],
    queryFn: async () => {
      try {
        const res = await apiClient.get<BackupHealthSummary>("/backup/health");
        if (
          res.data &&
          typeof res.data === "object" &&
          !Array.isArray(res.data) &&
          "rpoTargetHours" in res.data
        ) {
          return res.data;
        }
        return null;
      } catch {
        return null;
      }
    },
    refetchInterval: 15000,
  });

  const { data: history = [], refetch: refetchHistory } = useQuery({
    queryKey: ["backupHistory"],
    queryFn: async () => {
      try {
        const res = await apiClient.get<BackupHistoryEntry[]>("/backup/history");
        return Array.isArray(res.data) ? res.data : [];
      } catch {
        return [];
      }
    },
    refetchInterval: 10000,
  });

  const serverConfig: BackupConfig = {
    ...DEFAULT_BACKUP_CONFIG,
    ...(rawServerConfig && !Array.isArray(rawServerConfig)
      ? rawServerConfig
      : {}),
  };
  const effectiveConfig: BackupConfig = { ...serverConfig, ...draftConfig };
  const configDirty = Object.keys(draftConfig).length > 0;
  const manualPath = manualPathOverride ?? effectiveConfig.autoBackupPath;
  const manualIncludeUploads =
    manualUploadsOverride ?? effectiveConfig.includeUploads;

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

  const workerAvailable =
    !statusError && (status.status === "idle" || status.status === "busy");

  const createBackupMutation = useMutation({
    mutationFn: async (body: {
      targetPath: string;
      secondaryPath?: string;
      includeUploads?: boolean;
    }) => apiClient.post("/backup", body),
    onSuccess: (_, variables) => {
      const msg = variables.secondaryPath
        ? t("settings.backup.duplexStartedManualpathSecondarypath", {
            defaultValue:
              "أُرسل طلب النسخ المزدوج إلى {{primary}} و{{secondary}}",
            primary: variables.targetPath,
            secondary: variables.secondaryPath,
          })
        : t("settings.backup.backupStartedToManualpath", {
            defaultValue: "أُرسل طلب النسخ إلى {{path}}",
            path: variables.targetPath,
          });
      toast.success(msg);
      queryClient.invalidateQueries({ queryKey: ["backupStatus"] });
    },
    onError: (err: unknown) => {
      const msg = (err as { response?: { data?: { message?: string } } })
        ?.response?.data?.message;
      toast.error(
        msg ||
          t("settings.backup.backupFailedToStart", "فشل بدء النسخ الاحتياطي"),
      );
    },
  });

  const handleCreateBackup = () => {
    if (status.status === "busy") {
      toast.error(
        t(
          "settings.backup.thereIsAProcessAlreadyUnderway",
          "هناك عملية جارية بالفعل",
        ),
      );
      return;
    }

    const body: {
      targetPath: string;
      secondaryPath?: string;
      includeUploads?: boolean;
    } = { targetPath: manualPath };

    if (
      effectiveConfig.dualBackupEnabled &&
      effectiveConfig.secondaryPath &&
      effectiveConfig.secondaryPath !== manualPath
    ) {
      body.secondaryPath = effectiveConfig.secondaryPath;
    }
    if (manualUploadsOverride !== null) {
      body.includeUploads = manualUploadsOverride;
    }
    if (workerAvailable) createBackupMutation.mutate(body);
  };

  const verifyMutation = useMutation({
    mutationFn: async (backup: BackupFile) =>
      apiClient.post(`/backup/${backup.filename}/verify`, {
        storagePath: backup.storagePath,
      }),
    onSuccess: (_, backup) => {
      toast.success(
        t("settings.backup.verifyQueued", {
          defaultValue: "أُرسل طلب فحص سلامة النسخة {{filename}}",
          filename: backup.filename,
        }),
      );
      queryClient.invalidateQueries({ queryKey: ["backupStatus"] });
      queryClient.invalidateQueries({ queryKey: ["backupHistory"] });
    },
    onError: (err: unknown) => {
      const msg = (err as { response?: { data?: { message?: string } } })
        ?.response?.data?.message;
      toast.error(
        msg || t("settings.backup.verifyFailed", "تعذر بدء فحص السلامة"),
      );
    },
  });

  const handleDownload = async (backup: BackupFile) => {
    try {
      const res = await apiClient.get<Blob>(
        `/backup/${backup.filename}/download`,
        {
          params: { storagePath: backup.storagePath },
          responseType: "blob",
        },
      );
      const blob =
        res.data instanceof Blob
          ? res.data
          : new Blob([res.data as unknown as BlobPart]);
      const url = window.URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = backup.filename;
      document.body.appendChild(link);
      link.click();
      link.remove();
      window.URL.revokeObjectURL(url);
    } catch {
      toast.error(
        t(
          "settings.backup.downloadFailed",
          "تعذر تنزيل ملف النسخة الاحتياطية",
        ),
      );
    }
  };

  const restoreMutation = useMutation({
    mutationFn: async ({
      backup,
      preRestoreBackup,
    }: {
      backup: BackupFile;
      preRestoreBackup: boolean;
    }) =>
      apiClient.post(`/backup/${backup.filename}/restore`, {
        storagePath: backup.storagePath,
        preRestoreBackup,
        confirmText: "RESTORE",
      }),
    onSuccess: () => {
      setRestoreTarget(null);
      toast.success(
        t(
          "settings.backup.theRestoreProcessHasBeenStarted",
          "تم بدء عملية الاستعادة. النظام قد يتوقف قليلاً.",
        ),
      );
      queryClient.invalidateQueries({ queryKey: ["backupStatus"] });
      queryClient.invalidateQueries({ queryKey: ["backupHistory"] });
    },
    onError: (err: unknown) => {
      const msg = (err as { response?: { data?: { message?: string } } })
        ?.response?.data?.message;
      toast.error(
        msg || t("settings.backup.failedToStartRestore", "فشل بدء الاستعادة"),
      );
    },
  });

  const deleteMutation = useMutation({
    mutationFn: async (backup: BackupFile) =>
      apiClient.delete(`/backup/${backup.filename}`, {
        data: { storagePath: backup.storagePath },
      }),
    onSuccess: () => {
      setDeleteTarget(null);
      toast.success(
        t("settings.backup.deletedSuccessfully", "تم الحذف بنجاح"),
      );
      queryClient.invalidateQueries({ queryKey: ["backups"] });
      queryClient.invalidateQueries({ queryKey: ["backupHealth"] });
    },
    onError: () => {
      toast.error(t("settings.backup.deletionFailed", "فشل الحذف"));
    },
  });

  const scanMutation = useMutation({
    mutationFn: async () => apiClient.post<BackupFile[]>("/backup/scan"),
    onSuccess: (res) => {
      const found = Array.isArray(res.data) ? res.data : [];
      queryClient.setQueryData(["backups"], found);
      const count = found.length;
      if (count === 0) {
        toast.info(
          t(
            "settings.backup.noBackupsFound",
            "لم يعثر البحث على نسخ احتياطية.",
          ),
        );
      } else {
        toast.success(
          t("settings.backup.resdatalengthBackupFound", {
            defaultValue: "عدد النسخ الاحتياطية التي عُثر عليها: {{count}}",
            count,
          }),
        );
      }
    },
    onError: () => {
      toast.error(t("settings.backup.searchFailed", "فشل البحث"));
    },
  });

  const saveConfigMutation = useMutation({
    mutationFn: async () => apiClient.post("/backup/config", effectiveConfig),
    onSuccess: () => {
      toast.success(
        t(
          "settings.backup.yourBackupSettingsHaveBeenSavedSuccessfu",
          "تم حفظ إعدادات النسخ الاحتياطي بنجاح",
        ),
      );
      setDraftConfig({});
      queryClient.invalidateQueries({ queryKey: ["backupConfig"] });
      queryClient.invalidateQueries({ queryKey: ["backupHealth"] });
    },
    onError: (err: unknown) => {
      const msg = (err as { response?: { data?: { message?: string } } })
        ?.response?.data?.message;
      toast.error(
        msg ||
          t("settings.backup.failedToSaveSettings", "فشل حفظ الإعدادات"),
      );
    },
  });

  const pruneMutation = useMutation({
    mutationFn: async (dryRun: boolean) =>
      apiClient.post<PruneResult>("/backup/prune", { dryRun }),
    onSuccess: (res, dryRun) => {
      if (dryRun) {
        setPrunePreview(res.data);
      } else {
        setPrunePreview(null);
        toast.success(
          t("settings.backup.pruneExecuted", {
            defaultValue: "تم تنظيف {{count}} نسخة قديمة بنجاح",
            count: res.data?.deletedCount ?? 0,
          }),
        );
        queryClient.invalidateQueries({ queryKey: ["backups"] });
        queryClient.invalidateQueries({ queryKey: ["backupHealth"] });
        queryClient.invalidateQueries({ queryKey: ["backupHistory"] });
      }
    },
    onError: (err: unknown) => {
      const msg = (err as { response?: { data?: { message?: string } } })
        ?.response?.data?.message;
      toast.error(
        msg || t("settings.backup.pruneFailed", "تعذر تنفيذ تنظيف النسخ"),
      );
    },
  });

  const getPathLabel = (storagePath: string) => {
    const found = storagePaths.find((p) => p.path === storagePath);
    return found?.label || storagePath;
  };

  const lastBackupFailed =
    (status.lastOperation === "backup" && status.lastResult === "error") ||
    status.lastBackupResult === "error" ||
    health?.lastBackupResult === "error";

  const totalSizeBytes =
    health?.totalBackupsBytes ??
    backups.reduce((sum, b) => sum + b.size + (b.uploadsSize ?? 0), 0);

  const dayOptions = [
    { value: 0, label: t("settings.backup.daySun", "الأحد") },
    { value: 1, label: t("settings.backup.dayMon", "الإثنين") },
    { value: 2, label: t("settings.backup.dayTue", "الثلاثاء") },
    { value: 3, label: t("settings.backup.dayWed", "الأربعاء") },
    { value: 4, label: t("settings.backup.dayThu", "الخميس") },
    { value: 5, label: t("settings.backup.dayFri", "الجمعة") },
    { value: 6, label: t("settings.backup.daySat", "السبت") },
  ];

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
            {t(
              "settings.backupSettings.key_192885658",
              "النسخ الاحتياطي والاستعادة",
            )}
          </h1>
          <p className="text-slate-400 mt-1 text-sm">
            {t(
              "settings.backup.drSubtitle",
              "إدارة النسخ الاحتياطي المجدول، سياسات الاحتفاظ، التحقق من السلامة، والتعافي من الكوارث",
            )}
          </p>
        </div>

        <div className="flex items-center gap-3">
          {!loadingStatus && (
            <span
              className={`inline-flex items-center gap-2 px-3 py-1.5 rounded-full text-xs font-medium border ${
                status.status === "busy"
                  ? "bg-amber-500/10 text-amber-400 border-amber-500/30"
                  : workerAvailable
                    ? "bg-emerald-500/10 text-emerald-400 border-emerald-500/30"
                    : "bg-rose-500/10 text-rose-400 border-rose-500/30"
              }`}
            >
              <Activity className="w-3.5 h-3.5" />
              {status.status === "busy"
                ? t("settings.backup.workerBusy", "قيد التنفيذ")
                : workerAvailable
                  ? t("settings.backup.workerOnline", "العامل متصل")
                  : t("settings.backup.workerOffline", "العامل غير متصل")}
            </span>
          )}
        </div>
      </div>

      {/* RPO / Health Status Alert Banner */}
      {lastBackupFailed ? (
        <div
          role="alert"
          className="rounded-xl border border-rose-500/40 bg-rose-500/10 p-4 flex items-center gap-3 text-rose-200 text-sm"
        >
          <ShieldAlert className="w-5 h-5 text-rose-400 shrink-0" />
          <span>
            {t(
              "settings.backup.lastBackupFailed",
              "فشلت آخر عملية نسخ احتياطي.",
            )}
          </span>
        </div>
      ) : health && !health.autoBackupEnabled ? (
        <div
          role="status"
          className="rounded-xl border border-amber-500/40 bg-amber-500/10 p-4 flex items-center gap-3 text-amber-200 text-sm"
        >
          <AlertTriangle className="w-5 h-5 text-amber-400 shrink-0" />
          <span>
            {t(
              "settings.backup.autoBackupDisabledBanner",
              "النسخ الاحتياطي التلقائي معطل حالياً — يرجى تفعيله لضمان استمرارية الأعمال",
            )}
          </span>
        </div>
      ) : health && !health.rpoCompliant ? (
        <div
          role="alert"
          className="rounded-xl border border-rose-500/40 bg-rose-500/10 p-4 flex items-center gap-3 text-rose-200 text-sm"
        >
          <ShieldAlert className="w-5 h-5 text-rose-400 shrink-0" />
          <span>
            {t("settings.backup.rpoBreachedBanner", {
              defaultValue:
                "تحذير: تجاوز هدف نقطة الاستعادة (RPO: {{hours}} ساعة) — يلزم التحقق أو إنشاء نسخة فورية",
              hours: health.rpoTargetHours,
            })}
          </span>
        </div>
      ) : health ? (
        <div
          role="status"
          className="rounded-xl border border-emerald-500/30 bg-emerald-500/10 p-4 flex items-center gap-3 text-emerald-200 text-sm"
        >
          <CheckCircle2 className="w-5 h-5 text-emerald-400 shrink-0" />
          <span>
            {t("settings.backup.rpoCompliantBanner", {
              defaultValue:
                "النسخ الاحتياطي متوافق مع هدف نقطة الاستعادة (RPO: {{hours}} ساعة)",
              hours: health.rpoTargetHours,
            })}
          </span>
        </div>
      ) : null}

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
                {status.operation === "backup"
                  ? t(
                      "settings.backup.creatingABackup",
                      "جاري إنشاء نسخة احتياطية...",
                    )
                  : status.operation === "verify"
                    ? t("settings.backup.verifyAction", "فحص السلامة")
                    : t(
                        "settings.backup.systemIsBeingRestored",
                        "جاري استعادة النظام...",
                      )}
              </h3>
              <p className="text-slate-400 text-sm">
                {status.message ||
                  t(
                    "settings.backupSettings.key_746981527",
                    "يرجى الانتظار، هذه العملية قد تستغرق عدة دقائق حسب حجم البيانات.",
                  )}
              </p>
            </div>
          </div>
          <div className="space-y-2">
            <div className="flex justify-between text-xs text-slate-400">
              <span>{t("settings.backup.progress", "التقدم")}</span>
              <span dir="ltr">{formatTime(elapsed)}</span>
            </div>
            <div className="w-full bg-slate-700/50 rounded-full h-3 overflow-hidden">
              <div className="bg-gradient-to-r from-amber-600 to-amber-400 h-full rounded-full animate-pulse w-full" />
            </div>
          </div>
        </div>
      )}

      {/* Top KPI Cards */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="bg-slate-800/50 p-4 rounded-2xl border border-slate-700 flex items-center gap-3">
          <div className="p-2.5 bg-emerald-500/10 rounded-xl text-emerald-400">
            <Clock className="w-5 h-5" />
          </div>
          <div className="min-w-0">
            <h3 className="text-slate-400 text-xs">
              {t("settings.backup.lastCopyOperation", "آخر عملية نسخ")}
            </h3>
            <p className="text-slate-200 font-semibold text-sm truncate">
              {lastBackupFailed
                ? t(
                    "settings.backup.lastBackupFailed",
                    "فشلت آخر عملية نسخ احتياطي.",
                  )
                : status.lastBackupTimestamp
                  ? new Date(Number(status.lastBackupTimestamp) * 1000).toLocaleString(locale)
                  : status.lastOperation === "backup" &&
                      status.lastResult === "success" &&
                      status.timestamp
                    ? new Date(Number(status.timestamp) * 1000).toLocaleString(locale)
                    : health?.latestBackupAt
                      ? new Date(health.latestBackupAt).toLocaleString(locale)
                      : t("settings.backup.unavailable", "غير متوفر")}
            </p>
          </div>
        </div>

        <div className="bg-slate-800/50 p-4 rounded-2xl border border-slate-700 flex items-center gap-3">
          <div className="p-2.5 bg-sky-500/10 rounded-xl text-sky-400">
            <CalendarClock className="w-5 h-5" />
          </div>
          <div className="min-w-0">
            <h3 className="text-slate-400 text-xs">
              {t("settings.backup.nextScheduledRun", "الموعد المجدول القادم")}
            </h3>
            <p className="text-slate-200 font-semibold text-sm truncate">
              {!effectiveConfig.autoBackupEnabled
                ? t("settings.backup.disabled", "معطل")
                : health?.nextScheduledRunAt
                  ? new Date(health.nextScheduledRunAt).toLocaleString(locale)
                  : `${effectiveConfig.scheduleTime}`}
            </p>
          </div>
        </div>

        <div className="bg-slate-800/50 p-4 rounded-2xl border border-slate-700 flex items-center gap-3">
          <div className="p-2.5 bg-purple-500/10 rounded-xl text-purple-400">
            <Database className="w-5 h-5" />
          </div>
          <div>
            <h3 className="text-slate-400 text-xs">
              {t("settings.backup.totalCopies", "إجمالي النسخ")}
            </h3>
            <p className="text-slate-200 font-semibold text-sm">
              {backups.length}{" "}
              {t("settings.backupSettings.key_49420072", "نسخة")}{" "}
              <span className="text-xs text-slate-400" dir="ltr">
                ({formatBytesStatic(totalSizeBytes)})
              </span>
            </p>
          </div>
        </div>

        <div className="bg-slate-800/50 p-4 rounded-2xl border border-slate-700 flex items-center gap-3">
          <div className="p-2.5 bg-blue-500/10 rounded-xl text-blue-400">
            <ShieldCheck className="w-5 h-5" />
          </div>
          <div className="min-w-0">
            <h3 className="text-slate-400 text-xs">
              {t("settings.backup.retentionSummary", "سياسة الاحتفاظ")}
            </h3>
            <p className="text-slate-200 font-semibold text-sm truncate">
              {t("settings.backup.retentionSummaryValue", {
                defaultValue: "{{days}} يوم · حد أمان {{min}} نسخ",
                days: effectiveConfig.retentionDays,
                min: effectiveConfig.minBackupCount,
              })}
            </p>
          </div>
        </div>
      </div>

      {/* Tabs */}
      <div
        role="tablist"
        className="flex flex-wrap gap-2 border-b border-slate-800 pb-2"
      >
        {(
          [
            {
              id: "backups" as const,
              icon: Archive,
              label: t(
                "settings.backup.tabBackups",
                "النسخ الاحتياطي والأرشيفات",
              ),
            },
            {
              id: "schedule" as const,
              icon: Settings2,
              label: t(
                "settings.backup.tabSchedule",
                "الجدولة والاحتفاظ والتعافي",
              ),
            },
            {
              id: "history" as const,
              icon: History,
              label: t(
                "settings.backup.tabHistory",
                "سجل العمليات وجاهزية التعافي",
              ),
            },
          ] as const
        ).map((tab) => {
          const Icon = tab.icon;
          const active = activeTab === tab.id;
          return (
            <button
              key={tab.id}
              role="tab"
              type="button"
              aria-selected={active}
              onClick={() => setActiveTab(tab.id)}
              className={`flex items-center gap-2 px-4 py-2 rounded-xl text-sm font-medium transition-colors ${
                active
                  ? "bg-sky-600 text-white shadow"
                  : "bg-slate-800/60 text-slate-300 hover:bg-slate-800"
              }`}
            >
              <Icon className="w-4 h-4" />
              {tab.label}
            </button>
          );
        })}
      </div>

      {/* ========================================== */}
      {/* Tab 1: Backups & Archives                  */}
      {/* ========================================== */}
      {activeTab === "backups" && (
        <div className="space-y-6">
          {/* Manual Backup Card */}
          <div className="bg-slate-800/50 p-5 rounded-2xl border border-slate-700 space-y-4">
            <h3 className="text-slate-200 font-semibold flex items-center gap-2">
              <HardDriveDownload className="w-5 h-5 text-sky-500" />
              {t(
                "settings.backupSettings.key_2079232850",
                "نسخ احتياطي يدوي",
              )}
            </h3>
            {!loadingStatus && !workerAvailable && (
              <p role="status" className="text-sm text-amber-400">
                {t(
                  "settings.backup.workerUnavailable",
                  "خدمة النسخ الاحتياطي غير متاحة حاليًا.",
                )}
              </p>
            )}
            <div className="flex items-end gap-3 flex-wrap">
              <div className="flex-1 min-w-[250px]">
                <StoragePathDropdown
                  paths={storagePaths}
                  selected={manualPath}
                  onSelect={(p) => setManualPathOverride(p)}
                  loading={loadingPaths}
                  label={t("settings.backup.savePath", "مسار الحفظ")}
                  t={t}
                />
              </div>
              <button
                type="button"
                onClick={handleCreateBackup}
                disabled={
                  createBackupMutation.isPending ||
                  status.status === "busy" ||
                  !workerAvailable
                }
                className="flex items-center gap-2 px-6 py-2.5 bg-sky-600 hover:bg-sky-500 disabled:bg-slate-700 disabled:opacity-50 text-white rounded-xl shadow-lg transition-all font-medium"
              >
                <HardDriveDownload className="w-5 h-5" />
                {status.status === "busy"
                  ? t(
                      "settings.backup.theProcessIsInProgress",
                      "العملية جارية...",
                    )
                  : t("settings.backup.backUpInstantly", "نسخ احتياطي فوراً")}
              </button>
            </div>
            <label className="inline-flex items-center gap-2 text-xs text-slate-300 cursor-pointer">
              <input
                type="checkbox"
                checked={manualIncludeUploads}
                onChange={(e) => setManualUploadsOverride(e.target.checked)}
                className="rounded border-slate-600 bg-slate-900 text-sky-500"
              />
              <span>
                {t(
                  "settings.backup.includeUploadsLabel",
                  "تضمين أرشيف المرفقات (/uploads)",
                )}
              </span>
            </label>
          </div>

          {/* Backups Table */}
          <div className="bg-slate-800/40 rounded-2xl border border-slate-700 overflow-hidden">
            <div className="flex items-center justify-between px-5 py-4 border-b border-slate-700 flex-wrap gap-2">
              <h3 className="text-slate-200 font-semibold flex items-center gap-2">
                <Archive className="w-5 h-5 text-sky-500" />
                {t("settings.backupSettings.key_312162735", "النسخ المتوفرة")}
              </h3>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => scanMutation.mutate()}
                  disabled={scanMutation.isPending || loadingBackups}
                  className="flex items-center gap-2 px-3 py-1.5 text-sm bg-slate-700 hover:bg-slate-600 text-slate-300 rounded-lg transition-colors"
                >
                  <Search className="w-4 h-4" />
                  {t("settings.backup.searchDisks", "بحث في الأقراص")}
                </button>
                <button
                  type="button"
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
                    <th className="p-4 font-medium">
                      {t("settings.backup.fileName", "اسم الملف")}
                    </th>
                    <th className="p-4 font-medium">
                      {t("settings.backup.storagePlace", "مكان التخزين")}
                    </th>
                    <th className="p-4 font-medium">
                      {t("settings.backup.size", "الحجم")}
                    </th>
                    <th className="p-4 font-medium">
                      {t(
                        "settings.backup.integrityColumn",
                        "السلامة والمحتوى",
                      )}
                    </th>
                    <th className="p-4 font-medium">
                      {t("settings.backup.creationDate", "تاريخ الإنشاء")}
                    </th>
                    <th className="p-4 font-medium text-center">
                      {t("settings.backup.procedures", "إجراءات")}
                    </th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-700/50">
                  {backups.length === 0 ? (
                    <tr>
                      <td
                        colSpan={6}
                        className="p-8 text-center text-slate-500"
                      >
                        {t(
                          "settings.backup.noBackupsListed",
                          "لا توجد نسخ احتياطية في مواقع التخزين المتاحة. يمكنك البحث في الأقراص أو إنشاء نسخة جديدة.",
                        )}
                      </td>
                    </tr>
                  ) : (
                    backups.map((backup, idx) => (
                      <tr
                        key={`${backup.storagePath}-${backup.filename}-${idx}`}
                        className="hover:bg-slate-800/40 transition-colors group"
                      >
                        <td
                          className="p-4 text-slate-200 font-mono text-sm"
                          dir="ltr"
                        >
                          {backup.filename}
                        </td>
                        <td className="p-4">
                          <span className="inline-flex items-center gap-1.5 px-2.5 py-1 bg-slate-700/50 text-slate-300 rounded-lg text-xs">
                            {backup.storagePath === "/backups" ? (
                              <>
                                <FolderOpen className="w-3 h-3" />
                                {t(
                                  "settings.backupSettings.key_2050656218",
                                  "افتراضي",
                                )}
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
                          {backup.uploadsSize ? (
                            <span className="block text-[11px] text-slate-400">
                              + {formatBytesStatic(backup.uploadsSize)}
                            </span>
                          ) : null}
                        </td>
                        <td className="p-4">
                          <div className="flex flex-wrap gap-1.5">
                            {backup.lastVerification?.status === "passed" ? (
                              <span className="px-2 py-0.5 rounded-full text-[11px] bg-emerald-500/15 text-emerald-300 border border-emerald-500/30">
                                {t("settings.backup.verifiedBadge", "تم التحقق")}
                              </span>
                            ) : backup.lastVerification?.status === "failed" ? (
                              <span className="px-2 py-0.5 rounded-full text-[11px] bg-rose-500/15 text-rose-300 border border-rose-500/30">
                                {t(
                                  "settings.backup.verifyFailedBadge",
                                  "فشل التحقق",
                                )}
                              </span>
                            ) : backup.hasSha256File ? (
                              <span className="px-2 py-0.5 rounded-full text-[11px] bg-sky-500/15 text-sky-300 border border-sky-500/30">
                                {t(
                                  "settings.backup.checksumReady",
                                  "بصمة SHA-256",
                                )}
                              </span>
                            ) : null}
                            <span className="px-2 py-0.5 rounded-full text-[11px] bg-slate-700/70 text-slate-300">
                              {backup.hasUploadsArchive
                                ? t(
                                    "settings.backup.withUploads",
                                    "شامل المرفقات",
                                  )
                                : t(
                                    "settings.backup.dbOnlyBadge",
                                    "قاعدة البيانات فقط",
                                  )}
                            </span>
                          </div>
                        </td>
                        <td className="p-4 text-slate-300 text-sm">
                          {new Date(backup.createdAt).toLocaleString(locale)}
                        </td>
                        <td className="p-4">
                          <div className="flex items-center justify-center gap-1.5">
                            <button
                              type="button"
                              onClick={() => verifyMutation.mutate(backup)}
                              disabled={
                                status.status !== "idle" ||
                                !workerAvailable ||
                                verifyMutation.isPending
                              }
                              title={t(
                                "settings.backup.verifyAction",
                                "فحص السلامة",
                              )}
                              aria-label={`${t("settings.backup.verifyAction", "فحص السلامة")} ${backup.filename}`}
                              className="p-2 hover:bg-emerald-500/10 text-slate-400 hover:text-emerald-400 disabled:opacity-40 rounded-lg transition-colors"
                            >
                              <ShieldCheck className="w-4 h-4" />
                            </button>
                            <button
                              type="button"
                              onClick={() => handleDownload(backup)}
                              title={t("settings.backup.downloadAction", "تنزيل")}
                              aria-label={`${t("settings.backup.downloadAction", "تنزيل")} ${backup.filename}`}
                              className="p-2 hover:bg-sky-500/10 text-slate-400 hover:text-sky-400 rounded-lg transition-colors"
                            >
                              <Download className="w-4 h-4" />
                            </button>
                            <button
                              type="button"
                              onClick={() => setRestoreTarget(backup)}
                              disabled={
                                status.status !== "idle" ||
                                !workerAvailable ||
                                restoreMutation.isPending
                              }
                              title={t(
                                "settings.backup.restore",
                                "استعادة (Restore)",
                              )}
                              aria-label={`${t("settings.backup.restore", "استعادة (Restore)")} ${backup.filename}`}
                              className="p-2 hover:bg-amber-500/10 text-slate-400 hover:text-amber-500 disabled:opacity-40 rounded-lg transition-colors"
                            >
                              <RotateCcw className="w-4 h-4" />
                            </button>
                            <button
                              type="button"
                              onClick={() => setDeleteTarget(backup)}
                              title={t("settings.backup.delete", "حذف")}
                              aria-label={`${t("settings.backup.delete", "حذف")} ${backup.filename}`}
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

          <div className="bg-amber-900/10 border border-amber-900/20 p-4 rounded-xl flex gap-3">
            <AlertTriangle className="w-6 h-6 text-amber-500 shrink-0" />
            <div className="space-y-1">
              <h4 className="text-amber-500 font-semibold text-sm">
                {t("settings.backup.importantWarning", "تنبيه هام")}
              </h4>
              <p className="text-amber-400/80 text-xs leading-relaxed">
                {t(
                  "settings.backupSettings.key_2096262403",
                  "• عملية الاستعادة ستمسح قاعدة البيانات الحالية بالكامل واستبدالها بالنسخة المختارة.",
                )}
                <br />
                {t(
                  "settings.backupSettings.key_80341442",
                  "• عند النسخ إلى قرص خارجي، يتم حفظ نسخة ثانية في المسار الافتراضي تلقائياً (للأمان).",
                )}
                <br />
                {t(
                  "settings.backupSettings.key_163834957",
                  "• لاستخدام أقراص خارجية، تأكد من توصيلها وتركيبها (mount) على السيرفر أولاً.",
                )}
              </p>
            </div>
          </div>
        </div>
      )}

      {/* ========================================== */}
      {/* Tab 2: Schedule, Retention & DR Policy     */}
      {/* ========================================== */}
      {activeTab === "schedule" && (
        <div className="space-y-6">
          <div className="bg-slate-800/50 p-6 rounded-2xl border border-slate-700 space-y-6">
            <div className="flex items-center justify-between flex-wrap gap-3">
              <div>
                <h3 className="text-slate-100 font-semibold">
                  {t(
                    "settings.backup.scheduleSectionTitle",
                    "الجدولة والوجهة",
                  )}
                </h3>
                <p className="text-xs text-slate-400 mt-0.5">
                  {t(
                    "settings.backup.autoCopySettings",
                    "إعدادات النسخ التلقائي",
                  )}
                </p>
              </div>
              <label className="inline-flex items-center gap-2 cursor-pointer text-sm text-slate-200">
                <input
                  type="checkbox"
                  checked={effectiveConfig.autoBackupEnabled}
                  onChange={(e) =>
                    updateDraft({ autoBackupEnabled: e.target.checked })
                  }
                  className="rounded border-slate-600 bg-slate-900 text-emerald-500"
                />
                <span>
                  {t(
                    "settings.backup.autoBackupEnabledLabel",
                    "تفعيل النسخ الاحتياطي التلقائي المجدول",
                  )}
                </span>
              </label>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
              <div>
                <label
                  htmlFor="backup-frequency"
                  className="block text-xs text-slate-400 mb-1.5"
                >
                  {t("settings.backup.frequencyLabel", "تكرار النسخ")}
                </label>
                <select
                  id="backup-frequency"
                  value={effectiveConfig.scheduleFrequency}
                  onChange={(e) =>
                    updateDraft({
                      scheduleFrequency: e.target.value as ScheduleFrequency,
                    })
                  }
                  className="w-full px-3 py-2.5 bg-slate-900 border border-slate-700 rounded-xl text-sm text-slate-200"
                >
                  <option value="DAILY">
                    {t("settings.backup.freqDaily", "يومياً")}
                  </option>
                  <option value="TWICE_DAILY">
                    {t("settings.backup.freqTwiceDaily", "مرتين يومياً")}
                  </option>
                  <option value="WEEKLY">
                    {t("settings.backup.freqWeekly", "أسبوعياً")}
                  </option>
                  <option value="CUSTOM_HOURS">
                    {t(
                      "settings.backup.freqCustomHours",
                      "كل عدد محدد من الساعات",
                    )}
                  </option>
                </select>
              </div>

              {effectiveConfig.scheduleFrequency !== "CUSTOM_HOURS" && (
                <div>
                  <label
                    htmlFor="backup-schedule-time"
                    className="block text-xs text-slate-400 mb-1.5"
                  >
                    {t(
                      "settings.backup.scheduleTimeLabel",
                      "وقت التنفيذ الأساسي",
                    )}
                  </label>
                  <input
                    id="backup-schedule-time"
                    type="time"
                    value={effectiveConfig.scheduleTime}
                    onChange={(e) =>
                      updateDraft({ scheduleTime: e.target.value })
                    }
                    className="w-full px-3 py-2.5 bg-slate-900 border border-slate-700 rounded-xl text-sm text-slate-200"
                    dir="ltr"
                  />
                </div>
              )}

              {effectiveConfig.scheduleFrequency === "TWICE_DAILY" && (
                <div>
                  <label
                    htmlFor="backup-secondary-time"
                    className="block text-xs text-slate-400 mb-1.5"
                  >
                    {t(
                      "settings.backup.scheduleSecondaryTimeLabel",
                      "وقت التنفيذ الثانوي",
                    )}
                  </label>
                  <input
                    id="backup-secondary-time"
                    type="time"
                    value={effectiveConfig.scheduleSecondaryTime ?? "14:00"}
                    onChange={(e) =>
                      updateDraft({ scheduleSecondaryTime: e.target.value })
                    }
                    className="w-full px-3 py-2.5 bg-slate-900 border border-slate-700 rounded-xl text-sm text-slate-200"
                    dir="ltr"
                  />
                </div>
              )}

              {effectiveConfig.scheduleFrequency === "WEEKLY" && (
                <div>
                  <label
                    htmlFor="backup-day-of-week"
                    className="block text-xs text-slate-400 mb-1.5"
                  >
                    {t("settings.backup.scheduleDayLabel", "يوم التنفيذ الأسبوعي")}
                  </label>
                  <select
                    id="backup-day-of-week"
                    value={effectiveConfig.scheduleDayOfWeek}
                    onChange={(e) =>
                      updateDraft({
                        scheduleDayOfWeek: Number(e.target.value),
                      })
                    }
                    className="w-full px-3 py-2.5 bg-slate-900 border border-slate-700 rounded-xl text-sm text-slate-200"
                  >
                    {dayOptions.map((d) => (
                      <option key={d.value} value={d.value}>
                        {d.label}
                      </option>
                    ))}
                  </select>
                </div>
              )}

              {effectiveConfig.scheduleFrequency === "CUSTOM_HOURS" && (
                <div>
                  <label
                    htmlFor="backup-interval-hours"
                    className="block text-xs text-slate-400 mb-1.5"
                  >
                    {t("settings.backup.scheduleIntervalLabel", "الفاصل بالساعات")}
                  </label>
                  <input
                    id="backup-interval-hours"
                    type="number"
                    min={1}
                    max={24}
                    value={effectiveConfig.scheduleIntervalHours}
                    onChange={(e) =>
                      updateDraft({
                        scheduleIntervalHours: Math.max(
                          1,
                          Math.min(24, Number(e.target.value) || 12),
                        ),
                      })
                    }
                    className="w-full px-3 py-2.5 bg-slate-900 border border-slate-700 rounded-xl text-sm text-slate-200"
                    dir="ltr"
                  />
                </div>
              )}

              <div>
                <label
                  htmlFor="backup-timezone"
                  className="block text-xs text-slate-400 mb-1.5"
                >
                  {t("settings.backup.timezoneLabel", "المنطقة الزمنية")}
                </label>
                <input
                  id="backup-timezone"
                  type="text"
                  value={effectiveConfig.timezone}
                  onChange={(e) => updateDraft({ timezone: e.target.value })}
                  className="w-full px-3 py-2.5 bg-slate-900 border border-slate-700 rounded-xl text-sm text-slate-200 font-mono"
                  dir="ltr"
                />
              </div>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <StoragePathDropdown
                paths={storagePaths}
                selected={effectiveConfig.autoBackupPath}
                onSelect={(p) => updateDraft({ autoBackupPath: p })}
                loading={loadingPaths}
                label={t("settings.backup.primaryPath", "المسار الأساسي")}
                t={t}
              />

              <div className="p-4 bg-slate-900/50 rounded-xl border border-slate-700/50 space-y-3">
                <label className="flex items-center justify-between cursor-pointer">
                  <span className="text-sm text-slate-200 font-medium">
                    {t(
                      "settings.backup.dualBackup",
                      "النسخ المزدوج (Dual Backup)",
                    )}
                  </span>
                  <input
                    type="checkbox"
                    checked={effectiveConfig.dualBackupEnabled}
                    onChange={(e) =>
                      updateDraft({ dualBackupEnabled: e.target.checked })
                    }
                    className="rounded border-slate-600 bg-slate-900 text-emerald-500"
                  />
                </label>
                {effectiveConfig.dualBackupEnabled && (
                  <StoragePathDropdown
                    paths={storagePaths.filter(
                      (p) => p.path !== effectiveConfig.autoBackupPath,
                    )}
                    selected={effectiveConfig.secondaryPath || ""}
                    onSelect={(p) => updateDraft({ secondaryPath: p })}
                    loading={loadingPaths}
                    label={t(
                      "settings.backup.secondaryPathExternalDiskusb",
                      "المسار الثانوي (قرص خارجي / USB)",
                    )}
                    t={t}
                  />
                )}
              </div>
            </div>
          </div>

          {/* Retention Policy Card */}
          <div className="bg-slate-800/50 p-6 rounded-2xl border border-slate-700 space-y-4">
            <div className="flex items-center justify-between flex-wrap gap-3">
              <h3 className="text-slate-100 font-semibold">
                {t(
                  "settings.backup.retentionSectionTitle",
                  "سياسة الاحتفاظ والتنظيف التلقائي",
                )}
              </h3>
              <button
                type="button"
                onClick={() => pruneMutation.mutate(true)}
                disabled={pruneMutation.isPending}
                className="px-3 py-1.5 rounded-xl bg-slate-700 hover:bg-slate-600 text-slate-200 text-xs font-medium"
              >
                {t("settings.backup.previewPrune", "معاينة التنظيف")}
              </button>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
              <div>
                <label
                  htmlFor="retention-mode"
                  className="block text-xs text-slate-400 mb-1.5"
                >
                  {t("settings.backup.retentionModeLabel", "معيار التنظيف")}
                </label>
                <select
                  id="retention-mode"
                  value={effectiveConfig.retentionPolicyMode}
                  onChange={(e) =>
                    updateDraft({
                      retentionPolicyMode: e.target
                        .value as RetentionPolicyMode,
                    })
                  }
                  className="w-full px-3 py-2.5 bg-slate-900 border border-slate-700 rounded-xl text-sm text-slate-200"
                >
                  <option value="BOTH">
                    {t(
                      "settings.backup.retentionModeBoth",
                      "حسب العمر أو العدد الأقصى (الأسبق)",
                    )}
                  </option>
                  <option value="DAYS">
                    {t(
                      "settings.backup.retentionModeDays",
                      "حسب مدة الاحتفاظ بالأيام فقط",
                    )}
                  </option>
                  <option value="COUNT">
                    {t(
                      "settings.backup.retentionModeCount",
                      "حسب الحد الأقصى لعدد النسخ فقط",
                    )}
                  </option>
                </select>
              </div>

              <div>
                <label
                  htmlFor="retention-days"
                  className="block text-xs text-slate-400 mb-1.5"
                >
                  {t(
                    "settings.backup.retentionDaysLabel",
                    "مدة الاحتفاظ (بالأيام)",
                  )}
                </label>
                <input
                  id="retention-days"
                  type="number"
                  min={1}
                  max={3650}
                  value={effectiveConfig.retentionDays}
                  onChange={(e) =>
                    updateDraft({
                      retentionDays: Math.max(1, Number(e.target.value) || 30),
                    })
                  }
                  className="w-full px-3 py-2.5 bg-slate-900 border border-slate-700 rounded-xl text-sm text-slate-200"
                  dir="ltr"
                />
              </div>

              <div>
                <label
                  htmlFor="max-backup-count"
                  className="block text-xs text-slate-400 mb-1.5"
                >
                  {t(
                    "settings.backup.maxBackupCountLabel",
                    "الحد الأقصى للنسخ المحفوظة",
                  )}
                </label>
                <input
                  id="max-backup-count"
                  type="number"
                  min={1}
                  max={500}
                  value={effectiveConfig.maxBackupCount}
                  onChange={(e) =>
                    updateDraft({
                      maxBackupCount: Math.max(1, Number(e.target.value) || 30),
                    })
                  }
                  className="w-full px-3 py-2.5 bg-slate-900 border border-slate-700 rounded-xl text-sm text-slate-200"
                  dir="ltr"
                />
              </div>

              <div>
                <label
                  htmlFor="min-backup-count"
                  className="block text-xs text-slate-400 mb-1.5"
                >
                  {t(
                    "settings.backup.minBackupCountLabel",
                    "حد الأمان الأدنى (لا يُحذف أبداً)",
                  )}
                </label>
                <input
                  id="min-backup-count"
                  type="number"
                  min={1}
                  max={50}
                  value={effectiveConfig.minBackupCount}
                  onChange={(e) =>
                    updateDraft({
                      minBackupCount: Math.max(1, Number(e.target.value) || 3),
                    })
                  }
                  className="w-full px-3 py-2.5 bg-slate-900 border border-slate-700 rounded-xl text-sm text-slate-200"
                  dir="ltr"
                />
              </div>
            </div>

            {prunePreview && (
              <div className="rounded-xl border border-slate-700 bg-slate-900/70 p-4 space-y-3">
                {prunePreview.candidates.length === 0 ? (
                  <p className="text-xs text-emerald-300">
                    {t("settings.backup.prunePreviewNone", {
                      defaultValue:
                        "لا توجد نسخ مستحقة للحذف وفق السياسة الحالية (يتم حماية أحدث {{min}} نسخ دائماً).",
                      min: prunePreview.minBackupCount,
                    })}
                  </p>
                ) : (
                  <>
                    <p className="text-xs text-amber-300">
                      {t("settings.backup.prunePreviewFound", {
                        defaultValue:
                          "سيتم حذف {{count}} نسخة قديمة وتحرير {{size}} (مع الإبقاء على {{kept}} نسخة).",
                        count: prunePreview.candidates.length,
                        size: formatBytesStatic(prunePreview.reclaimedBytes),
                        kept: prunePreview.keptCount,
                      })}
                    </p>
                    <button
                      type="button"
                      onClick={() => pruneMutation.mutate(false)}
                      disabled={pruneMutation.isPending}
                      className="px-4 py-2 rounded-xl bg-rose-600 hover:bg-rose-500 text-white text-xs font-medium"
                    >
                      {t(
                        "settings.backup.executePrune",
                        "تنفيذ التنظيف وحذف المنتهية",
                      )}
                    </button>
                  </>
                )}
              </div>
            )}
          </div>

          {/* DR Objectives & Safeguards */}
          <div className="bg-slate-800/50 p-6 rounded-2xl border border-slate-700 space-y-4">
            <h3 className="text-slate-100 font-semibold">
              {t(
                "settings.backup.drObjectivesTitle",
                "أهداف التعافي وضوابط السلامة",
              )}
            </h3>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div>
                <label
                  htmlFor="rpo-target"
                  className="block text-xs text-slate-400 mb-1.5"
                >
                  {t(
                    "settings.backup.rpoTargetLabel",
                    "هدف نقطة الاستعادة RPO (ساعات)",
                  )}
                </label>
                <input
                  id="rpo-target"
                  type="number"
                  min={1}
                  max={168}
                  value={effectiveConfig.rpoTargetHours}
                  onChange={(e) =>
                    updateDraft({
                      rpoTargetHours: Math.max(1, Number(e.target.value) || 24),
                    })
                  }
                  className="w-full px-3 py-2.5 bg-slate-900 border border-slate-700 rounded-xl text-sm text-slate-200"
                  dir="ltr"
                />
              </div>
              <div>
                <label
                  htmlFor="rto-target"
                  className="block text-xs text-slate-400 mb-1.5"
                >
                  {t(
                    "settings.backup.rtoTargetLabel",
                    "هدف زمن التعافي RTO (دقائق)",
                  )}
                </label>
                <input
                  id="rto-target"
                  type="number"
                  min={5}
                  max={1440}
                  value={effectiveConfig.rtoTargetMinutes}
                  onChange={(e) =>
                    updateDraft({
                      rtoTargetMinutes: Math.max(
                        5,
                        Number(e.target.value) || 120,
                      ),
                    })
                  }
                  className="w-full px-3 py-2.5 bg-slate-900 border border-slate-700 rounded-xl text-sm text-slate-200"
                  dir="ltr"
                />
              </div>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-3 gap-3 pt-2">
              <label className="flex items-center gap-2 text-xs text-slate-200 cursor-pointer">
                <input
                  type="checkbox"
                  checked={effectiveConfig.verifyAfterBackup}
                  onChange={(e) =>
                    updateDraft({ verifyAfterBackup: e.target.checked })
                  }
                  className="rounded border-slate-600 bg-slate-900 text-emerald-500"
                />
                <span>
                  {t(
                    "settings.backup.verifyAfterBackupLabel",
                    "التحقق التلقائي من السلامة بعد كل نسخ",
                  )}
                </span>
              </label>

              <label className="flex items-center gap-2 text-xs text-slate-200 cursor-pointer">
                <input
                  type="checkbox"
                  checked={effectiveConfig.includeUploads}
                  onChange={(e) =>
                    updateDraft({ includeUploads: e.target.checked })
                  }
                  className="rounded border-slate-600 bg-slate-900 text-emerald-500"
                />
                <span>
                  {t(
                    "settings.backup.includeUploadsLabel",
                    "تضمين أرشيف المرفقات (/uploads)",
                  )}
                </span>
              </label>

              <label className="flex items-center gap-2 text-xs text-slate-200 cursor-pointer">
                <input
                  type="checkbox"
                  checked={effectiveConfig.preRestoreSafetyBackup}
                  onChange={(e) =>
                    updateDraft({ preRestoreSafetyBackup: e.target.checked })
                  }
                  className="rounded border-slate-600 bg-slate-900 text-emerald-500"
                />
                <span>
                  {t(
                    "settings.backup.preRestoreSafetyLabel",
                    "إنشاء نسخة أمان تلقائية قبل أي استعادة",
                  )}
                </span>
              </label>
            </div>

            <div className="flex justify-end pt-3">
              <button
                type="button"
                onClick={() => saveConfigMutation.mutate()}
                disabled={!configDirty || saveConfigMutation.isPending}
                className="flex items-center gap-2 px-5 py-2.5 bg-emerald-600 hover:bg-emerald-500 disabled:bg-slate-700 disabled:opacity-50 text-white rounded-xl shadow-lg transition-all text-sm font-medium"
              >
                <Save className="w-4 h-4" />
                {saveConfigMutation.isPending
                  ? t("settings.backup.save", "حفظ...")
                  : t("settings.backup.saveSettings", "حفظ الإعدادات")}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ========================================== */}
      {/* Tab 3: Execution History & DR Readiness    */}
      {/* ========================================== */}
      {activeTab === "history" && (
        <div className="space-y-6">
          <div className="bg-slate-800/50 p-6 rounded-2xl border border-slate-700 space-y-3">
            <h3 className="text-slate-100 font-semibold flex items-center gap-2">
              <ShieldCheck className="w-5 h-5 text-emerald-400" />
              {t(
                "settings.backup.drReadinessTitle",
                "دليل جاهزية التعافي من الكوارث (DR Readiness)",
              )}
            </h3>
            <p className="text-sm text-slate-300 leading-relaxed">
              {t(
                "settings.backup.drReadinessDesc",
                "تتبع المنظومة فحص التوقيع وبصمة SHA-256 وبنية pg_restore قبل نشر أي نسخة، وتفصل بين استعادة قاعدة البيانات عبر الواجهة وبروفة التعافي الكامل للمضيف.",
              )}
            </p>
            <div className="flex flex-wrap gap-3 text-xs text-slate-300 pt-1">
              <span className="px-3 py-1.5 rounded-lg bg-slate-900 border border-slate-700">
                RPO: {effectiveConfig.rpoTargetHours}h
              </span>
              <span className="px-3 py-1.5 rounded-lg bg-slate-900 border border-slate-700">
                RTO: {effectiveConfig.rtoTargetMinutes}m
              </span>
              <span className="px-3 py-1.5 rounded-lg bg-slate-900 border border-slate-700">
                Retention: {effectiveConfig.retentionDays}d / max{" "}
                {effectiveConfig.maxBackupCount} / min{" "}
                {effectiveConfig.minBackupCount}
              </span>
            </div>
          </div>

          <div className="bg-slate-800/40 rounded-2xl border border-slate-700 overflow-hidden">
            <div className="flex items-center justify-between px-5 py-4 border-b border-slate-700">
              <h3 className="text-slate-200 font-semibold flex items-center gap-2">
                <History className="w-5 h-5 text-sky-500" />
                {t(
                  "settings.backup.historyTitle",
                  "سجل عمليات النسخ والتحقق والاستعادة",
                )}
              </h3>
              <button
                type="button"
                onClick={() => refetchHistory()}
                className="flex items-center gap-1.5 px-3 py-1.5 text-xs bg-slate-700 hover:bg-slate-600 text-slate-200 rounded-lg"
              >
                <RefreshCw className="w-3.5 h-3.5" />
                {t("settings.backupSettings.key_1505988461", "تحديث")}
              </button>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-right text-sm">
                <thead className="bg-slate-800/60 text-slate-300">
                  <tr>
                    <th className="p-3 font-medium">
                      {t("settings.backup.historyTime", "الوقت")}
                    </th>
                    <th className="p-3 font-medium">
                      {t("settings.backup.historyOp", "العملية")}
                    </th>
                    <th className="p-3 font-medium">
                      {t("settings.backup.historyStatus", "الحالة")}
                    </th>
                    <th className="p-3 font-medium">
                      {t("settings.backup.historyFile", "الملف")}
                    </th>
                    <th className="p-3 font-medium">
                      {t("settings.backup.historyDuration", "المدة")}
                    </th>
                    <th className="p-3 font-medium">
                      {t("settings.backup.historyMessage", "التفاصيل")}
                    </th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-700/50">
                  {history.length === 0 ? (
                    <tr>
                      <td
                        colSpan={6}
                        className="p-8 text-center text-slate-500"
                      >
                        {t(
                          "settings.backup.historyEmpty",
                          "لا توجد عمليات مسجلة بعد في سجل العامل.",
                        )}
                      </td>
                    </tr>
                  ) : (
                    history.map((entry, idx) => (
                      <tr key={`${entry.timestamp}-${idx}`}>
                        <td className="p-3 text-slate-300 text-xs">
                          {new Date(entry.timestamp).toLocaleString(locale)}
                        </td>
                        <td className="p-3 text-slate-200">
                          {entry.operation === "backup"
                            ? t("settings.backup.opBackup", "نسخ احتياطي")
                            : entry.operation === "verify"
                              ? t("settings.backup.opVerify", "فحص سلامة")
                              : entry.operation === "restore"
                                ? t("settings.backup.opRestore", "استعادة")
                                : t("settings.backup.opPrune", "تنظيف دوري")}
                        </td>
                        <td className="p-3">
                          <span
                            className={`px-2 py-0.5 rounded-full text-[11px] ${
                              entry.status === "success"
                                ? "bg-emerald-500/15 text-emerald-300"
                                : entry.status === "warning"
                                  ? "bg-amber-500/15 text-amber-300"
                                  : "bg-rose-500/15 text-rose-300"
                            }`}
                          >
                            {entry.status === "success"
                              ? t("settings.backup.statusSuccess", "ناجحة")
                              : entry.status === "warning"
                                ? t(
                                    "settings.backup.statusWarning",
                                    "ناجحة جزئياً",
                                  )
                                : t("settings.backup.statusError", "فاشلة")}
                          </span>
                        </td>
                        <td
                          className="p-3 text-slate-300 font-mono text-xs"
                          dir="ltr"
                        >
                          {entry.filename || "-"}
                        </td>
                        <td className="p-3 text-slate-300 text-xs" dir="ltr">
                          {entry.durationSec}s
                        </td>
                        <td className="p-3 text-slate-300 text-xs">
                          {entry.message}
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {restoreTarget && (
        <RestoreConfirmModal
          backup={restoreTarget}
          defaultPreRestoreBackup={effectiveConfig.preRestoreSafetyBackup}
          isPending={restoreMutation.isPending}
          t={t}
          onConfirm={(preRestoreBackup) =>
            restoreMutation.mutate({ backup: restoreTarget, preRestoreBackup })
          }
          onClose={() => setRestoreTarget(null)}
        />
      )}

      {deleteTarget && (
        <DeleteConfirmModal
          backup={deleteTarget}
          isPending={deleteMutation.isPending}
          t={t}
          onConfirm={() => deleteMutation.mutate(deleteTarget)}
          onClose={() => setDeleteTarget(null)}
        />
      )}
    </div>
  );
}
