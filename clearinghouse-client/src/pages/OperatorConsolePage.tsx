import React, { useCallback, useEffect, useState } from "react";
import {
  Activity,
  ArrowLeftRight,
  Building2,
  Check,
  Copy,
  FileCheck2,
  KeyRound,
  Landmark,
  Network,
  Plus,
  RefreshCw,
  Send,
  ShieldAlert,
  ShieldCheck,
  Users,
  Wifi,
} from "lucide-react";
import { clhApi } from "../api/client";
import { Money } from "../utils/money";

type TabId =
  | "overview"
  | "providers"
  | "payers"
  | "contracts"
  | "access"
  | "billing"
  | "outbox";

interface ProviderOrg {
  id: number;
  code: string;
  nameAr: string;
  nameEn: string;
  hisVendor: "SARAYA_ERP" | "EXTERNAL_HIS";
  licenseNumber: string;
  webhookUrl: string | null;
  mtlsSubjectDn: string | null;
  isActive: boolean;
}

interface PayerOrg {
  id: number;
  code: string;
  nameAr: string;
  nameEn: string;
  payerType: "PUBLIC_FUND" | "PRIVATE_INSURER";
  licenseNumber: string;
  webhookUrl: string | null;
  mtlsSubjectDn: string | null;
  isActive: boolean;
}

interface ContractRow {
  id: number;
  contractCode: string;
  status: "ACTIVE" | "SUSPENDED" | "EXPIRED";
  effectiveFrom: string;
  effectiveTo: string;
  clearingFeeRate: string;
  defaultCopayRate: string;
  provider: { code: string; nameAr: string; hisVendor: string };
  payer: { code: string; nameAr: string; payerType: string };
}

interface PolicyRow {
  id: number;
  policyNumber: string;
  memberNumber: string;
  nationalId: string;
  globalPatientId: string;
  beneficiaryName: string;
  planCode: string;
  annualLimit: string;
  copayPercent: string;
  status: string;
  payer: { code: string; nameAr: string };
  ledger?: { usedAmount: string; reservedAmount: string; settledAmount: string } | null;
}

interface IntegrationClientRow {
  id: number;
  clientId: string;
  actorType: "PROVIDER" | "PAYER" | "CLEARINGHOUSE_OPERATOR" | "REGULATOR";
  mtlsSubjectDn: string | null;
  allowedScopes: string;
  isActive: boolean;
  rotatedAt: string | null;
  hmacHint: string;
  provider?: { code: string; nameAr: string } | null;
  payer?: { code: string; nameAr: string } | null;
}

interface ProvisionedSecretResult {
  id: number;
  clientId: string;
  clientSecret: string;
  hmacSigningSecret: string;
  actorType: string;
  mtlsSubjectDn: string | null;
  allowedScopes: string;
}

interface PortalUserRow {
  id: number;
  username: string;
  email: string;
  fullName: string;
  actorType: string;
  role: string;
  isActive: boolean;
  provider?: { code: string; nameAr: string } | null;
  payer?: { code: string; nameAr: string } | null;
}

interface OutboxRow {
  id: number;
  deliveryId: string;
  eventType: string;
  status: string;
  targetUrl: string;
  attemptCount: number;
  maxAttempts: number;
  lastHttpStatus: number | null;
  lastError: string | null;
}

interface OperatorDashboard {
  counts: {
    providers: number;
    payers: number;
    activeContracts: number;
    activePolicies: number;
    integrationClients: number;
    users: number;
    preAuthCases: number;
    claimBatches: number;
  };
  auditIntegrity: { valid: boolean; checkedEntries: number };
}

interface PlatformBillingSummary {
  invoiceCount: number;
  totalBilled: string;
  totalCollected: string;
  totalOutstanding: string;
}

interface PlatformBillingInvoiceRow {
  id: number;
  invoiceNumber: string;
  billToActorType: "PAYER" | "PROVIDER";
  periodStart: string;
  periodEnd: string;
  subscriptionFee: string;
  clearingFeeTotal: string;
  batchCount: number;
  claimCount: number;
  totalDue: string;
  paidAmount: string;
  balanceAmount: string;
  status: string;
  paymentReference?: string | null;
  payer?: { id: number; code: string; nameAr: string } | null;
  provider?: { id: number; code: string; nameAr: string } | null;
}

function getErrMsg(err: unknown, fallback: string): string {
  const raw = (err as { response?: { data?: { message?: string | string[] } } })
    ?.response?.data?.message;
  if (Array.isArray(raw)) return raw.join("، ");
  return raw || fallback;
}

