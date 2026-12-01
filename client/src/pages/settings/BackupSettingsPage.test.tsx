import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { createInstance } from "i18next";
import { I18nextProvider } from "react-i18next";
import { beforeEach, expect, it, vi } from "vitest";
import ar from "../../locales/ar.json";
import BackupSettingsPage from "./BackupSettingsPage";

const mocks = vi.hoisted(() => ({
  get: vi.fn(),
  post: vi.fn(),
  delete: vi.fn(),
  info: vi.fn(),
  success: vi.fn(),
  error: vi.fn(),
}));
vi.mock("../../api/apiClient", () => ({
  apiClient: { get: mocks.get, post: mocks.post, delete: mocks.delete },
}));
vi.mock("sonner", () => ({
  toast: { info: mocks.info, success: mocks.success, error: mocks.error },
}));

beforeEach(() => {
  vi.resetAllMocks();
  mockBackupQueries({ status: "unknown" });
});

function mockBackupQueries(
  worker: {
    status: "idle" | "unknown";
    lastOperation?: "backup";
    lastResult?: "error";
  },
  options?: {
    backups?: Array<Record<string, unknown>>;
    health?: Record<string, unknown>;
  },
) {
  mocks.get.mockImplementation(async (url: string) => {
    if (url === "/backup/status") return { data: worker };
    if (url === "/backup/auto-path")
      return {
        data: {
          autoBackupEnabled: true,
          scheduleFrequency: "DAILY",
          scheduleTime: "02:00",
          retentionDays: 30,
          maxBackupCount: 30,
          minBackupCount: 3,
          retentionPolicyMode: "BOTH",
          rpoTargetHours: 24,
          rtoTargetMinutes: 120,
          verifyAfterBackup: true,
          includeUploads: true,
          preRestoreSafetyBackup: true,
          autoBackupPath: "/backups",
          secondaryPath: null,
          dualBackupEnabled: false,
        },
      };
    if (url === "/backup" && options?.backups) return { data: options.backups };
    if (url === "/backup/health" && options?.health)
      return { data: options.health };
    return { data: [] };
  });
}

async function renderPage() {
  const i18n = createInstance();
  await i18n.init({
    lng: "ar",
    resources: { ar: { translation: ar } },
    interpolation: { escapeValue: false },
  });
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    <QueryClientProvider client={client}>
      <I18nextProvider i18n={i18n}>
        <BackupSettingsPage />
      </I18nextProvider>
    </QueryClientProvider>,
  );
}

async function scanBackups() {
  const button = screen.getByRole("button", { name: "بحث في الأقراص" });
  await waitFor(() => expect(button).toBeEnabled());
  fireEvent.click(button);
}

it("shows a clean empty state and does not queue when there is no worker status", async () => {
  mocks.post.mockResolvedValue({ data: [] });
  await renderPage();
  expect(
    await screen.findByText("خدمة النسخ الاحتياطي غير متاحة حاليًا."),
  ).toBeInTheDocument();
  expect(
    screen.getByText(/لا توجد نسخ احتياطية في مواقع التخزين المتاحة/),
  ).toBeInTheDocument();
  expect(
    screen.getByRole("button", { name: /نسخ احتياطي فور/ }),
  ).toBeDisabled();
  await scanBackups();
  await waitFor(() =>
    expect(mocks.info).toHaveBeenCalledWith("لم يعثر البحث على نسخ احتياطية."),
  );
});

it("interpolates the actual number of discovered backups", async () => {
  mocks.post.mockResolvedValue({
    data: [
      {
        filename: "saraya_backup_2026-11-30_18-00-00.sql.gz",
        size: 2048,
        createdAt: "2026-11-30T18:00:00Z",
        storagePath: "/backups",
      },
    ],
  });
  await renderPage();
  await scanBackups();
  await waitFor(() =>
    expect(mocks.success).toHaveBeenCalledWith(
      "عدد النسخ الاحتياطية التي عُثر عليها: 1",
    ),
  );
  expect(
    await screen.findByText("saraya_backup_2026-11-30_18-00-00.sql.gz"),
  ).toBeInTheDocument();
});

it("sends the selected path and acknowledges the request before the worker finishes", async () => {
  mockBackupQueries({ status: "idle" });
  mocks.post.mockResolvedValue({ data: {} });
  await renderPage();
  const button = screen.getByRole("button", { name: /نسخ احتياطي فور/ });
  await waitFor(() => expect(button).toBeEnabled());
  fireEvent.click(button);
  await waitFor(() => {
    expect(mocks.post).toHaveBeenCalledWith("/backup", {
      targetPath: "/backups",
    });
    expect(mocks.success).toHaveBeenCalledWith("أُرسل طلب النسخ إلى /backups");
  });
});

