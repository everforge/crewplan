import { useState, type FormEvent } from "react";
import { api, type Role } from "../api";
import type { TeamContext } from "./TeamLayout";

export function MembersPage({ ctx }: { ctx: TeamContext }) {
  const { team, reload } = ctx;
  const [email, setEmail] = useState("");
  const [role, setRole] = useState<Role>("manager");
  const [error, setError] = useState("");
  const save = async (e: FormEvent) => {
    e.preventDefault();
    setError("");
    try {
      await api("PUT", `/api/teams/${team.id}/members`, { email, role });
      setEmail("");
      await reload();
    } catch (err) {
      setError((err as Error).message);
    }
  };
  return (
    <section className="stack">
      <table className="ledger">
        <thead><tr><th>Name</th><th>Email</th><th>Role</th></tr></thead>
        <tbody>
          {team.members.map((m) => <tr key={m.id}><td>{m.name}</td><td className="muted">{m.email}</td><td>{m.role}</td></tr>)}
        </tbody>
      </table>
      {team.role === "owner" ? (
        <form onSubmit={save} className="card row">
          <label className="grow">Email of an existing user<input type="email" value={email} onChange={(e) => setEmail(e.target.value)} required /></label>
          <label>Role
            <select value={role} onChange={(e) => setRole(e.target.value as Role)}>
              <option value="viewer">viewer</option><option value="manager">manager</option><option value="owner">owner</option>
            </select>
          </label>
          <button type="submit">Add or change</button>
        </form>
      ) : <p className="muted">Only owners can change members.</p>}
      {error && <p className="error">{error}</p>}
    </section>
  );
}
