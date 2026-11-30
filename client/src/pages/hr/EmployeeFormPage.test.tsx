import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { Link, MemoryRouter, Route, Routes } from "react-router-dom";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { apiClient } from "../../api/apiClient";
import EmployeeFormPage from "./EmployeeFormPage";

vi.mock("../../api/apiClient", () => ({
  apiClient: { get: vi.fn(), patch: vi.fn(), post: vi.fn() },
}));

const employee = {
  id: 12, employeeNo: "EMP-012", fullName: "سلمى حسن", firstNameAr: "سلمى",
  lastNameAr: "حسن", firstNameEn: "Salma", annualLeaveBalance: 0, hireDate: "2024-01-01T00:00:00.000Z",
};
const path = "/hr/employees/12";
const readEmployee = vi.fn();

beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(apiClient.get).mockImplementation(async (url, config) => {
    if (/\/hr\/employees\/\d+$/.test(url)) {
      expect(config?.params).toEqual({ bypassLocalize: true });
      return { data: await readEmployee(url) };
    }
    return { data: url.endsWith("/config") ? {} : [] };
  });
});
afterEach(cleanup);

function openPage(url = path + "/edit") {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[url]}>
        <Link to="/hr/employees/23/edit">الموظف التالي</Link>
        <Routes>
          <Route path="/hr/employees/:id/edit" element={<EmployeeFormPage />} />
          <Route path="/hr/employees/new" element={<EmployeeFormPage />} />
          <Route path="/hr/employees/:id" element={<p>الملف المحفوظ</p>} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
  return client;
}

it("waits for editable fields, retains a draft on refresh and patches only changes on the selected record", async () => {
  let finishLoad: (value: typeof employee) => void;
  readEmployee.mockReturnValueOnce(new Promise(resolve => { finishLoad = resolve; }));
  readEmployee.mockResolvedValue({ ...employee, phone: "00000" });
  vi.mocked(apiClient.patch).mockResolvedValue({ data: employee });
  const client = openPage();
  expect(screen.getByRole("status")).toBeTruthy();
  expect(screen.queryByRole("textbox")).toBeNull();
  expect(screen.queryByText("حفظ التعديلات")).toBeNull();
  finishLoad(employee);
  const name = await screen.findByDisplayValue("سلمى");
  expect(screen.getByDisplayValue("Salma")).toBeTruthy();
  expect(screen.getByDisplayValue("EMP-012")).toBeTruthy();
  fireEvent.change(name, { target: { value: "ليلى" } });
  await act(async () => { await client.invalidateQueries({ queryKey: ["hr-employee", 12] }); });
  expect(screen.getByDisplayValue("ليلى")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "حفظ التعديلات" }));
  await screen.findByText("الملف المحفوظ");
  expect(apiClient.patch).toHaveBeenCalledWith(path, { firstNameAr: "ليلى" });
  expect(apiClient.post).not.toHaveBeenCalled();
});

it.each([
  ["failed request", () => Promise.reject(new Error("offline"))],
  ["display-only response", () => ({ id: 12, firstName: "Salma" })],
  ["another employee", () => ({ ...employee, id: 23 })],
])("blocks editing after %s and retries the selected employee", async (_, result) => {
  readEmployee.mockImplementationOnce(result as () => unknown).mockResolvedValue(employee);
  openPage();
  await screen.findByRole("alert");
  expect(screen.queryByRole("textbox")).toBeNull();
  expect(screen.queryByText("حفظ التعديلات")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "إعادة المحاولة" }));
  await screen.findByDisplayValue("سلمى");
  expect(readEmployee.mock.calls).toEqual([[path], [path]]);
});

it("loads a separate draft when navigating between employee edit routes", async () => {
  readEmployee.mockResolvedValueOnce(employee).mockResolvedValueOnce({
    ...employee, id: 23, firstNameAr: "إيمان",
  });
  openPage();
  fireEvent.change(await screen.findByDisplayValue("سلمى"), { target: { value: "مسودة" } });
  fireEvent.click(screen.getByText("الموظف التالي"));
  await screen.findByDisplayValue("إيمان");
  expect(screen.queryByDisplayValue("مسودة")).toBeNull();
});

it("blocks an invalid edit URL without fetching or creating a record", () => {
  openPage("/hr/employees/0/edit");
  expect(screen.getByRole("alert")).toBeTruthy();
  expect(screen.queryByRole("textbox")).toBeNull();
  expect(apiClient.get).not.toHaveBeenCalled();
  expect(apiClient.post).not.toHaveBeenCalled();
});

it("keeps the new employee route available for creation", async () => {
  vi.mocked(apiClient.post).mockResolvedValue({ data: employee });
  openPage("/hr/employees/new");
  fireEvent.change(screen.getByPlaceholderText("طارق"), { target: { value: "سلمى" } });
  fireEvent.click(screen.getByRole("button", { name: "حفظ الموظف" }));
  await waitFor(() => expect(apiClient.post).toHaveBeenCalledWith(
    "/hr/employees", expect.objectContaining({ firstNameAr: "سلمى" }),
  ));
  expect(readEmployee).not.toHaveBeenCalled();
  expect(apiClient.patch).not.toHaveBeenCalled();
});
