// Typed fetch helpers. The types mirror the API contract in docs/dashboard-plan.md.

export type Role = "admin" | "user";
export type RunStatus = "running" | "success" | "failed" | "timeout";

export interface Me { email: string; role: Role; auth: boolean }
export interface LastRun {
  id: number;
  status: RunStatus;
  /** Whether that run was a dry run: not always the script's own mode, right after Dry run is ticked or unticked. */
  dry: boolean;
  started_at: string;
  finished_at: string | null;
  duration_ms: number | null;
  exit_code: number | null;
}
export interface Script {
  id: number;
  job: string;
  about: string;
  enabled: boolean;
  /** Dry mode: every run of it reads everything and writes nothing. */
  dry: boolean;
  running: boolean;
  last_run: LastRun | null;
}
export interface Project { id: number; name: string; scripts: Script[] }
export interface Run {
  id: number;
  job: string;
  status: RunStatus;
  trigger: string;
  args: string;
  dry: boolean;
  started_at: string;
  finished_at: string | null;
  duration_ms: number | null;
  exit_code: number | null;
  log: string | null;
}
export interface Job { name: string; about: string }
export interface User { id: number; email: string; role: Role; created_at: string }

export class ApiError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

// A 401 from any call (sign-in on) sends the user back to the sign-in screen.
let onUnauthorized: () => void = () => {};
export function setUnauthorizedHandler(fn: () => void) {
  onUnauthorized = fn;
}

async function request<T>(method: string, path: string, body?: unknown, quiet401 = false): Promise<T> {
  const init: RequestInit = { method };
  if (body !== undefined) {
    init.headers = { "Content-Type": "application/json" };
    init.body = JSON.stringify(body);
  }
  let res: Response;
  try {
    res = await fetch(path, init);
  } catch {
    throw new ApiError(0, "Cannot reach the server.");
  }
  const data = await res.json().catch(() => null);
  if (!res.ok) {
    if (res.status === 401 && !quiet401) onUnauthorized();
    const msg = data && typeof data.error === "string" ? data.error : `Request failed (${res.status}).`;
    throw new ApiError(res.status, msg);
  }
  return data as T;
}

const get = <T>(p: string) => request<T>("GET", p);
const send = <T>(m: string, p: string, b?: unknown) => request<T>(m, p, b);

export const api = {
  me: () => request<Me>("GET", "/api/me", undefined, true),
  login: (email: string, password: string) =>
    request<{ email: string; role: Role }>("POST", "/api/login", { email, password }, true),
  logout: () => send<{ ok: true }>("POST", "/api/logout"),
  projects: () => get<{ projects: Project[] }>("/api/projects").then((r) => r.projects),
  run: (id: number) => get<Run>(`/api/runs/${id}`),
  jobs: () => get<{ jobs: Job[] }>("/api/jobs").then((r) => r.jobs),
  addProject: (name: string) => send("POST", "/api/projects", { name }),
  renameProject: (id: number, name: string) => send("PATCH", `/api/projects/${id}`, { name }),
  deleteProject: (id: number) => send("DELETE", `/api/projects/${id}`),
  addScript: (project_id: number, job: string) => send("POST", "/api/scripts", { project_id, job }),
  patchScript: (id: number, patch: { project_id?: number; enabled?: boolean; dry?: boolean }) =>
    send("PATCH", `/api/scripts/${id}`, patch),
  // Hides the script from its project and turns it off; the backend keeps it and its run history.
  runNow: (id: number) => send("POST", `/api/scripts/${id}/run`),
  deleteHistory: (id: number) => send("DELETE", `/api/scripts/${id}/runs`),
  users: () => get<{ users: User[] }>("/api/users").then((r) => r.users),
  addUser: (email: string, role: Role, password: string) => send("POST", "/api/users", { email, role, password }),
  patchUser: (id: number, patch: { role?: Role; password?: string }) => send("PATCH", `/api/users/${id}`, patch),
  deleteUser: (id: number) => send("DELETE", `/api/users/${id}`),
};