it("reports a failed backup without disabling future attempts", async () => {
  mockBackupQueries({
    status: "idle",
    lastOperation: "backup",
    lastResult: "error",
  });
  await renderPage();
  const alerts = await screen.findAllByText("فشلت آخر عملية نسخ احتياطي.");
  expect(alerts.length).toBeGreaterThanOrEqual(1);
  expect(screen.getByRole("button", { name: /نسخ احتياطي فور/ })).toBeEnabled();
});

it("renders RPO breach banner when health indicates non-compliance", async () => {
  mockBackupQueries(
    { status: "idle" },
    {
      health: {
        workerStatus: "idle",
        workerHealthy: true,
        rpoTargetHours: 12,
        rpoCompliant: false,
        rtoTargetMinutes: 90,
        autoBackupEnabled: true,
        totalBackupsCount: 1,
        totalBackupsBytes: 4096,
      },
    },
  );
  await renderPage();
  expect(
    await screen.findByText(/تجاوز هدف نقطة الاستعادة \(RPO: 12 ساعة\)/),
  ).toBeInTheDocument();
});

it("allows updating schedule & retention policy and saving via POST /backup/config", async () => {
  mockBackupQueries({ status: "idle" });
  mocks.post.mockResolvedValue({ data: {} });
  await renderPage();

  fireEvent.click(screen.getByRole("tab", { name: /الجدولة والاحتفاظ/ }));

  const timeInput = await screen.findByLabelText("وقت التنفيذ الأساسي");
  fireEvent.change(timeInput, { target: { value: "03:30" } });

  const retentionInput = screen.getByLabelText("مدة الاحتفاظ (بالأيام)");
  fireEvent.change(retentionInput, { target: { value: "45" } });

  const maxCountInput = screen.getByLabelText("الحد الأقصى للنسخ المحفوظة");
  fireEvent.change(maxCountInput, { target: { value: "20" } });

  const saveBtn = screen.getByRole("button", { name: /حفظ الإعدادات/ });
  expect(saveBtn).toBeEnabled();
  fireEvent.click(saveBtn);

  await waitFor(() => {
    expect(mocks.post).toHaveBeenCalledWith(
      "/backup/config",
      expect.objectContaining({
        scheduleTime: "03:30",
        retentionDays: 45,
        maxBackupCount: 20,
      }),
    );
  });
});

it("supports integrity verification and requires RESTORE confirmation in modal", async () => {
  const sampleFile = "saraya_backup_2026-12-01_10-00-00.sql.gz";
  mockBackupQueries(
    { status: "idle" },
    {
      backups: [
        {
          filename: sampleFile,
          size: 4096,
          createdAt: "2026-12-01T10:00:00Z",
          storagePath: "/backups",
          hasSha256File: true,
          hasUploadsArchive: true,
        },
      ],
    },
  );
  mocks.post.mockResolvedValue({ data: { message: "ok" } });
  await renderPage();

  const verifyBtn = await screen.findByRole("button", {
    name: `فحص السلامة ${sampleFile}`,
  });
  await waitFor(() => expect(verifyBtn).toBeEnabled());
  fireEvent.click(verifyBtn);

  await waitFor(() => {
    expect(mocks.post).toHaveBeenCalledWith(`/backup/${sampleFile}/verify`, {
      storagePath: "/backups",
    });
  });

  const restoreBtn = screen.getByRole("button", {
    name: `استعادة (Restore) ${sampleFile}`,
  });
  fireEvent.click(restoreBtn);

  const confirmSubmit = await screen.findByRole("button", {
    name: "تأكيد الاستعادة الآن",
  });
  expect(confirmSubmit).toBeDisabled();

  const confirmInput = screen.getByLabelText(/للتأكيد، اكتب RESTORE/);
  fireEvent.change(confirmInput, { target: { value: "RESTORE" } });
  expect(confirmSubmit).toBeEnabled();
  fireEvent.click(confirmSubmit);

  await waitFor(() => {
    expect(mocks.post).toHaveBeenCalledWith(`/backup/${sampleFile}/restore`, {
      storagePath: "/backups",
      preRestoreBackup: true,
      confirmText: "RESTORE",
    });
  });
});
