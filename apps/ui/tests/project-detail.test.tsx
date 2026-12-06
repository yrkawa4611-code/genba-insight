import { IdentityContext } from "../src/identity";
import { adminIdentity } from "./fixtures";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { expect, test, vi } from "vitest";
import ProjectDetailPage from "../src/pages/ProjectDetailPage";
import { authFetch } from "../src/auth";
import { deferred, json, project } from "./fixtures";

vi.mock("../src/auth", () => ({ apiUrl: "http://localhost:3000", authFetch: vi.fn() }));

function showDetail() {
  render(<IdentityContext.Provider value={adminIdentity}><MemoryRouter initialEntries={["/projects/1"]}><Routes><Route path="/projects/:id" element={
    <ProjectDetailPage projects={[project]} deleteProject={vi.fn()} updateProjectCost={vi.fn()} />
  } /></Routes></MemoryRouter></IdentityContext.Provider>);
}

const savedCost = {
  id: 5, projectId: 1, category: "MISC", detail: null, amount: 1000,
  laborCount: null, laborUnitPrice: null, occurredAt: "2026-10-01", memo: null,
  disposalQuantity: null, disposalUnit: null, disposalUnitPrice: null,
  disposalTaxRate: null, disposalSubtotal: null, disposalTaxAmount: null,
};

test("changing cost edits and cancelling protects the draft and resets to a clean form", async () => {
  vi.mocked(authFetch).mockResolvedValue(json({ ...project, costs: [savedCost] }));
  showDetail();
  fireEvent.change(await screen.findByLabelText("メモ"), { target: { value: "入力途中" } });
  fireEvent.click(screen.getAllByRole("button", { name: "編集" }).at(-1)!);
  fireEvent.click(screen.getByText("入力を続ける"));
  expect(screen.getByLabelText<HTMLInputElement>("メモ").value).toBe("入力途中");
  fireEvent.click(screen.getAllByRole("button", { name: "編集" }).at(-1)!);
  fireEvent.click(screen.getByText("変更を破棄して移動"));
  const clean = new Event("beforeunload", { cancelable: true });
  window.dispatchEvent(clean);
  expect(clean.defaultPrevented).toBe(false);
  fireEvent.change(screen.getByLabelText("支払額（税込）"), { target: { value: "2000" } });
  fireEvent.click(screen.getByText("編集をキャンセル"));
  fireEvent.click(screen.getByText("入力を続ける"));
  expect(screen.getByLabelText<HTMLInputElement>("支払額（税込）").value).toBe("2000");
  fireEvent.click(screen.getByText("編集をキャンセル"));
  fireEvent.click(screen.getByText("変更を破棄して移動"));
  expect(screen.getByRole("button", { name: "原価を登録" })).toBeTruthy();
  const reset = new Event("beforeunload", { cancelable: true });
  window.dispatchEvent(reset);
  expect(reset.defaultPrevented).toBe(false);
});

test("finalizing asks before discarding unsaved costs and does not mutate when staying", async () => {
  vi.mocked(authFetch).mockImplementation(async (_url, init) => init?.method === "POST"
    ? json({ ...project, profitFinalizedAt: "2026-10-07" })
    : json({ ...project, completedDate: "2026-10-07" }));
  showDetail();
  fireEvent.change(await screen.findByLabelText("メモ"), { target: { value: "入力途中" } });
  fireEvent.click(screen.getByText("採算を確定"));
  fireEvent.click(screen.getByText("入力を続ける"));
  expect(vi.mocked(authFetch).mock.calls.filter(([, init]) => init?.method === "POST")).toHaveLength(0);
  expect(screen.getByLabelText<HTMLInputElement>("メモ").value).toBe("入力途中");
});

test("cost fields cannot change while saving; failed save keeps unload protection", async () => {
  const save = deferred<Response>();
  vi.mocked(authFetch).mockImplementation(async (_url, init) => init?.method === "POST" ? save.promise : json(project));
  showDetail();
  fireEvent.change(await screen.findByLabelText("カテゴリ"), { target: { value: "MISC" } });
  const amount = screen.getByLabelText<HTMLInputElement>("支払額（税込）");
  fireEvent.change(amount, { target: { value: "1000" } });
  fireEvent.click(screen.getByText("原価を登録"));
  expect(amount.matches(":disabled")).toBe(true);
  save.resolve(json({ message: "保存失敗" }, 400));
  await screen.findByText("保存失敗");
  expect(amount.matches(":disabled")).toBe(false);
  const event = new Event("beforeunload", { cancelable: true });
  window.dispatchEvent(event);
  expect(event.defaultPrevented).toBe(true);
});

