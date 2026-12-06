import { useIsAdmin } from "../identity";
import { useUnsavedChanges } from "./UnsavedChanges";
import { useEffect, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { apiUrl, authFetch } from "../auth";
import { dateKey } from "../schedule";

export type CalendarEntry = {
  id: number; projectId: number | null; title: string; recorderName: string;
  startDate: string; plannedEndDate: string | null; memo: string | null;
};
export type CalendarProject = {
  id: number; name: string | null; address: string; startDate: string;
  plannedEndDate: string | null; completedDate: string | null; profitFinalizedAt: string | null;
};
export type CalendarDraft = Omit<CalendarEntry, "id"> & { id?: number; profitFinalizedAt?: string | null };
type Props = { draft: CalendarDraft; onClose: () => void; onSaved: () => Promise<void> };

export default function CalendarEntryEditor({ draft, onClose, onSaved }: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const navigate = useNavigate();
  const submitting = useRef(false);
  const savedEntryId = useRef(draft.id);
  const isAdmin = useIsAdmin();
  const [title, setTitle] = useState(draft.title);
  const [recorderName, setRecorderName] = useState(draft.recorderName);
  const [startDate, setStartDate] = useState(dateKey(draft.startDate));
  const [plannedEndDate, setPlannedEndDate] = useState(dateKey(draft.plannedEndDate));
  const projectId = draft.projectId;
  const [memo, setMemo] = useState(draft.memo || "");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [completedAction, setCompletedAction] = useState<"saved" | "deleted" | null>(null);
  const unsaved = useUnsavedChanges([title, recorderName, startDate, plannedEndDate, memo]);
  const close = () => unsaved.confirmDiscard(onClose);
  useEffect(() => { dialog.current?.showModal(); }, []);

  const refreshAfterMutation = async (action: "saved" | "deleted") => {
    try {
      await onSaved();
      onClose();
    } catch {
      setError(`予定は${action === "saved" ? "保存" : "削除"}済みです。一覧の取得に失敗しました。「一覧を再取得」を押してください。`);
    }
  };

  const retryRefresh = async () => {
    if (submitting.current || !completedAction) return;
    submitting.current = true;
    setSaving(true);
    try { await refreshAfterMutation(completedAction); }
    finally { submitting.current = false; setSaving(false); }
  };

  const remove = async () => {
    if (submitting.current || completedAction || projectId || !savedEntryId.current) return;
    if (!window.confirm("この予定を削除しますか？削除すると元に戻せません。")) return;
    submitting.current = true;
    setSaving(true);
    setError("");
    try {
      const response = await authFetch(`${apiUrl}/calendar/${savedEntryId.current}`, { method: "DELETE" });
      if (!response.ok) throw new Error((await response.json()).message || "予定を削除できませんでした。");
      setCompletedAction("deleted");
      unsaved.reset();
      await refreshAfterMutation("deleted");
    } catch (error) {
      setError(error instanceof Error ? error.message : "通信に失敗しました。");
    } finally { submitting.current = false; setSaving(false); }
  };

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (submitting.current || completedAction || draft.profitFinalizedAt) return;
    const action = (event.nativeEvent as SubmitEvent).submitter?.getAttribute("value");
    setError("");
    if (plannedEndDate && plannedEndDate < startDate) { setError("完工予定日は着工日以降にしてください。"); return; }
    submitting.current = true;
    setSaving(true);
    try {
      const response = await authFetch(`${apiUrl}/calendar${savedEntryId.current ? `/${savedEntryId.current}` : ""}`, {
        method: savedEntryId.current ? "PUT" : "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ title: title.trim(), recorderName: recorderName.trim(), startDate, plannedEndDate: plannedEndDate || null, projectId: projectId ? Number(projectId) : null, memo: memo.trim() || null }),
      });
      if (!response.ok) {
        const result = await response.json();
        throw new Error(result.message || "予定を保存できませんでした。入力内容を確認してください。");
      }
      const entry: CalendarEntry = await response.json();
      savedEntryId.current = entry.id;
      unsaved.reset();
      if (action === "register" && !entry.projectId) {
        const params = new URLSearchParams({ calendarEntryId: String(entry.id), name: entry.title, startDate: dateKey(entry.startDate), plannedEndDate: dateKey(entry.plannedEndDate) });
        navigate(`/projects/create?${params}`);
        return;
      }
      setCompletedAction("saved");
      await refreshAfterMutation("saved");
    } catch (error) { setError(error instanceof Error ? error.message : "通信に失敗しました。"); }
    finally { submitting.current = false; setSaving(false); }
  };

  return <dialog className="calendar-dialog" ref={dialog} aria-labelledby="entry-editor-title" onCancel={event => { event.preventDefault(); if (!saving) close(); }}>
    {unsaved.confirmation}
    <form onSubmit={submit}>
      <h2 id="entry-editor-title">{draft.id ? "予定を編集" : "予定を追加"}</h2>
      {draft.profitFinalizedAt && <p role="status">採算確定済みのため予定を変更できません。現場詳細で確定を解除してください。</p>}
      <fieldset disabled={saving || completedAction !== null || Boolean(draft.profitFinalizedAt)}>
        <label htmlFor="entry-title">現場名・予定名</label><input id="entry-title" value={title} onChange={event => setTitle(event.target.value)} required maxLength={200} />
        <label htmlFor="entry-recorder">記入者名</label><input id="entry-recorder" value={recorderName} onChange={event => setRecorderName(event.target.value)} required maxLength={100} placeholder="例：田中" />
        <p className="calendar-help">予定に表示する記入者名を入力してください。操作したアカウントは変更履歴に記録します。</p>
        <label htmlFor="entry-start">着工日</label><input id="entry-start" type="date" value={startDate} onChange={event => setStartDate(event.target.value)} required />
        <label htmlFor="entry-end">完工予定日（任意）</label><input id="entry-end" type="date" value={plannedEndDate} min={startDate || undefined} onChange={event => setPlannedEndDate(event.target.value)} />
        {projectId && <p className="calendar-help">日付を変更すると、紐づけた現場の日付も更新します。</p>}
        <label htmlFor="entry-memo">メモ（任意）</label><textarea id="entry-memo" value={memo} onChange={event => setMemo(event.target.value)} maxLength={2000} rows={3} />
      </fieldset>
      {error && <p className="text-danger" role="alert">{error}</p>}
      <div className="header-actions">
        <button type="button" className="button button-secondary" onClick={close} disabled={saving}>閉じる</button>
        {completedAction ? <button type="button" className="button button-primary" disabled={saving} onClick={() => void retryRefresh()}>一覧を再取得</button> : <>
        <button type="submit" value="save" className="button button-primary" disabled={saving || Boolean(draft.profitFinalizedAt)}>{saving ? "処理中…" : projectId ? "変更を保存" : "予定を保存"}</button>
        {projectId
          ? <button type="button" className="button button-secondary" disabled={saving} onClick={() => navigate(`/projects/${projectId}`)}>現場詳細を開く</button>
          : <button type="submit" value="register" className="button button-secondary" disabled={saving}>現場として登録</button>}
        {isAdmin && !projectId && draft.id !== undefined && <button type="button" className="button button-danger" disabled={saving} onClick={() => void remove()}>予定を削除</button>}
        </>}
      </div>
      {!projectId && <p className="calendar-help">「現場として登録」は予定を保存し、契約金額などの入力画面へ進みます。</p>}
    </form>
  </dialog>;
}
