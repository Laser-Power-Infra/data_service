import { useState } from "react";
import { api, type Me } from "./api";
import { useAction } from "./useAction";

export default function SignIn({ onDone }: { onDone: (me: Me) => void }) {
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const { error, busy, run } = useAction();

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    // /api/me gives the full Me (with auth flag) after the cookie is set.
    void run(async () => {
      await api.login(email, password);
      onDone(await api.me());
    });
  };

  return (
    <main className="signin">
      <form className="panel" onSubmit={submit}>
        <h1>Sign in</h1>
        <label>
          Email
          <input type="email" autoComplete="username" value={email} onChange={(e) => setEmail(e.target.value)} required />
        </label>
        <label>
          Password
          <input type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} required />
        </label>
        {error && <p className="error" role="alert">{error}</p>}
        <button type="submit" className="primary" disabled={busy}>Sign in</button>
      </form>
    </main>
  );
}
