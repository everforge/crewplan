import { useEffect, useState, type FormEvent } from "react";
import { api } from "../api";
import { go } from "../router";

interface TeamRow { id: number; name: string; role: string; employees: number }

export function TeamsPage() {
  const [teams, setTeams] = useState<TeamRow[] | null>(null);
  const [name, setName] = useState("");
  const [error, setError] = useState("");

  useEffect(() => {
    api<TeamRow[]>("GET", "/api/teams").then(setTeams, (e) => setError(e.message));
  }, []);

  const create = async (e: FormEvent) => {
    e.preventDefault();
    try {
      const t = await api<{ id: number }>("POST", "/api/teams", { name });
      go(`/teams/${t.id}/staff`);
    } catch (err) {
      setError((err as Error).message);
    }
  };

  return (
    <main className="page">
      <h1>Your teams</h1>
      {teams?.length === 0 && <p className="muted">No teams yet. Create one to add staff and build a roster.</p>}
      <ul className="book-list">
        {teams?.map((t) => (
          <li key={t.id}>
            <a href={`#/teams/${t.id}`}>{t.name}</a> <span className="muted small">{t.role} · {t.employees} staff</span>
          </li>
        ))}
      </ul>
      <form onSubmit={create} className="card row">
        <label className="grow">New team<input value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. Harbor Street Market" required /></label>
        <button type="submit">Create team</button>
      </form>
      {error && <p className="error">{error}</p>}
    </main>
  );
}
