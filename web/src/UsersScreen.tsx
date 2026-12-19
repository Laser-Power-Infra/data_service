import { useCallback, useEffect, useState } from "react";
import { api, type Role, type User } from "./api";
import { formatIST } from "./format";
import { useAction } from "./useAction";

export default function UsersScreen() {
  const [users, setUsers] = useState<User[] | null>(null);
  const [loadError, setLoadError] = useState("");
  const reload = useCallback(
    () =>
      api.users().then(
        (u) => {
          setUsers(u);
          setLoadError("");
        },
        (e: Error) => setLoadError(e.message),
      ),
    [],
  );
  useEffect(() => void reload(), [reload]);
  // One error line for the table; a failed change also reloads so the selects show the server's truth.
  const { error, busy, run } = useAction(reload);
  const act = async (fn: () => Promise<unknown>) => {
    const ok = await run(fn);
    if (!ok) void reload();
    return ok;
  };

  return (
    <section>
      <h1>Users</h1>
      {loadError && <p className="error" role="alert">{loadError}</p>}
      {error && <p className="error" role="alert">{error}</p>}
      {!users && !loadError && <p>Loading…</p>}
      {users && (
        <table>
          <thead>
            <tr><th>Email</th><th>Role</th><th>Created (IST)</th><th>Actions</th></tr>
          </thead>
          <tbody>
            {users.map((u) => (
              <UserRow key={u.id} user={u} busy={busy} act={act} />
            ))}
          </tbody>
        </table>
      )}
      <AddUser onChange={reload} />
    </section>
  );
}

function UserRow({ user: u, busy, act }: { user: User; busy: boolean; act: (fn: () => Promise<unknown>) => Promise<boolean> }) {
  const [resetting, setResetting] = useState(false);
  const [reset, setReset] = useState(false);
  const [password, setPassword] = useState("");

  return (
    <tr>
      <td>{u.email}</td>
      <td>
        <select aria-label={`Role of ${u.email}`} value={u.role} disabled={busy} onChange={(e) => void act(() => api.patchUser(u.id, { role: e.target.value as Role }))}>
          <option value="admin">admin</option>
          <option value="user">user</option>
        </select>
      </td>
      <td>{formatIST(u.created_at)}</td>
      <td className="actions">
        {resetting ? (
          <form
            className="inline"
            onSubmit={(e) => {
              e.preventDefault();
              void act(() => api.patchUser(u.id, { password })).then((ok) => {
                if (!ok) return;
                setResetting(false);
                setPassword("");
                setReset(true);
              });
            }}
          >
            <label>New password <input type="password" autoComplete="new-password" minLength={8} value={password} onChange={(e) => setPassword(e.target.value)} required autoFocus /></label>
            <button type="submit" className="primary">Save</button>
            <button type="button" onClick={() => setResetting(false)}>Cancel</button>
          </form>
        ) : (
          <>
            <button onClick={() => { setResetting(true); setReset(false); }}>Reset password</button>
            {reset && <span role="status" className="muted">Password reset</span>}
          </>
        )}
        <button className="danger" disabled={busy} onClick={() => window.confirm(`Delete user ${u.email}?`) && void act(() => api.deleteUser(u.id))}>Delete</button>
      </td>
    </tr>
  );
}

function AddUser({ onChange }: { onChange: () => unknown }) {
  const [email, setEmail] = useState("");
  const [role, setRole] = useState<Role>("user");
  const [password, setPassword] = useState("");
  const { error, busy, run } = useAction(onChange);

  return (
    <form
      className="panel"
      onSubmit={(e) => {
        e.preventDefault();
        void run(() => api.addUser(email, role, password)).then((ok) => {
          if (ok) {
            setEmail("");
            setPassword("");
          }
        });
      }}
    >
      <h2>Add user</h2>
      <label>Email <input type="email" value={email} onChange={(e) => setEmail(e.target.value)} required /></label>
      <label>
        Role
        <select value={role} onChange={(e) => setRole(e.target.value as Role)}>
          <option value="user">user</option>
          <option value="admin">admin</option>
        </select>
      </label>
      <label>Password (min 8 characters) <input type="password" autoComplete="new-password" minLength={8} value={password} onChange={(e) => setPassword(e.target.value)} required /></label>
      {error && <p className="error" role="alert">{error}</p>}
      <button type="submit" className="primary" disabled={busy}>Add user</button>
    </form>
  );
}
