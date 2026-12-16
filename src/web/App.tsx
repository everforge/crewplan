import { useEffect, useState } from "react";
import { api, type User } from "./api";
import { go, useRoute } from "./router";
import { AuthPage } from "./pages/AuthPage";
import { TeamsPage } from "./pages/TeamsPage";
import { TeamLayout } from "./pages/TeamLayout";

export function App() {
  const [user, setUser] = useState<User | null | undefined>(undefined);
  const route = useRoute();

  useEffect(() => {
    api<User>("GET", "/api/me").then(setUser, () => setUser(null));
  }, []);

  if (user === undefined) return <div className="loading">Loading…</div>;
  if (user === null) return <AuthPage onSignedIn={(u) => { setUser(u); go("/"); }} />;

  const logout = async () => {
    await api("POST", "/api/auth/logout");
    setUser(null);
  };

  return (
    <div className="app">
      <header className="topbar">
        <a href="#/" className="brand">Crewplan</a>
        <span className="spacer" />
        <span className="who">{user.name}</span>
        <button className="link" onClick={logout}>Sign out</button>
      </header>
      {route[0] === "teams" && route[1] ? <TeamLayout teamId={Number(route[1])} route={route.slice(2)} /> : <TeamsPage />}
    </div>
  );
}
