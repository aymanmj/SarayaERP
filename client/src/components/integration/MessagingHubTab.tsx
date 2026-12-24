import { useCallback, useEffect, useState } from "react";
import { toast } from "sonner";
import {
  CheckCircle2,
  Clock,
  Mail,
  MessageCircle,
  MessageSquare,
  RefreshCw,
  RotateCcw,
  Save,
  Send,
  ShieldCheck,
  Smartphone,
  XCircle,
} from "lucide-react";
import {
  getMessagingChannels,
  getMessagingLogs,
  retryMessagingLog,
  sendMessagingTest,
  updateMessagingChannel,
  type MessageDeliveryStatus,
  type MessagingChannel,
  type MessagingChannelConfigItem,
  type MessagingDeliveryLogItem,
  type MessagingLogsSummary,
} from "@/api/messagingHub";
import {
  SarayaFilterSelect,
  SarayaKpiCard,
  SarayaLtrBadge,
} from "@/components/ui/SarayaPrimitives";

interface ChannelDraft {
  isEnabled: boolean;
  publicConfig: Record<string, string | boolean>;
  credentials: Record<string, string>;
}

interface ChannelFieldSpec {
  key: string;
  label: string;
  placeholder: string;
  type?: "text" | "number" | "password" | "checkbox";
  isCredential?: boolean;
  dir?: "ltr" | "rtl";
}

interface ChannelMeta {
  channel: MessagingChannel;
  title: string;
  subtitle: string;
  accent: string;
  testPlaceholder: string;
  icon: typeof Mail;
  fields: ChannelFieldSpec[];
}

const CHANNEL_METAS: readonly ChannelMeta[] = [
  {
    channel: "SMTP",
    title: "البريد الإلكتروني (SMTP)",
    subtitle: "إرسال إشعارات المرضى والتقارير الإدارية عبر خادم البريد.",
    accent: "text-sky-400 bg-sky-500/15 border-sky-500/30",
    testPlaceholder: "example@hospital.ly",
    icon: Mail,
    fields: [
      { key: "host", label: "خادم SMTP (Host)", placeholder: "smtp.gmail.com", dir: "ltr" },
      { key: "port", label: "المنفذ (Port)", placeholder: "587", type: "number", dir: "ltr" },
      { key: "user", label: "اسم المستخدم (User)", placeholder: "noreply@hospital.ly", dir: "ltr" },
      { key: "from", label: "عنوان المُرسل (From)", placeholder: "Saraya Medical <noreply@hospital.ly>", dir: "ltr" },
      { key: "password", label: "كلمة المرور (Password)", placeholder: "اتركه فارغاً للاحتفاظ بالمفتاح المحفوظ", type: "password", isCredential: true, dir: "ltr" },
      { key: "secure", label: "اتصال TLS/SSL مباشر (Port 465)", placeholder: "", type: "checkbox" },
    ],
  },
  {
    channel: "TELEGRAM",
    title: "تيليجرام (Telegram Bot)",
    subtitle: "إرسال فوري لتنبيهات العمليات والنتائج للمستخدمين والمرضى المرتبطين.",
    accent: "text-cyan-400 bg-cyan-500/15 border-cyan-500/30",
    testPlaceholder: "Chat ID (e.g. 123456789)",
    icon: MessageCircle,
    fields: [
      { key: "botToken", label: "رمز البوت (Bot Token)", placeholder: "اتركه فارغاً للاحتفاظ بالمفتاح المحفوظ", type: "password", isCredential: true, dir: "ltr" },
      { key: "defaultChatId", label: "معرّف قناة العمليات الافتراضية (Default Chat ID)", placeholder: "-1001234567890", dir: "ltr" },
    ],
  },
  {
    channel: "SMS_HTTP",
    title: "بوابة الرسائل القصيرة (SMS HTTP)",
    subtitle: "ربط مرن مع مزودي SMS المحليين في ليبيا عبر HTTP/JSON POST.",
    accent: "text-emerald-400 bg-emerald-500/15 border-emerald-500/30",
    testPlaceholder: "+21891xxxxxxx",
    icon: Smartphone,
    fields: [
      { key: "endpointUrl", label: "رابط البوابة (Endpoint URL)", placeholder: "https://sms.provider.ly/api/send", dir: "ltr" },
      { key: "senderId", label: "اسم المُرسل (Sender ID)", placeholder: "SARAYA", dir: "ltr" },
      { key: "phoneField", label: "اسم حقل الرقم (Phone Field)", placeholder: "to", dir: "ltr" },
      { key: "messageField", label: "اسم حقل الرسالة (Message Field)", placeholder: "message", dir: "ltr" },
      { key: "authHeaderName", label: "ترويسة المصادقة (Header Name)", placeholder: "Authorization", dir: "ltr" },
      { key: "authScheme", label: "بادئة المصادقة (Scheme)", placeholder: "Bearer", dir: "ltr" },
      { key: "apiKey", label: "مفتاح API (API Key)", placeholder: "اتركه فارغاً للاحتفاظ بالمفتاح المحفوظ", type: "password", isCredential: true, dir: "ltr" },
    ],
  },
  {
    channel: "WHATSAPP_CLOUD",
    title: "واتساب للأعمال (WhatsApp Cloud API)",
    subtitle: "إرسال إشعارات رسمية عبر واجهة Meta Graph API.",
    accent: "text-green-400 bg-green-500/15 border-green-500/30",
    testPlaceholder: "21891xxxxxxx",
    icon: MessageSquare,
    fields: [
      { key: "phoneNumberId", label: "Phone Number ID", placeholder: "123456789012345", dir: "ltr" },
      { key: "apiVersion", label: "إصدار Graph API", placeholder: "v20.0", dir: "ltr" },
      { key: "accessToken", label: "Access Token", placeholder: "اتركه فارغاً للاحتفاظ بالمفتاح المحفوظ", type: "password", isCredential: true, dir: "ltr" },
    ],
  },
];

