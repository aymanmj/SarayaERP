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
  GatewayCredentialsPayload,
  PROVIDER_DEFAULT_METHODS,
  PROVIDER_DISPLAY_NAMES,
  PaymentGatewayMode,
  PaymentGatewayProvider,
  fetchGatewayConfigs,
  getGatewayMethodMeta,
  testGatewayConfig,
  upsertGatewayConfig,
} from "../../api/paymentGateway";
import {
  SarayaPageHeader,
} from "../../components/ui/SarayaPrimitives";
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
    enabledMethods:
      existing?.enabledMethods && existing.enabledMethods.length > 0
        ? existing.enabledMethods
        : [...PROVIDER_DEFAULT_METHODS[provider]],
    settlementBankAccountId: existing?.settlementBankAccountId ?? null,
    credentials: {},
  };
}

interface ProviderConfigCardProps {
  provider: ManagedProvider;
  existing?: GatewayConfigItem;
  bankAccounts: BankAccountOption[];
  onSaved: () => Promise<void>;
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
      const cleanedCreds = Object.fromEntries(
        Object.entries(draft.credentials).filter(
          ([, v]) => typeof v === "string" && v.trim().length > 0,
        ),
      ) as GatewayCredentialsPayload;

      return upsertGatewayConfig(provider, {
        mode: provider === "SANDBOX_MOCK" ? "SANDBOX" : draft.mode,
        isActive: draft.isActive,
        enabledMethods: draft.enabledMethods,
        settlementBankAccountId: draft.settlementBankAccountId,
        ...(Object.keys(cleanedCreds).length > 0
          ? { credentials: cleanedCreds }
          : {}),
      });
    },
    onSuccess: async () => {
      toast.success(`تم حفظ إعدادات ${PROVIDER_DISPLAY_NAMES[provider]} بنجاح`);
      setDraft((prev) => ({ ...prev, credentials: {} }));
      await onSaved();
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
              <span className="text-slate-400">API Key (X-API-KEY)</span>
              <input
                type="password"
                autoComplete="new-password"
                placeholder={existing?.credentialsMask ? "•••••••• (محفوظ)" : "أدخل X-API-KEY"}
                value={draft.credentials.apiKey ?? ""}
                onChange={(e) => setCred("apiKey", e.target.value)}
                className="bg-slate-950 border border-slate-700 rounded-xl px-3 py-2 text-slate-100 outline-none focus:border-sky-500"
                dir="ltr"
              />
            </label>
            <label className="flex flex-col gap-1">
              <span className="text-slate-400">Access Token (Bearer)</span>
              <input
                type="password"
                autoComplete="new-password"
                placeholder="أدخل Access Token"
                value={draft.credentials.accessToken ?? ""}
                onChange={(e) => setCred("accessToken", e.target.value)}
                className="bg-slate-950 border border-slate-700 rounded-xl px-3 py-2 text-slate-100 outline-none focus:border-sky-500"
                dir="ltr"
              />
            </label>
            <label className="flex flex-col gap-1">
              <span className="text-slate-400">Secret Key (HMAC Webhook)</span>
              <input
                type="password"
                autoComplete="new-password"
                placeholder="مطلوب للوضع الفعلي LIVE"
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
              <span className="text-slate-400">API Token (sb_tk_ / live_tk_)</span>
              <input
                type="password"
                autoComplete="new-password"
                placeholder={existing?.credentialsMask ? "•••••••• (محفوظ)" : "أدخل API Token"}
                value={draft.credentials.apiToken ?? ""}
                onChange={(e) => setCred("apiToken", e.target.value)}
                className="bg-slate-950 border border-slate-700 rounded-xl px-3 py-2 text-slate-100 outline-none focus:border-sky-500"
                dir="ltr"
              />
            </label>
            <label className="flex flex-col gap-1">
              <span className="text-slate-400">Webhook Secret</span>
              <input
                type="password"
                autoComplete="new-password"
                placeholder="لتوقيع X-DPAY-Signature"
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
              <span className="text-slate-400">Sandbox Webhook Secret (اختياري)</span>
              <input
                type="password"
                autoComplete="new-password"
                placeholder="الافتراضي الداخلي عند الترك فارغاً"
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

  const configsQuery = useQuery({
    queryKey: queryKeys.paymentGateways.configs,
    staleTime: STALE_TIME.REFERENCE_MS,
    queryFn: fetchGatewayConfigs,
  });

  const handleRefresh = async () => {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: queryKeys.paymentGateways.configs }),
      queryClient.invalidateQueries({ queryKey: queryKeys.paymentGateways.all }),
    ]);
  };

  const configsByProvider = new Map<PaymentGatewayProvider, GatewayConfigItem>(
    (configsQuery.data?.configs ?? []).map((item) => [item.provider, item]),
  );
  const bankAccounts = configsQuery.data?.bankAccounts ?? [];

  return (
    <div className="space-y-5 text-slate-100" dir="rtl">
      <SarayaPageHeader
        title="إعدادات بوابات الدفع الإلكتروني الليبية"
        subtitle="إدارة مفاتيح الربط المشفّرة (بلوتو، دي باي، وبيئة المحاكاة) وربط حسابات التسوية البنكية لكل منشأة."
        icon={<ShieldCheck className="w-6 h-6" />}
        actions={
          <button
            type="button"
            onClick={() => void handleRefresh()}
            className="px-3.5 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 border border-slate-700 text-xs font-bold flex items-center gap-1.5 cursor-pointer"
          >
            <RefreshCw
              className={`w-3.5 h-3.5 ${configsQuery.isFetching ? "animate-spin" : ""}`}
            />
            تحديث
          </button>
        }
      />

      {configsQuery.isPending ? (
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
                onSaved={handleRefresh}
              />
            );
          })}
        </div>
      )}
    </div>
  );
}
