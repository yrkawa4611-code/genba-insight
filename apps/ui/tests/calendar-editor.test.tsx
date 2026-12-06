import { IdentityContext } from "../src/identity";
import { adminIdentity } from "./fixtures";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { expect, test, vi } from "vitest";
import CalendarEntryEditor from "../src/components/CalendarEntryEditor";
import { authFetch } from "../src/auth";
import { deferred, entry, json } from "./fixtures";

vi.mock("../src/auth", () => ({ apiUrl: "http://localhost:3000", authFetch: vi.fn() }));

test("closing or escaping a changed calendar draft requires discard confirmation", () => {
  const onClose = vi.fn();
  render(<MemoryRouter><CalendarEntryEditor draft={entry} onSaved={vi.fn()} onClose={onClose} /></MemoryRouter>);
  const title = screen.getByLabelText<HTMLInputElement>("現場名・予定名");
  fireEvent.change(title, { target: { value: "変更した予定" } });
  fireEvent.click(screen.getByRole("button", { name: "閉じる" }));
  expect(onClose).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "入力を続ける" }));
  expect(title.value).toBe("変更した予定");
  fireEvent(screen.getByRole("dialog", { name: "予定を編集" }), new Event("cancel", { cancelable: true }));
  fireEvent(screen.getByRole("dialog", { name: "保存されていない入力内容があります" }), new Event("cancel", { cancelable: true }));
  expect(onClose).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "閉じる" }));
  fireEvent.click(screen.getByRole("button", { name: "変更を破棄して移動" }));
  expect(onClose).toHaveBeenCalledOnce();
});

test("calendar write success clears unload protection even when refresh fails", async () => {
  vi.mocked(authFetch).mockResolvedValue(json(entry));
  const onClose = vi.fn();
  render(<MemoryRouter><CalendarEntryEditor draft={entry} onSaved={vi.fn().mockRejectedValue(new Error("offline"))} onClose={onClose} /></MemoryRouter>);
  fireEvent.change(screen.getByLabelText("メモ（任意）"), { target: { value: "変更" } });
  fireEvent.click(screen.getByRole("button", { name: "予定を保存" }));
  await screen.findByText(/予定は保存済みです/);
  const unload = new Event("beforeunload", { cancelable: true });
  window.dispatchEvent(unload);
  expect(unload.defaultPrevented).toBe(false);
  fireEvent.click(screen.getByRole("button", { name: "閉じる" }));
  expect(onClose).toHaveBeenCalledOnce();
});

test("deleting a draft asks for confirmation and retries only the list after a committed delete", async () => {
  const confirm = vi.spyOn(window, "confirm").mockReturnValueOnce(false).mockReturnValue(true);
  const onSaved = vi.fn().mockRejectedValueOnce(new Error("offline")).mockResolvedValue(undefined);
  const onClose = vi.fn();
  vi.mocked(authFetch).mockResolvedValue(new Response(null, { status: 204 }));
  render(<IdentityContext.Provider value={adminIdentity}><MemoryRouter><CalendarEntryEditor draft={entry} onSaved={onSaved} onClose={onClose} /></MemoryRouter></IdentityContext.Provider>);
  fireEvent.click(screen.getByRole("button", { name: "予定を削除" }));
  expect(authFetch).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "予定を削除" }));
  expect(await screen.findByText(/予定は削除済みです/)).toBeTruthy();
  expect(confirm).toHaveBeenCalledTimes(2);
  expect(authFetch).toHaveBeenCalledExactlyOnceWith("http://localhost:3000/calendar/10", { method: "DELETE" });
  expect(screen.queryByRole("button", { name: "予定を削除" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "一覧を再取得" }));
  await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
  expect(authFetch).toHaveBeenCalledTimes(1);
});

test("new save followed by refresh failure cannot create a second entry", async () => {
  const onSaved = vi.fn().mockRejectedValueOnce(new Error("offline")).mockResolvedValue(undefined);
  const onClose = vi.fn();
  const pending = deferred<Response>();
  vi.mocked(authFetch).mockReturnValue(pending.promise);
  render(<IdentityContext.Provider value={adminIdentity}><MemoryRouter><CalendarEntryEditor draft={{ ...entry, id: undefined }} onSaved={onSaved} onClose={onClose} /></MemoryRouter></IdentityContext.Provider>);
  const save = screen.getByRole("button", { name: "予定を保存" });
  fireEvent.click(save);
  fireEvent.click(save);
  expect(authFetch).toHaveBeenCalledTimes(1);
  pending.resolve(json(entry));
  expect(await screen.findByText(/予定は保存済みです/)).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "一覧を再取得" }));
  await waitFor(() => expect(onClose).toHaveBeenCalled());
  expect(authFetch).toHaveBeenCalledTimes(1);
});

test("linked project schedules have no delete action", () => {
  render(<IdentityContext.Provider value={adminIdentity}><MemoryRouter><CalendarEntryEditor draft={{ ...entry, projectId: 1 }} onSaved={vi.fn()} onClose={vi.fn()} /></MemoryRouter></IdentityContext.Provider>);
  expect(screen.queryByRole("button", { name: "予定を削除" })).toBeNull();
});

test("a failed delete keeps the entry editable and cannot be double-submitted", async () => {
  vi.spyOn(window, "confirm").mockReturnValue(true);
  const pending = deferred<Response>();
  vi.mocked(authFetch).mockReturnValue(pending.promise);
  const onSaved = vi.fn();
  render(<IdentityContext.Provider value={adminIdentity}><MemoryRouter><CalendarEntryEditor draft={entry} onSaved={onSaved} onClose={vi.fn()} /></MemoryRouter></IdentityContext.Provider>);
  const remove = screen.getByRole("button", { name: "予定を削除" });
  fireEvent.click(remove);
  fireEvent.click(remove);
  expect(authFetch).toHaveBeenCalledTimes(1);
  pending.resolve(json({ message: "現場登録済みです" }, 409));
  expect(await screen.findByText("現場登録済みです")).toBeTruthy();
  expect(onSaved).not.toHaveBeenCalled();
  expect((screen.getByLabelText("現場名・予定名") as HTMLInputElement).disabled).toBe(false);
  expect(screen.getByRole("button", { name: "予定を保存" })).toBeTruthy();
});
