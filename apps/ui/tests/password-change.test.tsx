import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { expect, test, vi } from "vitest";
import PasswordChangePage from "../src/pages/PasswordChangePage";
import LoginPage from "../src/pages/LoginPage";
import { authFetch, clearSession } from "../src/auth";
import { deferred, json } from "./fixtures";

vi.mock("../src/auth", () => ({ apiUrl: "http://localhost:3000", authFetch: vi.fn(), clearSession: vi.fn(), markAuthenticated: vi.fn() }));

function showForm() {
  const changed = vi.fn();
  render(<MemoryRouter initialEntries={["/account/password"]}><Routes>
    <Route path="/account/password" element={<PasswordChangePage onPasswordChanged={changed} />} />
    <Route path="/" element={<LoginPage onLogin={vi.fn()} />} />
  </Routes></MemoryRouter>);
  fireEvent.change(screen.getByLabelText("現在のパスワード"), { target: { value: "oldPassword123!" } });
  fireEvent.change(screen.getByLabelText("新しいパスワード"), { target: { value: "newPassword456!" } });
  fireEvent.change(screen.getByLabelText("新しいパスワード（確認）"), { target: { value: "newPassword456!" } });
  return changed;
}

test("successful change submits once, clears authentication and explains re-login on the login screen", async () => {
  const pending = deferred<Response>();
  vi.mocked(authFetch).mockReturnValue(pending.promise);
  const changed = showForm();
  const submit = screen.getByRole("button", { name: "パスワードを変更" });
  fireEvent.click(submit); fireEvent.click(submit);
  expect(authFetch).toHaveBeenCalledTimes(1);
  expect(JSON.parse(String(vi.mocked(authFetch).mock.calls[0][1]?.body))).toEqual({ currentPassword: "oldPassword123!", newPassword: "newPassword456!" });
  pending.resolve(new Response(null, { status: 204 }));
  expect(await screen.findByText("パスワードを変更しました。新しいパスワードでログインしてください。")).toBeTruthy();
  expect(changed).toHaveBeenCalledTimes(1);
  expect(clearSession).toHaveBeenCalledTimes(1);
  expect(screen.queryByLabelText("現在のパスワード")).toBeNull();
});

test("mismatching confirmation and unchanged passwords never reach the API", () => {
  showForm();
  fireEvent.change(screen.getByLabelText("新しいパスワード（確認）"), { target: { value: "differentPassword789!" } });
  fireEvent.click(screen.getByRole("button", { name: "パスワードを変更" }));
  expect(screen.getByRole("alert").textContent).toContain("一致しません");
  for (const label of ["新しいパスワード", "新しいパスワード（確認）"]) fireEvent.change(screen.getByLabelText(label), { target: { value: "oldPassword123!" } });
  fireEvent.click(screen.getByRole("button", { name: "パスワードを変更" }));
  expect(screen.getByRole("alert").textContent).toContain("現在と異なる");
  expect(authFetch).not.toHaveBeenCalled();
});

test("wrong current password keeps the form; server retry period prevents repeated requests", async () => {
  vi.mocked(authFetch).mockResolvedValueOnce(json({ message: "現在のパスワードが違います。" }, 400))
    .mockResolvedValueOnce(new Response(JSON.stringify({ message: "15分ほど待ってください。" }), { status: 429, headers: { "Content-Type": "application/json", "Retry-After": "900" } }));
  showForm();
  fireEvent.click(screen.getByRole("button", { name: "パスワードを変更" }));
  expect(await screen.findByText("現在のパスワードが違います。")).toBeTruthy();
  expect(screen.getByLabelText<HTMLInputElement>("新しいパスワード").value).toBe("newPassword456!");
  expect(clearSession).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "パスワードを変更" }));
  await screen.findByText("15分ほど待ってください。");
  await waitFor(() => expect((screen.getByRole("button", { name: "パスワードを変更" }) as HTMLButtonElement).disabled).toBe(false));
  fireEvent.click(screen.getByRole("button", { name: "パスワードを変更" }));
  expect(authFetch).toHaveBeenCalledTimes(2);
  expect(screen.getByRole("alert").textContent).toContain("待ってから");
});
