import { useCallback, useEffect, useRef, useState } from "react";
import { api, type Job, type Project, type Script } from "./api";
import { formatIST, statusInfo } from "./format";
import LogDrawer from "./LogDrawer";
import { useAction } from "./useAction";

const POLL_MS = 15_000;

type Act = ReturnType<typeof useAction>["run"];

export default function Projects({ isAdmin }: { isAdmin: boolean }) {
  const [projects, setProjects] = useState<Project[] | null>(null);
  const [loadError, setLoadError] = useState("");
  const [open, setOpen] = useState<Set<number>>(new Set());
  const [drawer, setDrawer] = useState<{ runId: number; script: Script } | null>(null);

  // Only the newest request may set state: an older answer must not overwrite a newer one.
  const seq = useRef(0);
  const reload = useCallback(() => {
    const n = ++seq.current;
    return api.projects().then(
      (p) => {
        if (n !== seq.current) return;
        setProjects(p);
        setLoadError("");
      },
      (e: Error) => n === seq.current && setLoadError(e.message),
    );
  }, []);

  // shortcut: polling, not push; switch to SSE if 15 s feels stale.
  useEffect(() => {
    void reload();
    const tick = () => document.visibilityState === "visible" && void reload();
    const timer = setInterval(tick, POLL_MS);
    document.addEventListener("visibilitychange", tick);
    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", tick);
    };
  }, [reload]);

  const toggle = (id: number) =>
    setOpen((prev) => {
      const next = new Set(prev);
      if (!next.delete(id)) next.add(id);
      return next;
    });

  const closeDrawer = useCallback(() => setDrawer(null), []);

  return (
    <section>
      <div className="toolbar">
        <h1>Projects</h1>
        {/* Deferred feature: adding projects (AddProject below is kept for it).
        {isAdmin && <AddProject onChange={reload} />} */}
      </div>
      {loadError && <p className="error" role="alert">{loadError}</p>}
      {!projects && !loadError && <p>Loading…</p>}
      {projects?.length === 0 && <p>No projects yet.</p>}
      {projects?.map((p) => (
        <ProjectCard
          key={p.id}
          project={p}
          all={projects}
          isOpen={open.has(p.id)}
          isAdmin={isAdmin}
          onToggle={() => toggle(p.id)}
          onChange={reload}
          onOpenLog={(runId, script) => setDrawer({ runId, script })}
        />
      ))}
      {drawer && (
        <LogDrawer
          runId={drawer.runId}
          scriptId={drawer.script.id}
          job={drawer.script.job}
          isAdmin={isAdmin}
          onClose={closeDrawer}
          onHistoryDeleted={reload}
        />
      )}
    </section>
  );
}

/** Deferred: not shown for now (exported so the unused code still compiles). */
export function AddProject({ onChange }: { onChange: () => unknown }) {
  const [adding, setAdding] = useState(false);
  const [name, setName] = useState("");
  const { error, busy, run } = useAction(onChange);

  if (!adding) return <button onClick={() => setAdding(true)}>Add project</button>;
  return (
    <form
      className="inline"
      onSubmit={(e) => {
        e.preventDefault();
        void run(() => api.addProject(name)).then((ok) => {
          if (ok) {
            setName("");
            setAdding(false);
          }
        });
      }}
    >
      <label>Project name <input value={name} onChange={(e) => setName(e.target.value)} maxLength={100} required autoFocus /></label>
      <button type="submit" className="primary" disabled={busy}>Save</button>
      <button type="button" onClick={() => setAdding(false)}>Cancel</button>
      {error && <span className="error" role="alert">{error}</span>}
    </form>
  );
}

interface CardProps {
  project: Project;
  all: Project[];
  isOpen: boolean;
  isAdmin: boolean;
  onToggle: () => void;
  onChange: () => unknown;
  onOpenLog: (runId: number, script: Script) => void;
}

