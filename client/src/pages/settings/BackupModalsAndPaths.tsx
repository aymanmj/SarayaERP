import { useState } from "react";
import type { TFunction } from "i18next";
import {
  AlertTriangle,
  Check,
  ChevronDown,
  FolderOpen,
  Globe,
  HardDrive,
  RotateCcw,
  Trash2,
  Usb,
  X,
} from "lucide-react";
import {
  formatBytesStatic,
  type BackupFile,
  type StoragePath,
} from "./backupTypes";

export function StoragePathDropdown({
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
  t: TFunction;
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
        type="button"
        onClick={() => setOpen(!open)}
        disabled={loading}
        className="w-full flex items-center justify-between gap-2 px-4 py-2.5 bg-slate-900/70 border border-slate-700 rounded-xl text-slate-200 hover:border-sky-600 transition-colors text-right disabled:opacity-50"
      >
        <div className="flex items-center gap-2 flex-1">
          {selectedInfo ? (
            getTypeIcon(selectedInfo.type)
          ) : (
            <FolderOpen className="w-4 h-4" />
          )}
          <span className="text-sm truncate">
            {selectedInfo?.label ||
              selected ||
              t("settings.backup.defaultPath", "المسار الافتراضي")}
          </span>
          {selectedInfo && (
            <span className="text-xs text-slate-500 mr-auto" dir="ltr">
              {formatBytesStatic(selectedInfo.freeSpace)}{" "}
              {t("settings.backupSettings.key_49381419", "متاح")}
            </span>
          )}
        </div>
        <ChevronDown
          className={`w-4 h-4 text-slate-500 transition-transform ${
            open ? "rotate-180" : ""
          }`}
        />
      </button>

      {open && (
        <div className="absolute z-50 top-full mt-1 w-full bg-slate-800 border border-slate-700 rounded-xl shadow-2xl overflow-hidden">
          {paths.length === 0 ? (
            <div className="p-4 text-center text-slate-500 text-sm">
              {t(
                "settings.backupSettings.key_2016078546",
                "لا توجد أماكن تخزين متاحة",
              )}
            </div>
          ) : (
            paths.map((p) => (
              <button
                type="button"
                key={p.path}
                onClick={() => {
                  onSelect(p.path);
                  setOpen(false);
                }}
                disabled={!p.isWritable}
                className={`w-full flex items-center gap-3 px-4 py-3 hover:bg-slate-700/50 transition-colors text-right ${
                  p.path === selected
                    ? "bg-sky-900/30 border-r-2 border-sky-500"
                    : ""
                } ${!p.isWritable ? "opacity-40 cursor-not-allowed" : ""}`}
              >
                <div className="text-slate-400">{getTypeIcon(p.type)}</div>
                <div className="flex-1 min-w-0">
                  <div className="text-sm text-slate-200 truncate">
                    {p.label}
                  </div>
                  <div
                    className="text-xs text-slate-500 flex items-center gap-2"
                    dir="ltr"
                  >
                    <span>{p.path}</span>
                    {p.backupCount > 0 && (
                      <span className="text-sky-500">
                        • {p.backupCount}{" "}
                        {t("settings.backupSettings.key_49420072", "نسخة")}
                      </span>
                    )}
                  </div>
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
                        {formatBytesStatic(p.freeSpace)} /{" "}
                        {formatBytesStatic(p.totalSpace)}
                      </span>
                    </div>
                  )}
                </div>
                {p.path === selected && (
                  <Check className="w-4 h-4 text-sky-500 shrink-0" />
                )}
                {!p.isWritable && (
                  <span className="text-[10px] text-rose-400">
                    {t("settings.backup.readonly", "للقراءة فقط")}
                  </span>
                )}
              </button>
            ))
          )}
        </div>
      )}
    </div>
  );
}