const CHANNEL_LABELS: Record<MessagingChannel, string> = {
  SMTP: "SMTP",
  TELEGRAM: "Telegram",
  SMS_HTTP: "SMS HTTP",
  WHATSAPP_CLOUD: "WhatsApp",
};

const STATUS_BADGE_MAP: Record<
  MessageDeliveryStatus,
  { label: string; className: string }
> = {
  SENT: {
    label: "تم الإرسال",
    className: "bg-emerald-500/15 text-emerald-300 border-emerald-500/30",
  },
  FAILED: {
    label: "فشل",
    className: "bg-rose-500/15 text-rose-300 border-rose-500/30",
  },
  QUEUED: {
    label: "في الطابور",
    className: "bg-amber-500/15 text-amber-300 border-amber-500/30",
  },
  SKIPPED: {
    label: "متجاوز",
    className: "bg-slate-700/60 text-slate-300 border-slate-600",
  },
  PENDING: {
    label: "قيد المعالجة",
    className: "bg-sky-500/15 text-sky-300 border-sky-500/30",
  },
};

function buildDraft(item: MessagingChannelConfigItem): ChannelDraft {
  const pub: Record<string, string | boolean> = {};
  for (const [k, v] of Object.entries(item.publicConfig || {})) {
    if (typeof v === "boolean") pub[k] = v;
    else if (v !== null && v !== undefined) pub[k] = String(v);
  }
  return {
    isEnabled: item.isEnabled,
    publicConfig: pub,
    credentials: {},
  };
}

