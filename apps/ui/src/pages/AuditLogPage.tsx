import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { apiUrl, authFetch } from "../auth";
import { useIsAdmin } from "../identity";

type Entry = { id: string; actorName: string; actorType: string; entityType: string; entityId: string; projectId: number | null; action: string; createdAt: string; changes: { field: string; before: unknown; after: unknown }[] };
const entities: Record<string, string> = { project: "現場", costEntry: "原価", calendarEntry: "予定", user: "社員" };
const actions: Record<string, string> = { CREATE: "登録", UPDATE: "更新", DELETE: "削除", FINALIZE: "採算確定", REOPEN: "確定解除", DISABLE: "利用停止", ENABLE: "利用再開", INVITE: "招待リンク発行", ACTIVATE: "初期設定完了", PASSWORD_CHANGE: "パスワード変更", PASSWORD_RESET: "再設定リンク発行", PASSWORD_RESET_COMPLETE: "再設定完了" };
const fields: Record<string, string> = { name: "現場名", address: "住所", structure: "構造", areaTsubo: "坪数", contractPrice: "契約金額", startDate: "着工日", plannedEndDate: "完工予定日", originalPlannedEndDate: "当初完工予定日", completedDate: "完工日", laborUnitPrice: "人工単価", hasAdditionalWork: "追加工事", targetProfitMargin: "目標粗利率", taxBasisConfirmed: "税込確認", profitFinalizedAt: "採算確定日時", projectId: "現場番号", category: "カテゴリー", detail: "内訳", amount: "金額", disposalQuantity: "処分数量", disposalUnit: "処分単位", disposalUnitPrice: "処分単価", disposalTaxRate: "処分税率", disposalSubtotal: "税抜金額", disposalTaxAmount: "消費税", laborCount: "人工数", occurredAt: "発生日", memo: "メモ", title: "予定名", recorderName: "記入者名", loginId: "個人ID", displayName: "氏名", role: "権限", status: "利用状態" };
const value = (input: unknown) => input === null ? "未設定" : input === true ? "はい" : input === false ? "いいえ" : String(input);
export default function AuditLogPage() {
  const admin = useIsAdmin();
  const [entity, setEntity] = useState("");
  const [entries, setEntries] = useState<Entry[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState("");
  const [reload, setReload] = useState(0);
  useEffect(() => {
    if (!admin) return;
    let active = true;
    authFetch(`${apiUrl}/audit-logs?entityType=${entity}`).then(async response => { if (!response.ok) throw new Error("変更履歴を取得できませんでした。"); return response.json(); }).then(data => { if (active) { setEntries(data.entries); setCursor(data.nextCursor); } }).catch(() => { if (active) setError("変更履歴を取得できませんでした。"); }).finally(() => { if (active) setBusy(false); });
    return () => { active = false; };
  }, [admin, entity, reload]);
  async function next() {
    if (busy || !cursor) return;
    setBusy(true); setError("");
    try { const response = await authFetch(`${apiUrl}/audit-logs?entityType=${entity}&cursor=${encodeURIComponent(cursor)}`); if (!response.ok) throw new Error(); const data = await response.json(); setEntries(current => [...current, ...data.entries]); setCursor(data.nextCursor); }
    catch { setError("続きの履歴を取得できませんでした。"); } finally { setBusy(false); }
  }
  return <main className="project-page account-page"><Link to="/projects">← 現場一覧</Link><h1>変更履歴</h1>{!admin ? <p>管理者だけが利用できます。</p> : <><p>導入前の更新者は不明です。導入後の操作から記録しています。削除した現場の履歴も保持されます。</p>
    <label htmlFor="audit-entity">対象</label><select id="audit-entity" disabled={busy} value={entity} onChange={e => { setBusy(true); setError(""); setEntries([]); setCursor(null); setEntity(e.target.value); }}><option value="">すべて</option>{Object.entries(entities).map(([key, label]) => <option key={key} value={key}>{label}</option>)}</select><button disabled={busy} onClick={() => { setBusy(true); setError(""); setEntries([]); setCursor(null); setReload(x => x + 1); }}>最新の履歴を取得</button>
    {error && <p role="alert">{error}</p>}{entries.map(entry => <article className="project-card" key={entry.id}><h2>{entities[entry.entityType]} #{entry.entityId}：{actions[entry.action] ?? entry.action}</h2><p>{entry.actorName} ／ {new Date(entry.createdAt).toLocaleString("ja-JP", { timeZone: "Asia/Tokyo" })}</p>{entry.projectId && <p>現場番号：{entry.projectId}</p>}<ul>{entry.changes.map(change => <li key={change.field}>{fields[change.field] ?? change.field}：{value(change.before)} → {value(change.after)}</li>)}</ul></article>)}
    {!busy && entries.length === 0 && !error && <p>変更履歴はありません。</p>}{busy && <p role="status">読み込み中…</p>}{cursor && <button disabled={busy} onClick={() => void next()}>さらに50件表示</button>}</>}
  </main>;
}
