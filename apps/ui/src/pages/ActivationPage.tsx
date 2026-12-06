import { useRef, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { apiUrl } from "../auth";

export default function ActivationPage() {
  const navigate = useNavigate();
  const [token] = useState(() => new URLSearchParams(window.location.hash.slice(1)).get("token") ?? "");
  const [password, setPassword] = useState("");
  const [confirmation, setConfirmation] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const pending = useRef(false);
  async function submit(event: React.FormEvent) {
    event.preventDefault();
    if (pending.current) return;
    if (!/^[\x21-\x7e]{8,72}$/.test(password)) { setError("半角英数字・記号で8〜72文字（空白不可）を入力してください。"); return; }
    if (password !== confirmation) { setError("確認用のパスワードが一致しません。"); return; }
    pending.current = true; setBusy(true); setError("");
    try {
      const response = await fetch(`${apiUrl}/auth/activate`, { method: "POST", credentials: "include", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ token, password }) });
      if (!response.ok) throw new Error(response.status === 429 ? "試行回数の上限に達しました。15分ほど待ってください。" : "設定リンクは期限切れ・使用済み・無効です。管理者に再発行を依頼してください。");
      const ids = await response.json();
      navigate("/", { replace: true, state: { ...ids, passwordChanged: true } });
    } catch (cause) { setError(cause instanceof Error ? cause.message : "設定に失敗しました。"); }
    finally { pending.current = false; setBusy(false); }
  }
  return <main className="page"><form className="login-card" onSubmit={event => void submit(event)}>
    <h1>個人パスワードの設定</h1><p>ご本人が使うパスワードを設定してください。リンクの有効期間は発行から24時間、利用は一度限りです。</p>
    {!token && <p role="alert">設定リンクがありません。管理者から届いたリンクを開いてください。</p>}
    <label htmlFor="new-password">新しいパスワード</label><input id="new-password" type="password" autoComplete="new-password" maxLength={72} value={password} onChange={e => setPassword(e.target.value)} disabled={busy} required />
    <label htmlFor="confirm-password">確認用パスワード</label><input id="confirm-password" type="password" autoComplete="new-password" maxLength={72} value={confirmation} onChange={e => setConfirmation(e.target.value)} disabled={busy} required />
    {error && <p role="alert">{error}</p>}<button disabled={busy || !token}>{busy ? "設定中…" : "パスワードを設定"}</button><Link to="/">ログインへ戻る</Link>
  </form></main>;
}