function ProjectCard({ project, all, isOpen, isAdmin, onToggle, onChange, onOpenLog }: CardProps) {
  const { error, busy, run, clear } = useAction(onChange);
  const [renaming, setRenaming] = useState(false);
  const [name, setName] = useState(project.name);
  // Deferred feature: adding scripts.
  // const [addingScript, setAddingScript] = useState(false);
  const panel = `project-${project.id}`;

  // Every poll hands over a fresh `project`: an old action error is stale by then.
  useEffect(clear, [project]);

  const del = () => {
    if (window.confirm(`Delete project "${project.name}"?`)) void run(() => api.deleteProject(project.id));
  };

  return (
    <article className="project">
      <div className="project-head">
        <button className="project-card" aria-expanded={isOpen} aria-controls={panel} onClick={onToggle}>
          <span>{project.name}</span>
          <small>{project.scripts.length} script{project.scripts.length === 1 ? "" : "s"}</small>
        </button>
        {isAdmin && (
          <span className="actions">
            <button onClick={() => { setRenaming(!renaming); setName(project.name); clear(); }}>Rename</button>
            <button className="danger" onClick={del} disabled={busy}>Delete</button>
          </span>
        )}
      </div>
      {renaming && (
        <form
          className="inline"
          onSubmit={(e) => {
            e.preventDefault();
            void run(() => api.renameProject(project.id, name)).then((ok) => ok && setRenaming(false));
          }}
        >
          <label>New name <input value={name} onChange={(e) => setName(e.target.value)} maxLength={100} required autoFocus /></label>
          <button type="submit" className="primary" disabled={busy}>Save</button>
          <button type="button" onClick={() => setRenaming(false)}>Cancel</button>
        </form>
      )}
      {error && <p className="error" role="alert">{error}</p>}
      <div id={panel} hidden={!isOpen}>
        {isOpen && (
          <>
            {project.scripts.length === 0 ? (
              <p className="muted">No scripts in this project.</p>
            ) : (
              <table>
                <thead>
                  <tr>
                    <th>Script</th>
                    <th>Last run (IST)</th>
                    <th>Status</th>
                    <th>{isAdmin ? "On / Off" : "State"}</th>
                    {isAdmin && <th>Actions</th>}
                  </tr>
                </thead>
                <tbody>
                  {project.scripts.map((s) => (
                    <ScriptRow key={s.id} script={s} projects={all} isAdmin={isAdmin} act={run} busy={busy} onChange={onChange} onOpenLog={onOpenLog} />
                  ))}
                </tbody>
              </table>
            )}
            {/* Deferred feature: adding scripts (AddScript below is kept for it).
            {isAdmin &&
              (addingScript ? (
                <AddScript projectId={project.id} onChange={onChange} onDone={() => setAddingScript(false)} />
              ) : (
                <button onClick={() => setAddingScript(true)}>Add script</button>
              ))} */}
          </>
        )}
      </div>
    </article>
  );
}

interface RowProps {
  script: Script;
  projects: Project[];
  isAdmin: boolean;
  act: Act;
  busy: boolean;
  onChange: () => unknown;
  onOpenLog: (runId: number, script: Script) => void;
}

