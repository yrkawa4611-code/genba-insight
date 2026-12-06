import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import { createBrowserRouter, RouterProvider } from "react-router-dom";
import App from "../src/App";
import { authFetch } from "../src/auth";
import { adminIdentity, deferred, json, project } from "./fixtures";

let router: ReturnType<typeof createBrowserRouter>;
afterEach(() => router?.dispose());
function showApp() {
  router = createBrowserRouter([{ path: "*", element: <App /> }]);
  render(<RouterProvider router={router} />);
}

vi.mock("../src/auth", () => ({
  apiUrl: "http://localhost:3000", authFetch: vi.fn(), hasSession: () => true,
  clearSession: vi.fn(), markAuthenticated: vi.fn(),
}));

test("project fields are disabled while a save is pending and reenabled on failure", async () => {
  const save = deferred<Response>();
  vi.mocked(authFetch).mockImplementation(async (url, init) => {
    if (init?.method === "PUT") return save.promise;
    if (String(url).endsWith("/auth/me")) return json(adminIdentity);
    return json(String(url).endsWith("/projects") ? [project] : project);
  });
  window.history.replaceState(null, "", "/projects/1/edit");
  showApp();
  const address = await screen.findByLabelText<HTMLInputElement>("住所");
  fireEvent.change(address, { target: { value: "変更" } });
  fireEvent.click(screen.getByRole("button", { name: "更新" }));
  expect(address.matches(":disabled")).toBe(true);
  await act(async () => { save.resolve(json({ message: "保存失敗" }, 400)); });
  expect(address.matches(":disabled")).toBe(false);
  expect(address.value).toBe("変更");
  const unload = new Event("beforeunload", { cancelable: true });
  window.dispatchEvent(unload);
  expect(unload.defaultPrevented).toBe(true);
});

test("edit waits for latest schedule, preserves typed address after stale parent list arrives, and saves latest dates", async () => {
  const latest = deferred<Response>();
  const parentList = deferred<Response>();
  let detailRequests = 0;
  const saved: Record<string, unknown>[] = [];
  vi.mocked(authFetch).mockImplementation(async (url, init) => {
    if (String(url).endsWith("/auth/me")) return json(adminIdentity);
    if (init?.method === "PUT") {
      const input = JSON.parse(String(init.body));
      saved.push(input);
      return json({ ...project, ...input });
    }
    if (String(url).endsWith("/projects")) return parentList.promise;
    if (++detailRequests === 1) return latest.promise;
    return json(project);
  });
  window.history.replaceState(null, "", "/projects/1/edit");
  showApp();
  expect(screen.queryByLabelText("住所")).toBeNull();
  expect(await screen.findByText("現場を読み込み中です...")).toBeTruthy();
  await act(async () => { latest.resolve(json(project)); });
  const address = await screen.findByLabelText<HTMLInputElement>("住所");
  expect(screen.getByLabelText<HTMLInputElement>("請負金額（税込）").max).toBe("2147483647");
  fireEvent.change(address, { target: { value: "変更後の住所" } });
  const unload = new Event("beforeunload", { cancelable: true });
  window.dispatchEvent(unload);
  expect(unload.defaultPrevented).toBe(true);
  await act(async () => {
    parentList.resolve(json([{ ...project, startDate: "2026-10-01", plannedEndDate: "2026-10-10" }]));
  });
  expect(address.value).toBe("変更後の住所");
  expect(detailRequests).toBe(1);
  fireEvent.click(screen.getByRole("button", { name: "更新" }));
  await waitFor(() => expect(saved).toHaveLength(1));
  expect(saved[0]).toMatchObject({ address: "変更後の住所", startDate: "2026-10-03", plannedEndDate: "2026-10-15" });
  await waitFor(() => expect(window.location.pathname).toBe("/projects/1"));
  expect(screen.queryByText("保存されていない入力内容があります")).toBeNull();
});

test("failed latest fetch never exposes a stale editable form", async () => {
  vi.mocked(authFetch).mockImplementation(async url => String(url).endsWith("/auth/me") ? json(adminIdentity) : String(url).endsWith("/projects") ? json([project]) : json({}, 503));
  window.history.replaceState(null, "", "/projects/1/edit");
  showApp();
  expect(await screen.findByRole("alert")).toBeTruthy();
  expect(screen.queryByLabelText("住所")).toBeNull();
});


test("late identity refresh failure keeps an already edited address", async () => {
  const identityRefresh = deferred<Response>();
  let meCalls = 0;
  vi.mocked(authFetch).mockImplementation(async url => {
    if (String(url).endsWith("/auth/me")) return ++meCalls === 1 ? json(adminIdentity) : identityRefresh.promise;
    if (String(url).endsWith("/projects")) return json([project]);
    return json(project);
  });
  window.history.replaceState(null, "", "/projects/1");
  showApp();
  fireEvent.click(await screen.findByRole("button", { name: "編集" }));
  const address = await screen.findByLabelText<HTMLInputElement>("住所");
  fireEvent.change(address, { target: { value: "入力を保持" } });
  await act(async () => { identityRefresh.resolve(json({}, 503)); });
  expect(screen.getByLabelText<HTMLInputElement>("住所").value).toBe("入力を保持");
});
