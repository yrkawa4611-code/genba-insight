import { useEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { apiUrl, authFetch } from "../auth";
import { useIdentity } from "../identity";

type User = { id: string; loginId: string; displayName: string; role: "ADMIN" | "MEMBER"; status: "INVITED" | "ACTIVE" | "DISABLED" };
type Invitation = { activationUrl: string; expiresAt: string };
export default function UsersPage() {
  const identity = useIdentity();
  const [users, setUsers] = useState<User[]>([]);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(true);
  const [invitation, setInvitation] = useState<Invitation | null>(null);
  const [loginId, setLoginId] = useState("");
  const [displayName, setDisplayName] = useState("");
  const [role, setRole] = useState("MEMBER");
  const pending = useRef(false);
  async function load() {
    try { const response = await authFetch(`${apiUrl}/users`); if (!response.ok) throw new Error("社員一覧を取得できませんでした。"); setUsers(await response.json()); setError(""); }
    catch (cause) { setError(cause instanceof Error ? cause.message : "通信に失敗しました。"); }
    finally { setLoading(false); }
  }
  useEffect(() => {
    if (identity?.user.role !== "ADMIN") return;
    let active = true;
    authFetch(apiUrl + "/users").then(async response => { if (!response.ok) throw new Error(); return response.json(); }).then(data => { if (active) setUsers(data); }).catch(() => { if (active) setError("社員一覧を取得できませんでした。"); }).finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [identity?.user.role]);
  async function mutate(path: string, method: string, body?: object) {
    if (pending.current) return;
    pending.current = true; setBusy(true); setError(""); setInvitation(null);
    try {
      const response = await authFetch(`${apiUrl}/users${path}`, { method, headers: { "Content-Type": "application/json" }, ...(body ? { body: JSON.stringify(body) } : {}) });
      if (!response.ok) { const data = await response.json(); throw new Error(data.message || "操作に失敗しました。入力内容と権限を確認してください。"); }
      const data = await response.json();
      if (data.activationUrl) setInvitation(data);
      if (path === "") { setLoginId(""); setDisplayName(""); }
      await load();
    } catch (cause) { setError(cause instanceof Error ? cause.message : "通信に失敗しました。変更履歴と一覧を確認してから再試行してください。"); }
    finally { pending.current = false; setBusy(false); }
  }
  if (identity?.user.role !== "ADMIN") return <main className="project-page account-page"><p>管理者だけが利用できます。</p><Link to="/projects">現場一覧</Link></main>;
  return <main className="project-page account-page"><Link to="/projects">← 現場一覧</Link><h1>社員管理</h1><p>個人IDは停止後も再利用できません。退職時は「利用を停止」で全端末のアクセスを止めてください。</p>
    {error && <p role="alert">{error}</p>}<button type="button" disabled={busy || loading} onClick={() => void load()}>一覧を再取得</button>
    {invitation && <section className="project-card" role="status"><h2>本人用の設定リンク</h2><p>対象の本人へ安全な方法で渡してください。この画面を離れると表示は消えます。</p><a href={invitation.activationUrl}>{invitation.activationUrl}</a><p>期限：{new Date(invitation.expiresAt).toLocaleString("ja-JP", { timeZone: "Asia/Tokyo" })}</p></section>}
    <form className="project-card" onSubmit={e => { e.preventDefault(); void mutate("", "POST", { loginId, displayName, role }); }}><h2>社員を招待</h2>
      <label htmlFor="employee-login">個人ID</label><input id="employee-login" pattern="[A-Za-z0-9_-]{1,50}" maxLength={50} autoCapitalize="none" value={loginId} onChange={e => setLoginId(e.target.value)} required disabled={busy} />
      <label htmlFor="employee-name">氏名</label><input id="employee-name" value={displayName} maxLength={100} onChange={e => setDisplayName(e.target.value)} required disabled={busy} />
      <label htmlFor="employee-role">権限</label><select id="employee-role" value={role} onChange={e => setRole(e.target.value)} disabled={busy}><option value="MEMBER">一般社員</option><option value="ADMIN">管理者</option></select><button disabled={busy}>招待リンクを発行</button>
    </form>
    {loading ? <p role="status">読み込み中…</p> : users.map(user => <section className="project-card" key={user.id}><h2>{user.displayName}</h2><p>個人ID：{user.loginId} ／ {user.role === "ADMIN" ? "管理者" : "一般社員"} ／ {{ ACTIVE: "利用中", INVITED: "初期設定待ち", DISABLED: "停止中" }[user.status]}</p>
      <label htmlFor={`name-${user.id}`}>氏名を変更</label><form onSubmit={e => { e.preventDefault(); const name = new FormData(e.currentTarget).get("name"); void mutate(`/${user.id}`, "PUT", { displayName: name }); }}><input id={`name-${user.id}`} name="name" defaultValue={user.displayName} key={user.displayName} maxLength={100} required disabled={busy} /><button disabled={busy}>氏名を保存</button></form>
      {user.id !== identity.user.id && <div className="header-actions">
        <button disabled={busy} onClick={() => { if (window.confirm(`${user.displayName}さんの${user.status === "DISABLED" ? "利用を再開" : "利用を停止"}しますか？`)) void mutate(`/${user.id}`, "PUT", { status: user.status === "DISABLED" ? "ACTIVE" : "DISABLED" }); }}>{user.status === "DISABLED" ? "利用を再開" : "利用を停止"}</button>
        <button disabled={busy} onClick={() => { if (window.confirm("権限を変更し、この社員の全端末をログアウトさせますか？")) void mutate(`/${user.id}`, "PUT", { role: user.role === "ADMIN" ? "MEMBER" : "ADMIN" }); }}>{user.role === "ADMIN" ? "一般社員に変更" : "管理者に変更"}</button>
        {user.status !== "DISABLED" && <button disabled={busy} onClick={() => { if (window.confirm("設定リンクを発行すると、現在のパスワードと既存のリンク・ログインは無効になります。発行しますか？")) void mutate(`/${user.id}/activation`, "POST"); }}>{user.status === "INVITED" ? "招待リンクを再発行" : "パスワード再設定"}</button>}
      </div>}
    </section>)}
  </main>;
}
