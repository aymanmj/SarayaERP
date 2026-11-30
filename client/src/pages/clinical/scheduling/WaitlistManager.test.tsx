import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import WaitlistManager from "./WaitlistManager";

const mocks = vi.hoisted(() => ({
  get: vi.fn(),
  post: vi.fn(),
  list: vi.fn(),
  resources: vi.fn(),
  join: vi.fn(),
}));
vi.mock("../../../api/apiClient", () => ({
  apiClient: { get: mocks.get, post: mocks.post },
}));
vi.mock("../../../api/clinicalServices", () => ({
  clinicalServices: {
    getWaitlist: mocks.list,
    getResources: mocks.resources,
    joinWaitlist: mocks.join,
  },
}));
vi.mock("../../../stores/authStore", () => ({
  useAuthStore: () => ({ user: { id: 1, hospitalId: 7 } }),
}));
vi.mock("../../../hooks/useAuth", () => ({
  useAuth: () => ({ hasPermission: () => true }),
}));
vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (_key: string, fallback: string | { defaultValue: string }) =>
      typeof fallback === "string" ? fallback : fallback.defaultValue,
    i18n: { dir: () => "rtl", language: "ar" },
  }),
}));

function openWaitlist() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <WaitlistManager />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

describe("Waitlist staff follow-up", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    mocks.list.mockResolvedValue([]);
    mocks.resources.mockResolvedValue([]);
    mocks.join.mockResolvedValue({});
  });

  it("requires a named patient selection when the search returns multiple records", async () => {
    mocks.resources.mockResolvedValue([
      { id: 12, name: "مورد اختبار", type: "ROOM" },
    ]);
    mocks.get.mockResolvedValue({
      data: [
        { id: 10, fullName: "مريض اختبار", mrn: "SYN-10" },
        { id: 11, fullName: "مريض اختبار", mrn: "SYN-11" },
      ],
    });
    openWaitlist();
    fireEvent.click(screen.getByRole("button", { name: "إضافة مريض" }));
    fireEvent.change(
      screen.getByPlaceholderText("الاسم، رقم الملف، أو الهاتف..."),
      { target: { value: "اختبار" } },
    );
    fireEvent.click(screen.getByRole("button", { name: "بحث" }));
    const second = await screen.findByRole("button", { name: /SYN-11/ });
    fireEvent.change(screen.getByLabelText("المورد المطلوب"), {
      target: { value: "12" },
    });
    expect(
      screen.getByRole("button", { name: "إضافة للقائمة" }),
    ).toBeDisabled();
    fireEvent.click(second);
    fireEvent.click(screen.getByRole("button", { name: "إضافة للقائمة" }));
    await waitFor(() =>
      expect(mocks.join).toHaveBeenCalledWith(
        expect.objectContaining({ patientId: 11 }),
      ),
    );
    expect(mocks.join.mock.calls[0][0]).not.toHaveProperty("hospitalId");
  });

  it("leaves an unconfirmed entry visible and only displays the server-confirmed notification", async () => {
    const entry = {
      id: 45,
      patientId: 11,
      status: "FOLLOW_UP_REQUIRED",
      priority: 1,
      createdAt: "2026-11-30T10:00:00.000Z",
      patient: { id: 11, fullName: "مريض اختبار", mrn: "SYN-11" },
      followUpBooking: {
        id: 32,
        scheduledStart: "2026-12-01T10:00:00.000Z",
        resource: { name: "مورد اختبار" },
      },
    };
    mocks.list.mockResolvedValue([entry]);
    mocks.post
      .mockRejectedValueOnce(new Error("request failed"))
      .mockImplementationOnce(() => {
        mocks.list.mockResolvedValue([{ ...entry, status: "NOTIFIED" }]);
        return Promise.resolve({});
      });
    openWaitlist();
    expect(await screen.findByText("يتطلب متابعة")).toBeInTheDocument();
    fireEvent.click(
      screen.getByRole("button", { name: "توثيق تواصل تم بالفعل" }),
    );
    const confirm = screen.getByRole("button", { name: "تأكيد تسجيل التواصل" });
    expect(confirm).toBeDisabled();
    fireEvent.change(screen.getByLabelText("قناة التواصل"), {
      target: { value: "PHONE" },
    });
    fireEvent.change(screen.getByLabelText("مرجع التواصل المنفذ"), {
      target: { value: "SYN-CONTACT" },
    });
    fireEvent.click(confirm);
    await waitFor(() => expect(confirm).toBeEnabled());
    expect(screen.getByText("يتطلب متابعة")).toBeInTheDocument();
    fireEvent.click(confirm);
    expect(await screen.findByText("تم الإشعار")).toBeInTheDocument();
    expect(mocks.post).toHaveBeenCalledWith(
      "/clinical/scheduling/waitlist/45/confirm-contact",
      { channel: "PHONE", reference: "SYN-CONTACT" },
    );
  });
});
