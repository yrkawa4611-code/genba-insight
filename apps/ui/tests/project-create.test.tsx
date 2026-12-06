import { fireEvent, render, screen } from "@testing-library/react";
import { createMemoryRouter, RouterProvider } from "react-router-dom";
import { expect, test, vi } from "vitest";
import ProjectCreatePage from "../src/pages/ProjectCreatePage";
import { deferred } from "./fixtures";

test("calendar-prefilled project stays clean until edited and protects the return button", () => {
  const router = createMemoryRouter([
    { path: "/projects/create", element: <ProjectCreatePage addProject={vi.fn()} /> },
    { path: "/projects/calendar", element: <p>カレンダーへ移動済み</p> },
  ], { initialEntries: ["/projects/create?calendarEntryId=10&name=仮予定&startDate=2026-10-03"] });
  render(<RouterProvider router={router} />);
  const clean = new Event("beforeunload", { cancelable: true });
  window.dispatchEvent(clean);
  expect(clean.defaultPrevented).toBe(false);
  fireEvent.change(screen.getByLabelText("住所"), { target: { value: "試用の住所" } });
  fireEvent.click(screen.getByText("カレンダーに戻る"));
  fireEvent.click(screen.getByText("入力を続ける"));
  expect(screen.getByLabelText<HTMLInputElement>("住所").value).toBe("試用の住所");
  fireEvent.click(screen.getByText("カレンダーに戻る"));
  fireEvent.click(screen.getByText("変更を破棄して移動"));
  expect(screen.getByText("カレンダーへ移動済み")).toBeTruthy();
  router.dispose();
});

test("project registration locks inputs while saving and clears protection after success", async () => {
  const save = deferred<void>();
  const addProject = vi.fn().mockReturnValue(save.promise);
  const router = createMemoryRouter([
    { path: "/projects/create", element: <ProjectCreatePage addProject={addProject} /> },
    { path: "/projects", element: <p>現場一覧へ移動済み</p> },
  ], { initialEntries: ["/projects/create"] });
  render(<RouterProvider router={router} />);
  const address = screen.getByLabelText<HTMLInputElement>("住所");
  fireEvent.change(address, { target: { value: "試用の住所" } });
  fireEvent.submit(address.closest("form")!);
  expect(address.matches(":disabled")).toBe(true);
  save.resolve();
  expect(await screen.findByText("現場一覧へ移動済み")).toBeTruthy();
  expect(screen.queryByText("保存されていない入力内容があります")).toBeNull();
  router.dispose();
});
