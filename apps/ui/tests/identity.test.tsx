import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { expect, test, vi } from "vitest";
import { IdentityContext } from "../src/identity";
import UsersPage from "../src/pages/UsersPage";
import AuditLogPage from "../src/pages/AuditLogPage";
import ActivationPage from "../src/pages/ActivationPage";
import LoginPage from "../src/pages/LoginPage";
import ProjectDetailPage from "../src/pages/ProjectDetailPage";
import CalendarEntryEditor from "../src/components/CalendarEntryEditor";
import ProjectListPage from "../src/pages/ProjectListPage";
import { authFetch } from "../src/auth";
import { adminIdentity, entry, json, project } from "./fixtures";

vi.mock("../src/auth", () => ({ apiUrl: "http://localhost:3000", authFetch: vi.fn(), markAuthenticated: vi.fn() }));
const member = { ...adminIdentity, user: { ...adminIdentity.user, role: "MEMBER" as const } };

test("members keep edit controls but cannot see administrative links, deletion or finalization", async () => {
  vi.mocked(authFetch).mockResolvedValue(json({ ...project, completedDate: "2026-10-10" }));
  render(<IdentityContext.Provider value={member}><MemoryRouter initialEntries={["/projects/1"]}><Routes><Route path="/projects/:id" element={<ProjectDetailPage projects={[project]} deleteProject={vi.fn()} updateProjectCost={vi.fn()} />} /></Routes>
    <ProjectListPage projects={[]} isLoading={false} error="" onLogout={vi.fn()} />
    <CalendarEntryEditor draft={entry} onClose={vi.fn()} onSaved={vi.fn()} />
  </MemoryRouter></IdentityContext.Provider>);
  expect(await screen.findByRole("button", { name: "原価を登録" })).toBeTruthy();
  for (const name of ["社員管理", "変更履歴", "削除", "予定を削除", "採算を確定", "確定を解除"]) expect(screen.queryByRole("button", { name })).toBeNull();
  expect(screen.getByRole("button", { name: "編集" })).toBeTruthy();
});

test("direct access to user management and history is blocked for members", () => {
  render(<IdentityContext.Provider value={member}><MemoryRouter><UsersPage /><AuditLogPage /></MemoryRouter></IdentityContext.Provider>);
  expect(screen.getAllByText("管理者だけが利用できます。")).toHaveLength(2);
  expect(authFetch).not.toHaveBeenCalled();
});

