import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  CheckCircle2,
  Copy,
  CreditCard,
  FlaskConical,
  KeyRound,
  Landmark,
  RefreshCw,
  Save,
  ShieldCheck,
  TestTube2,
} from "lucide-react";
import { toast } from "sonner";
import {
  BankAccountOption,
  GatewayConfigItem,
  GatewayConfigsResponse,
  GatewayCredentialsPayload,
  PROVIDER_DEFAULT_METHODS,
  PROVIDER_DISPLAY_NAMES,
  PaymentGatewayMode,
  PaymentGatewayProvider,
  PaymentGatewaySecretField,
  fetchGatewayConfigs,
  fetchHospitalGatewayTransactions,
  getGatewayMethodMeta,
  testGatewayConfig,
  upsertGatewayConfig,
  verifyGatewayTransaction,
  verifyPendingGatewayTransactions,
} from "../../api/paymentGateway";
import {
  SarayaKpiCard,
  SarayaPageHeader,
} from "../../components/ui/SarayaPrimitives";
import { formatMoney } from "../../utils/money";
import { extractApiErrorMessage, STALE_TIME } from "../../lib/queryClient";
import { queryKeys } from "../../lib/queryKeys";

type ManagedProvider = "SANDBOX_MOCK" | "PLUTU" | "DPAY";

const MANAGED_PROVIDERS: ManagedProvider[] = ["SANDBOX_MOCK", "PLUTU", "DPAY"];

interface ProviderDraft {
  mode: PaymentGatewayMode;
  isActive: boolean;
  enabledMethods: string[];
  settlementBankAccountId: number | null;
  credentials: GatewayCredentialsPayload;
}

function buildInitialDraft(
  provider: ManagedProvider,
  existing?: GatewayConfigItem,
): ProviderDraft {
  return {
    mode:
      provider === "SANDBOX_MOCK"
        ? "SANDBOX"
        : existing?.mode ?? "SANDBOX",
    isActive: existing?.isActive ?? false,
    enabledMethods: existing
      ? [...existing.enabledMethods]
      : [...PROVIDER_DEFAULT_METHODS[provider]],
    settlementBankAccountId: existing?.settlementBankAccountId ?? null,
    credentials: {
      ...(existing?.publicConfig?.baseUrl
        ? { baseUrl: existing.publicConfig.baseUrl }
        : {}),
      ...(existing?.publicConfig?.merchantLabel
        ? { merchantLabel: existing.publicConfig.merchantLabel }
        : {}),
    },
  };
}

interface SecretFieldLabelProps {
  title: string;
  maskedValue?: string;
}

function SecretFieldLabel({ title, maskedValue }: SecretFieldLabelProps) {
  return (
    <span className="flex items-center justify-between gap-2 text-slate-400">
      <span>{title}</span>
      {maskedValue && (
        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-emerald-950/60 border border-emerald-500/30 text-[10px] text-emerald-300 font-medium">
          <span>محفوظ</span>
          <span className="font-mono" dir="ltr">
            {maskedValue}
          </span>
        </span>
      )}
    </span>
  );
}

interface ProviderConfigCardProps {
  provider: ManagedProvider;
  existing?: GatewayConfigItem;
  bankAccounts: BankAccountOption[];
  onSaved: (saved: GatewayConfigItem) => Promise<void>;
}