export const OperatorConsolePage: React.FC = () => {
  const [activeTab, setActiveTab] = useState<TabId>("overview");
  const [dashboard, setDashboard] = useState<OperatorDashboard | null>(null);
  const [providers, setProviders] = useState<ProviderOrg[]>([]);
  const [payers, setPayers] = useState<PayerOrg[]>([]);
  const [contracts, setContracts] = useState<ContractRow[]>([]);
  const [policies, setPolicies] = useState<PolicyRow[]>([]);
  const [clients, setClients] = useState<IntegrationClientRow[]>([]);
  const [users, setUsers] = useState<PortalUserRow[]>([]);
  const [outbox, setOutbox] = useState<OutboxRow[]>([]);
  const [outboxFilter, setOutboxFilter] = useState<string>("ALL");

  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [provisionedSecret, setProvisionedSecret] =
    useState<ProvisionedSecretResult | null>(null);
  const [copiedEnv, setCopiedEnv] = useState(false);

  // Provider form
  const [provCode, setProvCode] = useState("");
  const [provNameAr, setProvNameAr] = useState("");
  const [provNameEn, setProvNameEn] = useState("");
  const [provVendor, setProvVendor] = useState<"SARAYA_ERP" | "EXTERNAL_HIS">("SARAYA_ERP");
  const [provLicense, setProvLicense] = useState("");
  const [provWebhook, setProvWebhook] = useState("");
  const [provMtls, setProvMtls] = useState("");

  // Payer form
  const [payCode, setPayCode] = useState("");
  const [payNameAr, setPayNameAr] = useState("");
  const [payNameEn, setPayNameEn] = useState("");
  const [payType, setPayType] = useState<"PRIVATE_INSURER" | "PUBLIC_FUND">("PRIVATE_INSURER");
  const [payLicense, setPayLicense] = useState("");
  const [payWebhook, setPayWebhook] = useState("");
  const [payMtls, setPayMtls] = useState("");

  // Contract form
  const [ctrProviderCode, setCtrProviderCode] = useState("");
  const [ctrPayerCode, setCtrPayerCode] = useState("");
  const [ctrCode, setCtrCode] = useState("");
  const [ctrFrom, setCtrFrom] = useState("2026-01-01");
  const [ctrTo, setCtrTo] = useState("2027-12-31");
  const [ctrFeeRate, setCtrFeeRate] = useState("0.015000");
  const [ctrCopayRate, setCtrCopayRate] = useState("15.000000");

  // Policy form
  const [polPayerCode, setPolPayerCode] = useState("");
  const [polNatId, setPolNatId] = useState("");
  const [polGlobalId, setPolGlobalId] = useState("");
  const [polMemberNo, setPolMemberNo] = useState("");
  const [polNumber, setPolNumber] = useState("");
  const [polPlanCode, setPolPlanCode] = useState("NAT-GOLD-2026");
  const [polName, setPolName] = useState("");
  const [polLimit, setPolLimit] = useState("5000.000");
  const [polCopay, setPolCopay] = useState("15.000000");

  // Integration Client form
  const [cliId, setCliId] = useState("");
  const [cliActor, setCliActor] = useState<"PROVIDER" | "PAYER">("PROVIDER");
  const [cliOrgCode, setCliOrgCode] = useState("");
  const [cliMtls, setCliMtls] = useState("");
  const [cliScopes, setCliScopes] = useState(
    "Eligibility.read PreAuth.write ClaimBatch.write",
  );

  // Portal User form
  const [usrFullName, setUsrFullName] = useState("");
  const [usrUsername, setUsrUsername] = useState("");
  const [usrEmail, setUsrEmail] = useState("");
  const [usrPassword, setUsrPassword] = useState("Clearinghouse@2026!");
  const [usrActor, setUsrActor] = useState<
    "PROVIDER" | "PAYER" | "CLEARINGHOUSE_OPERATOR" | "REGULATOR"
  >("PAYER");
  const [usrRole, setUsrRole] = useState("PAYER_REVIEWER");
  const [usrOrgCode, setUsrOrgCode] = useState("");

  // Inline webhook edit
  const [editingWebhook, setEditingWebhook] = useState<Record<string, string>>({});

  // Operator Billing state
  const [billingSummary, setBillingSummary] = useState<PlatformBillingSummary>({
    invoiceCount: 0,
    totalBilled: "0.000",
    totalCollected: "0.000",
    totalOutstanding: "0.000",
  });
  const [billingInvoices, setBillingInvoices] = useState<PlatformBillingInvoiceRow[]>([]);
  const [billActorType, setBillActorType] = useState<"PAYER" | "PROVIDER">("PAYER");
  const [billOrgId, setBillOrgId] = useState<number | "">("");
  const [billStart, setBillStart] = useState("2026-12-01");
  const [billEnd, setBillEnd] = useState("2026-12-31");
  const [billSubFee, setBillSubFee] = useState("6000.000");
  const [billNotes, setBillNotes] = useState("");
  const [payDrafts, setPayDrafts] = useState<
    Record<
      number,
      {
        amount: string;
        paymentChannel: "BANK_TRANSFER" | "RTGS" | "SWIFT" | "LOCAL_CLEARING";
        paymentReference: string;
      }
    >
  >({});

  const loadAll = useCallback(async () => {
    try {
      const [
        dashRes,
        provRes,
        payRes,
        ctrRes,
        polRes,
        cliRes,
        usrRes,
        outRes,
        billRes,
      ] = await Promise.all([
        clhApi.get<OperatorDashboard>("/operator/dashboard"),
        clhApi.get<ProviderOrg[]>("/operator/providers"),
        clhApi.get<PayerOrg[]>("/operator/payers"),
        clhApi.get<ContractRow[]>("/operator/contracts"),
        clhApi.get<PolicyRow[]>("/operator/policies"),
        clhApi.get<IntegrationClientRow[]>("/operator/clients"),
        clhApi.get<PortalUserRow[]>("/operator/users"),
        clhApi.get<OutboxRow[]>(
          outboxFilter === "ALL"
            ? "/operator/outbox"
            : `/operator/outbox?status=${outboxFilter}`,
        ),
        clhApi.get<{ summary?: PlatformBillingSummary; items?: PlatformBillingInvoiceRow[] }>(
          "/operator/billing/invoices",
        ),
      ]);
      setDashboard(dashRes.data);
      setProviders(provRes.data);
      setPayers(payRes.data);
      setContracts(ctrRes.data);
      setPolicies(polRes.data);
      setClients(cliRes.data);
      setUsers(usrRes.data);
      setOutbox(outRes.data);
      if (billRes.data && !Array.isArray(billRes.data)) {
        if (billRes.data.summary) setBillingSummary(billRes.data.summary);
        setBillingInvoices(Array.isArray(billRes.data.items) ? billRes.data.items : []);
      }

      if (!ctrProviderCode && provRes.data.length) {
        setCtrProviderCode(provRes.data[0].code);
      }
      if (!ctrPayerCode && payRes.data.length) {
        setCtrPayerCode(payRes.data[0].code);
        setPolPayerCode(payRes.data[0].code);
      }
      if (!cliOrgCode && provRes.data.length) {
        setCliOrgCode(provRes.data[0].code);
      }
      if (!usrOrgCode && payRes.data.length) {
        setUsrOrgCode(payRes.data[0].code);
      }
    } catch (err) {
      setError(getErrMsg(err, "تعذر تحميل بيانات مركز تشغيل المقاصة"));
    }
  }, [outboxFilter, ctrProviderCode, ctrPayerCode, cliOrgCode, usrOrgCode]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  const handleCreateProvider = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setNotice(null);
    try {
      await clhApi.post("/operator/providers", {
        code: provCode,
        nameAr: provNameAr,
        nameEn: provNameEn,
        hisVendor: provVendor,
        licenseNumber: provLicense,
        ...(provWebhook ? { webhookUrl: provWebhook } : {}),
        ...(provMtls ? { mtlsSubjectDn: provMtls } : {}),
      });
      setNotice(`تم تسجيل مقدم الخدمة (${provCode}) بنجاح`);
      setProvCode("");
      setProvNameAr("");
      setProvNameEn("");
      setProvLicense("");
      setProvWebhook("");
      setProvMtls("");
      await loadAll();
    } catch (err) {
      setError(getErrMsg(err, "فشل تسجيل مقدم الخدمة"));
    }
  };

  const handleCreatePayer = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setNotice(null);
    try {
      await clhApi.post("/operator/payers", {
        code: payCode,
        nameAr: payNameAr,
        nameEn: payNameEn,
        payerType: payType,
        licenseNumber: payLicense,
        ...(payWebhook ? { webhookUrl: payWebhook } : {}),
        ...(payMtls ? { mtlsSubjectDn: payMtls } : {}),
      });
      setNotice(`تم تسجيل الجهة الضامنة (${payCode}) بنجاح`);
      setPayCode("");
      setPayNameAr("");
      setPayNameEn("");
      setPayLicense("");
      setPayWebhook("");
      setPayMtls("");
      await loadAll();
    } catch (err) {
      setError(getErrMsg(err, "فشل تسجيل الجهة الضامنة"));
    }
  };

  const handleSaveOrgWebhook = async (
    actorType: "PROVIDER" | "PAYER",
    id: number,
    key: string,
  ) => {
    setError(null);
    setNotice(null);
    try {
      const endpoint =
        actorType === "PROVIDER"
          ? `/operator/providers/${id}`
          : `/operator/payers/${id}`;
      await clhApi.patch(endpoint, { webhookUrl: editingWebhook[key] ?? "" });
      setNotice("تم تحديث رابط الاستقبال (Webhook URL)");
      await loadAll();
    } catch (err) {
      setError(getErrMsg(err, "تعذر تحديث رابط الاستقبال"));
    }
  };

  const handlePingWebhook = async (
    actorType: "PROVIDER" | "PAYER",
    orgCode: string,
  ) => {
    setError(null);
    setNotice(null);
    try {
      const res = await clhApi.post<{
        reachable: boolean;
        httpStatus: number | null;
        latencyMs: number;
        error?: string;
      }>("/operator/test-webhook", { actorType, orgCode });
      if (res.data.reachable) {
        setNotice(
          `نجح اختبار الاتصال بـ (${orgCode}) — HTTP ${res.data.httpStatus} خلال ${res.data.latencyMs}ms`,
        );
      } else {
        setError(
          `فشل الاتصال بـ (${orgCode}): ${res.data.error || "غير متاح"}`,
        );
      }
    } catch (err) {
      setError(getErrMsg(err, "تعذر اختبار الاتصال"));
    }
  };

  const handleCreateContract = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setNotice(null);
    try {
      await clhApi.post("/operator/contracts", {
        providerCode: ctrProviderCode,
        payerCode: ctrPayerCode,
        contractCode: ctrCode,
        effectiveFrom: `${ctrFrom}T00:00:00.000Z`,
        effectiveTo: `${ctrTo}T23:59:59.000Z`,
        clearingFeeRate: ctrFeeRate,
        defaultCopayRate: ctrCopayRate,
      });
      setNotice(`تم تفعيل العقد الشبكي (${ctrCode}) بين المنشأة والضامن`);
      setCtrCode("");
      await loadAll();
    } catch (err) {
      setError(getErrMsg(err, "فشل إنشاء العقد الشبكي"));
    }
  };

  const handleToggleContractStatus = async (c: ContractRow) => {
    const next = c.status === "ACTIVE" ? "SUSPENDED" : "ACTIVE";
    try {
      await clhApi.patch(`/operator/contracts/${c.id}/status`, { status: next });
      setNotice(`تم تغيير حالة العقد ${c.contractCode} إلى ${next}`);
      await loadAll();
    } catch (err) {
      setError(getErrMsg(err, "تعذر تحديث حالة العقد"));
    }
  };

  const handleCreatePolicy = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setNotice(null);
    try {
      await clhApi.post("/operator/policies", {
        payerCode: polPayerCode,
        nationalId: polNatId,
        globalPatientId: polGlobalId || `GPI-LY-${polNatId}`,
        memberNumber: polMemberNo,
        policyNumber: polNumber,
        planCode: polPlanCode,
        beneficiaryName: polName,
        annualLimit: polLimit,
        copayPercent: polCopay,
        effectiveFrom: "2026-01-01T00:00:00.000Z",
        effectiveTo: "2027-12-31T23:59:59.000Z",
      });
      setNotice(`تم تسجيل الوثيقة الوطنية (${polNumber}) وفتح دفتر السقف الموحد`);
      setPolNatId("");
      setPolGlobalId("");
      setPolMemberNo("");
      setPolNumber("");
      setPolName("");
      await loadAll();
    } catch (err) {
      setError(getErrMsg(err, "فشل تسجيل وثيقة المستفيد"));
    }
  };

  const handleCreateClient = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setNotice(null);
    try {
      const res = await clhApi.post<ProvisionedSecretResult>("/operator/clients", {
        clientId: cliId,
        actorType: cliActor,
        orgCode: cliOrgCode,
        ...(cliMtls ? { mtlsSubjectDn: cliMtls } : {}),
        allowedScopes: cliScopes,
      });
      setProvisionedSecret(res.data);
      setCopiedEnv(false);
      setNotice(`تم إصدار مفاتيح التكامل الآلي للعميل (${res.data.clientId})`);
      setCliId("");
      setCliMtls("");
      await loadAll();
    } catch (err) {
      setError(getErrMsg(err, "تعذر إصدار مفاتيح التكامل"));
    }
  };

  const handleRotateClient = async (id: number) => {
    setError(null);
    setNotice(null);
    try {
      const res = await clhApi.post<ProvisionedSecretResult>(
        `/operator/clients/${id}/rotate`,
      );
      setProvisionedSecret(res.data);
      setCopiedEnv(false);
      setNotice(`تم تدوير مفاتيح العميل (${res.data.clientId}) فورًا`);
      await loadAll();
    } catch (err) {
      setError(getErrMsg(err, "تعذر تدوير المفاتيح"));
    }
  };

  const handleCreateUser = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setNotice(null);
    try {
      await clhApi.post("/operator/users", {
        fullName: usrFullName,
        username: usrUsername,
        email: usrEmail,
        password: usrPassword,
        actorType: usrActor,
        role: usrRole,
        ...(usrActor === "PROVIDER" || usrActor === "PAYER"
          ? { orgCode: usrOrgCode }
          : {}),
      });
      setNotice(`تم إنشاء حساب البوابة (${usrUsername}) بنجاح`);
      setUsrFullName("");
      setUsrUsername("");
      setUsrEmail("");
      await loadAll();
    } catch (err) {
      setError(getErrMsg(err, "فشل إنشاء حساب المستخدم"));
    }
  };

  const handleDispatch = async () => {
    setError(null);
    const res = await clhApi.post("/operator/outbox/dispatch");
    setNotice(
      `تمت معالجة ${res.data.processed} رسالة · تسليم ناجح: ${res.data.delivered} · جدولة إعادة: ${res.data.retryScheduled}`,
    );
    await loadAll();
  };

  const handleReplay = async (id: number) => {
    await clhApi.post(`/operator/outbox/${id}/replay`);
    setNotice(`تمت إعادة محاولة الرسالة #${id}`);
    await loadAll();
  };

  const handleGeneratePlatformInvoice = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setNotice(null);
    const targetId =
      billOrgId !== ""
        ? Number(billOrgId)
        : billActorType === "PAYER"
          ? payers[0]?.id
          : providers[0]?.id;
    if (!targetId) {
      setError("يرجى اختيار الجهة المستهدفة للفوترة");
      return;
    }
    try {
      await clhApi.post("/operator/billing/invoices/generate", {
        billToActorType: billActorType,
        ...(billActorType === "PAYER" ? { payerOrgId: targetId } : { providerOrgId: targetId }),
        periodStart: `${billStart}T00:00:00.000Z`,
        periodEnd: `${billEnd}T23:59:59.999Z`,
        subscriptionFee: billSubFee || "0",
        ...(billNotes.trim() ? { notes: billNotes.trim() } : {}),
      });
      setNotice("تم إصدار فاتورة المشغّل الدورية بنجاح");
      setBillNotes("");
      await loadAll();
    } catch (err) {
      setError(getErrMsg(err, "تعذر إصدار فاتورة المشغّل"));
    }
  };

  const handleRecordPlatformPayment = async (inv: PlatformBillingInvoiceRow) => {
    setError(null);
    setNotice(null);
    const draft = payDrafts[inv.id] ?? {
      amount: Money.toDbString(inv.balanceAmount),
      paymentChannel: "BANK_TRANSFER" as const,
      paymentReference: "",
    };
    try {
      await clhApi.post(`/operator/billing/invoices/${inv.id}/payments`, {
        amount: draft.amount,
        paymentChannel: draft.paymentChannel,
        paymentReference: draft.paymentReference,
      });
      setNotice(`تم تسجيل تحصيل الفاتورة ${inv.invoiceNumber} بنجاح`);
      await loadAll();
    } catch (err) {
      setError(getErrMsg(err, "تعذر تسجيل تحصيل الفاتورة"));
    }
  };

  const handleExpireStaleReservations = async () => {
    setError(null);
    setNotice(null);
    try {
      const res = await clhApi.post<{
        expiredCount: number;
        releasedAmountTotal: string;
      }>("/operator/reservations/expire-stale");
      setNotice(
        `تم تحرير ${res.data.expiredCount} حجزًا منتهيًا بإجمالي ${Money.formatLyd(res.data.releasedAmountTotal)}`,
      );
      await loadAll();
    } catch (err) {
      setError(getErrMsg(err, "تعذر تحرير حجوزات السقف المنتهية"));
    }
  };

  const integrationEnvSnippet = provisionedSecret
    ? [
        `CLEARINGHOUSE_BASE_URL=${provisionedSecret.mtlsSubjectDn ? "https://<partner-mtls-host>" : window.location.origin}/api/v1`,
        `CLEARINGHOUSE_CLIENT_ID=${provisionedSecret.clientId}`,
        `CLEARINGHOUSE_CLIENT_SECRET=${provisionedSecret.clientSecret}`,
        `CLEARINGHOUSE_HMAC_SECRET=${provisionedSecret.hmacSigningSecret}`,
        ...(provisionedSecret.mtlsSubjectDn
          ? [
              `CLEARINGHOUSE_MTLS_SUBJECT_DN=${provisionedSecret.mtlsSubjectDn}`,
              "CLEARINGHOUSE_MTLS_CERT_FILE=/run/secrets/partner-cert.pem",
              "CLEARINGHOUSE_MTLS_KEY_FILE=/run/secrets/partner-key.pem",
              "# CLEARINGHOUSE_MTLS_CA_FILE=/run/secrets/partner-ca.pem",
            ]
          : []),
        `# SarayaERP Inbound Webhook URL (لصقه في بطاقة مقدم الخدمة): https://<hospital-domain>/api/webhooks/clearinghouse/inbound`,
      ].join("\n")
    : "";

  const tabs: Array<{ id: TabId; label: string; icon: React.ReactNode }> = [
    { id: "overview", label: "النظرة العامة وخريطة الربط", icon: <Network className="h-4 w-4" /> },
    { id: "providers", label: `مقدمو الخدمة (${providers.length})`, icon: <Building2 className="h-4 w-4" /> },
    { id: "payers", label: `الضامنون وPHIF (${payers.length})`, icon: <Landmark className="h-4 w-4" /> },
    { id: "contracts", label: `العقود والوثائق (${contracts.length})`, icon: <FileCheck2 className="h-4 w-4" /> },
    { id: "access", label: `مفاتيح الربط والحسابات (${clients.length})`, icon: <KeyRound className="h-4 w-4" /> },
    { id: "billing", label: `فوترة المشغّل (${billingInvoices.length})`, icon: <Landmark className="h-4 w-4" /> },
    { id: "outbox", label: `صندوق الصادر (${outbox.length})`, icon: <ShieldAlert className="h-4 w-4" /> },
  ];

  return (
    <div className="space-y-6">
      <div className="nchic-card rounded-2xl p-5 md:p-6 flex flex-wrap items-center justify-between gap-4 border-t-4 border-t-indigo-500">
        <div className="flex items-center gap-3.5">
          <div className="p-3 rounded-2xl bg-indigo-500/15 text-indigo-400 border border-indigo-500/30 shrink-0">
            <Network className="h-6 w-6" />
          </div>
          <div>
            <h2 className="text-base md:text-lg font-extrabold text-slate-100">
              مركز قيادة مشغّل المنصة الوطنية للتأمين الصحي (NCHIC Operator Console)
            </h2>
            <p className="text-xs text-slate-400 mt-0.5 leading-relaxed">
              تسجيل المستشفيات وشركات التأمين وصندوق التأمين العام، وإبرام العقود الشبكية، وإصدار مفاتيح التكامل OAuth2/mTLS/HMAC
            </p>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2.5 text-xs">
          <div className="px-3.5 py-2 rounded-xl border border-slate-700 bg-slate-950/70 flex items-center gap-1.5 font-medium">
            <ShieldCheck className="h-4 w-4 text-emerald-400 shrink-0" />
            <span>سلامة سلسلة التدقيق:</span>
            <span
              className={
                dashboard?.auditIntegrity.valid
                  ? "text-emerald-400 font-bold"
                  : "text-amber-400 font-bold"
              }
            >
              {dashboard
                ? dashboard.auditIntegrity.valid
                  ? `سليمة (${dashboard.auditIntegrity.checkedEntries} قيد)`
                  : "يتطلب فحصًا"
                : "..."}
            </span>
          </div>
          <button
            onClick={() => void handleExpireStaleReservations()}
            className="rounded-xl border border-amber-500/40 bg-amber-500/10 px-3.5 py-2 hover:bg-amber-500/20 text-amber-400 font-semibold inline-flex items-center gap-1.5 transition cursor-pointer"
          >
            <RefreshCw className="h-3.5 w-3.5" /> تحرير حجوزات السقف المنتهية
          </button>
          <button
            onClick={() => void loadAll()}
            className="rounded-xl border border-slate-700 bg-slate-900 px-3.5 py-2 hover:bg-slate-800 text-slate-200 font-semibold inline-flex items-center gap-1.5 transition cursor-pointer"
          >
            <RefreshCw className="h-3.5 w-3.5" /> تحديث
          </button>
        </div>
      </div>

      {/* Navigation Tabs */}
      <div className="nchic-card rounded-2xl p-2 flex flex-wrap gap-1.5">
        {tabs.map((tab) => (
          <button
            key={tab.id}
            onClick={() => setActiveTab(tab.id)}
            className={`inline-flex items-center gap-2 rounded-xl px-3.5 py-2 text-xs font-bold transition cursor-pointer ${
              activeTab === tab.id
                ? "bg-indigo-600 text-white shadow-sm"
                : "text-slate-300 hover:bg-slate-800"
            }`}
          >
            {tab.icon}
            {tab.label}
          </button>
        ))}
      </div>

      {notice && (
        <div className="rounded-xl border border-emerald-500/40 bg-emerald-950/60 px-4 py-3 text-xs text-emerald-300 font-medium">
          {notice}
        </div>
      )}
      {error && (
        <div className="rounded-xl border border-rose-500/40 bg-rose-950/60 px-4 py-3 text-xs text-rose-300 font-medium">
          {error}
        </div>
      )}

      {/* TAB 1: OVERVIEW & ARCHITECTURE MAP */}
      {activeTab === "overview" && (
        <div className="space-y-6">
          <div className="grid grid-cols-2 md:grid-cols-4 gap-4 text-xs">
            <div className="nchic-card nchic-kpi-sky rounded-2xl p-4">
              <div className="text-slate-400 font-medium">مقدمو الخدمة النشطون</div>
              <div className="text-2xl font-extrabold text-sky-400 mt-1.5 font-mono tabular-nums">
                {dashboard?.counts.providers ?? providers.length}
              </div>
            </div>
            <div className="nchic-card nchic-kpi-emerald rounded-2xl p-4">
              <div className="text-slate-400 font-medium">الضامنون وصندوق التأمين</div>
              <div className="text-2xl font-extrabold text-emerald-400 mt-1.5 font-mono tabular-nums">
                {dashboard?.counts.payers ?? payers.length}
              </div>
            </div>
            <div className="nchic-card nchic-kpi-indigo rounded-2xl p-4">
              <div className="text-slate-400 font-medium">العقود الشبكية النشطة</div>
              <div className="text-2xl font-extrabold text-indigo-400 mt-1.5 font-mono tabular-nums">
                {dashboard?.counts.activeContracts ?? contracts.length}
              </div>
            </div>
            <div className="nchic-card nchic-kpi-amber rounded-2xl p-4">
              <div className="text-slate-400 font-medium">الوثائق الوطنية ومفاتيح API</div>
              <div className="text-2xl font-extrabold text-amber-400 mt-1.5 font-mono tabular-nums">
                {dashboard?.counts.activePolicies ?? policies.length} /{" "}
                {dashboard?.counts.integrationClients ?? clients.length}
              </div>
            </div>
          </div>

          <div className="rounded-2xl border border-slate-800 bg-slate-900/70 p-5 space-y-4">
            <div className="flex items-center gap-2 text-sm font-bold text-slate-100">
              <ArrowLeftRight className="h-4 w-4 text-indigo-400" />
              <span>دورة الربط التشغيلي للأطراف الأربعة في المنصة الوطنية</span>
            </div>
            <div className="grid grid-cols-1 md:grid-cols-4 gap-3 text-xs">
              <div className="rounded-xl border border-sky-500/30 bg-slate-950 p-3.5 space-y-1">
                <div className="font-bold text-sky-300">1) تسجيل المنشآت والضامنين</div>
                <p className="text-slate-400">
                  سجّل مستشفيات السرايا أو أي نظام خارجي (`EXTERNAL_HIS`) مع شركات التأمين و`PHIF`.
                </p>
                <button
                  onClick={() => setActiveTab("providers")}
                  className="text-sky-400 hover:underline font-semibold pt-1"
                >
                  إدارة المستشفيات والشركات ←
                </button>
              </div>
              <div className="rounded-xl border border-indigo-500/30 bg-slate-950 p-3.5 space-y-1">
                <div className="font-bold text-indigo-300">2) تفعيل العقد والوثائق</div>
                <p className="text-slate-400">
                  وثّق العقد الشبكي ونسبة العمولة والتحمّل ثم ارفع وثائق المستفيدين وسقوفهم الموحدة.
                </p>
                <button
                  onClick={() => setActiveTab("contracts")}
                  className="text-indigo-400 hover:underline font-semibold pt-1"
                >
                  إدارة العقود والوثائق ←
                </button>
              </div>
              <div className="rounded-xl border border-emerald-500/30 bg-slate-950 p-3.5 space-y-1">
                <div className="font-bold text-emerald-300">3) إصدار المفاتيح أو الحسابات</div>
                <p className="text-slate-400">
                  للربط الآلي (`OAuth2 + mTLS + HMAC`) انسخ ملف `.env` الجاهز، أو أنشئ حسابًا لبوابة الويب.
                </p>
                <button
                  onClick={() => setActiveTab("access")}
                  className="text-emerald-400 hover:underline font-semibold pt-1"
                >
                  إصدار مفاتيح الربط ←
                </button>
              </div>
              <div className="rounded-xl border border-amber-500/30 bg-slate-950 p-3.5 space-y-1">
                <div className="font-bold text-amber-300">4) المراقبة والبت وLISA</div>
                <p className="text-slate-400">
                  تراقب هيئة الإشراف (`LISA`) التدفقات والتدقيق لحظيًا، ويضمن `Outbox` عدم ضياع أي إشعار.
                </p>
                <button
                  onClick={() => setActiveTab("outbox")}
                  className="text-amber-400 hover:underline font-semibold pt-1"
                >
                  مراقبة صندوق الصادر ←
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* TAB 2: PROVIDERS */}
      {activeTab === "providers" && (
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
          <form
            onSubmit={handleCreateProvider}
            className="rounded-2xl border border-slate-800 bg-slate-900/70 p-5 space-y-3 text-xs"
          >
            <h3 className="text-sm font-bold text-slate-100 flex items-center gap-2">
              <Plus className="h-4 w-4 text-sky-400" /> تسجيل مستشفى / مقدم خدمة جديد
            </h3>
            <input
              value={provCode}
              onChange={(e) => setProvCode(e.target.value)}
              placeholder="الرمز الوطني (مثال HOSP-BENGHAZI-01)"
              className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-slate-100"
              required
            />
            <input
              value={provNameAr}
              onChange={(e) => setProvNameAr(e.target.value)}
              placeholder="الاسم بالعربية"
              className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-slate-100"
              required
            />
            <input
              value={provNameEn}
              onChange={(e) => setProvNameEn(e.target.value)}
              placeholder="الاسم بالإنجليزية"
              className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-slate-100"
              required
            />
            <select
              value={provVendor}
              onChange={(e) =>
                setProvVendor(e.target.value as "SARAYA_ERP" | "EXTERNAL_HIS")
              }
              className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-slate-100"
            >
              <option value="SARAYA_ERP">نظام السرايا الطبي (SARAYA_ERP)</option>
              <option value="EXTERNAL_HIS">نظام مستشفى خارجي (EXTERNAL_HIS)</option>
            </select>
            <input
              value={provLicense}
              onChange={(e) => setProvLicense(e.target.value)}
              placeholder="رقم الترخيص الطبي (مثال MOH-LY-009)"
              className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-slate-100"
              required
            />
            <input
              value={provWebhook}
              onChange={(e) => setProvWebhook(e.target.value)}
              placeholder="رابط استلام قرارات المقاصة (Webhook URL اختياري)"
              className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-slate-100"
            />
            <input
              value={provMtls}
              onChange={(e) => setProvMtls(e.target.value)}
              placeholder="بصمة شهادة mTLS Subject DN (اختياري)"
              className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-slate-100"
            />
            <button
              type="submit"
              className="w-full rounded-xl bg-sky-600 hover:bg-sky-500 py-2 font-semibold text-white"
            >
              حفظ وتسجيل مقدم الخدمة
            </button>
          </form>

          <div className="lg:col-span-2 rounded-2xl border border-slate-800 bg-slate-900/70 p-5 text-xs space-y-3">
            <h3 className="text-sm font-bold text-slate-100">
              المستشفيات ومقدمو الخدمة المسجلون ({providers.length})
            </h3>
            <div className="space-y-2.5">
              {providers.map((p) => {
                const editKey = `PROV-${p.id}`;
                return (
                  <div
                    key={p.id}
                    className="rounded-xl border border-slate-800 bg-slate-950 p-3.5 space-y-2"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div>
                        <span className="font-bold text-slate-100">{p.nameAr}</span>{" "}
                        <span className="font-mono text-sky-300">({p.code})</span>
                        <div className="text-[11px] text-slate-400">
                          النظام: {p.hisVendor} · الترخيص: {p.licenseNumber}
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={() => void handlePingWebhook("PROVIDER", p.code)}
                        className="inline-flex items-center gap-1 rounded-lg border border-slate-700 px-2.5 py-1 hover:bg-slate-800 text-slate-200"
                      >
                        <Wifi className="h-3 w-3 text-emerald-400" /> فحص الاتصال (Ping)
                      </button>
                    </div>
                    <div className="flex gap-2">
                      <input
                        value={editingWebhook[editKey] ?? p.webhookUrl ?? ""}
                        onChange={(e) =>
                          setEditingWebhook((prev) => ({
                            ...prev,
                            [editKey]: e.target.value,
                          }))
                        }
                        placeholder="https://demo.alsarayatech.ly/api/webhooks/clearinghouse/inbound"
                        className="flex-1 rounded-lg border border-slate-800 bg-slate-900 px-2.5 py-1.5 text-[11px] text-slate-200"
                      />
                      <button
                        type="button"
                        onClick={() =>
                          void handleSaveOrgWebhook("PROVIDER", p.id, editKey)
                        }
                        className="rounded-lg bg-slate-800 hover:bg-slate-700 px-3 py-1.5 text-[11px] text-slate-100"
                      >
                        حفظ Webhook
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        </div>
      )}

      {/* TAB 3: PAYERS & PHIF */}
      {activeTab === "payers" && (
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
          <form
            onSubmit={handleCreatePayer}
            className="rounded-2xl border border-slate-800 bg-slate-900/70 p-5 space-y-3 text-xs"
          >
            <h3 className="text-sm font-bold text-slate-100 flex items-center gap-2">
              <Plus className="h-4 w-4 text-emerald-400" /> تسجيل شركة تأمين / صندوق جديد
            </h3>
            <input
              value={payCode}
              onChange={(e) => setPayCode(e.target.value)}
              placeholder="الرمز الوطني للضامن (مثال LY-MUTUAL-INS)"
              className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-slate-100"
              required
            />
            <input
              value={payNameAr}
              onChange={(e) => setPayNameAr(e.target.value)}
              placeholder="الاسم بالعربية"
              className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-slate-100"
              required
            />
            <input
              value={payNameEn}
              onChange={(e) => setPayNameEn(e.target.value)}
              placeholder="الاسم بالإنجليزية"
              className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-slate-100"
              required
            />
            <select
              value={payType}
              onChange={(e) =>
                setPayType(e.target.value as "PRIVATE_INSURER" | "PUBLIC_FUND")
              }
              className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-slate-100"
            >
              <option value="PRIVATE_INSURER">شركة تأمين خاصة (PRIVATE_INSURER)</option>
              <option value="PUBLIC_FUND">صندوق تأمين عام (PUBLIC_FUND)</option>
            </select>
            <input
              value={payLicense}
              onChange={(e) => setPayLicense(e.target.value)}
              placeholder="رقم ترخيص هيئة الإشراف LISA"
              className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-slate-100"
              required
            />
            <input
              value={payWebhook}
              onChange={(e) => setPayWebhook(e.target.value)}
              placeholder="رابط استلام المطالبات لدى الضامن (Webhook URL)"
              className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-slate-100"
            />
            <input
              value={payMtls}
              onChange={(e) => setPayMtls(e.target.value)}
              placeholder="بصمة شهادة mTLS (اختياري)"
              className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-slate-100"
            />
            <button
              type="submit"
              className="w-full rounded-xl bg-emerald-600 hover:bg-emerald-500 py-2 font-semibold text-white"
            >
              حفظ وتسجيل الجهة الضامنة
            </button>
          </form>

          <div className="lg:col-span-2 rounded-2xl border border-slate-800 bg-slate-900/70 p-5 text-xs space-y-3">
            <h3 className="text-sm font-bold text-slate-100">
              شركات التأمين وصندوق التأمين العام المسجلون ({payers.length})
            </h3>
            <div className="space-y-2.5">
              {payers.map((p) => {
                const editKey = `PAY-${p.id}`;
                return (
                  <div
                    key={p.id}
                    className="rounded-xl border border-slate-800 bg-slate-950 p-3.5 space-y-2"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div>
                        <span className="font-bold text-slate-100">{p.nameAr}</span>{" "}
                        <span className="font-mono text-emerald-300">({p.code})</span>
                        <div className="text-[11px] text-slate-400">
                          النوع: {p.payerType} · ترخيص LISA: {p.licenseNumber}
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={() => void handlePingWebhook("PAYER", p.code)}
                        className="inline-flex items-center gap-1 rounded-lg border border-slate-700 px-2.5 py-1 hover:bg-slate-800 text-slate-200"
                      >
                        <Wifi className="h-3 w-3 text-emerald-400" /> فحص الاتصال (Ping)
                      </button>
                    </div>
                    <div className="flex gap-2">
                      <input
                        value={editingWebhook[editKey] ?? p.webhookUrl ?? ""}
                        onChange={(e) =>
                          setEditingWebhook((prev) => ({
                            ...prev,
                            [editKey]: e.target.value,
                          }))
                        }
                        placeholder="https://payer.ly/api/fhir/inbound"
                        className="flex-1 rounded-lg border border-slate-800 bg-slate-900 px-2.5 py-1.5 text-[11px] text-slate-200"
                      />
                      <button
                        type="button"
                        onClick={() =>
                          void handleSaveOrgWebhook("PAYER", p.id, editKey)
                        }
                        className="rounded-lg bg-slate-800 hover:bg-slate-700 px-3 py-1.5 text-[11px] text-slate-100"
                      >
                        حفظ Webhook
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        </div>
      )}

      {/* TAB 4: NETWORK CONTRACTS & BENEFICIARY POLICIES */}
      {activeTab === "contracts" && (
        <div className="space-y-6 text-xs">
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
            <form
              onSubmit={handleCreateContract}
              className="rounded-2xl border border-slate-800 bg-slate-900/70 p-5 space-y-3"
            >
              <h3 className="text-sm font-bold text-slate-100">
                إبرام عقد شبكي جديد (مستشفى ↔ ضامن)
              </h3>
              <div className="grid grid-cols-2 gap-2.5">
                <select
                  value={ctrProviderCode}
                  onChange={(e) => setCtrProviderCode(e.target.value)}
                  className="rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-slate-100"
                >
                  {providers.map((p) => (
                    <option key={p.id} value={p.code}>
                      {p.nameAr} ({p.code})
                    </option>
                  ))}
                </select>
                <select
                  value={ctrPayerCode}
                  onChange={(e) => setCtrPayerCode(e.target.value)}
                  className="rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-slate-100"
                >
                  {payers.map((p) => (
                    <option key={p.id} value={p.code}>
                      {p.nameAr} ({p.code})
                    </option>
                  ))}
                </select>
                <input
                  value={ctrCode}
                  onChange={(e) => setCtrCode(e.target.value)}
                  placeholder="رقم العقد (مثال CTR-2026-NEW)"
                  className="col-span-2 rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-slate-100"
                  required
                />
                <input
                  type="date"
                  value={ctrFrom}
                  onChange={(e) => setCtrFrom(e.target.value)}
                  className="rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-slate-100"
                />
                <input
                  type="date"
                  value={ctrTo}
                  onChange={(e) => setCtrTo(e.target.value)}
                  className="rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-slate-100"
                />
                <input
                  value={ctrFeeRate}
                  onChange={(e) => setCtrFeeRate(e.target.value)}
                  placeholder="عمولة المقاصة (مثال 0.015000)"
                  className="rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-slate-100"
                />
                <input
                  value={ctrCopayRate}
                  onChange={(e) => setCtrCopayRate(e.target.value)}
                  placeholder="نسبة التحمّل % (مثال 15.000000)"
                  className="rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-slate-100"
                />
              </div>
              <button
                type="submit"
                className="rounded-xl bg-indigo-600 hover:bg-indigo-500 px-4 py-2 font-semibold text-white"
              >
                اعتماد وتفعيل العقد
              </button>
            </form>

            <form
              onSubmit={handleCreatePolicy}
              className="rounded-2xl border border-slate-800 bg-slate-900/70 p-5 space-y-3"
            >
              <h3 className="text-sm font-bold text-slate-100">
                تسجيل وثيقة مستفيد وسقف وطني موحد
              </h3>
              <div className="grid grid-cols-2 gap-2.5">
                <select
                  value={polPayerCode}
                  onChange={(e) => setPolPayerCode(e.target.value)}
                  className="rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-slate-100"
                >
                  {payers.map((p) => (
                    <option key={p.id} value={p.code}>
                      {p.nameAr} ({p.code})
                    </option>
                  ))}
                </select>
                <input
                  value={polName}
                  onChange={(e) => setPolName(e.target.value)}
                  placeholder="اسم المستفيد الكامل"
                  className="rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-slate-100"
                  required
                />
                <input
                  value={polNatId}
                  onChange={(e) => setPolNatId(e.target.value)}
                  placeholder="الرقم الوطني"
                  className="rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-slate-100"
                  required
                />
                <input
                  value={polNumber}
                  onChange={(e) => setPolNumber(e.target.value)}
                  placeholder="رقم الوثيقة"
                  className="rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-slate-100"
                  required
                />
                <input
                  value={polMemberNo}
                  onChange={(e) => setPolMemberNo(e.target.value)}
                  placeholder="رقم العضوية"
                  className="rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-slate-100"
                  required
                />
                <input
                  value={polLimit}
                  onChange={(e) => setPolLimit(e.target.value)}
                  placeholder="السقف السنوي (د.ل)"
                  className="rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-slate-100"
                  required
                />
                <input
                  value={polPlanCode}
                  onChange={(e) => setPolPlanCode(e.target.value)}
                  placeholder="رمز الخطة"
                  className="rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-slate-100"
                />
                <input
                  value={polCopay}
                  onChange={(e) => setPolCopay(e.target.value)}
                  placeholder="نسبة التحمّل %"
                  className="rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-slate-100"
                />
              </div>
              <button
                type="submit"
                className="rounded-xl bg-emerald-600 hover:bg-emerald-500 px-4 py-2 font-semibold text-white"
              >
                حفظ الوثيقة وفتح الدفتر الوطني
              </button>
            </form>
          </div>

          <div className="rounded-2xl border border-slate-800 bg-slate-900/70 p-5 space-y-3">
            <h3 className="text-sm font-bold text-slate-100">العقود الشبكية المسجلة ({contracts.length})</h3>
            <div className="overflow-x-auto">
              <table className="w-full text-right">
                <thead className="text-slate-400 border-b border-slate-800">
                  <tr>
                    <th className="py-2">رقم العقد</th>
                    <th className="py-2">مقدم الخدمة</th>
                    <th className="py-2">الضامن</th>
                    <th className="py-2">العمولة</th>
                    <th className="py-2">الحالة</th>
                    <th className="py-2">إجراء</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800/70">
                  {contracts.map((c) => (
                    <tr key={c.id}>
                      <td className="py-2 font-mono">{c.contractCode}</td>
                      <td className="py-2">{c.provider.nameAr}</td>
                      <td className="py-2">{c.payer.nameAr}</td>
                      <td className="py-2 font-mono">{c.clearingFeeRate}</td>
                      <td className="py-2">{c.status}</td>
                      <td className="py-2">
                        <button
                          onClick={() => void handleToggleContractStatus(c)}
                          className="rounded-lg border border-slate-700 px-2.5 py-1 hover:bg-slate-800"
                        >
                          {c.status === "ACTIVE" ? "تعليق" : "تفعيل"}
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>

          <div className="rounded-2xl border border-slate-800 bg-slate-900/70 p-5 space-y-3">
            <h3 className="text-sm font-bold text-slate-100">وثائق المستفيدين ({policies.length})</h3>
            <div className="overflow-x-auto">
              <table className="w-full text-right">
                <thead className="text-slate-400 border-b border-slate-800">
                  <tr>
                    <th className="py-2">المستفيد</th>
                    <th className="py-2">الضامن</th>
                    <th className="py-2">الوثيقة / العضوية</th>
                    <th className="py-2">السقف السنوي</th>
                    <th className="py-2">المحجوز</th>
                    <th className="py-2">المستخدم</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800/70">
                  {policies.map((pol) => (
                    <tr key={pol.id}>
                      <td className="py-2">{pol.beneficiaryName}</td>
                      <td className="py-2">{pol.payer.nameAr}</td>
                      <td className="py-2 font-mono">
                        {pol.policyNumber} / {pol.memberNumber}
                      </td>
                      <td className="py-2">{Money.formatLyd(pol.annualLimit)}</td>
                      <td className="py-2 text-amber-300">
                        {Money.formatLyd(pol.ledger?.reservedAmount ?? 0)}
                      </td>
                      <td className="py-2 text-emerald-300">
                        {Money.formatLyd(pol.ledger?.usedAmount ?? 0)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* TAB 5: INTEGRATION CLIENTS & PORTAL USERS */}
      {activeTab === "access" && (
        <div className="space-y-6 text-xs">
          {provisionedSecret && (
            <div className="rounded-2xl border border-emerald-500/50 bg-emerald-950/40 p-5 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="font-bold text-emerald-300 text-sm">
                  حزمة إعدادات الربط الآلي (تظهر مرة واحدة فقط — احفظها لدى الجهة فورًا)
                </div>
                <button
                  type="button"
                  onClick={() => {
                    void navigator.clipboard?.writeText(integrationEnvSnippet);
                    setCopiedEnv(true);
                  }}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 px-3 py-1.5 text-white font-semibold"
                >
                  {copiedEnv ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
                  {copiedEnv ? "تم النسخ" : "نسخ إعدادات الربط (.env)"}
                </button>
              </div>
              <pre
                dir="ltr"
                className="rounded-xl bg-slate-950 border border-slate-800 p-3 text-[11px] text-emerald-200 overflow-x-auto"
              >
                {integrationEnvSnippet}
              </pre>
            </div>
          )}

          <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
            <form
              onSubmit={handleCreateClient}
              className="rounded-2xl border border-slate-800 bg-slate-900/70 p-5 space-y-3"
            >
              <h3 className="text-sm font-bold text-slate-100 flex items-center gap-2">
                <KeyRound className="h-4 w-4 text-amber-400" /> إصدار مفتاح تكامل OAuth2 + HMAC + mTLS
              </h3>
              <div className="grid grid-cols-2 gap-2.5">
                <select
                  value={cliActor}
                  onChange={(e) => {
                    const nextActor = e.target.value as "PROVIDER" | "PAYER";
                    setCliActor(nextActor);
                    const first =
                      nextActor === "PROVIDER"
                        ? providers[0]?.code
                        : payers[0]?.code;
                    if (first) setCliOrgCode(first);
                  }}
                  className="rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-slate-100"
                >
                  <option value="PROVIDER">مقدم خدمة / مستشفى (PROVIDER)</option>
                  <option value="PAYER">ضامن / شركة تأمين (PAYER)</option>
                </select>
                <select
                  value={cliOrgCode}
                  onChange={(e) => setCliOrgCode(e.target.value)}
                  className="rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-slate-100"
                >
                  {(cliActor === "PROVIDER" ? providers : payers).map((o) => (
                    <option key={o.id} value={o.code}>
                      {o.nameAr} ({o.code})
                    </option>
                  ))}
                </select>
                <input
                  value={cliId}
                  onChange={(e) => setCliId(e.target.value)}
                  placeholder="معرف العميل (مثال phif-gateway-client)"
                  className="col-span-2 rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-slate-100"
                  required
                />
                <input
                  value={cliMtls}
                  onChange={(e) => setCliMtls(e.target.value)}
                  placeholder="بصمة mTLS Subject DN (اختياري للإلزام)"
                  className="col-span-2 rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-slate-100"
                />
                <input
                  value={cliScopes}
                  onChange={(e) => setCliScopes(e.target.value)}
                  placeholder="النطاقات المصرحة (Scopes)"
                  className="col-span-2 rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-slate-100"
                />
              </div>
              <button
                type="submit"
                className="rounded-xl bg-amber-600 hover:bg-amber-500 px-4 py-2 font-semibold text-white"
              >
                إصدار المفتاح وإظهار حزمة .env
              </button>
            </form>

            <form
              onSubmit={handleCreateUser}
              className="rounded-2xl border border-slate-800 bg-slate-900/70 p-5 space-y-3"
            >
              <h3 className="text-sm font-bold text-slate-100 flex items-center gap-2">
                <Users className="h-4 w-4 text-sky-400" /> إنشاء حساب مستخدم بوابة الويب
              </h3>
              <div className="grid grid-cols-2 gap-2.5">
                <select
                  value={usrActor}
                  onChange={(e) => {
                    const nextActor = e.target.value as
                      | "PROVIDER"
                      | "PAYER"
                      | "CLEARINGHOUSE_OPERATOR"
                      | "REGULATOR";
                    setUsrActor(nextActor);
                    if (nextActor === "PROVIDER") {
                      setUsrRole("PROVIDER_ADMIN");
                      if (providers[0]) setUsrOrgCode(providers[0].code);
                    } else if (nextActor === "PAYER") {
                      setUsrRole("PAYER_REVIEWER");
                      if (payers[0]) setUsrOrgCode(payers[0].code);
                    } else if (nextActor === "CLEARINGHOUSE_OPERATOR") {
                      setUsrRole("OPERATOR_ADMIN");
                    } else {
                      setUsrRole("REGULATOR_AUDITOR");
                    }
                  }}
                  className="rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-slate-100"
                >
                  <option value="PAYER">شركة تأمين / الصندوق العام (PAYER)</option>
                  <option value="PROVIDER">مقدم خدمة / مستشفى (PROVIDER)</option>
                  <option value="REGULATOR">هيئة الإشراف على التأمين (REGULATOR)</option>
                  <option value="CLEARINGHOUSE_OPERATOR">مشغّل المقاصة (OPERATOR)</option>
                </select>
                <select
                  value={usrRole}
                  onChange={(e) => setUsrRole(e.target.value)}
                  className="rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-slate-100"
                >
                  {usrActor === "PROVIDER" && (
                    <>
                      <option value="PROVIDER_ADMIN">مدير مقدم خدمة (PROVIDER_ADMIN)</option>
                      <option value="PROVIDER_BILLER">محاسب مطالبات (PROVIDER_BILLER)</option>
                    </>
                  )}
                  {usrActor === "PAYER" && (
                    <>
                      <option value="PAYER_REVIEWER">مراجع ضامن (PAYER_REVIEWER)</option>
                      <option value="PAYER_DIRECTOR">مدير ضامن (PAYER_DIRECTOR)</option>
                    </>
                  )}
                  {usrActor === "CLEARINGHOUSE_OPERATOR" && (
                    <option value="OPERATOR_ADMIN">مدير تشغيل المقاصة (OPERATOR_ADMIN)</option>
                  )}
                  {usrActor === "REGULATOR" && (
                    <option value="REGULATOR_AUDITOR">مفتش هيئة الإشراف (REGULATOR_AUDITOR)</option>
                  )}
                </select>
                {(usrActor === "PROVIDER" || usrActor === "PAYER") && (
                  <select
                    value={usrOrgCode}
                    onChange={(e) => setUsrOrgCode(e.target.value)}
                    className="col-span-2 rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-slate-100"
                  >
                    {(usrActor === "PROVIDER" ? providers : payers).map((o) => (
                      <option key={o.id} value={o.code}>
                        {o.nameAr} ({o.code})
                      </option>
                    ))}
                  </select>
                )}
                <input
                  value={usrFullName}
                  onChange={(e) => setUsrFullName(e.target.value)}
                  placeholder="الاسم الكامل"
                  className="rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-slate-100"
                  required
                />
                <input
                  value={usrUsername}
                  onChange={(e) => setUsrUsername(e.target.value)}
                  placeholder="اسم المستخدم"
                  className="rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-slate-100"
                  required
                />
                <input
                  type="email"
                  value={usrEmail}
                  onChange={(e) => setUsrEmail(e.target.value)}
                  placeholder="البريد الإلكتروني"
                  className="rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-slate-100"
                  required
                />
                <input
                  type="password"
                  value={usrPassword}
                  onChange={(e) => setUsrPassword(e.target.value)}
                  placeholder="كلمة المرور (8 أحرف فأكثر)"
                  className="rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-slate-100"
                  required
                />
              </div>
              <button
                type="submit"
                className="rounded-xl bg-sky-600 hover:bg-sky-500 px-4 py-2 font-semibold text-white"
              >
                إنشاء الحساب وتفعيله
              </button>
            </form>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
            <div className="rounded-2xl border border-slate-800 bg-slate-900/70 p-5 space-y-3">
              <h3 className="text-sm font-bold text-slate-100">عملاء التكامل الآلي ({clients.length})</h3>
              <div className="space-y-2">
                {clients.map((c) => (
                  <div
                    key={c.id}
                    className="rounded-xl border border-slate-800 bg-slate-950 p-3 flex items-center justify-between gap-2"
                  >
                    <div>
                      <div className="font-mono font-bold text-amber-300">{c.clientId}</div>
                      <div className="text-[11px] text-slate-400">
                        {c.provider?.nameAr || c.payer?.nameAr || c.actorType} · HMAC {c.hmacHint}
                      </div>
                      {c.mtlsSubjectDn && (
                        <div className="text-[10px] font-mono text-slate-500">
                          mTLS: {c.mtlsSubjectDn}
                        </div>
                      )}
                    </div>
                    <button
                      onClick={() => void handleRotateClient(c.id)}
                      className="rounded-lg border border-slate-700 px-2.5 py-1 hover:bg-slate-800 text-slate-200"
                    >
                      تدوير المفاتيح
                    </button>
                  </div>
                ))}
              </div>
            </div>

            <div className="rounded-2xl border border-slate-800 bg-slate-900/70 p-5 space-y-3">
              <h3 className="text-sm font-bold text-slate-100">حسابات البوابة ({users.length})</h3>
              <div className="space-y-2">
                {users.map((u) => (
                  <div
                    key={u.id}
                    className="rounded-xl border border-slate-800 bg-slate-950 p-3 flex items-center justify-between"
                  >
                    <div>
                      <div className="font-bold text-slate-100">
                        {u.fullName}{" "}
                        <span className="font-mono text-sky-300">({u.username})</span>
                      </div>
                      <div className="text-[11px] text-slate-400">
                        {u.actorType} / {u.role} · {u.provider?.nameAr || u.payer?.nameAr || "المستوى الوطني"}
                      </div>
                    </div>
                    <span className="text-[11px] text-emerald-400">نشط</span>
                  </div>
                ))}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* TAB: OPERATOR BILLING */}
      {activeTab === "billing" && (
        <div className="space-y-6 text-xs">
          <div className="grid grid-cols-1 md:grid-cols-4 gap-3">
            <div className="rounded-xl border border-slate-800 bg-slate-900/70 p-4">
              <div className="text-slate-400">عدد الفواتير النشطة</div>
              <div className="mt-1 text-lg font-bold text-slate-100">{billingSummary.invoiceCount}</div>
            </div>
            <div className="rounded-xl border border-slate-800 bg-slate-900/70 p-4">
              <div className="text-slate-400">إجمالي إيرادات المنصة المفوترة</div>
              <div className="mt-1 text-lg font-bold text-sky-300">
                {Money.formatLyd(billingSummary.totalBilled)}
              </div>
            </div>
            <div className="rounded-xl border border-slate-800 bg-slate-900/70 p-4">
              <div className="text-slate-400">المحصّل فعليًا</div>
              <div className="mt-1 text-lg font-bold text-emerald-300">
                {Money.formatLyd(billingSummary.totalCollected)}
              </div>
            </div>
            <div className="rounded-xl border border-slate-800 bg-slate-900/70 p-4">
              <div className="text-slate-400">الرصيد المتبقي للتحصيل</div>
              <div className="mt-1 text-lg font-bold text-amber-300">
                {Money.formatLyd(billingSummary.totalOutstanding)}
              </div>
            </div>
          </div>

          <form
            onSubmit={handleGeneratePlatformInvoice}
            className="rounded-2xl border border-slate-800 bg-slate-900/70 p-5 space-y-3"
          >
            <h3 className="text-sm font-bold text-slate-100">
              إصدار فاتورة مشغّل دورية (اشتراك + عمولات مقاصة عقود الشبكة)
            </h3>
            <div className="grid grid-cols-1 md:grid-cols-5 gap-2">
              <select
                aria-label="نوع الجهة المفوترة"
                value={billActorType}
                onChange={(e) => {
                  setBillActorType(e.target.value as "PAYER" | "PROVIDER");
                  setBillOrgId("");
                }}
                className="rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-slate-100"
              >
                <option value="PAYER">ضامن / شركة تأمين (PAYER)</option>
                <option value="PROVIDER">مستشفى / مصحة (PROVIDER)</option>
              </select>
              <select
                aria-label="الجهة المفوترة"
                value={billOrgId}
                onChange={(e) => setBillOrgId(e.target.value ? Number(e.target.value) : "")}
                className="rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-slate-100"
              >
                {(billActorType === "PAYER" ? payers : providers).map((org) => (
                  <option key={org.id} value={org.id}>
                    {org.nameAr} ({org.code})
                  </option>
                ))}
              </select>
              <input
                type="date"
                aria-label="بداية فترة الفوترة"
                value={billStart}
                onChange={(e) => setBillStart(e.target.value)}
                className="rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-slate-100"
              />
              <input
                type="date"
                aria-label="نهاية فترة الفوترة"
                value={billEnd}
                onChange={(e) => setBillEnd(e.target.value)}
                className="rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-slate-100"
              />
              <input
                aria-label="رسوم الاشتراك الشهري"
                value={billSubFee}
                onChange={(e) => setBillSubFee(e.target.value)}
                placeholder="رسوم الاشتراك (LYD)"
                className="rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 font-mono text-slate-100"
              />
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <input
                value={billNotes}
                onChange={(e) => setBillNotes(e.target.value)}
                placeholder="ملاحظات اختيارية للفاتورة..."
                className="flex-1 rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-slate-100"
              />
              <button
                type="submit"
                className="rounded-xl bg-indigo-600 hover:bg-indigo-500 px-4 py-2 font-semibold text-white"
              >
                إصدار فاتورة المشغّل
              </button>
            </div>
          </form>

          <div className="rounded-2xl border border-slate-800 bg-slate-900/70 p-5 overflow-x-auto">
            <h3 className="text-sm font-bold text-slate-100 mb-3">
              سجل فواتير المشغّل والتحصيل البنكي ({billingInvoices.length})
            </h3>
            <table className="w-full text-right">
              <thead className="text-slate-400 border-b border-slate-800">
                <tr>
                  <th className="py-2">رقم الفاتورة</th>
                  <th className="py-2">الجهة</th>
                  <th className="py-2">الاشتراك + المقاصة</th>
                  <th className="py-2">الإجمالي / المدفوع / المتبقي</th>
                  <th className="py-2">الحالة</th>
                  <th className="py-2">تحصيل دفعة</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/70">
                {billingInvoices.map((inv) => {
                  const draft = payDrafts[inv.id] ?? {
                    amount: Money.toDbString(inv.balanceAmount),
                    paymentChannel: "BANK_TRANSFER" as const,
                    paymentReference: "",
                  };
                  return (
                    <tr key={inv.id}>
                      <td className="py-2 font-mono text-sky-300">{inv.invoiceNumber}</td>
                      <td className="py-2">
                        {inv.payer?.nameAr || inv.provider?.nameAr} (
                        {inv.payer?.code || inv.provider?.code})
                      </td>
                      <td className="py-2">
                        {Money.formatLyd(inv.subscriptionFee)} +{" "}
                        {Money.formatLyd(inv.clearingFeeTotal)} ({inv.batchCount} دفعات)
                      </td>
                      <td className="py-2">
                        <div>{Money.formatLyd(inv.totalDue)}</div>
                        <div className="text-[11px] text-slate-400">
                          مدفوع: {Money.formatLyd(inv.paidAmount)} · متبقي:{" "}
                          {Money.formatLyd(inv.balanceAmount)}
                        </div>
                      </td>
                      <td className="py-2 font-semibold">{inv.status}</td>
                      <td className="py-2">
                        {(inv.status === "ISSUED" || inv.status === "PARTIALLY_PAID") && (
                          <div className="flex flex-wrap items-center gap-1.5">
                            <input
                              aria-label={`مبلغ التحصيل ${inv.invoiceNumber}`}
                              value={draft.amount}
                              onChange={(e) =>
                                setPayDrafts((prev) => ({
                                  ...prev,
                                  [inv.id]: { ...draft, amount: e.target.value },
                                }))
                              }
                              className="w-24 rounded border border-slate-700 bg-slate-950 px-2 py-1 font-mono"
                            />
                            <input
                              aria-label={`مرجع السداد ${inv.invoiceNumber}`}
                              value={draft.paymentReference}
                              onChange={(e) =>
                                setPayDrafts((prev) => ({
                                  ...prev,
                                  [inv.id]: { ...draft, paymentReference: e.target.value },
                                }))
                              }
                              placeholder="مرجع الحوالة"
                              className="w-28 rounded border border-slate-700 bg-slate-950 px-2 py-1 font-mono"
                            />
                            <button
                              type="button"
                              onClick={() => void handleRecordPlatformPayment(inv)}
                              className="rounded bg-emerald-600 hover:bg-emerald-500 px-2.5 py-1 text-white"
                            >
                              تسجيل التحصيل
                            </button>
                          </div>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* TAB 6: OUTBOX & AUDIT */}
      {activeTab === "outbox" && (
        <div className="rounded-2xl border border-slate-800 bg-slate-900/70 p-5 space-y-4 text-xs">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2 text-sm font-semibold text-slate-200">
              <Activity className="h-4 w-4 text-amber-400" />
              <span>طابور صندوق الصادر التراكمي ({outbox.length})</span>
            </div>
            <div className="flex items-center gap-2">
              <select
                value={outboxFilter}
                onChange={(e) => setOutboxFilter(e.target.value)}
                className="rounded-lg border border-slate-700 bg-slate-950 px-3 py-1.5 text-slate-100"
              >
                <option value="ALL">كل الحالات</option>
                <option value="PENDING">PENDING</option>
                <option value="RETRY_SCHEDULED">RETRY_SCHEDULED</option>
                <option value="DELIVERED">DELIVERED</option>
                <option value="DEAD_LETTER">DEAD_LETTER</option>
              </select>
              <button
                onClick={handleDispatch}
                className="inline-flex items-center gap-1.5 rounded-xl bg-indigo-600 hover:bg-indigo-500 px-3.5 py-1.5 font-semibold text-white"
              >
                <Send className="h-3.5 w-3.5" /> تشغيل الإرسال الآن
              </button>
            </div>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-right">
              <thead className="text-slate-400 border-b border-slate-800">
                <tr>
                  <th className="py-2">المعرّف</th>
                  <th className="py-2">الحدث</th>
                  <th className="py-2">الوجهة</th>
                  <th className="py-2">الحالة</th>
                  <th className="py-2">المحاولات / HTTP</th>
                  <th className="py-2">إجراء</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/70">
                {outbox.map((row) => (
                  <tr key={row.id}>
                    <td className="py-2 font-mono">{row.deliveryId.slice(0, 8)}...</td>
                    <td className="py-2">{row.eventType}</td>
                    <td className="py-2 font-mono text-[11px]">{row.targetUrl}</td>
                    <td className="py-2">{row.status}</td>
                    <td className="py-2">
                      {row.attemptCount}/{row.maxAttempts} · {row.lastHttpStatus ?? "—"}
                      {row.lastError ? ` (${row.lastError})` : ""}
                    </td>
                    <td className="py-2">
                      {row.status === "DEAD_LETTER" && (
                        <button
                          onClick={() => void handleReplay(row.id)}
                          className="inline-flex items-center gap-1 rounded-lg bg-amber-600 px-2.5 py-1 text-white"
                        >
                          <RefreshCw className="h-3 w-3" /> إعادة إرسال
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
};
