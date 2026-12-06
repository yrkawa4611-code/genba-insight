import { useContext, useEffect, useLayoutEffect, useRef, useState } from "react";
import { UNSAFE_DataRouterContext } from "react-router-dom";
import { DiscardDialog, RouteGuard } from "./UnsavedChangesDialog";

// The baseline is the displayed draft, including defaults and values loaded for editing.
export function useUnsavedChanges(values: readonly unknown[]) {
  const snapshot = JSON.stringify(values);
  const [baseline, setBaseline] = useState(snapshot);
  const dirty = useRef(false);
  const [pending, setPending] = useState<(() => void) | null>(null);
  const dataRouter = useContext(UNSAFE_DataRouterContext);
  useLayoutEffect(() => { dirty.current = snapshot !== baseline; }, [snapshot, baseline]);
  useEffect(() => {
    const beforeUnload = (event: BeforeUnloadEvent) => {
      if (dirty.current) { event.preventDefault(); event.returnValue = ""; }
    };
    window.addEventListener("beforeunload", beforeUnload);
    return () => window.removeEventListener("beforeunload", beforeUnload);
  }, []);
  const reset = (nextValues: readonly unknown[] = values) => {
    // Clear synchronously: successful saves may navigate before React renders again.
    dirty.current = false;
    setBaseline(JSON.stringify(nextValues));
  };
  const confirmDiscard = (action: () => void) => {
    if (dirty.current) setPending(() => action);
    else action();
  };
  const confirmation = <>
    {dataRouter && <RouteGuard isDirty={() => dirty.current} />}
    {pending && <DiscardDialog onStay={() => setPending(null)} onDiscard={() => { setPending(null); pending(); }} />}
  </>;
  return { reset, confirmDiscard, confirmation };
}
