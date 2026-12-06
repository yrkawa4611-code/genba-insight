import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { createMemoryRouter, Link, RouterProvider, useNavigate } from "react-router-dom";
import { useState } from "react";
import { expect, test, vi } from "vitest";
import { useUnsavedChanges } from "../src/components/UnsavedChanges";

function Draft({ save = async () => {} }: { save?: () => Promise<void> }) {
  const [value, setValue] = useState("初期値");
  const [error, setError] = useState(false);
  const guard = useUnsavedChanges([value]);
  const navigate = useNavigate();
  return <><label>入力<input value={value} onChange={event => setValue(event.target.value)} /></label>
    <Link to="/next">次へ</Link>
    <button onClick={() => guard.confirmDiscard(() => { setValue("初期値"); guard.reset(["初期値"]); })}>キャンセル</button>
    <button onClick={async () => { try { await save(); guard.reset(); navigate("/next"); } catch { setError(true); } }}>保存</button>
    {error && <p>保存失敗</p>}{guard.confirmation}</>;
}

function showDraft(save?: () => Promise<void>) {
  const router = createMemoryRouter([
    { path: "/", element: <Draft save={save} /> },
    { path: "/next", element: <p>移動先</p> },
  ]);
  render(<RouterProvider router={router} />);
  return router;
}

function unload() {
  const event = new Event("beforeunload", { cancelable: true });
  window.dispatchEvent(event);
  return event.defaultPrevented;
}

test("unchanged and reverted drafts do not warn; dirty drafts protect browser refresh", () => {
  showDraft();
  expect(unload()).toBe(false);
  fireEvent.change(screen.getByLabelText("入力"), { target: { value: "変更" } });
  expect(unload()).toBe(true);
  fireEvent.change(screen.getByLabelText("入力"), { target: { value: "初期値" } });
  expect(unload()).toBe(false);
  fireEvent.click(screen.getByText("次へ"));
  expect(screen.getByText("移動先")).toBeTruthy();
});

test("route navigation can be cancelled with draft intact, then discarded", () => {
  showDraft();
  fireEvent.change(screen.getByLabelText("入力"), { target: { value: "変更" } });
  fireEvent.click(screen.getByText("次へ"));
  expect(screen.queryByText("移動先")).toBeNull();
  fireEvent.click(screen.getByText("入力を続ける"));
  expect(screen.getByLabelText<HTMLInputElement>("入力").value).toBe("変更");
  fireEvent.click(screen.getByText("次へ"));
  fireEvent.click(screen.getByText("変更を破棄して移動"));
  expect(screen.getByText("移動先")).toBeTruthy();
});

test("browser back navigation is protected", async () => {
  const router = showDraft();
  await act(async () => { await router.navigate("/next"); await router.navigate("/"); });
  fireEvent.change(screen.getByLabelText("入力"), { target: { value: "変更" } });
  await act(async () => { await router.navigate(-1); });
  fireEvent.click(screen.getByText("入力を続ける"));
  expect(router.state.location.pathname).toBe("/");
  expect(unload()).toBe(true);
});

test("local cancellation needs confirmation; discard resets the baseline", () => {
  showDraft();
  fireEvent.change(screen.getByLabelText("入力"), { target: { value: "変更" } });
  fireEvent.click(screen.getByText("キャンセル"));
  fireEvent.click(screen.getByText("入力を続ける"));
  expect(unload()).toBe(true);
  fireEvent.click(screen.getByText("キャンセル"));
  fireEvent.click(screen.getByText("変更を破棄して移動"));
  expect(unload()).toBe(false);
  expect(screen.getByLabelText<HTMLInputElement>("入力").value).toBe("初期値");
});

test("successful save navigates immediately without a discard prompt", async () => {
  showDraft();
  fireEvent.change(screen.getByLabelText("入力"), { target: { value: "変更" } });
  fireEvent.click(screen.getByText("保存"));
  expect(await screen.findByText("移動先")).toBeTruthy();
  expect(screen.queryByText("保存されていない入力内容があります")).toBeNull();
  expect(unload()).toBe(false);
});

test("failed save retains draft and both route and unload protection", async () => {
  showDraft(vi.fn().mockRejectedValue(new Error("offline")));
  fireEvent.change(screen.getByLabelText("入力"), { target: { value: "変更" } });
  fireEvent.click(screen.getByText("保存"));
  await waitFor(() => expect(screen.getByText("保存失敗")).toBeTruthy());
  expect(screen.getByLabelText<HTMLInputElement>("入力").value).toBe("変更");
  expect(unload()).toBe(true);
  fireEvent.click(screen.getByText("次へ"));
  expect(screen.getByText("入力を続ける")).toBeTruthy();
});