test("admin invitation sends personal ID and shows one-time link only after creation", async () => {
  vi.mocked(authFetch).mockImplementation(async (_url, init) => init?.method === "POST" ? json({ activationUrl: "http://localhost:5173/activate#token=example", expiresAt: "2026-12-01T00:00:00Z" }, 201) : json([ { ...adminIdentity.user, status: "ACTIVE" } ]));
  render(<IdentityContext.Provider value={adminIdentity}><MemoryRouter><UsersPage /></MemoryRouter></IdentityContext.Provider>);
  await screen.findByRole("heading", { name: "管理者" });
  fireEvent.change(screen.getByLabelText("個人ID"), { target: { value: "tanaka" } });
  fireEvent.change(screen.getByLabelText("氏名"), { target: { value: "田中" } });
  fireEvent.click(screen.getByRole("button", { name: "招待リンクを発行" }));
  expect(await screen.findByRole("link", { name: /activate#token/ })).toBeTruthy();
  const call = vi.mocked(authFetch).mock.calls.find(([, init]) => init?.method === "POST");
  expect(JSON.parse(String(call?.[1]?.body))).toEqual({ loginId: "tanaka", displayName: "田中", role: "MEMBER" });
  expect(screen.queryByRole("button", { name: "利用を停止" })).toBeNull();
});

test("activation checks confirmation, then returns personal login identifiers without automatic login", async () => {
  window.history.replaceState(null, "", "/activate#token=" + "a".repeat(43));
  const fetcher = vi.fn().mockResolvedValue(json({ companyCode: "test-company", loginId: "tanaka" }));
  vi.stubGlobal("fetch", fetcher);
  render(<MemoryRouter initialEntries={["/activate"]}><Routes><Route path="/activate" element={<ActivationPage />} /><Route path="/" element={<LoginPage onLogin={vi.fn()} />} /></Routes></MemoryRouter>);
  fireEvent.change(screen.getByLabelText("新しいパスワード"), { target: { value: "newPassword123!" } });
  fireEvent.change(screen.getByLabelText("確認用パスワード"), { target: { value: "mismatch123!" } });
  fireEvent.click(screen.getByRole("button", { name: "パスワードを設定" }));
  expect(screen.getByRole("alert").textContent).toContain("一致しません");
  expect(fetcher).not.toHaveBeenCalled();
  fireEvent.change(screen.getByLabelText("確認用パスワード"), { target: { value: "newPassword123!" } });
  fireEvent.click(screen.getByRole("button", { name: "パスワードを設定" }));
  expect(await screen.findByText(/パスワードを変更しました/)).toBeTruthy();
  expect(screen.getByLabelText<HTMLInputElement>("個人ID").value).toBe("tanaka");
  expect(screen.getByLabelText<HTMLInputElement>("会社ID").value).toBe("test-company");
  expect(fetcher).toHaveBeenCalledTimes(1);
});

test("history displays server actor and before/after values and loads the next page", async () => {
  const audit = { id: "a", entityType: "project", entityId: "1", projectId: 1, action: "UPDATE", actorName: "川村洋平", actorType: "USER", createdAt: "2026-11-30T00:00:00Z", changes: [{ field: "address", before: "旧住所", after: "新住所" }] };
  vi.mocked(authFetch).mockResolvedValueOnce(json({ entries: [audit], nextCursor: "a" })).mockResolvedValueOnce(json({ entries: [{ ...audit, id: "b", action: "DELETE" }], nextCursor: null }));
  render(<IdentityContext.Provider value={adminIdentity}><MemoryRouter><AuditLogPage /></MemoryRouter></IdentityContext.Provider>);
  expect(await screen.findByText("住所：旧住所 → 新住所")).toBeTruthy();
  expect(screen.getByText(/川村洋平/)).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "さらに50件表示" }));
  await waitFor(() => expect(screen.getByRole("heading", { name: "現場 #1：削除" })).toBeTruthy());
  expect(String(vi.mocked(authFetch).mock.calls[1][0])).toContain("cursor=a");
});

test("employee stopping requires confirmation and reopening refreshes the displayed state", async () => {
  const employee = { id: "employee", loginId: "tanaka", displayName: "田中", role: "MEMBER", status: "ACTIVE" };
  const changes: object[] = [];
  vi.mocked(authFetch).mockImplementation(async (_url, init) => {
    if (init?.method === "PUT") {
      const change = JSON.parse(String(init.body));
      changes.push(change); Object.assign(employee, change);
      return json(employee);
    }
    return json([{ ...adminIdentity.user, status: "ACTIVE" }, employee]);
  });
  const confirm = vi.spyOn(window, "confirm").mockReturnValueOnce(false).mockReturnValue(true);
  render(<IdentityContext.Provider value={adminIdentity}><MemoryRouter><UsersPage /></MemoryRouter></IdentityContext.Provider>);
  fireEvent.click(await screen.findByRole("button", { name: "利用を停止" }));
  expect(changes).toHaveLength(0);
  fireEvent.click(screen.getByRole("button", { name: "利用を停止" }));
  const reopen = await screen.findByRole("button", { name: "利用を再開" });
  await waitFor(() => expect((reopen as HTMLButtonElement).disabled).toBe(false));
  expect(changes).toEqual([{ status: "DISABLED" }]);
  expect(screen.queryByRole("button", { name: "パスワード再設定" })).toBeNull();
  fireEvent.click(reopen);
  await screen.findByRole("button", { name: "利用を停止" });
  expect(changes).toEqual([{ status: "DISABLED" }, { status: "ACTIVE" }]);
  expect(confirm).toHaveBeenCalledTimes(3);
});
