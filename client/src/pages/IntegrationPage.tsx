import { useCallback, useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";
import {
  Activity,
  CheckCircle2,
  Cpu,
  FlaskConical,
  Link2,
  Pencil,
  Play,
  Plus,
  Radio,
  RefreshCw,
  RotateCcw,
  Server,
  Trash2,
  Wifi,
  WifiOff,
  X,
} from "lucide-react";
import { apiClient } from "../api/apiClient";
import {
  SarayaFilterSelect,
  SarayaKpiCard,
  SarayaLtrBadge,
  SarayaPageHeader,
} from "@/components/ui/SarayaPrimitives";
import MessagingHubTab from "@/components/integration/MessagingHubTab";

type DeviceType = "LAB" | "RADIOLOGY";
type IntegrationProtocol = "HL7_V2" | "ASTM_E1394" | "DICOM" | "API_JSON";

type Device = {
  id: number;
  name: string;
  type: DeviceType;
  protocol: IntegrationProtocol;
  ipAddress: string;
  port: number;
  isActive: boolean;
  _count?: { mappings: number };
};

type Mapping = {
  id: number;
  deviceTestCode: string;
  labTest: { id: number; name: string; code: string };
};

type ParsedSummary = {
  protocol?: string;
  matchedOrderId?: number | null;
  matchedSpecimenBarcode?: string | null;
  stagedCount?: number;
  skippedVerifiedCount?: number;
  criticalAlertsCount?: number;
};

type LogEntry = {
  id: number;
  direction: "INBOUND" | "OUTBOUND";
  messageType: string;
  rawMessage: string;
  status: string;
  errorMessage?: string | null;
  parsedData?: ParsedSummary | null;
  createdAt: string;
  device: { name: string; protocol?: IntegrationProtocol };
};

type LabTestLite = { id: number; name: string; code: string };

type ListenerStatusResponse = {
  listeners: {
    hl7Port: number;
    hl7Listening: boolean;
    astmPort: number;
    astmListening: boolean;
  };
  queue: {
    waiting?: number;
    active?: number;
    failed?: number;
    delayed?: number;
  };
};

type ConnectionTestResult = {
  reachable: boolean;
  latencyMs: number;
  error?: string;
};

const PROTOCOL_LABELS: Record<IntegrationProtocol, string> = {
  ASTM_E1394: "ASTM E1381/E1394",
  HL7_V2: "HL7 v2 (MLLP)",
  DICOM: "DICOM",
  API_JSON: "API JSON",
};

const SAMPLE_ASTM_MESSAGE = [
  "H|\\^&|||COBAS6000^ROCHE|||||SARAYA||P|1|20261223120000",
  "P|1|MRN-2026-001|||Patient Demo||19900101|M",
  "O|1|SP-SAMPLE-001|1|^^^GLU\\^^^WBC|R",
  "R|1|^^^GLU|112.5|mg/dL|70-110|H||F",
  "R|2|^^^WBC|6.4|10^3/uL|4.0-10.0|N||F",
  "L|1|N",
].join("\n");

const SAMPLE_HL7_MESSAGE = [
  "MSH|^~\\&|MINDRAY|LAB|SARAYA|LIS|20261223120000||ORU^R01|MSG1001|P|2.4",
  "PID|1||MRN-2026-001||Demo^Patient||19900101|M",
  "OBR|1|SP-SAMPLE-001|1|CBC^Complete Blood Count",
  "OBX|1|NM|WBC^White Blood Cells||6.8|10^3/uL|4.0-10.0|N|||F",
].join("\n");

function getProtocolBadgeClass(protocol: IntegrationProtocol) {
  switch (protocol) {
    case "ASTM_E1394":
      return "bg-emerald-500/15 text-emerald-300 border-emerald-500/30";
    case "HL7_V2":
      return "bg-sky-500/15 text-sky-300 border-sky-500/30";
    case "DICOM":
      return "bg-purple-500/15 text-purple-300 border-purple-500/30";
    default:
      return "bg-amber-500/15 text-amber-300 border-amber-500/30";
  }
}

function getStatusBadgeClass(status: string) {
  switch (status) {
    case "SUCCESS":
      return "bg-emerald-500/15 text-emerald-300 border-emerald-500/30";
    case "ERROR":
    case "REJECTED":
    case "TIMEOUT":
      return "bg-rose-500/15 text-rose-300 border-rose-500/30";
    case "SENT":
    case "PROCESSING":
      return "bg-sky-500/15 text-sky-300 border-sky-500/30";
    default:
      return "bg-amber-500/15 text-amber-300 border-amber-500/30";
  }
}

export default function IntegrationPage() {
  const { t, i18n } = useTranslation();
  const isRtl = i18n.language !== "en";

  const [activeTab, setActiveTab] = useState<
    "DEVICES" | "LOGS" | "PACS" | "MESSAGING"
  >("DEVICES");
  const [devices, setDevices] = useState<Device[]>([]);
  const [logs, setLogs] = useState<LogEntry[]>([]);
  const [pacsHealth, setPacsHealth] = useState<{
    configured: boolean;
    reachable: boolean;
    latencyMs: number;
    orthancVersion: string | null;
    dicomAet: string | null;
    activeStationsCount: number;
    pendingMwlCount: number;
    error?: string;
  } | null>(null);
  const [stations, setStations] = useState<
    Array<{
      id: number;
      stationAet: string;
      stationName: string;
      modality: string;
      roomLocation: string | null;
      isActive: boolean;
    }>
  >([]);
  const [newStation, setNewStation] = useState({
    stationAet: "",
    stationName: "",
    modality: "CR",
    roomLocation: "",
  });
  const [listenerStatus, setListenerStatus] =
    useState<ListenerStatusResponse | null>(null);
  const [connectionResults, setConnectionResults] = useState<
    Record<number, ConnectionTestResult>
  >({});
  const [testingDeviceId, setTestingDeviceId] = useState<number | null>(null);
  const [retryingLogId, setRetryingLogId] = useState<number | null>(null);

  // Device modal state
  const [showDeviceModal, setShowDeviceModal] = useState(false);
  const [editingDevice, setEditingDevice] = useState<Device | null>(null);
  const [deviceForm, setDeviceForm] = useState({
    name: "",
    type: "LAB" as DeviceType,
    protocol: "ASTM_E1394" as IntegrationProtocol,
    ipAddress: "127.0.0.1",
    port: 6662,
    isActive: true,
  });

  // Mapping state
  const [selectedDeviceId, setSelectedDeviceId] = useState<number | null>(null);
  const [mappings, setMappings] = useState<Mapping[]>([]);
  const [labTests, setLabTests] = useState<LabTestLite[]>([]);
  const [newMapping, setNewMapping] = useState({
    labTestId: "",
    deviceCode: "",
  });

  // Log filter state
  const [logDeviceFilter, setLogDeviceFilter] = useState("");
  const [logStatusFilter, setLogStatusFilter] = useState("");

  // Simulator modal state
  const [simDevice, setSimDevice] = useState<Device | null>(null);
  const [simProtocol, setSimProtocol] =
    useState<IntegrationProtocol>("ASTM_E1394");
  const [simMessage, setSimMessage] = useState(SAMPLE_ASTM_MESSAGE);
  const [simBusy, setSimBusy] = useState(false);
  const [simResult, setSimResult] = useState<LogEntry | null>(null);

  const loadDevices = useCallback(async () => {
    try {
      const res = await apiClient.get<Device[]>("/integration/devices");
      setDevices(res.data);
    } catch {
      toast.error(t("integration.failedToLoadDevices", "فشل تحميل الأجهزة"));
    }
  }, [t]);

  const loadListenerStatus = useCallback(async () => {
    try {
      const res = await apiClient.get<ListenerStatusResponse>(
        "/integration/listener-status",
      );
      setListenerStatus(res.data);
    } catch {
      // Optional status card fallback
    }
  }, []);

  const loadLogs = useCallback(async () => {
    try {
      const params: Record<string, string> = {};
      if (logDeviceFilter) params.deviceId = logDeviceFilter;
      if (logStatusFilter) params.status = logStatusFilter;
      const res = await apiClient.get<LogEntry[]>("/integration/logs", {
        params,
      });
      setLogs(res.data);
    } catch {
      toast.error(t("integration.failedToLoadRecords", "فشل تحميل السجلات"));
    }
  }, [logDeviceFilter, logStatusFilter, t]);

  const loadMappings = useCallback(
    async (devId: number) => {
      try {
        const res = await apiClient.get<Mapping[]>(
          `/integration/devices/${devId}/mappings`,
        );
        setMappings(res.data);
        if (labTests.length === 0) {
          const cat = await apiClient.get<LabTestLite[]>("/lab/catalog");
          setLabTests(cat.data);
        }
      } catch {
        toast.error(
          t("integration.failedToLoadAssignments", "فشل تحميل التعيينات"),
        );
      }
    },
    [labTests.length, t],
  );

  const loadPacs = useCallback(async () => {
    try {
      const [hRes, sRes] = await Promise.all([
        apiClient.get("/radiology/pacs/health"),
        apiClient.get("/radiology/stations", {
          params: { includeInactive: "true" },
        }),
      ]);
      setPacsHealth(hRes.data);
      setStations(Array.isArray(sRes.data) ? sRes.data : []);
    } catch {
      toast.error("تعذر تحميل حالة Orthanc أو محطات الأشعة");
    }
  }, []);

  useEffect(() => {
    void loadDevices();
    void loadListenerStatus();
  }, [loadDevices, loadListenerStatus]);

  useEffect(() => {
    if (activeTab === "LOGS") {
      void loadLogs();
    } else if (activeTab === "PACS") {
      void loadPacs();
    }
  }, [activeTab, loadLogs, loadPacs]);

  const handleCreateStation = async () => {
    if (!newStation.stationAet.trim() || !newStation.stationName.trim()) {
      toast.warning("يرجى إدخال AE Title واسم المحطة");
      return;
    }
    try {
      await apiClient.post("/radiology/stations", {
        stationAet: newStation.stationAet.trim().toUpperCase(),
        stationName: newStation.stationName.trim(),
        modality: newStation.modality,
        roomLocation: newStation.roomLocation.trim() || undefined,
      });
      toast.success("تمت إضافة محطة الأشعة");
      setNewStation({
        stationAet: "",
        stationName: "",
        modality: "CR",
        roomLocation: "",
      });
      await loadPacs();
    } catch {
      toast.error("فشل إضافة محطة الأشعة");
    }
  };

  const handleToggleStation = async (id: number, currentActive: boolean) => {
    try {
      await apiClient.patch(`/radiology/stations/${id}`, {
        isActive: !currentActive,
      });
      toast.success("تم تحديث حالة المحطة");
      await loadPacs();
    } catch {
      toast.error("تعذر تحديث حالة المحطة");
    }
  };

  useEffect(() => {
    if (selectedDeviceId) {
      void loadMappings(selectedDeviceId);
    }
  }, [selectedDeviceId, loadMappings]);

  const stats = useMemo(() => {
    const activeDevices = devices.filter((d) => d.isActive).length;
    const failedLogs = logs.filter((l) =>
      ["ERROR", "TIMEOUT", "REJECTED"].includes(l.status),
    ).length;
    return {
      totalDevices: devices.length,
      activeDevices,
      failedLogs,
      queuePending:
        (listenerStatus?.queue?.waiting ?? 0) +
        (listenerStatus?.queue?.delayed ?? 0) +
        (listenerStatus?.queue?.failed ?? 0),
    };
  }, [devices, logs, listenerStatus]);

  const openCreateModal = () => {
    setEditingDevice(null);
    setDeviceForm({
      name: "",
      type: "LAB",
      protocol: "ASTM_E1394",
      ipAddress: "127.0.0.1",
      port: 6662,
      isActive: true,
    });
    setShowDeviceModal(true);
  };

  const openEditModal = (dev: Device) => {
    setEditingDevice(dev);
    setDeviceForm({
      name: dev.name,
      type: dev.type,
      protocol: dev.protocol || "HL7_V2",
      ipAddress: dev.ipAddress,
      port: dev.port,
      isActive: dev.isActive,
    });
    setShowDeviceModal(true);
  };

  const handleSaveDevice = async () => {
    if (!deviceForm.name.trim() || !deviceForm.port) {
      toast.warning(
        t("integration.pleaseEnterNameAndPort", "يرجى إدخال الاسم والمنفذ"),
      );
      return;
    }

    try {
      if (editingDevice) {
        await apiClient.patch(
          `/integration/devices/${editingDevice.id}`,
          deviceForm,
        );
        toast.success(t("integration.theDeviceHasBeenUpdated", "تم تحديث الجهاز"));
      } else {
        await apiClient.post("/integration/devices", deviceForm);
        toast.success(t("integration.theDeviceHasBeenAdded", "تم إضافة الجهاز"));
      }
      setShowDeviceModal(false);
      await loadDevices();
    } catch {
      toast.error(t("integration.saveFailed", "فشل الحفظ"));
    }
  };

  const handleDeleteDevice = async (id: number) => {
    if (
      !confirm(
        t(
          "integration.confirmDeleteDevice",
          "هل أنت متأكد من حذف هذا الجهاز؟ سيتم حذف جميع الإعدادات المرتبطة.",
        ),
      )
    )
      return;
    try {
      await apiClient.delete(`/integration/devices/${id}`);
      toast.success(t("integration.theDeviceHasBeenDeleted", "تم حذف الجهاز"));
      if (selectedDeviceId === id) setSelectedDeviceId(null);
      await loadDevices();
    } catch {
      toast.error(t("integration.deletionFailed", "فشل الحذف"));
    }
  };

  const handleTestConnection = async (dev: Device) => {
    setTestingDeviceId(dev.id);
    try {
      const res = await apiClient.post<ConnectionTestResult>(
        `/integration/devices/${dev.id}/test-connection`,
      );
      setConnectionResults((prev) => ({ ...prev, [dev.id]: res.data }));
      if (res.data.reachable) {
        toast.success(
          `الاتصال بالجهاز ${dev.name} ناجح (${res.data.latencyMs}ms)`,
        );
      } else {
        toast.error(
          `تعذر الوصول إلى ${dev.name}: ${res.data.error || "غير متاح"}`,
        );
      }
    } catch {
      toast.error("فشل اختبار الاتصال بالجهاز");
    } finally {
      setTestingDeviceId(null);
    }
  };

  const openSimulator = (dev: Device) => {
    const initialProto: IntegrationProtocol =
      dev.protocol === "ASTM_E1394" ? "ASTM_E1394" : "HL7_V2";
    setSimDevice(dev);
    setSimProtocol(initialProto);
    setSimMessage(
      initialProto === "ASTM_E1394" ? SAMPLE_ASTM_MESSAGE : SAMPLE_HL7_MESSAGE,
    );
    setSimResult(null);
  };

  const handleRunSimulation = async () => {
    if (!simDevice || !simMessage.trim()) return;
    setSimBusy(true);
    setSimResult(null);
    try {
      const res = await apiClient.post<LogEntry>(
        `/integration/devices/${simDevice.id}/simulate`,
        { rawMessage: simMessage, protocol: simProtocol },
      );
      setSimResult(res.data);
      if (res.data.status === "SUCCESS") {
        toast.success("تمت محاكاة ومعالجة الرسالة بنجاح");
      } else {
        toast.error(res.data.errorMessage || "فشلت معالجة رسالة المحاكاة");
      }
      if (activeTab === "LOGS") await loadLogs();
    } catch {
      toast.error("فشل إرسال رسالة المحاكاة");
    } finally {
      setSimBusy(false);
    }
  };

  const handleAddMapping = async () => {
    if (!selectedDeviceId || !newMapping.labTestId || !newMapping.deviceCode) {
      return;
    }
    try {
      await apiClient.post(
        `/integration/devices/${selectedDeviceId}/mappings`,
        newMapping,
      );
      toast.success(t("integration.linked", "تم الربط"));
      setNewMapping({ labTestId: "", deviceCode: "" });
      await loadMappings(selectedDeviceId);
      await loadDevices();
    } catch {
      toast.error(
        t(
          "integration.bindingFailurePossiblyAlreadyExists",
          "فشل الربط (ربما موجود مسبقاً)",
        ),
      );
    }
  };

  const handleDeleteMapping = async (mappingId: number) => {
    if (
      !confirm(
        t(
          "integration.areYouSureYouCanCancelThisLink",
          "هل أنت متأكد من إلغاء هذا الربط؟",
        ),
      )
    )
      return;
    try {
      await apiClient.delete(`/integration/mappings/${mappingId}`);
      toast.success(t("integration.deletedSuccessfully", "تم الحذف بنجاح"));
      if (selectedDeviceId) await loadMappings(selectedDeviceId);
      await loadDevices();
    } catch {
      toast.error(t("integration.deletionOperationFailed", "فشل عملية الحذف"));
    }
  };

  const handleRetryLog = async (logId: number) => {
    setRetryingLogId(logId);
    try {
      await apiClient.post(`/integration/logs/${logId}/retry`);
      toast.success("أُعيدت الرسالة إلى طابور المعالجة");
      await loadLogs();
    } catch {
      toast.error("تعذر إعادة معالجة السجل");
    } finally {
      setRetryingLogId(null);
    }
  };

  const selectedDevice = devices.find((d) => d.id === selectedDeviceId) ?? null;

  return (
    <div
      className="p-4 md:p-6 text-slate-100 h-full flex flex-col gap-5 overflow-y-auto"
      dir={isRtl ? "rtl" : "ltr"}
    >
      <SarayaPageHeader
        icon={<Cpu className="w-5 h-5" />}
        title={t("integration.title", "الربط والتكامل (LIS / PACS / ASTM / HL7)")}
        subtitle={t(
          "integration.desc",
          "إدارة أجهزة المختبر والأشعة ببروتوكولَي ASTM E1381/E1394 وHL7 v2، وربط الأكواد ومطابقة باركود العينات ومراقبة السجلات.",
        )}
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <div className="flex bg-slate-950 border border-slate-800 rounded-xl p-1">
              <button
                type="button"
                onClick={() => setActiveTab("DEVICES")}
                className={`px-3.5 py-1.5 rounded-lg text-xs font-bold transition cursor-pointer ${
                  activeTab === "DEVICES"
                    ? "bg-sky-600 text-slate-50 shadow-sm"
                    : "text-slate-400 hover:text-slate-200"
                }`}
              >
                {t("integration.devicesAndSettings", "الأجهزة والأكواد")}
              </button>
              <button
                type="button"
                onClick={() => setActiveTab("LOGS")}
                className={`px-3.5 py-1.5 rounded-lg text-xs font-bold transition cursor-pointer ${
                  activeTab === "LOGS"
                    ? "bg-sky-600 text-slate-50 shadow-sm"
                    : "text-slate-400 hover:text-slate-200"
                }`}
              >
                {t("integration.messageLogs", "سجل الرسائل")}
              </button>
              <button
                type="button"
                onClick={() => setActiveTab("PACS")}
                className={`px-3.5 py-1.5 rounded-lg text-xs font-bold transition cursor-pointer ${
                  activeTab === "PACS"
                    ? "bg-sky-600 text-slate-50 shadow-sm"
                    : "text-slate-400 hover:text-slate-200"
                }`}
              >
                محطات الأشعة وPACS
              </button>
              <button
                type="button"
                onClick={() => setActiveTab("MESSAGING")}
                className={`px-3.5 py-1.5 rounded-lg text-xs font-bold transition cursor-pointer ${
                  activeTab === "MESSAGING"
                    ? "bg-sky-600 text-slate-50 shadow-sm"
                    : "text-slate-400 hover:text-slate-200"
                }`}
              >
                الرسائل والإشعارات
              </button>
            </div>
            <button
              type="button"
              onClick={openCreateModal}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-xs font-bold text-slate-50 transition cursor-pointer"
            >
              <Plus className="w-4 h-4" />
              إضافة جهاز
            </button>
          </div>
        }
      />

      {/* KPI Strip */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <SarayaKpiCard
          label="إجمالي الأجهزة المعرفة"
          value={stats.totalDevices}
          subtext={`${stats.activeDevices} جهاز نشط`}
          accent="sky"
          icon={<Server className="w-5 h-5" />}
        />
        <SarayaKpiCard
          label="مستمع HL7 v2 (MLLP)"
          value={
            listenerStatus
              ? listenerStatus.listeners.hl7Listening
                ? `:${listenerStatus.listeners.hl7Port}`
                : "متوقف"
              : "—"
          }
          subtext={
            listenerStatus?.listeners.hl7Listening ? "قيد الاستماع" : "غير نشط"
          }
          accent={listenerStatus?.listeners.hl7Listening ? "emerald" : "amber"}
          icon={<Radio className="w-5 h-5" />}
        />
        <SarayaKpiCard
          label="مستمع ASTM E1381/E1394"
          value={
            listenerStatus
              ? listenerStatus.listeners.astmListening
                ? `:${listenerStatus.listeners.astmPort}`
                : "متوقف"
              : "—"
          }
          subtext={
            listenerStatus?.listeners.astmListening ? "قيد الاستماع" : "غير نشط"
          }
          accent={listenerStatus?.listeners.astmListening ? "teal" : "amber"}
          icon={<FlaskConical className="w-5 h-5" />}
        />
        <SarayaKpiCard
          label="الطابور الخارجي / السجلات الفاشلة"
          value={stats.queuePending}
          subtext={`${stats.failedLogs} سجل بحاجة لمراجعة`}
          accent={stats.failedLogs > 0 ? "rose" : "indigo"}
          icon={<Activity className="w-5 h-5" />}
        />
      </div>

      {activeTab === "DEVICES" && (
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-5 flex-1 min-h-0">
          {/* Devices list */}
          <div className="lg:col-span-1 bg-slate-900/80 border border-slate-800 rounded-xl p-4 flex flex-col gap-3">
            <div className="flex justify-between items-center border-b border-slate-800 pb-2.5">
              <h3 className="font-bold text-sm text-slate-100">
                {t("integration.knowledgeDevices", "الأجهزة المعرفة")}
              </h3>
              <span className="text-[11px] font-mono text-slate-400">
                {devices.length}
              </span>
            </div>

            <div className="flex-1 overflow-auto space-y-3">
              {devices.length === 0 && (
                <div className="text-center text-slate-400 text-xs py-10">
                  {t("integration.noDevicesAdded", "لا توجد أجهزة مضافة.")}
                </div>
              )}

              {devices.map((dev) => {
                const testRes = connectionResults[dev.id];
                const isSelected = selectedDeviceId === dev.id;
                return (
                  <div
                    key={dev.id}
                    onClick={() => setSelectedDeviceId(dev.id)}
                    className={`p-4 rounded-xl border cursor-pointer transition space-y-3 ${
                      isSelected
                        ? "bg-sky-500/10 border-sky-500/60 shadow-sm"
                        : "bg-slate-950/60 border-slate-800 hover:border-slate-700"
                    }`}
                  >
                    <div className="flex justify-between items-start gap-2">
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="font-bold text-sm text-slate-100 truncate">
                            {dev.name}
                          </span>
                          <span className="text-[10px] font-bold px-1.5 py-0.5 rounded border bg-slate-800 text-slate-300 border-slate-700">
                            {dev.type}
                          </span>
                        </div>
                        <div className="mt-1.5 flex flex-wrap items-center gap-2">
                          <span
                            className={`text-[10px] font-bold px-2 py-0.5 rounded-full border ${getProtocolBadgeClass(
                              dev.protocol || "HL7_V2",
                            )}`}
                          >
                            {PROTOCOL_LABELS[dev.protocol || "HL7_V2"]}
                          </span>
                          <SarayaLtrBadge className="text-[11px] text-slate-400">
                            {dev.ipAddress}:{dev.port}
                          </SarayaLtrBadge>
                        </div>
                      </div>

                      <span
                        className={`text-[10px] font-bold px-2 py-0.5 rounded-full border shrink-0 ${
                          dev.isActive
                            ? "bg-emerald-500/15 text-emerald-300 border-emerald-500/30"
                            : "bg-rose-500/15 text-rose-300 border-rose-500/30"
                        }`}
                      >
                        {dev.isActive ? "نشط" : "متوقف"}
                      </span>
                    </div>

                    {testRes && (
                      <div
                        className={`flex items-center gap-1.5 text-[11px] px-2.5 py-1.5 rounded-lg border ${
                          testRes.reachable
                            ? "bg-emerald-500/10 border-emerald-500/25 text-emerald-300"
                            : "bg-rose-500/10 border-rose-500/25 text-rose-300"
                        }`}
                      >
                        {testRes.reachable ? (
                          <>
                            <Wifi className="w-3.5 h-3.5 shrink-0" />
                            <span>متاح ({testRes.latencyMs}ms)</span>
                          </>
                        ) : (
                          <>
                            <WifiOff className="w-3.5 h-3.5 shrink-0" />
                            <span className="truncate">
                              غير متاح: {testRes.error}
                            </span>
                          </>
                        )}
                      </div>
                    )}

                    <div className="flex flex-wrap justify-between items-center gap-2 pt-2 border-t border-slate-800/70">
                      <span className="text-[11px] text-slate-400">
                        التحاليل المربوطة:{" "}
                        <strong className="font-mono text-slate-200">
                          {dev._count?.mappings ?? 0}
                        </strong>
                      </span>

                      <div className="flex items-center gap-1.5">
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            void handleTestConnection(dev);
                          }}
                          disabled={testingDeviceId === dev.id}
                          className="inline-flex items-center gap-1 text-[11px] px-2 py-1 rounded-lg bg-slate-800 hover:bg-slate-700 text-sky-300 transition cursor-pointer"
                          title="اختبار الاتصال TCP"
                        >
                          <Wifi className="w-3 h-3" />
                          اختبار
                        </button>
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            openSimulator(dev);
                          }}
                          className="inline-flex items-center gap-1 text-[11px] px-2 py-1 rounded-lg bg-slate-800 hover:bg-slate-700 text-emerald-300 transition cursor-pointer"
                          title="محاكاة رسالة واردة"
                        >
                          <Play className="w-3 h-3" />
                          محاكاة
                        </button>
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            openEditModal(dev);
                          }}
                          className="p-1.5 rounded-lg hover:bg-slate-800 text-slate-400 hover:text-sky-300 cursor-pointer"
                          aria-label="تعديل الجهاز"
                        >
                          <Pencil className="w-3.5 h-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            void handleDeleteDevice(dev.id);
                          }}
                          className="p-1.5 rounded-lg hover:bg-slate-800 text-slate-400 hover:text-rose-400 cursor-pointer"
                          aria-label="حذف الجهاز"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>

          {/* Code Mapping Panel */}
          <div className="lg:col-span-2 bg-slate-900/80 border border-slate-800 rounded-xl p-4 flex flex-col gap-4">
            {!selectedDevice ? (
              <div className="flex-1 flex flex-col items-center justify-center text-slate-400 gap-3 py-16">
                <div className="w-12 h-12 rounded-2xl border border-slate-800 bg-slate-950/60 flex items-center justify-center">
                  <Link2 className="w-6 h-6 text-slate-500" />
                </div>
                <div className="text-sm font-semibold">
                  اختر جهازًا من القائمة لإدارة ربط الأكواد وتشغيل الاختبارات
                </div>
              </div>
            ) : (
              <>
                <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800 pb-3">
                  <div>
                    <h3 className="font-bold text-sm text-slate-100 flex items-center gap-2">
                      <Link2 className="w-4 h-4 text-sky-400" />
                      <span>ربط أكواد التحاليل (Code Mapping)</span>
                      <span className="text-sky-400">
                        — {selectedDevice.name}
                      </span>
                    </h3>
                    <p className="text-[11px] text-slate-400 mt-0.5">
                      البروتوكول:{" "}
                      {PROTOCOL_LABELS[selectedDevice.protocol || "HL7_V2"]} •
                      تُوجَّه الطلبات تلقائيًا للجهاز المربوط بهذا الكود باستخدام
                      باركود العينة عند توفره.
                    </p>
                  </div>
                </div>

                <div className="grid grid-cols-1 md:grid-cols-12 gap-3 bg-slate-950/70 p-4 rounded-xl border border-slate-800 items-end">
                  <div className="md:col-span-6 space-y-1">
                    <span className="text-xs font-semibold text-slate-400 block">
                      التحليل في النظام
                    </span>
                    <SarayaFilterSelect
                      ariaLabel="التحليل في النظام"
                      value={newMapping.labTestId}
                      onChange={(val) =>
                        setNewMapping({ ...newMapping, labTestId: val })
                      }
                      placeholder="اختر التحليل..."
                      allLabel="-- اختر التحليل --"
                      options={labTests.map((lt) => ({
                        value: String(lt.id),
                        label: `${lt.name} (${lt.code})`,
                      }))}
                    />
                  </div>
                  <div className="md:col-span-4 space-y-1">
                    <label className="text-xs font-semibold text-slate-400 block">
                      كود الجهاز (Device Code)
                    </label>
                    <input
                      className="w-full bg-slate-900 border border-slate-700 rounded-xl px-3 py-2 text-xs font-mono text-slate-100 focus:border-sky-500 outline-none"
                      placeholder="مثال: GLU أو WBC"
                      dir="ltr"
                      value={newMapping.deviceCode}
                      onChange={(e) =>
                        setNewMapping({
                          ...newMapping,
                          deviceCode: e.target.value,
                        })
                      }
                    />
                  </div>
                  <div className="md:col-span-2">
                    <button
                      type="button"
                      onClick={() => void handleAddMapping()}
                      className="w-full bg-sky-600 hover:bg-sky-500 text-slate-50 px-4 py-2 rounded-xl text-xs font-bold transition cursor-pointer"
                    >
                      ربط
                    </button>
                  </div>
                </div>

                <div className="flex-1 overflow-auto rounded-xl border border-slate-800 bg-slate-950/30">
                  <table className="w-full text-sm text-right">
                    <thead className="text-slate-400 bg-slate-950/80 border-b border-slate-800 text-xs sticky top-0">
                      <tr>
                        <th className="p-3 font-semibold">التحليل (System)</th>
                        <th className="p-3 font-semibold">كود الجهاز (Device)</th>
                        <th className="p-3 w-24 text-center font-semibold">
                          إجراء
                        </th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-800/60">
                      {mappings.length === 0 && (
                        <tr>
                          <td
                            colSpan={3}
                            className="p-8 text-center text-slate-400 text-xs"
                          >
                            لا توجد أكواد مربوطة لهذا الجهاز بعد.
                          </td>
                        </tr>
                      )}
                      {mappings.map((m) => (
                        <tr
                          key={m.id}
                          className="hover:bg-slate-800/30 transition"
                        >
                          <td className="p-3 text-slate-100 font-semibold">
                            {m.labTest.name}
                            <SarayaLtrBadge className="text-[11px] text-slate-400 mr-2 bg-slate-900 border border-slate-800 px-1.5 py-0.5 rounded">
                              {m.labTest.code}
                            </SarayaLtrBadge>
                          </td>
                          <td className="p-3 font-mono text-emerald-400 font-bold">
                            {m.deviceTestCode}
                          </td>
                          <td className="p-3 text-center">
                            <button
                              type="button"
                              onClick={() => void handleDeleteMapping(m.id)}
                              className="text-rose-400 hover:text-rose-300 text-xs bg-rose-500/10 border border-rose-500/20 px-2.5 py-1 rounded-lg hover:bg-rose-500/20 cursor-pointer"
                            >
                              حذف
                            </button>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </>
            )}
          </div>
        </div>
      )}

      {activeTab === "LOGS" && (
        <div className="flex-1 flex flex-col gap-4 min-h-0">
          <div className="bg-slate-900/80 border border-slate-800 rounded-xl p-4 grid grid-cols-1 md:grid-cols-12 gap-3 items-end">
            <div className="md:col-span-4 space-y-1">
              <span className="text-xs font-semibold text-slate-400 block">
                تصفية حسب الجهاز
              </span>
              <SarayaFilterSelect
                ariaLabel="تصفية حسب الجهاز"
                value={logDeviceFilter}
                onChange={setLogDeviceFilter}
                placeholder="كل الأجهزة"
                allLabel="كل الأجهزة"
                options={devices.map((d) => ({
                  value: String(d.id),
                  label: `${d.name} (${PROTOCOL_LABELS[d.protocol || "HL7_V2"]})`,
                }))}
              />
            </div>
            <div className="md:col-span-4 space-y-1">
              <span className="text-xs font-semibold text-slate-400 block">
                تصفية حسب الحالة
              </span>
              <SarayaFilterSelect
                ariaLabel="تصفية حسب الحالة"
                value={logStatusFilter}
                onChange={setLogStatusFilter}
                placeholder="كل الحالات"
                allLabel="كل الحالات"
                options={[
                  { value: "SUCCESS", label: "SUCCESS" },
                  { value: "ERROR", label: "ERROR" },
                  { value: "PENDING", label: "PENDING" },
                  { value: "PROCESSING", label: "PROCESSING" },
                  { value: "SENT", label: "SENT" },
                  { value: "TIMEOUT", label: "TIMEOUT" },
                  { value: "REJECTED", label: "REJECTED" },
                ]}
              />
            </div>
            <div className="md:col-span-4 flex justify-end">
              <button
                type="button"
                onClick={() => void loadLogs()}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-xs font-bold text-slate-100 border border-slate-700 cursor-pointer"
              >
                <RefreshCw className="w-3.5 h-3.5" />
                تحديث السجلات
              </button>
            </div>
          </div>

          <div className="flex-1 bg-slate-900/80 rounded-xl border border-slate-800 overflow-auto">
            <table className="w-full text-xs text-right border-collapse">
              <thead className="text-slate-400 border-b border-slate-800 bg-slate-950/70 sticky top-0">
                <tr>
                  <th className="p-3 font-semibold whitespace-nowrap">الوقت</th>
                  <th className="p-3 font-semibold">الجهاز</th>
                  <th className="p-3 font-semibold">الاتجاه / النوع</th>
                  <th className="p-3 font-semibold">الحالة</th>
                  <th className="p-3 font-semibold">نتيجة المطابقة</th>
                  <th className="p-3 font-semibold">الرسالة / الخطأ</th>
                  <th className="p-3 font-semibold text-center">إجراء</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/60">
                {logs.length === 0 && (
                  <tr>
                    <td colSpan={7} className="p-8 text-center text-slate-400">
                      لا توجد سجلات مطابقة للفلاتر الحالية.
                    </td>
                  </tr>
                )}
                {logs.map((log) => (
                  <tr key={log.id} className="hover:bg-slate-800/30 transition">
                    <td className="p-3 text-slate-300 font-mono whitespace-nowrap">
                      {new Date(log.createdAt).toLocaleString("ar-LY-u-nu-latn")}
                    </td>
                    <td className="p-3 text-sky-300 font-bold whitespace-nowrap">
                      {log.device.name}
                    </td>
                    <td className="p-3 whitespace-nowrap">
                      <span
                        className={`px-2 py-0.5 rounded-full border text-[10px] font-bold ${
                          log.direction === "INBOUND"
                            ? "bg-emerald-500/15 text-emerald-300 border-emerald-500/30"
                            : "bg-sky-500/15 text-sky-300 border-sky-500/30"
                        }`}
                      >
                        {log.direction}
                      </span>{" "}
                      <span className="font-mono text-slate-300 mr-1">
                        {log.messageType}
                      </span>
                    </td>
                    <td className="p-3 whitespace-nowrap">
                      <span
                        className={`px-2 py-0.5 rounded-full border text-[10px] font-bold ${getStatusBadgeClass(
                          log.status,
                        )}`}
                      >
                        {log.status}
                      </span>
                    </td>
                    <td className="p-3 text-[11px] text-slate-300 whitespace-nowrap">
                      {log.parsedData?.matchedOrderId ? (
                        <div className="space-y-0.5">
                          <div>طلب #{log.parsedData.matchedOrderId}</div>
                          {log.parsedData.matchedSpecimenBarcode && (
                            <div className="font-mono text-emerald-300">
                              {log.parsedData.matchedSpecimenBarcode}
                            </div>
                          )}
                          {(log.parsedData.criticalAlertsCount ?? 0) > 0 && (
                            <div className="text-rose-300 font-bold">
                              {log.parsedData.criticalAlertsCount} تنبيه حرج
                            </div>
                          )}
                        </div>
                      ) : (
                        "—"
                      )}
                    </td>
                    <td className="p-3 max-w-md">
                      {log.errorMessage && (
                        <div className="text-rose-400 font-semibold mb-1">
                          {log.errorMessage}
                        </div>
                      )}
                      <div
                        dir="ltr"
                        className="font-mono text-[11px] text-slate-400 break-all line-clamp-2"
                      >
                        {log.rawMessage.replace(/\r/g, "↵ ")}
                      </div>
                    </td>
                    <td className="p-3 text-center whitespace-nowrap">
                      {log.direction === "INBOUND" &&
                        ["ERROR", "TIMEOUT", "REJECTED"].includes(
                          log.status,
                        ) && (
                          <button
                            type="button"
                            onClick={() => void handleRetryLog(log.id)}
                            disabled={retryingLogId === log.id}
                            className="inline-flex items-center gap-1 text-[11px] px-2.5 py-1 rounded-lg bg-amber-500/15 hover:bg-amber-500/25 border border-amber-500/30 text-amber-300 font-bold cursor-pointer"
                          >
                            <RotateCcw className="w-3 h-3" />
                            إعادة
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

      {activeTab === "PACS" && (
        <div className="space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
            <SarayaKpiCard
              label="حالة أرشيف Orthanc PACS"
              value={
                pacsHealth
                  ? pacsHealth.reachable
                    ? "متصل"
                    : pacsHealth.configured
                      ? "غير متاح"
                      : "غير مهيأ"
                  : "—"
              }
              subtext={
                pacsHealth?.reachable
                  ? `الاستجابة: ${pacsHealth.latencyMs}ms`
                  : pacsHealth?.error
              }
              accent={pacsHealth?.reachable ? "emerald" : "amber"}
              icon={
                pacsHealth?.reachable ? (
                  <Wifi className="w-5 h-5" />
                ) : (
                  <WifiOff className="w-5 h-5" />
                )
              }
            />
            <SarayaKpiCard
              label="إصدار Orthanc / AET"
              value={pacsHealth?.orthancVersion ?? "—"}
              subtext={`AET: ${pacsHealth?.dicomAet ?? "—"}`}
              accent="sky"
              icon={<Server className="w-5 h-5" />}
            />
            <SarayaKpiCard
              label="المحطات النشطة"
              value={pacsHealth?.activeStationsCount ?? 0}
              accent="teal"
              icon={<Radio className="w-5 h-5" />}
            />
            <SarayaKpiCard
              label="طلبات MWL بانتظار الصور"
              value={pacsHealth?.pendingMwlCount ?? 0}
              accent="indigo"
              icon={<Activity className="w-5 h-5" />}
            />
          </div>

          <div className="rounded-xl border border-slate-800 bg-slate-900/80 p-4 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="text-sm font-bold text-slate-100">
                إدارة محطات الأشعة (DICOM Modality Stations / AE Title)
              </h3>
              <button
                type="button"
                onClick={() => void loadPacs()}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-xs font-bold text-slate-200 cursor-pointer"
              >
                <RefreshCw className="w-3.5 h-3.5" />
                تحديث
              </button>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-12 gap-3 bg-slate-950/70 p-3.5 rounded-xl border border-slate-800 items-end">
              <div className="md:col-span-3 space-y-1">
                <label className="text-[11px] font-semibold text-slate-400 block">
                  AE Title
                </label>
                <input
                  dir="ltr"
                  value={newStation.stationAet}
                  onChange={(e) =>
                    setNewStation({ ...newStation, stationAet: e.target.value })
                  }
                  placeholder="SARAYA_CT1"
                  className="w-full bg-slate-900 border border-slate-700 rounded-lg px-3 py-2 text-xs font-mono text-slate-100"
                />
              </div>
              <div className="md:col-span-3 space-y-1">
                <label className="text-[11px] font-semibold text-slate-400 block">
                  اسم المحطة
                </label>
                <input
                  value={newStation.stationName}
                  onChange={(e) =>
                    setNewStation({
                      ...newStation,
                      stationName: e.target.value,
                    })
                  }
                  placeholder="جهاز الأشعة المقطعية 1"
                  className="w-full bg-slate-900 border border-slate-700 rounded-lg px-3 py-2 text-xs text-slate-100"
                />
              </div>
              <div className="md:col-span-2 space-y-1">
                <label className="text-[11px] font-semibold text-slate-400 block">
                  Modality
                </label>
                <select
                  value={newStation.modality}
                  onChange={(e) =>
                    setNewStation({ ...newStation, modality: e.target.value })
                  }
                  className="w-full bg-slate-900 border border-slate-700 rounded-lg px-3 py-2 text-xs text-slate-100"
                >
                  {["CR", "DX", "CT", "MR", "US", "MG", "RF", "XA", "NM", "PT", "DXA", "OT"].map(
                    (m) => (
                      <option key={m} value={m}>
                        {m}
                      </option>
                    ),
                  )}
                </select>
              </div>
              <div className="md:col-span-2 space-y-1">
                <label className="text-[11px] font-semibold text-slate-400 block">
                  الموقع / الغرفة
                </label>
                <input
                  value={newStation.roomLocation}
                  onChange={(e) =>
                    setNewStation({
                      ...newStation,
                      roomLocation: e.target.value,
                    })
                  }
                  placeholder="الطابق الأول"
                  className="w-full bg-slate-900 border border-slate-700 rounded-lg px-3 py-2 text-xs text-slate-100"
                />
              </div>
              <div className="md:col-span-2">
                <button
                  type="button"
                  onClick={() => void handleCreateStation()}
                  className="w-full px-3 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-xs font-bold text-slate-50 cursor-pointer"
                >
                  إضافة محطة
                </button>
              </div>
            </div>

            <div className="overflow-x-auto rounded-xl border border-slate-800">
              <table className="w-full text-xs text-right">
                <thead className="bg-slate-950/70 border-b border-slate-800 text-slate-400">
                  <tr>
                    <th className="p-3 font-semibold">AE Title</th>
                    <th className="p-3 font-semibold">اسم المحطة</th>
                    <th className="p-3 font-semibold text-center">Modality</th>
                    <th className="p-3 font-semibold">الموقع</th>
                    <th className="p-3 font-semibold text-center">الحالة</th>
                    <th className="p-3 font-semibold text-center">إجراء</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800/60">
                  {stations.length === 0 && (
                    <tr>
                      <td
                        colSpan={6}
                        className="p-8 text-center text-slate-400"
                      >
                        لا توجد محطات أشعة مسجلة.
                      </td>
                    </tr>
                  )}
                  {stations.map((st) => (
                    <tr key={st.id} className="hover:bg-slate-800/30">
                      <td className="p-3 font-mono font-bold text-sky-300">
                        {st.stationAet}
                      </td>
                      <td className="p-3 font-semibold text-slate-100">
                        {st.stationName}
                      </td>
                      <td className="p-3 text-center font-mono">
                        {st.modality}
                      </td>
                      <td className="p-3 text-slate-400">
                        {st.roomLocation || "—"}
                      </td>
                      <td className="p-3 text-center">
                        <span
                          className={`px-2 py-0.5 rounded-full border text-[10px] font-bold ${
                            st.isActive
                              ? "bg-emerald-500/15 text-emerald-300 border-emerald-500/30"
                              : "bg-rose-500/15 text-rose-300 border-rose-500/30"
                          }`}
                        >
                          {st.isActive ? "نشطة" : "معطلة"}
                        </span>
                      </td>
                      <td className="p-3 text-center">
                        <button
                          type="button"
                          onClick={() =>
                            void handleToggleStation(st.id, st.isActive)
                          }
                          className="px-2.5 py-1 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 font-bold cursor-pointer"
                        >
                          {st.isActive ? "تعطيل" : "تفعيل"}
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {activeTab === "MESSAGING" && <MessagingHubTab />}

      {/* Device Create/Edit Modal */}
      {showDeviceModal && (
        <div className="fixed inset-0 bg-black/75 flex items-center justify-center z-50 p-4 backdrop-blur-sm">
          <div className="bg-slate-950 border border-slate-700 rounded-2xl p-6 w-full max-w-md space-y-4 shadow-2xl">
            <div className="flex items-center justify-between">
              <h3 className="font-bold text-base text-slate-100">
                {editingDevice ? "تعديل بيانات الجهاز" : "إضافة جهاز جديد"}
              </h3>
              <button
                type="button"
                onClick={() => setShowDeviceModal(false)}
                className="p-1 rounded-lg hover:bg-slate-800 text-slate-400 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="space-y-3">
              <div>
                <label className="text-xs font-semibold text-slate-400 block mb-1">
                  اسم الجهاز
                </label>
                <input
                  className="w-full bg-slate-900 border border-slate-700 rounded-xl px-3 py-2 text-sm text-slate-100 focus:border-sky-500 outline-none"
                  placeholder="مثال: Cobas 6000 أو Mindray BC-5000"
                  value={deviceForm.name}
                  onChange={(e) =>
                    setDeviceForm({ ...deviceForm, name: e.target.value })
                  }
                />
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="text-xs font-semibold text-slate-400 block mb-1">
                    النوع
                  </label>
                  <select
                    className="w-full bg-slate-900 border border-slate-700 rounded-xl px-3 py-2 text-sm text-slate-100 focus:border-sky-500 outline-none"
                    value={deviceForm.type}
                    onChange={(e) =>
                      setDeviceForm({
                        ...deviceForm,
                        type: e.target.value as DeviceType,
                      })
                    }
                  >
                    <option value="LAB">مختبر (LAB)</option>
                    <option value="RADIOLOGY">أشعة (RADIOLOGY)</option>
                  </select>
                </div>

                <div>
                  <label className="text-xs font-semibold text-slate-400 block mb-1">
                    البروتوكول
                  </label>
                  <select
                    aria-label="البروتوكول"
                    className="w-full bg-slate-900 border border-slate-700 rounded-xl px-3 py-2 text-sm text-slate-100 focus:border-sky-500 outline-none"
                    value={deviceForm.protocol}
                    onChange={(e) => {
                      const nextProto = e.target.value as IntegrationProtocol;
                      setDeviceForm({
                        ...deviceForm,
                        protocol: nextProto,
                        port:
                          editingDevice !== null
                            ? deviceForm.port
                            : nextProto === "ASTM_E1394"
                              ? 6662
                              : nextProto === "HL7_V2"
                                ? 6661
                                : deviceForm.port,
                      });
                    }}
                  >
                    <option value="ASTM_E1394">ASTM E1381/E1394</option>
                    <option value="HL7_V2">HL7 v2 (MLLP)</option>
                    <option value="DICOM">DICOM</option>
                    <option value="API_JSON">API JSON</option>
                  </select>
                </div>
              </div>

              <div className="flex gap-3">
                <div className="flex-1">
                  <label className="text-xs font-semibold text-slate-400 block mb-1">
                    IP Address
                  </label>
                  <input
                    dir="ltr"
                    className="w-full bg-slate-900 border border-slate-700 rounded-xl px-3 py-2 text-sm font-mono text-center text-slate-100 focus:border-sky-500 outline-none"
                    placeholder="127.0.0.1"
                    value={deviceForm.ipAddress}
                    onChange={(e) =>
                      setDeviceForm({
                        ...deviceForm,
                        ipAddress: e.target.value,
                      })
                    }
                  />
                </div>
                <div className="w-28">
                  <label className="text-xs font-semibold text-slate-400 block mb-1">
                    Port
                  </label>
                  <input
                    dir="ltr"
                    type="number"
                    className="w-full bg-slate-900 border border-slate-700 rounded-xl px-3 py-2 text-sm font-mono text-center text-slate-100 focus:border-sky-500 outline-none"
                    value={deviceForm.port}
                    onChange={(e) =>
                      setDeviceForm({
                        ...deviceForm,
                        port: Number(e.target.value),
                      })
                    }
                  />
                </div>
              </div>

              <label className="flex items-center gap-2 pt-1 cursor-pointer">
                <input
                  type="checkbox"
                  checked={deviceForm.isActive}
                  onChange={(e) =>
                    setDeviceForm({ ...deviceForm, isActive: e.target.checked })
                  }
                  className="w-4 h-4 rounded"
                />
                <span className="text-sm text-slate-300">
                  الجهاز نشط (Active)
                </span>
              </label>
            </div>

            <div className="flex justify-end gap-2 pt-3 border-t border-slate-800">
              <button
                type="button"
                onClick={() => setShowDeviceModal(false)}
                className="px-4 py-2 bg-slate-800 hover:bg-slate-700 text-slate-200 rounded-xl text-xs font-bold cursor-pointer"
              >
                إلغاء
              </button>
              <button
                type="button"
                onClick={() => void handleSaveDevice()}
                className="px-5 py-2 bg-emerald-600 hover:bg-emerald-500 text-slate-50 rounded-xl text-xs font-bold cursor-pointer"
              >
                حفظ
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Simulator Modal */}
      {simDevice && (
        <div className="fixed inset-0 bg-black/75 flex items-center justify-center z-50 p-4 backdrop-blur-sm">
          <div className="bg-slate-950 border border-slate-700 rounded-2xl p-6 w-full max-w-2xl space-y-4 shadow-2xl">
            <div className="flex items-center justify-between">
              <div>
                <h3 className="font-bold text-base text-slate-100">
                  محاكاة رسالة واردة — {simDevice.name}
                </h3>
                <p className="text-xs text-slate-400 mt-0.5">
                  لاختبار مطابقة باركود العينة وتحويل القيم وفحص التنبيهات الحرجة
                  (CDSS) دون انتظار جهاز فعلي.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setSimDevice(null)}
                className="p-1 rounded-lg hover:bg-slate-800 text-slate-400 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                onClick={() => {
                  setSimProtocol("ASTM_E1394");
                  setSimMessage(SAMPLE_ASTM_MESSAGE);
                }}
                className={`px-3 py-1.5 rounded-lg text-xs font-bold border cursor-pointer ${
                  simProtocol === "ASTM_E1394"
                    ? "bg-emerald-500/20 border-emerald-500/40 text-emerald-300"
                    : "bg-slate-900 border-slate-700 text-slate-300"
                }`}
              >
                قالب ASTM E1394
              </button>
              <button
                type="button"
                onClick={() => {
                  setSimProtocol("HL7_V2");
                  setSimMessage(SAMPLE_HL7_MESSAGE);
                }}
                className={`px-3 py-1.5 rounded-lg text-xs font-bold border cursor-pointer ${
                  simProtocol === "HL7_V2"
                    ? "bg-sky-500/20 border-sky-500/40 text-sky-300"
                    : "bg-slate-900 border-slate-700 text-slate-300"
                }`}
              >
                قالب HL7 v2 ORU^R01
              </button>
            </div>

            <textarea
              dir="ltr"
              rows={8}
              value={simMessage}
              onChange={(e) => setSimMessage(e.target.value)}
              className="w-full rounded-xl bg-slate-900 border border-slate-700 p-3 font-mono text-xs text-slate-100 focus:border-sky-500 outline-none"
            />

            {simResult && (
              <div
                className={`rounded-xl border p-3 text-xs space-y-1 ${
                  simResult.status === "SUCCESS"
                    ? "bg-emerald-500/10 border-emerald-500/30 text-emerald-200"
                    : "bg-rose-500/10 border-rose-500/30 text-rose-200"
                }`}
              >
                <div className="font-bold flex items-center gap-1.5">
                  <CheckCircle2 className="w-4 h-4" />
                  <span>الحالة: {simResult.status}</span>
                </div>
                {simResult.errorMessage && <div>{simResult.errorMessage}</div>}
                {simResult.parsedData && (
                  <div className="text-[11px] opacity-90">
                    طلب #{simResult.parsedData.matchedOrderId ?? "—"} • باركود:{" "}
                    {simResult.parsedData.matchedSpecimenBarcode ?? "—"} • نتائج
                    مرحّلة: {simResult.parsedData.stagedCount ?? 0} • تنبيهات
                    حرجة: {simResult.parsedData.criticalAlertsCount ?? 0}
                  </div>
                )}
              </div>
            )}

            <div className="flex justify-end gap-2 pt-2 border-t border-slate-800">
              <button
                type="button"
                onClick={() => setSimDevice(null)}
                className="px-4 py-2 bg-slate-800 hover:bg-slate-700 text-slate-200 rounded-xl text-xs font-bold cursor-pointer"
              >
                إغلاق
              </button>
              <button
                type="button"
                onClick={() => void handleRunSimulation()}
                disabled={simBusy || !simMessage.trim()}
                className="inline-flex items-center gap-1.5 px-5 py-2 bg-emerald-600 hover:bg-emerald-500 text-slate-50 rounded-xl text-xs font-bold disabled:opacity-50 cursor-pointer"
              >
                <Play className="w-3.5 h-3.5" />
                {simBusy ? "جارِ المعالجة..." : "تشغيل المحاكاة"}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
