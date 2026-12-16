import { useEffect, useState, type FormEvent } from "react";
import { api, can, type ScheduleSummary } from "../api";
import { addDays, weekday } from "../../core/time";
import { go } from "../router";
import type { TeamContext } from "./TeamLayout";

function nextMonday(): string {
  const today = new Date().toISOString().slice(0, 10);
  return addDays(today, 7 - weekday(today));
}

export function SchedulesPage({ ctx }: { ctx: TeamContext }) {
  const { team } = ctx;
  const [list, setList] = useState<ScheduleSummary[]>([]);
  const [name, setName] = useState("");
  const [startDate, setStartDate] = useState(nextMonday());
  const [days, setDays] = useState(14);
  const [error, setError] = useState("");

  useEffect(() => {
    api<ScheduleSummary[]>("GET", `/api/teams/${team.id}/schedules`).then(setList, (e) => setError(e.message));
  }, [team.id]);

  const create = async (e: FormEvent) => {
    e.preventDefault();
    try {
      const s = await api<{ id: number }>("POST", `/api/teams/${team.id}/schedules`, { name: name || `From ${startDate}`, startDate, days });
      go(`/teams/${team.id}/schedules/${s.id}`);
    } catch (err) {
      setError((err as Error).message);
    }
  };

  return (
    <section className="stack">
      <table className="ledger">
        <thead><tr><th>Schedule</th><th>Dates</th><th>Status</th><th className="num">Filled</th></tr></thead>
        <tbody>
          {list.map((s) => (
            <tr key={s.id}>
              <td><a href={`#/teams/${team.id}/schedules/${s.id}`}>{s.name}</a></td>
              <td>{s.startDate} – {addDays(s.startDate, s.days - 1)}</td>
              <td><span className={`badge ${s.status}`}>{s.status}</span></td>
              <td className="num">{s.filled} / {s.positions}</td>
            </tr>
          ))}
          {list.length === 0 && <tr><td colSpan={4} className="muted">No schedules yet.</td></tr>}
        </tbody>
      </table>
      {can(team.role, "manager") && (
        <form onSubmit={create} className="card row wrap">
          <label className="grow">Name<input value={name} onChange={(e) => setName(e.target.value)} placeholder={`From ${startDate}`} /></label>
          <label>Start<input type="date" value={startDate} onChange={(e) => setStartDate(e.target.value)} required /></label>
          <label>Days<input className="narrow" type="number" min={1} max={42} value={days} onChange={(e) => setDays(Number(e.target.value))} /></label>
          <button type="submit">New schedule</button>
        </form>
      )}
      {error && <p className="error">{error}</p>}
    </section>
  );
}