function ScriptRow({ script: s, projects, isAdmin, act, busy, onChange, onOpenLog }: RowProps) {
  const [editing, setEditing] = useState(false);
  const [dry, setDry] = useState(s.dry);
  const [projectId, setProjectId] = useState<number | null>(null);
  // The edit form's own error, shown beside it.
  const edit = useAction(onChange);
  // Running comes from the runner's memory, not the run log; the card goes back to Pass or Fail when the run ends.
  const st = statusInfo(s.running ? "running" : s.last_run?.status ?? null);
  const colSpan = isAdmin ? 5 : 4;

  const startEdit = () => {
    setDry(s.dry);
    edit.clear();
    setProjectId(projects.find((p) => p.scripts.some((x) => x.id === s.id))?.id ?? null);
    setEditing(true);
  };

  return (
    <>
      <tr>
        <td title={s.about}>
          {s.job}
          {s.dry && <span className="badge" title="Every run of this script is a dry run: it writes nothing">dry run</span>}
        </td>
        <td>{formatIST(s.last_run?.started_at)}</td>
        <td>
          {s.last_run ? (
            <button className="card" style={{ background: st.color }} title={st.title} aria-label={`${st.label}: open the last finished log of ${s.job}`} onClick={() => onOpenLog(s.last_run!.id, s)}>
              {st.label}
            </button>
          ) : (
            <span className="card" style={{ background: st.color }} title={st.title}>{st.label}</span>
          )}
          {!s.running && s.last_run && s.last_run.dry !== s.dry && <span className="badge" title="This run is from before the Dry run setting changed">{s.last_run.dry ? "dry run" : "real run"}</span>}
        </td>
        <td>
          {isAdmin ? (
            <button
              role="switch"
              aria-checked={s.enabled}
              aria-label={s.job}
              className={`switch ${s.enabled ? "on" : ""}`}
              disabled={busy}
              onClick={() => void act(() => api.patchScript(s.id, { enabled: !s.enabled }))}
            >
              {s.enabled ? "On" : "Off"}
            </button>
          ) : (
            <span className="muted">{s.enabled ? "On" : "Off"}</span>
          )}
        </td>
        {isAdmin && (
          <td className="actions">
            <button disabled={busy} onClick={() => void act(() => api.runNow(s.id))}>Run now</button>
            <button onClick={startEdit}>Edit</button>
          </td>
        )}
      </tr>
      {editing && (
        <tr>
          <td colSpan={colSpan}>
            <form
              className="inline"
              onSubmit={(e) => {
                e.preventDefault();
                void edit.run(() => api.patchScript(s.id, { dry, project_id: projectId ?? undefined })).then((ok) => ok && setEditing(false));
              }}
            >
              <label className="check">
                <input type="checkbox" checked={dry} onChange={(e) => setDry(e.target.checked)} />
                Dry run (reads everything, writes nothing to prod)
              </label>
              <label>
                Project
                <select value={projectId ?? ""} onChange={(e) => setProjectId(Number(e.target.value))}>
                  {projects.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
                </select>
              </label>
              <button type="submit" className="primary" disabled={edit.busy}>Save</button>
              <button type="button" onClick={() => setEditing(false)}>Cancel</button>
              {edit.error && <span className="error" role="alert">{edit.error}</span>}
            </form>
          </td>
        </tr>
      )}
    </>
  );
}

/** Deferred: not shown for now (exported so the unused code still compiles). */
export function AddScript({ projectId, onChange, onDone }: { projectId: number; onChange: () => unknown; onDone: () => void }) {
  const [jobs, setJobs] = useState<Job[]>([]);
  const [job, setJob] = useState("");
  const { error, busy, run } = useAction(onChange);
  const [loadError, setLoadError] = useState("");

  useEffect(() => {
    api.jobs().then(
      (j) => {
        setJobs(j);
        setJob(j[0]?.name ?? "");
      },
      (e: Error) => setLoadError(e.message),
    );
  }, []);

  return (
    <form
      className="inline"
      onSubmit={(e) => {
        e.preventDefault();
        void run(() => api.addScript(projectId, job)).then((ok) => ok && onDone());
      }}
    >
      <label>
        Job
        <select value={job} onChange={(e) => setJob(e.target.value)} required>
          {jobs.length === 0 && <option value="">No unused jobs</option>}
          {jobs.map((j) => <option key={j.name} value={j.name} title={j.about}>{j.name}</option>)}
        </select>
      </label>
      <button type="submit" className="primary" disabled={busy || !job}>Add (starts off)</button>
      <button type="button" onClick={onDone}>Cancel</button>
      {(error || loadError) && <span className="error" role="alert">{error || loadError}</span>}
    </form>
  );
}
