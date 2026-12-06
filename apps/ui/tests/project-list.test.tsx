import { fireEvent, render, screen, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { expect, test, vi } from "vitest";
import ProjectListPage from "../src/pages/ProjectListPage";
import { project } from "./fixtures";

test("name/address search combines with schedule filters while company totals stay unchanged", () => {
  // A fixed Japan date without fake timers, so DOM interaction still uses real scheduling.
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-10-06T23:00:00Z"));
  const projects = [
    { ...project, id: 1, name: "ABC邸", address: "東京都", startDate: "2026-10-03", plannedEndDate: "2026-10-15" },
    { ...project, id: 2, name: "山田邸", address: "大阪府", startDate: "2026-10-01", plannedEndDate: "2026-10-05" },
    { ...project, id: 3, name: "鈴木邸", address: "大阪府", completedDate: "2026-10-06" },
  ];
  render(<MemoryRouter><ProjectListPage projects={projects} isLoading={false} error="" onLogout={vi.fn()} /></MemoryRouter>);
  const grid = screen.getByRole("region", { name: "現場" });
  const company = screen.getByRole("region", { name: "会社全体の採算" });
  const totalBefore = company.textContent;
  fireEvent.change(screen.getByLabelText("現場名・住所で検索"), { target: { value: "大阪" } });
  expect(within(grid).getAllByRole("link")).toHaveLength(2);
  fireEvent.change(screen.getByLabelText("日程の状態"), { target: { value: "active" } });
  expect(within(grid).getByRole("heading", { name: "山田邸" })).toBeTruthy();
  expect(within(grid).queryByRole("heading", { name: "鈴木邸" })).toBeNull();
  expect(company.textContent).toBe(totalBefore);
  fireEvent.click(screen.getByRole("button", { name: "絞り込みを解除" }));
  fireEvent.change(screen.getByLabelText("現場名・住所で検索"), { target: { value: " ａｂｃ " } });
  expect(within(grid).getByRole("heading", { name: "ABC邸" })).toBeTruthy();
  expect(within(grid).getAllByRole("link")).toHaveLength(1);
  fireEvent.change(screen.getByLabelText("現場名・住所で検索"), { target: { value: "存在しない現場" } });
  expect(screen.getByText(/条件に一致する現場はありません/)).toBeTruthy();
  expect(company.textContent).toBe(totalBefore);
});