export function RestoreConfirmModal({
  backup,
  defaultPreRestoreBackup,
  isPending,
  t,
  onConfirm,
  onClose,
}: {
  backup: BackupFile;
  defaultPreRestoreBackup: boolean;
  isPending: boolean;
  t: TFunction;
  onConfirm: (preRestoreBackup: boolean) => void;
  onClose: () => void;
}) {
  const [confirmInput, setConfirmInput] = useState("");
  const [preRestoreBackup, setPreRestoreBackup] = useState(
    defaultPreRestoreBackup,
  );
  const canSubmit = confirmInput.trim() === "RESTORE" && !isPending;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="restore-modal-title"
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/75 p-4"
    >
      <div className="w-full max-w-lg rounded-2xl border border-amber-500/40 bg-slate-900 p-6 shadow-2xl space-y-4">
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-center gap-3">
            <div className="p-2.5 rounded-xl bg-amber-500/10 text-amber-400">
              <AlertTriangle className="w-6 h-6" />
            </div>
            <div>
              <h3
                id="restore-modal-title"
                className="text-lg font-bold text-slate-100"
              >
                {t(
                  "settings.backup.restoreModalTitle",
                  "تأكيد استعادة قاعدة البيانات",
                )}
              </h3>
              <p className="text-xs text-slate-400 font-mono" dir="ltr">
                {backup.filename}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label={t("cancel", "إلغاء")}
            className="text-slate-400 hover:text-slate-200"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="rounded-xl border border-amber-500/30 bg-amber-500/10 p-3 text-xs text-amber-200 leading-relaxed">
          {t(
            "settings.backup.restoreModalScope",
            "تنبيه: الاستعادة من الواجهة تستبدل قاعدة بيانات PostgreSQL فقط. للاستعادة الكاملة على مضيف جديد (شاملة المرفقات ومفاتيح التشفير وأرشيف الأشعة)، اتبع دليل التعافي من الكوارث.",
          )}
        </div>

        <label className="flex items-center gap-2 text-sm text-slate-200 cursor-pointer">
          <input
            type="checkbox"
            checked={preRestoreBackup}
            onChange={(e) => setPreRestoreBackup(e.target.checked)}
            className="rounded border-slate-600 bg-slate-800 text-emerald-500"
          />
          <span>
            {t(
              "settings.backup.restorePreBackupCheck",
              "إنشاء نسخة أمان احتياطية قبل الاستعادة (موصى به)",
            )}
          </span>
        </label>

        <div>
          <label
            htmlFor="restore-confirm-input"
            className="block text-xs text-slate-300 mb-1.5"
          >
            {t(
              "settings.backup.restoreTypePrompt",
              "للتأكيد، اكتب RESTORE في الحقل أدناه:",
            )}
          </label>
          <input
            id="restore-confirm-input"
            type="text"
            dir="ltr"
            value={confirmInput}
            onChange={(e) => setConfirmInput(e.target.value)}
            placeholder="RESTORE"
            className="w-full rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 text-sm font-mono text-slate-100 focus:border-amber-500 focus:outline-none"
          />
        </div>

        <div className="flex items-center justify-end gap-3 pt-2">
          <button
            type="button"
            onClick={onClose}
            className="px-4 py-2 rounded-xl border border-slate-700 text-slate-300 hover:bg-slate-800 text-sm"
          >
            {t("cancel", "إلغاء")}
          </button>
          <button
            type="button"
            disabled={!canSubmit}
            onClick={() => onConfirm(preRestoreBackup)}
            className="flex items-center gap-2 px-4 py-2 rounded-xl bg-amber-600 hover:bg-amber-500 disabled:bg-slate-700 disabled:opacity-50 text-white text-sm font-medium"
          >
            <RotateCcw className="w-4 h-4" />
            {t("settings.backup.restoreConfirmBtn", "تأكيد الاستعادة الآن")}
          </button>
        </div>
      </div>
    </div>
  );
}

export function DeleteConfirmModal({
  backup,
  isPending,
  t,
  onConfirm,
  onClose,
}: {
  backup: BackupFile;
  isPending: boolean;
  t: TFunction;
  onConfirm: () => void;
  onClose: () => void;
}) {
  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="delete-modal-title"
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/75 p-4"
    >
      <div className="w-full max-w-md rounded-2xl border border-rose-500/40 bg-slate-900 p-6 shadow-2xl space-y-4">
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-center gap-3">
            <div className="p-2.5 rounded-xl bg-rose-500/10 text-rose-400">
              <Trash2 className="w-6 h-6" />
            </div>
            <h3
              id="delete-modal-title"
              className="text-lg font-bold text-slate-100"
            >
              {t(
                "settings.backup.deleteModalTitle",
                "تأكيد حذف النسخة الاحتياطية",
              )}
            </h3>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label={t("cancel", "إلغاء")}
            className="text-slate-400 hover:text-slate-200"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <p className="text-sm text-slate-300 leading-relaxed">
          {t("settings.backup.deleteModalDesc", {
            defaultValue:
              "سيتم حذف أرشيف قاعدة البيانات {{filename}} وملفات البصمة والمرفقات المرتبطة به نهائياً.",
            filename: backup.filename,
          })}
        </p>

        <div className="flex items-center justify-end gap-3 pt-2">
          <button
            type="button"
            onClick={onClose}
            className="px-4 py-2 rounded-xl border border-slate-700 text-slate-300 hover:bg-slate-800 text-sm"
          >
            {t("cancel", "إلغاء")}
          </button>
          <button
            type="button"
            disabled={isPending}
            onClick={onConfirm}
            className="flex items-center gap-2 px-4 py-2 rounded-xl bg-rose-600 hover:bg-rose-500 disabled:bg-slate-700 text-white text-sm font-medium"
          >
            <Trash2 className="w-4 h-4" />
            {t("settings.backup.deleteConfirmBtn", "حذف نهائي")}
          </button>
        </div>
      </div>
    </div>
  );
}