export default function MessagingHubTab() {
  const [configs, setConfigs] = useState<MessagingChannelConfigItem[]>([]);
  const [drafts, setDrafts] = useState<
    Partial<Record<MessagingChannel, ChannelDraft>>
  >({});
  const [testRecipients, setTestRecipients] = useState<
    Partial<Record<MessagingChannel, string>>
  >({});
  const [savingChannel, setSavingChannel] = useState<MessagingChannel | null>(
    null,
  );
  const [testingChannel, setTestingChannel] = useState<MessagingChannel | null>(
    null,
  );

  const [logs, setLogs] = useState<MessagingDeliveryLogItem[]>([]);
  const [summary, setSummary] = useState<MessagingLogsSummary>({
    total: 0,
    sent: 0,
    failed: 0,
    queued: 0,
    skipped: 0,
    pending: 0,
  });
  const [channelFilter, setChannelFilter] = useState<MessagingChannel | "">("");
  const [statusFilter, setStatusFilter] = useState<MessageDeliveryStatus | "">(
    "",
  );
  const [loadingLogs, setLoadingLogs] = useState(false);
  const [retryingLogId, setRetryingLogId] = useState<number | null>(null);

  const loadChannels = useCallback(async () => {
    try {
      const data = await getMessagingChannels();
      setConfigs(data);
      const nextDrafts: Partial<Record<MessagingChannel, ChannelDraft>> = {};
      for (const item of data) {
        nextDrafts[item.channel] = buildDraft(item);
      }
      setDrafts(nextDrafts);
    } catch {
      toast.error("تعذر تحميل إعدادات قنوات الرسائل");
    }
  }, []);

  const loadLogs = useCallback(async () => {
    setLoadingLogs(true);
    try {
      const data = await getMessagingLogs({
        channel: channelFilter,
        status: statusFilter,
        limit: 50,
      });
      setLogs(data.items);
      setSummary(data.summary);
    } catch {
      toast.error("تعذر تحميل سجل تسليم الرسائل");
    } finally {
      setLoadingLogs(false);
    }
  }, [channelFilter, statusFilter]);

  useEffect(() => {
    void loadChannels();
  }, [loadChannels]);

  useEffect(() => {
    void loadLogs();
  }, [loadLogs]);

  const updateDraftField = (
    channel: MessagingChannel,
    field: ChannelFieldSpec,
    value: string | boolean,
  ) => {
    setDrafts((prev) => {
      const current: ChannelDraft = prev[channel] ?? {
        isEnabled: false,
        publicConfig: {},
        credentials: {},
      };
      if (field.isCredential) {
        return {
          ...prev,
          [channel]: {
            ...current,
            credentials: {
              ...current.credentials,
              [field.key]: String(value),
            },
          },
        };
      }
      return {
        ...prev,
        [channel]: {
          ...current,
          publicConfig: {
            ...current.publicConfig,
            [field.key]: value,
          },
        },
      };
    });
  };

  const toggleChannelEnabled = (channel: MessagingChannel) => {
    setDrafts((prev) => {
      const current: ChannelDraft = prev[channel] ?? {
        isEnabled: false,
        publicConfig: {},
        credentials: {},
      };
      return {
        ...prev,
        [channel]: {
          ...current,
          isEnabled: !current.isEnabled,
        },
      };
    });
  };

  const handleSaveChannel = async (channel: MessagingChannel) => {
    const draft = drafts[channel];
    if (!draft) return;

    const cleanPublicConfig: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(draft.publicConfig)) {
      if (k === "port" && typeof v === "string" && v.trim()) {
        cleanPublicConfig[k] = Number(v);
      } else {
        cleanPublicConfig[k] = v;
      }
    }

    const cleanCreds: Record<string, string> = {};
    for (const [k, v] of Object.entries(draft.credentials)) {
      if (v.trim()) cleanCreds[k] = v.trim();
    }

    setSavingChannel(channel);
    try {
      const updated = await updateMessagingChannel(channel, {
        isEnabled: draft.isEnabled,
        publicConfig: cleanPublicConfig,
        credentials: Object.keys(cleanCreds).length > 0 ? cleanCreds : undefined,
      });
      setConfigs((prev) =>
        prev.map((c) => (c.channel === channel ? updated : c)),
      );
      setDrafts((prev) => ({
        ...prev,
        [channel]: buildDraft(updated),
      }));
      toast.success(`تم حفظ إعدادات قناة ${CHANNEL_LABELS[channel]} بنجاح`);
    } catch {
      toast.error(`فشل حفظ إعدادات قناة ${CHANNEL_LABELS[channel]}`);
    } finally {
      setSavingChannel(null);
    }
  };

  const handleSendTest = async (channel: MessagingChannel) => {
    const recipient = (testRecipients[channel] ?? "").trim();
    if (!recipient) {
      toast.error("يرجى إدخال المستلم (بريد / رقم / Chat ID) قبل الاختبار");
      return;
    }

    setTestingChannel(channel);
    try {
      const log = await sendMessagingTest(channel, recipient);
      if (log.status === "SENT") {
        toast.success(`تم إرسال الرسالة التجريبية عبر ${CHANNEL_LABELS[channel]}`);
      } else {
        toast.error(
          log.errorMessage ||
            `فشل إرسال الرسالة التجريبية عبر ${CHANNEL_LABELS[channel]}`,
        );
      }
      await loadLogs();
    } catch {
      toast.error(`تعذر اختبار قناة ${CHANNEL_LABELS[channel]}`);
    } finally {
      setTestingChannel(null);
    }
  };

  const handleRetryLog = async (logId: number) => {
    setRetryingLogId(logId);
    try {
      const result = await retryMessagingLog(logId);
      if (result.status === "SENT") {
        toast.success("تمت إعادة الإرسال بنجاح");
      } else {
        toast.error(result.errorMessage || "فشلت إعادة الإرسال");
      }
      await loadLogs();
    } catch {
      toast.error("تعذر إعادة إرسال الرسالة");
    } finally {
      setRetryingLogId(null);
    }
  };

  const enabledCount = configs.filter((c) => c.isEnabled).length;

  return (
    <div className="space-y-5">
      {/* KPI Row */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <SarayaKpiCard
          label="القنوات المفعّلة"
          value={`${enabledCount} / 4`}
          subtext="SMTP • Telegram • SMS • WhatsApp"
          accent="sky"
          icon={<ShieldCheck className="w-5 h-5" />}
        />
        <SarayaKpiCard
          label="رسائل مُرسلة بنجاح"
          value={summary.sent}
          subtext={`من إجمالي ${summary.total} محاولة`}
          accent="emerald"
          icon={<CheckCircle2 className="w-5 h-5" />}
        />
        <SarayaKpiCard
          label="رسائل فاشلة"
          value={summary.failed}
          subtext="قابلة لإعادة الإرسال الفوري"
          accent={summary.failed > 0 ? "rose" : "teal"}
          icon={<XCircle className="w-5 h-5" />}
        />
        <SarayaKpiCard
          label="في الطابور (Offline)"
          value={summary.queued}
          subtext="تُرسل تلقائياً عند عودة الاتصال"
          accent="amber"
          icon={<Clock className="w-5 h-5" />}
        />
      </div>

      {/* Channel Configuration Cards */}
      <div className="grid grid-cols-1 xl:grid-cols-2 gap-4">
        {CHANNEL_METAS.map((meta) => {
          const config = configs.find((c) => c.channel === meta.channel);
          const draft = drafts[meta.channel] ?? {
            isEnabled: false,
            publicConfig: {},
            credentials: {},
          };
          const Icon = meta.icon;
          const isSaving = savingChannel === meta.channel;
          const isTesting = testingChannel === meta.channel;

          return (
            <div
              key={meta.channel}
              className="rounded-xl border border-slate-800 bg-slate-900/80 p-4 flex flex-col gap-4"
            >
              <div className="flex items-start justify-between gap-3">
                <div className="flex items-start gap-3 min-w-0">
                  <div className={`p-2.5 rounded-xl border shrink-0 ${meta.accent}`}>
                    <Icon className="w-5 h-5" />
                  </div>
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <h3 className="text-sm font-bold text-slate-100">
                        {meta.title}
                      </h3>
                      {config?.hasCredentials ? (
                        <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-emerald-500/15 text-emerald-300 border border-emerald-500/30">
                          مفاتيح مشفّرة
                        </span>
                      ) : config?.envFallbackAvailable ? (
                        <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-sky-500/15 text-sky-300 border border-sky-500/30">
                          احتياطي البيئة (.env)
                        </span>
                      ) : (
                        <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-slate-800 text-slate-400 border border-slate-700">
                          غير مضبوطة
                        </span>
                      )}
                    </div>
                    <p className="text-[11px] text-slate-400 mt-1">
                      {meta.subtitle}
                    </p>
                  </div>
                </div>

                <label className="inline-flex items-center gap-2 text-xs font-bold text-slate-200 shrink-0 cursor-pointer">
                  <input
                    type="checkbox"
                    aria-label={`تفعيل ${meta.channel}`}
                    checked={draft.isEnabled}
                    onChange={() => toggleChannelEnabled(meta.channel)}
                    className="w-4 h-4 accent-emerald-500 rounded"
                  />
                  <span>{draft.isEnabled ? "مفعّلة" : "معطّلة"}</span>
                </label>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                {meta.fields.map((field) => {
                  const inputId = `msg-${meta.channel}-${field.key}`;
                  if (field.type === "checkbox") {
                    return (
                      <label
                        key={field.key}
                        htmlFor={inputId}
                        className="flex items-center gap-2 text-xs text-slate-300 sm:col-span-2 cursor-pointer pt-1"
                      >
                        <input
                          id={inputId}
                          type="checkbox"
                          checked={Boolean(draft.publicConfig[field.key])}
                          onChange={(e) =>
                            updateDraftField(
                              meta.channel,
                              field,
                              e.target.checked,
                            )
                          }
                          className="w-4 h-4 accent-sky-500 rounded"
                        />
                        <span>{field.label}</span>
                      </label>
                    );
                  }

                  const value = field.isCredential
                    ? (draft.credentials[field.key] ?? "")
                    : String(draft.publicConfig[field.key] ?? "");

                  return (
                    <div key={field.key} className="space-y-1">
                      <label
                        htmlFor={inputId}
                        className="text-[11px] font-semibold text-slate-400 block"
                      >
                        {field.label}
                      </label>
                      <input
                        id={inputId}
                        dir={field.dir ?? "rtl"}
                        type={field.type ?? "text"}
                        value={value}
                        onChange={(e) =>
                          updateDraftField(meta.channel, field, e.target.value)
                        }
                        placeholder={field.placeholder}
                        className="w-full rounded-lg bg-slate-950 border border-slate-700 px-3 py-2 text-xs text-slate-100 placeholder:text-slate-500 focus:border-sky-500 outline-none"
                      />
                    </div>
                  );
                })}
              </div>

              <div className="pt-3 border-t border-slate-800 flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2 flex-1 min-w-[220px]">
                  <input
                    dir="ltr"
                    type="text"
                    aria-label={`مستلم اختبار ${meta.channel}`}
                    value={testRecipients[meta.channel] ?? ""}
                    onChange={(e) =>
                      setTestRecipients((prev) => ({
                        ...prev,
                        [meta.channel]: e.target.value,
                      }))
                    }
                    placeholder={meta.testPlaceholder}
                    className="flex-1 rounded-lg bg-slate-950 border border-slate-700 px-3 py-1.5 text-xs font-mono text-slate-100 placeholder:text-slate-500 focus:border-emerald-500 outline-none"
                  />
                  <button
                    type="button"
                    disabled={isTesting}
                    onClick={() => void handleSendTest(meta.channel)}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 border border-slate-700 text-xs font-bold text-slate-100 disabled:opacity-50 cursor-pointer shrink-0"
                  >
                    <Send className="w-3.5 h-3.5" />
                    {isTesting ? "جارٍ..." : `اختبار ${CHANNEL_LABELS[meta.channel]}`}
                  </button>
                </div>

                <button
                  type="button"
                  disabled={isSaving}
                  onClick={() => void handleSaveChannel(meta.channel)}
                  className="inline-flex items-center gap-1.5 px-4 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-xs font-bold text-slate-50 disabled:opacity-50 cursor-pointer shrink-0"
                >
                  <Save className="w-3.5 h-3.5" />
                  {isSaving ? "جارٍ الحفظ..." : `حفظ ${CHANNEL_LABELS[meta.channel]}`}
                </button>
              </div>
            </div>
          );
        })}
      </div>

      {/* Delivery Logs Section */}
      <div className="rounded-xl border border-slate-800 bg-slate-900/80 p-4 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h3 className="text-sm font-bold text-slate-100">
              سجل تسليم الرسائل والإشعارات
            </h3>
            <p className="text-[11px] text-slate-400">
              تتبع كل رسالة خارجية وحالة تسليمها مع إمكانية إعادة الإرسال للرسائل الفاشلة.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <div className="w-40">
              <SarayaFilterSelect
                value={channelFilter}
                onChange={(v) => setChannelFilter(v as MessagingChannel | "")}
                allLabel="كل القنوات"
                ariaLabel="تصفية حسب القناة"
                options={[
                  { value: "SMTP", label: "SMTP" },
                  { value: "TELEGRAM", label: "Telegram" },
                  { value: "SMS_HTTP", label: "SMS HTTP" },
                  { value: "WHATSAPP_CLOUD", label: "WhatsApp" },
                ]}
              />
            </div>
            <div className="w-40">
              <SarayaFilterSelect
                value={statusFilter}
                onChange={(v) =>
                  setStatusFilter(v as MessageDeliveryStatus | "")
                }
                allLabel="كل الحالات"
                ariaLabel="تصفية حسب الحالة"
                options={[
                  { value: "SENT", label: "تم الإرسال" },
                  { value: "FAILED", label: "فشل" },
                  { value: "QUEUED", label: "في الطابور" },
                  { value: "SKIPPED", label: "متجاوز" },
                  { value: "PENDING", label: "قيد المعالجة" },
                ]}
              />
            </div>
            <button
              type="button"
              onClick={() => void loadLogs()}
              className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg bg-slate-800 hover:bg-slate-700 text-xs font-bold text-slate-200 cursor-pointer"
            >
              <RefreshCw
                className={`w-3.5 h-3.5 ${loadingLogs ? "animate-spin" : ""}`}
              />
              تحديث
            </button>
          </div>
        </div>

        <div className="overflow-x-auto rounded-xl border border-slate-800">
          <table className="w-full text-xs text-right">
            <thead className="bg-slate-950/90 text-slate-400 border-b border-slate-800">
              <tr>
                <th className="py-2.5 px-3 font-bold">الوقت</th>
                <th className="py-2.5 px-3 font-bold">القناة</th>
                <th className="py-2.5 px-3 font-bold">المستلم</th>
                <th className="py-2.5 px-3 font-bold">الحدث</th>
                <th className="py-2.5 px-3 font-bold">الحالة</th>
                <th className="py-2.5 px-3 font-bold">المحاولات</th>
                <th className="py-2.5 px-3 font-bold">التفاصيل / الخطأ</th>
                <th className="py-2.5 px-3 font-bold text-center">إجراء</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-800/70">
              {logs.length === 0 ? (
                <tr>
                  <td
                    colSpan={8}
                    className="py-8 text-center text-slate-400 text-xs"
                  >
                    لا توجد سجلات تسليم مطابقة للتصفية الحالية.
                  </td>
                </tr>
              ) : (
                logs.map((log) => {
                  const statusMeta = STATUS_BADGE_MAP[log.status];
                  const canRetry =
                    log.status === "FAILED" ||
                    log.status === "QUEUED" ||
                    log.status === "SKIPPED";
                  return (
                    <tr
                      key={log.id}
                      className="hover:bg-slate-800/40 transition-colors"
                    >
                      <td className="py-2.5 px-3 text-slate-300 whitespace-nowrap">
                        <SarayaLtrBadge>
                          {new Date(log.createdAt).toLocaleString("en-GB", {
                            dateStyle: "short",
                            timeStyle: "short",
                          })}
                        </SarayaLtrBadge>
                      </td>
                      <td className="py-2.5 px-3">
                        <span className="px-2 py-0.5 rounded-md border border-slate-700 bg-slate-950 text-[11px] font-mono text-slate-200">
                          {CHANNEL_LABELS[log.channel]}
                        </span>
                      </td>
                      <td className="py-2.5 px-3 text-slate-200 font-mono">
                        <SarayaLtrBadge>{log.recipient}</SarayaLtrBadge>
                      </td>
                      <td className="py-2.5 px-3 text-slate-400">
                        {log.eventType || "—"}
                      </td>
                      <td className="py-2.5 px-3">
                        <span
                          className={`inline-flex px-2 py-0.5 rounded-full border text-[10px] font-bold ${statusMeta.className}`}
                        >
                          {statusMeta.label}
                        </span>
                      </td>
                      <td className="py-2.5 px-3 text-slate-300 tabular-nums">
                        {log.attempts}
                      </td>
                      <td className="py-2.5 px-3 max-w-xs truncate text-slate-400">
                        {log.errorMessage ? (
                          <span className="text-rose-300">
                            {log.errorMessage}
                          </span>
                        ) : log.providerMessageId ? (
                          <SarayaLtrBadge className="text-emerald-300">
                            {log.providerMessageId}
                          </SarayaLtrBadge>
                        ) : (
                          "—"
                        )}
                      </td>
                      <td className="py-2.5 px-3 text-center">
                        {canRetry ? (
                          <button
                            type="button"
                            disabled={retryingLogId === log.id}
                            onClick={() => void handleRetryLog(log.id)}
                            className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-amber-500/15 hover:bg-amber-500/25 border border-amber-500/30 text-amber-300 text-[11px] font-bold disabled:opacity-50 cursor-pointer"
                          >
                            <RotateCcw className="w-3 h-3" />
                            إعادة إرسال
                          </button>
                        ) : (
                          <span className="text-slate-600">—</span>
                        )}
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
