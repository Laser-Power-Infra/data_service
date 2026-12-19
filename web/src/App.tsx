import { useEffect, useState } from "react";
import { api, ApiError, setUnauthorizedHandler, type Me } from "./api";
import Projects from "./Projects";
import SignIn from "./SignIn";
import UsersScreen from "./UsersScreen";

type Screen = "projects" | "users";

export default function App() {
  // undefined = still asking /api/me, null = signed out
  const [me, setMe] = useState<Me | null | undefined>(undefined);
  const [screen, setScreen] = useState<Screen>("projects");
  const [fatal, setFatal] = useState("");

  useEffect(() => {
    setUnauthorizedHandler(() => setMe(null));
    api.me().then(setMe, (e: unknown) => {
      if (e instanceof ApiError && e.status === 401) setMe(null);
      else setFatal(e instanceof Error ? e.message : "Cannot load the dashboard.");
    });
  }, []);

  if (fatal) return <p className="error" role="alert">{fatal}</p>;
  if (me === undefined) return <p>Loading…</p>;
  if (me === null) return <SignIn onDone={(m) => { setScreen("projects"); setMe(m); }} />;

  const isAdmin = me.role === "admin";
  const signOut = () => void api.logout().then(() => setMe(null), (e: Error) => alert(`Could not sign out: ${e.message}`));

  return (
    <>
      {!me.auth && <div className="banner">Sign-in is off: everyone who can open this page is an admin.</div>}
      <header className="top">
        <strong>Run dashboard</strong>
        <nav>
          <button aria-current={screen === "projects"} onClick={() => setScreen("projects")}>Projects</button>
          {isAdmin && <button aria-current={screen === "users"} onClick={() => setScreen("users")}>Users</button>}
        </nav>
        {me.auth && (
          <span className="who">
            {me.email} ({me.role}) <button onClick={signOut}>Sign out</button>
          </span>
        )}
      </header>
      <main>{screen === "users" && isAdmin ? <UsersScreen /> : <Projects isAdmin={isAdmin} />}</main>
    </>
  );
}
