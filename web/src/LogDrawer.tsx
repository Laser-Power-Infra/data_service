import { useEffect, useRef, useState } from "react";
import { api, type Run } from "./api";
import { formatDuration, formatIST, statusInfo } from "./format";
import { useAction } from "./useAction";

interface Props {
  runId: number;
  scriptId: number;
  job: string;
  isAdmin: boolean;
  onClose: () => void;
  onHistoryDeleted: () => void;
}

export default function LogDrawer({ runId, scriptId, job, isAdmin, onClose, onHistoryDeleted }: Props) {
  const [run, setRun] = useState<Run | null>(null);
  const [loadError, setLoadError] = useState("");
  const logRef = useRef<HTMLPreElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);
  const asideRef = useRef<HTMLElement>(null);
  const pressedBackdrop = useRef(false);
  const { error, busy, run: act } = useAction();

  useEffect(() => {
    let live = true;
    api.run(runId).then(
      (r) => live && setRun(r),
      (e: Error) => live && setLoadError(e.message),
    );
    return () => {
      live = false;
    };
  }, [runId]);

  // Focus the drawer on open and give focus back to what opened it on close.
  useEffect(() => {
    const opener = document.activeElement as HTMLElement | null;
    // The opener can vanish (history deleted): fall back to its project card button.
    const fallback = opener?.closest("article")?.querySelector<HTMLElement>(".project-card");
    closeRef.current?.focus();
    return () => (opener?.isConnected ? opener : fallback)?.focus();
  }, []);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") return onClose();
      if (e.key !== "Tab") return;
      // Keep Tab inside the drawer (aria-modal).
      const items = asideRef.current?.querySelectorAll<HTMLElement>("button:not(:disabled), [tabindex='0']");
      if (!items?.length) return;
      const first = items[0];
      const last = items[items.length - 1];
      if (e.shiftKey && document.activeElement === first) (e.preventDefault(), last.focus());
      else if (!e.shiftKey && document.activeElement === last) (e.preventDefault(), first.focus());
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);
  // Open at the END of the log: that is where the failure is.
  useEffect(() => {
    const el = logRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [run]);

  const deleteHistory = () => {
    if (!window.confirm(`Delete all finished runs of ${job}? This cannot be undone.`)) return;
    void act(async () => {
      await api.deleteHistory(scriptId);
      onHistoryDeleted();
      onClose();
    });
  };

  const st = run ? statusInfo(run.status === "running" ? null : run.status) : null;

  return (
    <div
      className="backdrop"
      onMouseDown={(e) => (pressedBackdrop.current = e.target === e.currentTarget)}
      onClick={(e) => e.target === e.currentTarget && pressedBackdrop.current && onClose()}
    >
      <aside ref={asideRef} className="drawer" role="dialog" aria-modal="true" aria-labelledby="drawer-title">
        <header>
          <h2 id="drawer-title">Log: {job}</h2>
          <button ref={closeRef} onClick={onClose}>Close</button>
        </header>
        {loadError && <p className="error" role="alert">{loadError}</p>}
        {!run && !loadError && <p>Loading…</p>}
        {run && st && (
          <>
            <dl className="facts">
              <dt>Status</dt>
              <dd><span className="card" style={{ background: st.color }} title={st.title}>{run.status === "running" ? "Running" : st.label}</span> {run.status}</dd>
              <dt>Exit code</dt><dd>{run.exit_code ?? "—"}</dd>
              <dt>Started</dt><dd>{formatIST(run.started_at)} IST</dd>
              <dt>Finished</dt><dd>{run.finished_at ? `${formatIST(run.finished_at)} IST` : "—"}</dd>
              <dt>Duration</dt><dd>{formatDuration(run.duration_ms)}</dd>
              <dt>Trigger</dt><dd>{run.trigger}</dd>
              <dt>Args</dt><dd>{run.args || "—"}</dd>
            </dl>
            <pre className="log" ref={logRef} tabIndex={0} aria-label="Run log">{run.log || "(no output)"}</pre>
          </>
        )}
        {isAdmin && (
          <footer>
            <button className="danger" onClick={deleteHistory} disabled={busy}>Delete this script's history</button>
            {error && <p className="error" role="alert">{error}</p>}
          </footer>
        )}
      </aside>
    </div>
  );
}
