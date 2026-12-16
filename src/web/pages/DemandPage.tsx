import { useCallback, useEffect, useState, type FormEvent } from "react";
import { api, can, WEEKDAYS, type DemandRow } from "../api";
import { hhmm, parseHhmm } from "../../core/time";
import type { TeamContext } from "./TeamLayout";

export function DemandPage({ ctx }: { ctx: TeamContext }) {
  const { team, skills } = ctx;
  const base = `/api/teams/${team.id}`;
  const [rows, setRows] = useState<DemandRow[]>([]);
  const [days, setDays] = useState<number[]>([0, 1, 2, 3, 4]);
  const [start, setStart] = useState("09:00");
  const [end, setEnd] = useState("17:00");
  const [skillId, setSkillId] = useState<number>(skills[0]?.id ?? 0);
  const [headcount, setHeadcount] = useState(1);
  const [error, setError] = useState("");

  const load = useCallback(async () => setRows(await api("GET", `${base}/demand`)), [base]);
  useEffect(() => {
    load().catch((e) => setError(e.message));
  }, [load]);

  const add = async (e: FormEvent) => {
    e.preventDefault();
    setError("");
    const s = parseHhmm(start)!;
    let en = parseHhmm(end)!;
    if (en <= s) en += 1440; // crosses midnight
    try {
      await api("POST", `${base}/demand`, { weekdays: days, start: s, end: en, skillId, headcount });
      await load();
    } catch (err) {
      setError((err as Error).message);
    }
  };
  const remove = async (id: number) => {
    await api("DELETE", `${base}/demand/${id}`);
    await load();
  };
  const skill = (id: number) => skills.find((s) => s.id === id);

  return (
    <section className="stack">
      <p className="muted">The weekly pattern of positions to fill. New schedules copy it into concrete shifts; you can then adjust single shifts.</p>
      <div className="week-template">
        {WEEKDAYS.map((d, wd) => (
          <div key={d} className="card">
            <h3>{d}</h3>
            {rows.filter((r) => r.weekday === wd).map((r) => (
              <div key={r.id} className="chip block" style={{ borderColor: skill(r.skillId)?.color }}>
                {hhmm(r.start)}–{hhmm(r.end)}{r.end > 1440 ? "+1" : ""} · {skill(r.skillId)?.name} ×{r.headcount}
                {can(team.role, "manager") && <button className="link" aria-label="Remove" onClick={() => remove(r.id)}>×</button>}
              </div>
            ))}
          </div>
        ))}
      </div>
      {can(team.role, "manager") && (
        <form onSubmit={add} className="card stack">
          <h3>Add positions</h3>
          <div className="row wrap">
            {WEEKDAYS.map((d, i) => (
              <label key={d} className="inline"><input type="checkbox" checked={days.includes(i)} onChange={(e) => setDays(e.target.checked ? [...days, i] : days.filter((x) => x !== i))} />{d}</label>
            ))}
          </div>
          <div className="row wrap">
            <label>From<input type="time" value={start} onChange={(e) => setStart(e.target.value)} required /></label>
            <label>To<input type="time" value={end} onChange={(e) => setEnd(e.target.value)} required /></label>
            <label>Skill<select value={skillId} onChange={(e) => setSkillId(Number(e.target.value))}>{skills.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</select></label>
            <label>People<input className="narrow" type="number" min={1} value={headcount} onChange={(e) => setHeadcount(Number(e.target.value))} /></label>
            <button type="submit">Add</button>
          </div>
        </form>
      )}
      {error && <p className="error">{error}</p>}
    </section>
  );
}
