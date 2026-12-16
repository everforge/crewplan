import { useCallback, useEffect, useState, type FormEvent } from "react";
import { api, can, hours, WEEKDAYS, type Pref, type StaffMember, type Unavailable } from "../api";
import { hhmm, parseHhmm } from "../../core/time";
import type { TeamContext } from "./TeamLayout";

interface Draft { name: string; minH: string; maxH: string; skillIds: number[]; active: boolean }
const blank = (general?: number): Draft => ({ name: "", minH: "0", maxH: "40", skillIds: general ? [general] : [], active: true });

export function StaffPage({ ctx }: { ctx: TeamContext }) {
  const { team, skills } = ctx;
  const base = `/api/teams/${team.id}`;
  const editable = can(team.role, "manager");
  const [staff, setStaff] = useState<StaffMember[]>([]);
  const [unav, setUnav] = useState<Unavailable[]>([]);
  const [prefs, setPrefs] = useState<Pref[]>([]);
  const [editing, setEditing] = useState<number | "new" | null>(null);
  const [draft, setDraft] = useState<Draft>(blank());
  const [selected, setSelected] = useState<number | null>(null);
  const [error, setError] = useState("");

  const load = useCallback(async () => {
    setStaff(await api("GET", `${base}/employees`));
    setUnav(await api("GET", `${base}/unavailability`));
    setPrefs(await api("GET", `${base}/preferences`));
  }, [base]);
  useEffect(() => {
    load().catch((e) => setError(e.message));
  }, [load]);

  const run = async (fn: () => Promise<unknown>) => {
    setError("");
    try {
      await fn();
      await load();
    } catch (err) {
      setError((err as Error).message);
    }
  };

  const startEdit = (e: StaffMember | null) => {
    setEditing(e ? e.id : "new");
    setDraft(e ? { name: e.name, minH: String(e.minWeekMinutes / 60), maxH: String(e.maxWeekMinutes / 60), skillIds: e.skillIds, active: e.active } : blank(skills[0]?.id));
  };

  const save = (ev: FormEvent) => {
    ev.preventDefault();
    const body = { name: draft.name, minWeekMinutes: Math.round(Number(draft.minH) * 60), maxWeekMinutes: Math.round(Number(draft.maxH) * 60), skillIds: draft.skillIds, active: draft.active };
    run(async () => {
      if (editing === "new") await api("POST", `${base}/employees`, body);
      else await api("PUT", `${base}/employees/${editing}`, body);
      setEditing(null);
    });
  };

  const skillName = (id: number) => skills.find((s) => s.id === id);
  const person = staff.find((s) => s.id === selected);

  return (
    <section className="stack">
      <table className="ledger staff">
        <thead><tr><th>Name</th><th>Skills</th><th className="num">Hours / week</th><th>Time off</th><th /></tr></thead>
        <tbody>
          {staff.map((e) => (
            <tr key={e.id} className={e.active ? "" : "archived"}>
              <td><button className="link" onClick={() => setSelected(e.id === selected ? null : e.id)}>{e.name}</button></td>
              <td>{e.skillIds.map((id) => <span key={id} className="chip" style={{ borderColor: skillName(id)?.color }}>{skillName(id)?.name}</span>)}</td>
              <td className="num">{hours(e.minWeekMinutes)} – {hours(e.maxWeekMinutes)}</td>
              <td className="muted small">{unav.filter((u) => u.employeeId === e.id).length || ""}</td>
              <td className="actions">{editable && <button className="link" onClick={() => startEdit(e)}>Edit</button>}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {editable && editing === null && <div><button onClick={() => startEdit(null)}>Add employee</button></div>}

      {editing !== null && (
        <form onSubmit={save} className="card stack">
          <h3>{editing === "new" ? "New employee" : "Edit employee"}</h3>
          <div className="row wrap">
            <label className="grow">Name<input value={draft.name} onChange={(e) => setDraft({ ...draft, name: e.target.value })} required /></label>
            <label>Min h/week<input className="narrow" type="number" min="0" step="0.5" value={draft.minH} onChange={(e) => setDraft({ ...draft, minH: e.target.value })} /></label>
            <label>Max h/week<input className="narrow" type="number" min="0" step="0.5" value={draft.maxH} onChange={(e) => setDraft({ ...draft, maxH: e.target.value })} /></label>
            <label className="inline"><input type="checkbox" checked={draft.active} onChange={(e) => setDraft({ ...draft, active: e.target.checked })} />Active</label>
          </div>
          <div className="row wrap">
            {skills.map((s) => (
              <label key={s.id} className="inline">
                <input type="checkbox" checked={draft.skillIds.includes(s.id)} onChange={(e) => setDraft({ ...draft, skillIds: e.target.checked ? [...draft.skillIds, s.id] : draft.skillIds.filter((x) => x !== s.id) })} />
                {s.name}
              </label>
            ))}
          </div>
          <div className="row">
            <button type="submit">Save</button>
            <button type="button" className="secondary" onClick={() => setEditing(null)}>Cancel</button>
          </div>
        </form>
      )}

      {person && <PersonDetail person={person} unav={unav.filter((u) => u.employeeId === person.id)} prefs={prefs.filter((p) => p.employeeId === person.id)} base={base} editable={editable} run={run} />}
      {editable && <SkillsCard ctx={ctx} run={run} />}
      {error && <p className="error">{error}</p>}
    </section>
  );
}

function PersonDetail({ person, unav, prefs, base, editable, run }: { person: StaffMember; unav: Unavailable[]; prefs: Pref[]; base: string; editable: boolean; run: (fn: () => Promise<unknown>) => Promise<void> }) {
  const [date, setDate] = useState("");
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [note, setNote] = useState("");
  const [wd, setWd] = useState(0);
  const [kind, setKind] = useState<"prefer" | "avoid">("avoid");
  const [pFrom, setPFrom] = useState("00:00");
  const [pTo, setPTo] = useState("24:00");

  const addUnav = (e: FormEvent) => {
    e.preventDefault();
    const start = from ? parseHhmm(from) : 0;
    const end = to ? parseHhmm(to) : 1440;
    run(() => api("POST", `${base}/unavailability`, { employeeId: person.id, date, start, end, note }));
  };
  const addPref = (e: FormEvent) => {
    e.preventDefault();
    run(() => api("POST", `${base}/preferences`, { employeeId: person.id, weekday: wd, start: parseHhmm(pFrom), end: parseHhmm(pTo), kind }));
  };
  const span = (s: number, e: number) => (s === 0 && e === 1440 ? "all day" : `${hhmm(s)}–${e === 1440 ? "24:00" : hhmm(e)}`);

  return (
    <div className="grid">
      <div className="card stack">
        <h3>{person.name}: time off</h3>
        {unav.length === 0 && <p className="muted small">None.</p>}
        {unav.map((u) => (
          <div key={u.id} className="posting">
            <span>{u.date} <span className="muted">{span(u.start, u.end)}</span> {u.note}</span>
            {editable && <button className="link" onClick={() => run(() => api("DELETE", `${base}/unavailability/${u.id}`))}>Remove</button>}
          </div>
        ))}
        {editable && (
          <form onSubmit={addUnav} className="row wrap">
            <input type="date" value={date} onChange={(e) => setDate(e.target.value)} required aria-label="Date off" />
            <input type="time" value={from} onChange={(e) => setFrom(e.target.value)} aria-label="From" />
            <input type="time" value={to} onChange={(e) => setTo(e.target.value)} aria-label="To" />
            <input placeholder="Note" value={note} onChange={(e) => setNote(e.target.value)} />
            <button type="submit">Add time off</button>
          </form>
        )}
      </div>
      <div className="card stack">
        <h3>{person.name}: preferences</h3>
        {prefs.length === 0 && <p className="muted small">None.</p>}
        {prefs.map((p) => (
          <div key={p.id} className="posting">
            <span>{p.kind === "avoid" ? "Avoid" : "Prefer"} {WEEKDAYS[p.weekday]} <span className="muted">{span(p.start, p.end)}</span></span>
            {editable && <button className="link" onClick={() => run(() => api("DELETE", `${base}/preferences/${p.id}`))}>Remove</button>}
          </div>
        ))}
        {editable && (
          <form onSubmit={addPref} className="row wrap">
            <select value={kind} onChange={(e) => setKind(e.target.value as "prefer" | "avoid")}><option value="avoid">Avoid</option><option value="prefer">Prefer</option></select>
            <select value={wd} onChange={(e) => setWd(Number(e.target.value))}>{WEEKDAYS.map((d, i) => <option key={d} value={i}>{d}</option>)}</select>
            <input type="time" value={pFrom} onChange={(e) => setPFrom(e.target.value)} aria-label="Preference from" />
            <input value={pTo} onChange={(e) => setPTo(e.target.value)} aria-label="Preference to" className="narrow" />
            <button type="submit">Add preference</button>
          </form>
        )}
      </div>
    </div>
  );
}

function SkillsCard({ ctx, run }: { ctx: TeamContext; run: (fn: () => Promise<unknown>) => Promise<void> }) {
  const [name, setName] = useState("");
  const [color, setColor] = useState("#067647");
  const add = (e: FormEvent) => {
    e.preventDefault();
    run(async () => {
      await api("POST", `/api/teams/${ctx.team.id}/skills`, { name, color });
      setName("");
      await ctx.reload();
    });
  };
  return (
    <form onSubmit={add} className="card row wrap">
      <span className="grow">{ctx.skills.map((s) => <span key={s.id} className="chip" style={{ borderColor: s.color }}>{s.name}</span>)}</span>
      <input placeholder="New skill" value={name} onChange={(e) => setName(e.target.value)} required />
      <input type="color" value={color} onChange={(e) => setColor(e.target.value)} aria-label="Skill color" />
      <button type="submit">Add skill</button>
    </form>
  );
}