test("committed cost registration with failed refresh is retried through GET only", async () => {
  let reads = 0;
  const writes: RequestInit[] = [];
  vi.mocked(authFetch).mockImplementation(async (_url, init) => {
    if (init?.method === "POST") { writes.push(init); return json({}, 201); }
    if (++reads === 2) return json({}, 503);
    return json({ ...project, cost: writes.length ? 1000 : 0 });
  });
  showDetail();
  fireEvent.change(await screen.findByLabelText("カテゴリ"), { target: { value: "MISC" } });
  fireEvent.change(screen.getByLabelText("支払額（税込）"), { target: { value: "1000" } });
  fireEvent.click(screen.getByRole("button", { name: "原価を登録" }));
  expect(await screen.findByText(/原価は登録済みです/)).toBeTruthy();
  const unload = new Event("beforeunload", { cancelable: true });
  window.dispatchEvent(unload);
  expect(unload.defaultPrevented).toBe(false);
  expect((screen.getByRole("button", { name: "原価を登録" }) as HTMLButtonElement).disabled).toBe(true);
  fireEvent.click(screen.getByRole("button", { name: "現場情報を再取得" }));
  await waitFor(() => expect(screen.queryByText(/再入力せず/)).toBeNull());
  expect(writes).toHaveLength(1);
  expect(reads).toBe(3);
  expect((screen.getByRole("button", { name: "編集" }) as HTMLButtonElement).disabled).toBe(false);
});

test("rejected cost registration keeps the draft and shows the write failure", async () => {
  vi.mocked(authFetch).mockImplementation(async (_url, init) => init?.method === "POST"
    ? json({ message: "金額を確認してください" }, 400) : json(project));
  showDetail();
  fireEvent.change(await screen.findByLabelText("カテゴリ"), { target: { value: "MISC" } });
  const amount = screen.getByLabelText<HTMLInputElement>("支払額（税込）");
  fireEvent.change(amount, { target: { value: "1000" } });
  fireEvent.click(screen.getByRole("button", { name: "原価を登録" }));
  expect(await screen.findByText("金額を確認してください")).toBeTruthy();
  expect(amount.value).toBe("1000");
  expect(screen.queryByRole("button", { name: "現場情報を再取得" })).toBeNull();
});

test("legacy disposal switched to metal and back sends quantity calculation fields", async () => {
  const legacy = {
    id: 5, projectId: 1, category: "DISPOSAL", detail: "木くず", amount: 6000,
    disposalQuantity: null, disposalUnit: null, disposalUnitPrice: null, disposalTaxRate: null,
    disposalSubtotal: null, disposalTaxAmount: null, laborCount: null, laborUnitPrice: null,
    occurredAt: "2026-10-07", memo: null,
  };
  const writes: Record<string, unknown>[] = [];
  vi.mocked(authFetch).mockImplementation(async (_url, init) => {
    if (init?.method === "PUT") { writes.push(JSON.parse(String(init.body))); return json({}); }
    return json({ ...project, cost: 6000, costs: [legacy] });
  });
  showDetail();
  await screen.findByRole("heading", { name: "登録履歴" });
  fireEvent.click(screen.getAllByRole("button", { name: "編集" }).at(-1)!);
  fireEvent.change(screen.getByLabelText("詳細"), { target: { value: "金属" } });
  fireEvent.change(screen.getByLabelText("詳細"), { target: { value: "木くず" } });
  fireEvent.change(screen.getByLabelText("数量"), { target: { value: "2.5" } });
  fireEvent.change(screen.getByLabelText("税抜単価（円）"), { target: { value: "12000" } });
  fireEvent.click(screen.getByRole("button", { name: "原価を更新" }));
  await waitFor(() => expect(writes).toHaveLength(1));
  expect(writes[0]).toMatchObject({ category: "DISPOSAL", detail: "木くず", disposalQuantity: 2.5, disposalUnit: "㎥", disposalUnitPrice: 12000, disposalTaxRate: 10 });
  expect(writes[0]).not.toHaveProperty("amount");
});

test("cost date starts and resets to Japan today when cancelling an old entry at 8am", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-10-06T23:00:00Z"));
  vi.mocked(authFetch).mockImplementation(async () => json({ ...project, costs: [{
    id: 5, projectId: 1, category: "MISC", detail: null, amount: 1000,
    laborCount: null, laborUnitPrice: null, occurredAt: "2026-10-01", memo: null,
    disposalQuantity: null, disposalUnit: null, disposalUnitPrice: null,
    disposalTaxRate: null, disposalSubtotal: null, disposalTaxAmount: null,
  }] }));
  showDetail();
  const occurredAt = await screen.findByLabelText<HTMLInputElement>("発生日");
  expect(occurredAt.value).toBe("2026-10-07");
  fireEvent.click(screen.getAllByRole("button", { name: "編集" }).at(-1)!);
  expect(occurredAt.value).toBe("2026-10-01");
  fireEvent.click(screen.getByRole("button", { name: "編集をキャンセル" }));
  expect(occurredAt.value).toBe("2026-10-07");
});
