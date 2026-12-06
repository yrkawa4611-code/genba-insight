import { useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { apiUrl, authFetch, clearSession } from "../auth";

type Props = { onPasswordChanged: () => void };

export default function PasswordChangePage({ onPasswordChanged }: Props) {
  const navigate = useNavigate();
  const [currentPassword, setCurrentPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [confirmation, setConfirmation] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [retryAt, setRetryAt] = useState(0);
  const submitting = useRef(false);

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (submitting.current) return;
    setError("");
    if (Date.now() < retryAt) { setError(`あと${Math.ceil((retryAt - Date.now()) / 60000)}分ほど待ってから再試行してください。`); return; }
    if (![currentPassword, newPassword].every(value => /^[\x21-\x7e]{8,72}$/.test(value))) {
      setError("パスワードは半角英数字・記号で8〜72文字を入力してください（空白不可）。"); return;
    }
    if (newPassword !== confirmation) { setError("新しいパスワードと確認用の入力が一致しません。"); return; }
    if (currentPassword === newPassword) { setError("現在と異なる新しいパスワードを入力してください。"); return; }
    submitting.current = true;
    setBusy(true);
    try {
      const response = await authFetch(`${apiUrl}/auth/password`, {
        method: "PUT", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ currentPassword, newPassword }),
      });
      if (response.status === 429) {
        setRetryAt(Date.now() + (Number(response.headers.get("Retry-After")) || 900) * 1000);
      }
      if (!response.ok) {
        setError((await response.json()).message || "パスワードを変更できませんでした。"); return;
      }
      setCurrentPassword(""); setNewPassword(""); setConfirmation("");
      clearSession();
      onPasswordChanged();
      navigate("/", { replace: true, state: { passwordChanged: true } });
    } catch {
      setError("通信に失敗しました。変更済みの可能性があるため、新しいパスワードで再ログインして確認してください。");
    } finally { submitting.current = false; setBusy(false); }
  };

  return <main className="project-page">
    <h1>パスワード変更</h1>
    <form className="project-card" onSubmit={submit}>
      <p>あなた個人のパスワードを変更します。変更すると、あなたがログイン中のすべての端末で再ログインが必要です。</p>
      <p id="password-rules">半角英数字・記号で8〜72文字（空白不可）を入力してください。</p>
      <div className="form-field"><label htmlFor="current-password">現在のパスワード</label><input id="current-password" type="password" autoComplete="current-password" aria-describedby="password-rules" maxLength={72} required disabled={busy} value={currentPassword} onChange={event => setCurrentPassword(event.target.value)} /></div>
      <div className="form-field"><label htmlFor="new-password">新しいパスワード</label><input id="new-password" type="password" autoComplete="new-password" aria-describedby="password-rules" maxLength={72} required disabled={busy} value={newPassword} onChange={event => setNewPassword(event.target.value)} /></div>
      <div className="form-field"><label htmlFor="confirm-password">新しいパスワード（確認）</label><input id="confirm-password" type="password" autoComplete="new-password" maxLength={72} required disabled={busy} value={confirmation} onChange={event => setConfirmation(event.target.value)} /></div>
      {error && <p role="alert">{error}</p>}
      <div className="header-actions" style={{ marginTop: 20 }}>
        <button type="button" className="button button-secondary" disabled={busy} onClick={() => navigate("/projects")}>現場一覧に戻る</button>
        <button type="submit" className="button button-primary" disabled={busy}>{busy ? "変更中…" : "パスワードを変更"}</button>
      </div>
    </form>
  </main>;
}
