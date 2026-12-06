import { useEffect, useRef } from "react";
import { useBlocker } from "react-router-dom";

export function DiscardDialog({ onStay, onDiscard }: { onStay: () => void; onDiscard: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => { dialog.current?.showModal(); }, []);
  return <dialog ref={dialog} className="calendar-dialog" aria-labelledby="unsaved-title" onCancel={event => { event.preventDefault(); event.stopPropagation(); onStay(); }}>
    <h2 id="unsaved-title">保存されていない入力内容があります</h2>
    <p>この操作を続けると、変更内容が失われます。</p>
    <div className="unsaved-confirm-actions">
      <button type="button" className="button button-primary" autoFocus onClick={onStay}>入力を続ける</button>
      <button type="button" className="button button-secondary" onClick={onDiscard}>変更を破棄して移動</button>
    </div>
  </dialog>;
}

export function RouteGuard({ isDirty }: { isDirty: () => boolean }) {
  const blocker = useBlocker(isDirty);
  return blocker.state === "blocked" ? <DiscardDialog onStay={() => blocker.reset()} onDiscard={() => blocker.proceed()} /> : null;
}