function ProviderConfigCard({
  provider,
  existing,
  bankAccounts,
  onSaved,
}: ProviderConfigCardProps) {
  const [draft, setDraft] = useState<ProviderDraft>(() =>
    buildInitialDraft(provider, existing),
  );
  const [lastTestResult, setLastTestResult] = useState<{
    ok: boolean;
    message: string;
  } | null>(null);

  const saveMutation = useMutation({
    mutationFn: () => {
      const credentialsToSend: GatewayCredentialsPayload = {};
      const secretKeys: PaymentGatewaySecretField[] = [
        "apiKey",
        "accessToken",
        "secretKey",
        "apiToken",
        "webhookSecret",
      ];
      for (const key of secretKeys) {
        const val = draft.credentials[key]?.trim();
        if (val) {
          credentialsToSend[key] = val;
        }
      }
      if (provider === "PLUTU" || provider === "DPAY") {
        const nextBaseUrl = draft.credentials.baseUrl?.trim() ?? "";
        const prevBaseUrl = existing?.publicConfig?.baseUrl ?? "";
        if (nextBaseUrl || prevBaseUrl) {
          credentialsToSend.baseUrl = nextBaseUrl;
        }
      }
      if (provider === "SANDBOX_MOCK") {
        const nextLabel = draft.credentials.merchantLabel?.trim() ?? "";
        const prevLabel = existing?.publicConfig?.merchantLabel ?? "";
        if (nextLabel || prevLabel) {
          credentialsToSend.merchantLabel = nextLabel;
        }
      }

      return upsertGatewayConfig(provider, {
        mode: provider === "SANDBOX_MOCK" ? "SANDBOX" : draft.mode,
        isActive: draft.isActive,
        enabledMethods: draft.enabledMethods,
        settlementBankAccountId: draft.settlementBankAccountId,
        ...(Object.keys(credentialsToSend).length > 0
          ? { credentials: credentialsToSend }
          : {}),
      });
    },
    onSuccess: async (savedConfig) => {
      toast.success(`تم حفظ إعدادات ${PROVIDER_DISPLAY_NAMES[provider]} بنجاح`);
      setDraft({
        mode:
          provider === "SANDBOX_MOCK"
            ? "SANDBOX"
            : savedConfig.mode,
        isActive: savedConfig.isActive,
        enabledMethods: [...savedConfig.enabledMethods],
        settlementBankAccountId: savedConfig.settlementBankAccountId ?? null,
        credentials: {
          ...(savedConfig.publicConfig?.baseUrl
            ? { baseUrl: savedConfig.publicConfig.baseUrl }
            : {}),
          ...(savedConfig.publicConfig?.merchantLabel
            ? { merchantLabel: savedConfig.publicConfig.merchantLabel }
            : {}),
        },
      });
      await onSaved(savedConfig);
    },
    onError: (err) => {
      toast.error(extractApiErrorMessage(err, "تعذر حفظ إعدادات البوابة"));
    },
  });

  const testMutation = useMutation({
    mutationFn: () => testGatewayConfig(provider),
    onSuccess: (res) => {
      setLastTestResult({ ok: res.ok, message: res.message });
      if (res.ok) {
        toast.success(res.message);
      } else {
        toast.warning(res.message);
      }
    },
    onError: (err) => {
      toast.error(extractApiErrorMessage(err, "فشل اختبار إعدادات البوابة"));
    },
  });

  const toggleMethod = (code: string) => {
    setDraft((prev) => {
      const exists = prev.enabledMethods.includes(code);
      const next = exists
        ? prev.enabledMethods.filter((m) => m !== code)
        : [...prev.enabledMethods, code];
      return { ...prev, enabledMethods: next };
    });
  };

  const setCred = (key: keyof GatewayCredentialsPayload, value: string) => {
    setDraft((prev) => ({
      ...prev,
      credentials: { ...prev.credentials, [key]: value },
    }));
  };

  const handleCopyWebhook = async () => {
    if (!existing?.webhookUrl) return;
    try {
      await navigator.clipboard.writeText(existing.webhookUrl);
      toast.success("تم نسخ رابط Webhook للمنشأة");
    } catch {
      toast.error("تعذر النسخ التلقائي؛ انسخ الرابط يدوياً");
    }
  };

  const supportedMethods = PROVIDER_DEFAULT_METHODS[provider];
  const isSandboxLocked = provider === "SANDBOX_MOCK";

  return (
    <section
      data-testid={`gateway-card-${provider}`}
      className="rounded-2xl border border-slate-800 bg-slate-900/80 p-5 space-y-5 shadow-sm"
    >
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-800 pb-4">
        <div className="flex items-center gap-3">
          <div className="w-10 h-10 rounded-xl bg-sky-500/10 border border-sky-500/20 flex items-center justify-center text-sky-400">
            {provider === "SANDBOX_MOCK" ? (
              <FlaskConical className="w-5 h-5" />
            ) : (
              <CreditCard className="w-5 h-5" />
            )}
          </div>
          <div>
            <h2 className="text-base font-bold text-slate-100">
              {PROVIDER_DISPLAY_NAMES[provider]}
            </h2>
            <div className="flex items-center gap-2 text-xs text-slate-400 mt-0.5">
              <span className="font-mono" dir="ltr">
                {provider}
              </span>
              {existing?.credentialsMask && (
                <span
                  dir="ltr"
                  className="px-2 py-0.5 rounded-full bg-slate-800 text-emerald-300 font-mono text-[11px]"
                >
                  {existing.credentialsMask}
                </span>
              )}
            </div>
          </div>
        </div>

        <div className="flex items-center gap-3">
          <select
            aria-label={`وضع التشغيل لمزود ${provider}`}
            value={draft.mode}
            disabled={isSandboxLocked}
            onChange={(e) =>
              setDraft((prev) => ({
                ...prev,
                mode: e.target.value as PaymentGatewayMode,
              }))
            }
            className="bg-slate-950 border border-slate-700 rounded-xl px-3 py-1.5 text-xs font-bold text-slate-200 disabled:opacity-60"
          >
            <option value="SANDBOX">SANDBOX (تجريبي)</option>
            {!isSandboxLocked && <option value="LIVE">LIVE (تشغيل فعلي)</option>}
          </select>

          <label className="flex items-center gap-2 cursor-pointer text-xs font-bold">
            <input
              type="checkbox"
              checked={draft.isActive}
              onChange={(e) =>
                setDraft((prev) => ({ ...prev, isActive: e.target.checked }))
              }
              className="rounded border-slate-600 bg-slate-950 text-emerald-500 focus:ring-emerald-500"
            />
            <span className={draft.isActive ? "text-emerald-400" : "text-slate-400"}>
              {draft.isActive ? "مفعّلة" : "معطّلة"}
            </span>
          </label>
        </div>
      </div>

      {/* Credentials Section */}
      <div className="space-y-3">
        <div className="flex items-center gap-2 text-xs font-bold text-slate-300">
          <KeyRound className="w-4 h-4 text-amber-400" />
          <span>مفاتيح الربط المشفّرة (AES-256-GCM)</span>
          <span className="text-[11px] font-normal text-slate-500">
            — اترك الحقل فارغاً للإبقاء على المفتاح المحفوظ مسبقاً
          </span>
        </div>

        {provider === "PLUTU" && (
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-xs">
            <label className="flex flex-col gap-1">
              <SecretFieldLabel
                title="API Key (X-API-KEY)"
                maskedValue={
                  existing?.configuredSecrets?.apiKey ??
                  existing?.credentialsMask ??
                  undefined
                }
              />
              <input
                type="password"
                autoComplete="new-password"
                placeholder={
                  existing?.configuredSecrets?.apiKey || existing?.credentialsMask
                    ? "•••••••• (محفوظ — اتركه فارغاً للإبقاء عليه)"
                    : "أدخل X-API-KEY"
                }
                value={draft.credentials.apiKey ?? ""}
                onChange={(e) => setCred("apiKey", e.target.value)}
                className="bg-slate-950 border border-slate-700 rounded-xl px-3 py-2 text-slate-100 outline-none focus:border-sky-500"
                dir="ltr"
              />
            </label>
            <label className="flex flex-col gap-1">
              <SecretFieldLabel
                title="Access Token (Bearer)"
                maskedValue={existing?.configuredSecrets?.accessToken}
              />
              <input
                type="password"
                autoComplete="new-password"
                placeholder={
                  existing?.configuredSecrets?.accessToken
                    ? "•••••••• (محفوظ — اتركه فارغاً للإبقاء عليه)"
                    : "أدخل Access Token"
                }
                value={draft.credentials.accessToken ?? ""}
                onChange={(e) => setCred("accessToken", e.target.value)}
                className="bg-slate-950 border border-slate-700 rounded-xl px-3 py-2 text-slate-100 outline-none focus:border-sky-500"
                dir="ltr"
              />
            </label>
            <label className="flex flex-col gap-1">
              <SecretFieldLabel
                title="Secret Key (HMAC Webhook)"
                maskedValue={existing?.configuredSecrets?.secretKey}
              />
              <input
                type="password"
                autoComplete="new-password"
                placeholder={
                  existing?.configuredSecrets?.secretKey
                    ? "•••••••• (محفوظ — اتركه فارغاً للإبقاء عليه)"
                    : "مطلوب للوضع الفعلي LIVE"
                }
                value={draft.credentials.secretKey ?? ""}
                onChange={(e) => setCred("secretKey", e.target.value)}
                className="bg-slate-950 border border-slate-700 rounded-xl px-3 py-2 text-slate-100 outline-none focus:border-sky-500"
                dir="ltr"
              />
            </label>
            <label className="flex flex-col gap-1">
              <span className="text-slate-400">Base URL (اختياري)</span>
              <input
                type="url"
                placeholder="https://api.plutus.ly/api/v1/transaction"
                value={draft.credentials.baseUrl ?? ""}
                onChange={(e) => setCred("baseUrl", e.target.value)}
                className="bg-slate-950 border border-slate-700 rounded-xl px-3 py-2 text-slate-100 outline-none focus:border-sky-500"
                dir="ltr"
              />
            </label>
          </div>
        )}

        {provider === "DPAY" && (
          <div className="grid grid-cols-1 md:grid-cols-3 gap-3 text-xs">
            <label className="flex flex-col gap-1">
              <SecretFieldLabel
                title="API Token (sb_tk_ / live_tk_)"
                maskedValue={
                  existing?.configuredSecrets?.apiToken ??
                  existing?.credentialsMask ??
                  undefined
                }
              />
              <input
                type="password"
                autoComplete="new-password"
                placeholder={
                  existing?.configuredSecrets?.apiToken ||
                  existing?.credentialsMask
                    ? "•••••••• (محفوظ — اتركه فارغاً للإبقاء عليه)"
                    : "أدخل API Token"
                }
                value={draft.credentials.apiToken ?? ""}
                onChange={(e) => setCred("apiToken", e.target.value)}
                className="bg-slate-950 border border-slate-700 rounded-xl px-3 py-2 text-slate-100 outline-none focus:border-sky-500"
                dir="ltr"
              />
            </label>
            <label className="flex flex-col gap-1">
              <SecretFieldLabel
                title="Webhook Secret"
                maskedValue={existing?.configuredSecrets?.webhookSecret}
              />
              <input
                type="password"
                autoComplete="new-password"
                placeholder={
                  existing?.configuredSecrets?.webhookSecret
                    ? "•••••••• (محفوظ — اتركه فارغاً للإبقاء عليه)"
                    : "لتوقيع X-DPAY-Signature"
                }
                value={draft.credentials.webhookSecret ?? ""}
                onChange={(e) => setCred("webhookSecret", e.target.value)}
                className="bg-slate-950 border border-slate-700 rounded-xl px-3 py-2 text-slate-100 outline-none focus:border-sky-500"
                dir="ltr"
              />
            </label>
            <label className="flex flex-col gap-1">
              <span className="text-slate-400">Base URL (اختياري)</span>
              <input
                type="url"
                placeholder="https://dpay.ly/api/v2"
                value={draft.credentials.baseUrl ?? ""}
                onChange={(e) => setCred("baseUrl", e.target.value)}
                className="bg-slate-950 border border-slate-700 rounded-xl px-3 py-2 text-slate-100 outline-none focus:border-sky-500"
                dir="ltr"
              />
            </label>
          </div>
        )}

        {provider === "SANDBOX_MOCK" && (
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-xs">
            <label className="flex flex-col gap-1">
              <span className="text-slate-400">اسم التاجر في المحاكاة</span>
              <input
                type="text"
                placeholder="مثال: مستشفى السرايا - Sandbox"
                value={draft.credentials.merchantLabel ?? ""}
                onChange={(e) => setCred("merchantLabel", e.target.value)}
                className="bg-slate-950 border border-slate-700 rounded-xl px-3 py-2 text-slate-100 outline-none focus:border-sky-500"
              />
            </label>
            <label className="flex flex-col gap-1">
              <SecretFieldLabel
                title="Sandbox Webhook Secret (اختياري)"
                maskedValue={existing?.configuredSecrets?.webhookSecret}
              />
              <input
                type="password"
                autoComplete="new-password"
                placeholder={
                  existing?.configuredSecrets?.webhookSecret
                    ? "•••••••• (محفوظ — اتركه فارغاً للإبقاء عليه)"
                    : "الافتراضي الداخلي عند الترك فارغاً"
                }
                value={draft.credentials.webhookSecret ?? ""}
                onChange={(e) => setCred("webhookSecret", e.target.value)}
                className="bg-slate-950 border border-slate-700 rounded-xl px-3 py-2 text-slate-100 outline-none focus:border-sky-500"
                dir="ltr"
              />
            </label>
          </div>
        )}
      </div>

      {/* Methods + Settlement Bank Account */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4 pt-1">
        <div className="space-y-2">
          <div className="text-xs font-bold text-slate-300">
            وسائل الدفع المفعّلة
          </div>
          <div className="flex flex-wrap gap-2">
            {supportedMethods.map((methodCode) => {
              const meta = getGatewayMethodMeta(methodCode);
              const checked = draft.enabledMethods.includes(methodCode);
              return (
                <label
                  key={methodCode}
                  className={`flex items-center gap-2 px-3 py-1.5 rounded-xl border text-xs cursor-pointer transition-colors ${
                    checked
                      ? "border-sky-500/60 bg-sky-500/10 text-sky-200"
                      : "border-slate-800 bg-slate-950 text-slate-400"
                  }`}
                >
                  <input
                    type="checkbox"
                    checked={checked}
                    onChange={() => toggleMethod(methodCode)}
                    className="rounded border-slate-600 bg-slate-950 text-sky-500"
                  />
                  <span>{meta.labelAr}</span>
                </label>
              );
            })}
          </div>
        </div>

        <div className="space-y-2">
          <label className="flex items-center gap-1.5 text-xs font-bold text-slate-300">
            <Landmark className="w-4 h-4 text-emerald-400" />
            <span>حساب البنك المخصص للتسوية المحاسبية</span>
          </label>
          <select
            aria-label={`حساب البنك للتسوية لمزود ${provider}`}
            value={draft.settlementBankAccountId ?? ""}
            onChange={(e) =>
              setDraft((prev) => ({
                ...prev,
                settlementBankAccountId: e.target.value
                  ? Number(e.target.value)
                  : null,
              }))
            }
            className="w-full bg-slate-950 border border-slate-700 rounded-xl px-3 py-2 text-xs text-slate-100 outline-none focus:border-emerald-500"
          >
            <option value="">
              الحساب البنكي الرئيسي الافتراضي (BANK_MAIN)
            </option>
            {bankAccounts.map((acc) => (
              <option key={acc.id} value={acc.id}>
                {acc.bankName} — {acc.accountNumber}
              </option>
            ))}
          </select>
        </div>
      </div>

      {/* Webhook URL + Actions */}
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-3 pt-3 border-t border-slate-800">
        {existing?.webhookUrl ? (
          <div className="flex items-center gap-2 flex-1 min-w-0">
            <span className="text-[11px] font-bold text-slate-400 shrink-0">
              Webhook:
            </span>
            <input
              type="text"
              readOnly
              value={existing.webhookUrl}
              dir="ltr"
              className="flex-1 min-w-0 bg-slate-950 border border-slate-800 rounded-lg px-2.5 py-1.5 text-[11px] font-mono text-slate-300"
            />
            <button
              type="button"
              onClick={() => void handleCopyWebhook()}
              className="px-2.5 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-xs text-slate-200 flex items-center gap-1 shrink-0 cursor-pointer"
            >
              <Copy className="w-3.5 h-3.5" />
              نسخ
            </button>
          </div>
        ) : (
          <span className="text-xs text-slate-500">
            احفظ الإعدادات لتوليد رابط Webhook الخاص بهذه المنشأة.
          </span>
        )}

        <div className="flex items-center gap-2 shrink-0">
          {existing && (
            <button
              type="button"
              disabled={testMutation.isPending}
              onClick={() => testMutation.mutate()}
              className="px-3.5 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 border border-slate-700 text-xs font-bold text-slate-200 flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
            >
              <TestTube2 className="w-3.5 h-3.5 text-amber-400" />
              {testMutation.isPending ? "جاري الفحص..." : "فحص الإعدادات"}
            </button>
          )}
          <button
            type="button"
            disabled={saveMutation.isPending}
            onClick={() => saveMutation.mutate()}
            className="px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-xs font-bold text-white flex items-center gap-1.5 shadow-sm cursor-pointer disabled:opacity-50"
          >
            <Save className="w-3.5 h-3.5" />
            {saveMutation.isPending ? "جاري الحفظ..." : "حفظ الإعدادات"}
          </button>
        </div>
      </div>

      {lastTestResult && (
        <div
          className={`rounded-xl px-3 py-2 text-xs flex items-center gap-2 ${
            lastTestResult.ok
              ? "bg-emerald-950/40 border border-emerald-500/30 text-emerald-300"
              : "bg-amber-950/40 border border-amber-500/30 text-amber-300"
          }`}
        >
          <CheckCircle2 className="w-4 h-4 shrink-0" />
          <span>{lastTestResult.message}</span>
        </div>
      )}
    </section>
  );
}

export default function PaymentGatewaySettingsPage() {
  const queryClient = useQueryClient();
  const [activeTab, setActiveTab] = useState<"CONFIGS" | "RECONCILE">(
    "CONFIGS",
  );
  const [txStatusFilter, setTxStatusFilter] = useState<string>("ALL");
  const [verifyingTxId, setVerifyingTxId] = useState<number | null>(null);
  const [verifyingBatch, setVerifyingBatch] = useState(false);

  const configsQuery = useQuery({
    queryKey: queryKeys.paymentGateways.configs,
    staleTime: STALE_TIME.CLINICAL_LIVE_MS,
    queryFn: fetchGatewayConfigs,
  });

  const txQuery = useQuery({
    queryKey: [...queryKeys.paymentGateways.all, "reconcile", txStatusFilter],
    enabled: activeTab === "RECONCILE",
    staleTime: 10_000,
    queryFn: () =>
      fetchHospitalGatewayTransactions({
        status: txStatusFilter === "ALL" ? undefined : txStatusFilter,
        limit: 50,
      }),
  });

  const handleRefresh = async () => {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: queryKeys.paymentGateways.configs }),
      queryClient.invalidateQueries({ queryKey: queryKeys.paymentGateways.all }),
    ]);
  };

  const handleVerifySingle = async (txId: number) => {
    setVerifyingTxId(txId);
    try {
      const res = await verifyGatewayTransaction(txId);
      toast.success(`تم التحقق من المعاملة #${txId}: ${res.status}`);
      await txQuery.refetch();
    } catch (err) {
      toast.error(extractApiErrorMessage(err, "فشل التحقق من المعاملة"));
    } finally {
      setVerifyingTxId(null);
    }
  };

  const handleVerifyPendingBatch = async () => {
    setVerifyingBatch(true);
    try {
      const res = await verifyPendingGatewayTransactions(20);
      toast.success(
        `فُحصت ${res.checked} معاملة: سُوّيت ${res.settled} • معلّقة ${res.stillPending} • فشلت ${res.failed}`,
      );
      await txQuery.refetch();
    } catch (err) {
      toast.error(extractApiErrorMessage(err, "تعذر التحقق الجماعي"));
    } finally {
      setVerifyingBatch(false);
    }
  };

  const handleSaved = async (saved: GatewayConfigItem) => {
    queryClient.setQueryData<GatewayConfigsResponse>(
      queryKeys.paymentGateways.configs,
      (prev) => {
        if (!prev) return prev;
        const exists = prev.configs.some((c) => c.provider === saved.provider);
        return {
          ...prev,
          configs: exists
            ? prev.configs.map((c) =>
                c.provider === saved.provider ? saved : c,
              )
            : [...prev.configs, saved],
        };
      },
    );
    await handleRefresh();
  };

  const configsByProvider = new Map<PaymentGatewayProvider, GatewayConfigItem>(
    (configsQuery.data?.configs ?? []).map((item) => [item.provider, item]),
  );
  const bankAccounts = configsQuery.data?.bankAccounts ?? [];
  const summary = txQuery.data?.summary;

  return (
    <div className="space-y-5 text-slate-100" dir="rtl">
      <SarayaPageHeader
        title="إعدادات بوابات الدفع الإلكتروني الليبية"
        subtitle="إدارة مفاتيح الربط المشفّرة (بلوتو، دي باي، وبيئة المحاكاة) والمصالحة ومتابعة الاستثناءات."
        icon={<ShieldCheck className="w-6 h-6" />}
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <div className="flex bg-slate-950 border border-slate-800 rounded-xl p-1">
              <button
                type="button"
                onClick={() => setActiveTab("CONFIGS")}
                className={`px-3 py-1.5 rounded-lg text-xs font-bold cursor-pointer ${
                  activeTab === "CONFIGS"
                    ? "bg-sky-600 text-white"
                    : "text-slate-400 hover:text-slate-200"
                }`}
              >
                إعدادات البوابات
              </button>
              <button
                type="button"
                onClick={() => setActiveTab("RECONCILE")}
                className={`px-3 py-1.5 rounded-lg text-xs font-bold cursor-pointer ${
                  activeTab === "RECONCILE"
                    ? "bg-sky-600 text-white"
                    : "text-slate-400 hover:text-slate-200"
                }`}
              >
                المصالحة ومتابعة المعاملات
              </button>
            </div>
            <button
              type="button"
              onClick={() => void handleRefresh()}
              className="px-3.5 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 border border-slate-700 text-xs font-bold flex items-center gap-1.5 cursor-pointer"
            >
              <RefreshCw
                className={`w-3.5 h-3.5 ${configsQuery.isFetching || txQuery.isFetching ? "animate-spin" : ""}`}
              />
              تحديث
            </button>
          </div>
        }
      />

      {activeTab === "CONFIGS" ? (
        configsQuery.isPending ? (
          <div className="rounded-2xl border border-slate-800 bg-slate-900/60 p-10 text-center text-sm text-slate-400">
            جارِ تحميل إعدادات بوابات الدفع...
          </div>
        ) : configsQuery.isError ? (
          <div className="rounded-2xl border border-rose-500/30 bg-rose-950/30 p-6 text-sm text-rose-300">
            تعذر تحميل إعدادات بوابات الدفع الإلكتروني.
          </div>
        ) : (
          <div className="space-y-4">
            {MANAGED_PROVIDERS.map((provider) => {
              const existing = configsByProvider.get(provider);
              return (
                <ProviderConfigCard
                  key={`${provider}-${existing?.updatedAt ?? "new"}`}
                  provider={provider}
                  existing={existing}
                  bankAccounts={bankAccounts}
                  onSaved={handleSaved}
                />
              );
            })}
          </div>
        )
      ) : (
        <div className="space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
            <SarayaKpiCard
              label="المعاملات الناجحة"
              value={summary?.succeededCount ?? 0}
              subtext={formatMoney(summary?.succeededTotalText ?? "0.000")}
              accent="emerald"
            />
            <SarayaKpiCard
              label="المعاملات المعلّقة"
              value={summary?.pendingCount ?? 0}
              subtext={formatMoney(summary?.pendingTotalText ?? "0.000")}
              accent="amber"
            />
            <SarayaKpiCard
              label="الاستثناءات / تعارض المبالغ"
              value={summary?.exceptionCount ?? 0}
              subtext="OVERPAYMENT / MISMATCH"
              accent={(summary?.exceptionCount ?? 0) > 0 ? "rose" : "sky"}
            />
            <SarayaKpiCard
              label="المعاملات الفاشلة"
              value={summary?.failedCount ?? 0}
              accent="rose"
            />
          </div>

          <div className="rounded-xl border border-slate-800 bg-slate-900/80 p-4 flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap gap-1.5">
              {[
                { key: "ALL", label: "الكل" },
                { key: "PENDING", label: "معلّقة" },
                { key: "SUCCEEDED", label: "ناجحة" },
                { key: "FAILED", label: "فاشلة" },
              ].map((f) => (
                <button
                  key={f.key}
                  type="button"
                  onClick={() => setTxStatusFilter(f.key)}
                  className={`px-3 py-1.5 rounded-lg text-xs font-bold cursor-pointer ${
                    txStatusFilter === f.key
                      ? "bg-sky-600 text-white"
                      : "bg-slate-950 border border-slate-800 text-slate-300"
                  }`}
                >
                  {f.label}
                </button>
              ))}
            </div>
            <button
              type="button"
              disabled={verifyingBatch}
              onClick={() => void handleVerifyPendingBatch()}
              className="px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-xs font-bold text-white flex items-center gap-1.5 disabled:opacity-50 cursor-pointer"
            >
              <RefreshCw
                className={`w-3.5 h-3.5 ${verifyingBatch ? "animate-spin" : ""}`}
              />
              {verifyingBatch ? "جارِ التحقق..." : "التحقق الجماعي من المعلّق"}
            </button>
          </div>

          <div className="rounded-xl border border-slate-800 bg-slate-900/80 overflow-x-auto">
            <table className="w-full text-xs text-right">
              <thead className="bg-slate-950/70 border-b border-slate-800 text-slate-400">
                <tr>
                  <th className="p-3 font-semibold">#</th>
                  <th className="p-3 font-semibold">الفاتورة / المريض</th>
                  <th className="p-3 font-semibold">المزوّد / الوسيلة</th>
                  <th className="p-3 font-semibold">المبلغ</th>
                  <th className="p-3 font-semibold">الحالة</th>
                  <th className="p-3 font-semibold">ملاحظات / استثناء</th>
                  <th className="p-3 font-semibold text-center">إجراء</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/60">
                {(txQuery.data?.transactions ?? []).length === 0 && (
                  <tr>
                    <td colSpan={7} className="p-8 text-center text-slate-400">
                      {txQuery.isLoading
                        ? "جارِ تحميل المعاملات..."
                        : "لا توجد معاملات مطابقة."}
                    </td>
                  </tr>
                )}
                {(txQuery.data?.transactions ?? []).map((tx) => (
                  <tr key={tx.id} className="hover:bg-slate-800/30">
                    <td className="p-3 font-mono font-bold text-sky-400">
                      #{tx.id}
                    </td>
                    <td className="p-3">
                      <div className="font-bold text-slate-100">
                        فاتورة #{tx.invoiceId}
                      </div>
                      <div className="text-[11px] text-slate-400">
                        {tx.invoice?.patientName ?? "—"}
                      </div>
                    </td>
                    <td className="p-3 font-mono text-slate-300">
                      {tx.provider} • {tx.methodCode}
                    </td>
                    <td className="p-3 font-mono font-bold text-emerald-400 whitespace-nowrap">
                      {formatMoney(tx.amount)}
                    </td>
                    <td className="p-3">
                      <span
                        className={`px-2 py-0.5 rounded-full border text-[10px] font-bold ${
                          tx.status === "SUCCEEDED"
                            ? "bg-emerald-500/15 text-emerald-300 border-emerald-500/30"
                            : tx.status === "FAILED"
                              ? "bg-rose-500/15 text-rose-300 border-rose-500/30"
                              : "bg-amber-500/15 text-amber-300 border-amber-500/30"
                        }`}
                      >
                        {tx.status}
                      </span>
                    </td>
                    <td className="p-3 text-[11px] text-slate-300">
                      {tx.failureCode ? (
                        <span className="text-rose-300 font-bold">
                          {tx.failureCode}
                        </span>
                      ) : (
                        tx.gatewayReference || "—"
                      )}
                    </td>
                    <td className="p-3 text-center">
                      {["PENDING", "PROCESSING"].includes(tx.status) && (
                        <button
                          type="button"
                          disabled={verifyingTxId === tx.id}
                          onClick={() => void handleVerifySingle(tx.id)}
                          className="px-2.5 py-1 rounded-lg bg-sky-600 hover:bg-sky-500 text-white font-bold cursor-pointer disabled:opacity-50"
                        >
                          تحقق
                        </button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
}
