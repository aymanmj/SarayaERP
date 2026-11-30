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
  info: vi.fn(),
  success: vi.fn(),
}));
vi.mock("../../api/apiClient", () => ({
  apiClient: { get: mocks.get, post: mocks.post },
}));
vi.mock("sonner", () => ({
  toast: { info: mocks.info, success: mocks.success, error: vi.fn() },
}));

beforeEach(() => {
  vi.resetAllMocks();
  mockBackupQueries({ status: "unknown" });
});

function mockBackupQueries(worker: { status: "idle" | "unknown"; lastOperation?: "backup"; lastResult?: "error" }) {
  mocks.get.mockImplementation(async (url: string) => {
    if (url === "/backup/status") return { data: worker };
    if (url === "/backup/auto-path")
      return {
        data: {
          autoBackupPath: "/backups",
          secondaryPath: null,
          dualBackupEnabled: false,
        },
      };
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
  expect(await screen.findByText("saraya_backup_2026-11-30_18-00-00.sql.gz"))
    .toBeInTheDocument();
});

it("sends the selected path and acknowledges the request before the worker finishes", async () => {
  mockBackupQueries({ status: "idle" });
  mocks.post.mockResolvedValue({ data: {} });
  await renderPage();
  const button = screen.getByRole("button", { name: /نسخ احتياطي فور/ });
  await waitFor(() => expect(button).toBeEnabled());
  fireEvent.click(button);
  await waitFor(() => {
    expect(mocks.post).toHaveBeenCalledWith("/backup", { targetPath: "/backups" });
    expect(mocks.success).toHaveBeenCalledWith("أُرسل طلب النسخ إلى /backups");
  });
});

it("reports a failed backup without disabling future attempts", async () => {
  mockBackupQueries({ status: "idle", lastOperation: "backup", lastResult: "error" });
  await renderPage();
  expect(await screen.findByText("فشلت آخر عملية نسخ احتياطي.")).toBeInTheDocument();
  expect(screen.getByRole("button", { name: /نسخ احتياطي فور/ })).toBeEnabled();
});
