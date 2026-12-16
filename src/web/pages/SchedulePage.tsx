import { useCallback, useEffect, useMemo, useState } from "react";
import { api, ApiError, can, hours, WEEKDAYS, type ScheduleView } from "../api";
import type { Assignment, Instance, Score, Shift } from "../../core/model";
import { evaluate } from "../../core/validate";
import { addDays, hhmm, weekday } from "../../core/time";
import type { TeamContext } from "./TeamLayout";

const RULE_LABEL: Record<string, string> = {
  skill: "missing skill",
  overlap: "overlap",
  unavailable: "time off",
  rest: "too little rest",
  max_week: "over weekly hours",
  consecutive: "too many days in a row",
  overstaffed: "overstaffed",
  unknown: "unknown",
};

const timeRange = (s: Shift) => `${hhmm(s.start)}–${s.end === 1440 ? "24:00" : hhmm(s.end)}${s.end > 1440 ? "+1" : ""}`;

export function SchedulePage({ ctx, scheduleId }: { ctx: TeamContext; scheduleId: number }) {
  const { team, skills } = ctx;
  const url = `/api/teams/${team.id}/schedules/${scheduleId}`;
  const [view, setView] = useState<ScheduleView | null>(null);
  const [selected, setSelected] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<{ kind: "ok" | "error"; text: string } | null>(null);
  const [iterations, setIterations] = useState(200_000);

  const load = useCallback(async () => setView(await api<ScheduleView>("GET", url)), [url]);
  useEffect(() => {
    load().catch((e) => setNotice({ kind: "error", text: e.message }));
  }, [load]);

  const act = async (fn: (version: number) => Promise<unknown>, ok?: (r: any) => string) => {
    if (!view) return;
    setBusy(true);
    setNotice(null);
    try {
      const r = await fn(view.version);
      if (ok) setNotice({ kind: "ok", text: ok(r) });
    } catch (err) {
      const e = err as ApiError;
      setNotice({ kind: "error", text: e.status === 409 && /changed since/.test(e.message) ? "Someone else changed this schedule; it has been reloaded." : e.message });
    } finally {
      await load().catch(() => {});
      setBusy(false);
    }
  };

  const derived = useMemo(() => {
    if (!view) return null;
    const dates = Array.from({ length: view.days }, (_, i) => addDays(view.startDate, i));
    const shiftById = new Map(view.shifts.map((s) => [s.id, s]));
    const filled = new Map<number, number>();
    for (const a of view.assignments) filled.set(a.shiftId, (filled.get(a.shiftId) ?? 0) + 1);
    const bad = new Map<string, string[]>(); // "emp:shift" -> rules
    for (const v of view.violations) {
      for (const sid of v.shiftIds) {
        const k = `${v.employeeId ?? "-"}:${sid}`;
        bad.set(k, [...(bad.get(k) ?? []), v.rule]);
      }
    }
    const total = new Map<number, number>();
    for (const a of view.assignments) {
      const s = shiftById.get(a.shiftId)!;
      total.set(a.employeeId, (total.get(a.employeeId) ?? 0) + s.end - s.start);
    }
    return { dates, shiftById, filled, bad, total };
  }, [view]);

  if (!view || !derived) return <p>{notice?.text ?? "Loading…"}</p>;
  const { dates, shiftById, filled, bad, total } = derived;
  const editable = can(team.role, "manager") && view.status === "draft";
  const skill = (id: number) => skills.find((s) => s.id === id);
  const instance: Instance = { startDate: view.startDate, days: view.days, employees: view.employees, shifts: view.shifts, unavailability: view.unavailability, preferences: view.preferences, rules: view.rules };
  const sel = selected ? shiftById.get(selected) : undefined;
  const weeks = view.days / 7;

  return (
    <section className="stack">
      <div className="schedule-head">
        <div>
          <h2>{view.name} <span className={`badge ${view.status}`}>{view.status}</span></h2>
          <p className="muted small">{dates[0]} – {dates[dates.length - 1]} · version {view.version}</p>
        </div>
        <ScoreChips score={view.score} />
        <div className="row wrap">
          {editable && (
            <>
              <select value={iterations} onChange={(e) => setIterations(Number(e.target.value))} aria-label="Solver effort">
                <option value={50_000}>Quick</option>
                <option value={200_000}>Normal</option>
                <option value={1_000_000}>Thorough</option>
              </select>
              <button disabled={busy} onClick={() => act((version) => api("POST", `${url}/solve`, { version, iterations, seed: Math.floor(Math.random() * 1e6) }), (r) => `Solved in ${r.stats.ms} ms: ${r.before.uncovered} → ${r.after.uncovered} open, penalty ${r.before.soft} → ${r.after.soft}.`)}>
                {busy ? "Working…" : "Auto-fill"}
              </button>
              <button className="secondary" disabled={busy} onClick={() => act((version) => api("POST", `${url}/solve`, { version, iterations, mode: "improve", seed: Math.floor(Math.random() * 1e6) }), (r) => `Improved: penalty ${r.before.soft} → ${r.after.soft}.`)}>Improve</button>
              <button className="secondary" disabled={busy || view.score.hard > 0} title={view.score.hard ? "Fix rule violations first" : ""} onClick={() => act((version) => api("POST", `${url}/publish`, { version }), () => "Published.")}>Publish</button>
            </>
          )}
          {can(team.role, "manager") && view.status === "published" && (
            <button className="secondary" disabled={busy} onClick={() => act((version) => api("POST", `${url}/reopen`, { version }), () => "Reopened as draft.")}>Reopen</button>
          )}
          <a className="button secondary" href={`${url}/export.csv`}>Export CSV</a>
        </div>
      </div>
      {notice && <p className={notice.kind}>{notice.text}</p>}

      <div className="roster-wrap">
        <div className="roster" style={{ gridTemplateColumns: `200px repeat(${view.days}, minmax(96px, 1fr))` }}>
          <div className="rh corner">Staff</div>
          {dates.map((d) => {
            const day = view.shifts.filter((s) => s.date === d);
            const need = day.reduce((a, s) => a + s.headcount, 0);
            const have = day.reduce((a, s) => a + (filled.get(s.id) ?? 0), 0);
            return (
              <div key={d} className={`rh ${weekday(d) >= 5 ? "weekend" : ""}`}>
                <div>{WEEKDAYS[weekday(d)]} {Number(d.slice(8))}</div>
                <div className={`cover ${have < need ? "short" : "full"}`}>{have}/{need}</div>
              </div>
            );
          })}

          <div className="rn open-label">Open positions</div>
          {dates.map((d) => (
            <div key={d} className="cell open">
              {view.shifts.filter((s) => s.date === d && (filled.get(s.id) ?? 0) < s.headcount).map((s) => (
                <button key={s.id} className={`shift open ${selected === s.id ? "sel" : ""}`} style={{ borderColor: skill(s.skillId)?.color }} onClick={() => setSelected(s.id)}>
                  {timeRange(s)} <b>{s.headcount - (filled.get(s.id) ?? 0)}</b>
                  <span className="sk">{skill(s.skillId)?.name}</span>
                </button>
              ))}
            </div>
          ))}

          {view.employees.map((e) => {
            const t = total.get(e.id) ?? 0;
            const under = t < e.minWeekMinutes * weeks;
            return [
              <div key={`n${e.id}`} className="rn">
                <div>{e.name}</div>
                <div className={`small ${under ? "warn" : "muted"}`} title={`${hours(t)} in this schedule`}>{hours(t / weeks)}/wk · contract {hours(e.minWeekMinutes)}–{hours(e.maxWeekMinutes)}</div>
              </div>,
              ...dates.map((d) => (
                <div key={`${e.id}${d}`} className={`cell ${view.unavailability.some((u) => u.employeeId === e.id && u.date === d) ? "off" : ""}`}>
                  {view.assignments
                    .filter((a) => a.employeeId === e.id && shiftById.get(a.shiftId)!.date === d)
                    .map((a) => {
                      const s = shiftById.get(a.shiftId)!;
                      const rules = bad.get(`${e.id}:${s.id}`);
                      return (
                        <button key={s.id} className={`shift ${rules ? "bad" : ""} ${selected === s.id ? "sel" : ""}`} style={{ borderColor: skill(s.skillId)?.color }} title={rules?.map((r) => RULE_LABEL[r]).join(", ")} onClick={() => setSelected(s.id)}>
                          {a.locked ? "🔒 " : ""}{timeRange(s)}
                          <span className="sk">{skill(s.skillId)?.name}</span>
                        </button>
                      );
                    })}
                </div>
              )),
            ];
          })}
        </div>
      </div>

      {sel && (
        <ShiftPanel
          shift={sel}
          view={view}
          instance={instance}
          skillName={skill(sel.skillId)?.name ?? "?"}
          editable={editable}
          busy={busy}
          onClose={() => setSelected(null)}
          act={act}
          url={url}
        />
      )}

      <div className="card">
        <h3>Rule violations ({view.violations.length})</h3>
        {view.violations.length === 0 ? <p className="muted small">None. This schedule can be published.</p> : (
          <ul className="violations">
            {view.violations.map((v, i) => <li key={i}><span className="tag bad">{RULE_LABEL[v.rule]}</span> {v.message}</li>)}
          </ul>
        )}
        {view.lastRun && <p className="muted small">Last auto-fill: seed {view.lastRun.seed}, {view.lastRun.iterations.toLocaleString()} iterations in {view.lastRun.ms} ms.</p>}
      </div>
    </section>
  );
}

function ScoreChips({ score }: { score: Score }) {
  return (
    <div className="score">
      <span className={`stat ${score.hard ? "bad" : "good"}`}><b>{score.hard}</b> rule breaks</span>
      <span className={`stat ${score.uncovered ? "warn" : "good"}`}><b>{score.uncovered}</b> open</span>
      <span className="stat" title={`under contract ${score.breakdown.underContract} · avoided times ${score.breakdown.avoid} · missed preferences ${score.breakdown.preferMiss} · weekend spread ${score.breakdown.weekendFairness}`}>
        <b>{score.soft}</b> penalty
      </span>
    </div>
  );
}

interface PanelProps {
  shift: Shift;
  view: ScheduleView;
  instance: Instance;
  skillName: string;
  editable: boolean;
  busy: boolean;
  url: string;
  onClose: () => void;
  act: (fn: (version: number) => Promise<unknown>, ok?: (r: any) => string) => Promise<void>;
}

/** Who is on the shift, and what happens to the score if each other person takes it. */
function ShiftPanel({ shift, view, instance, skillName, editable, busy, url, onClose, act }: PanelProps) {
  const current = view.assignments.filter((a) => a.shiftId === shift.id);
  const base: Assignment[] = view.assignments.map(({ shiftId, employeeId }) => ({ shiftId, employeeId }));
  const options = useMemo(() => {
    const onIt = new Set(current.map((a) => a.employeeId));
    return view.employees
      .filter((e) => e.skills.includes(shift.skillId) && !onIt.has(e.id))
      .map((e) => {
        const ev = evaluate(instance, [...base, { shiftId: shift.id, employeeId: e.id }]);
        const newRules = ev.violations.filter((v) => v.employeeId === e.id && v.shiftIds.includes(shift.id)).map((v) => RULE_LABEL[v.rule]);
        return { e, hard: ev.score.hard - view.score.hard, soft: Math.round((ev.score.soft - view.score.soft) * 100) / 100, rules: [...new Set(newRules)] };
      })
      .sort((a, b) => a.hard - b.hard || a.soft - b.soft || a.e.name.localeCompare(b.e.name));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [shift.id, view]);
  const full = current.length >= shift.headcount;

  return (
    <div className="card shift-panel">
      <div className="row">
        <h3 className="grow">{shift.date} · {timeRange(shift)} · {skillName} · {current.length}/{shift.headcount}</h3>
        <button className="link" onClick={onClose}>Close</button>
      </div>
      <div className="grid">
        <div>
          <h4>On this shift</h4>
          {current.length === 0 && <p className="muted small">Nobody yet.</p>}
          {current.map((a) => {
            const e = view.employees.find((x) => x.id === a.employeeId)!;
            return (
              <div key={a.employeeId} className="posting">
                <span>{a.locked ? "🔒 " : ""}{e.name} <span className="muted small">{a.source}</span></span>
                {editable && (
                  <span>
                    <button className="link" disabled={busy} onClick={() => act((version) => api("POST", `${url}/assignments/lock`, { version, shiftId: shift.id, employeeId: e.id, locked: !a.locked }))}>{a.locked ? "Unlock" : "Lock"}</button>
                    <button className="link" disabled={busy} onClick={() => act((version) => api("POST", `${url}/assignments/remove`, { version, shiftId: shift.id, employeeId: e.id }))}>Remove</button>
                  </span>
                )}
              </div>
            );
          })}
        </div>
        <div>
          <h4>Candidates</h4>
          {options.length === 0 && <p className="muted small">Nobody else has the {skillName} skill.</p>}
          <table className="candidates">
            <tbody>
              {options.map(({ e, hard, soft, rules }) => (
                <tr key={e.id} className={hard > 0 ? "breaks" : ""}>
                  <td>{e.name}</td>
                  <td className="small">{hard > 0 ? <span className="tag bad">{rules.join(", ") || `+${hard} breaks`}</span> : <span className={soft > 0 ? "warn" : "ok"}>{soft > 0 ? `+${soft}` : soft} penalty</span>}</td>
                  <td className="actions">
                    {editable && !full && (
                      <button className="link" disabled={busy} onClick={() => act((version) => api("POST", `${url}/assignments`, { version, shiftId: shift.id, employeeId: e.id, locked: true }))}>Assign</button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          {editable && full && <p className="muted small">The shift is full. Remove someone to swap.</p>}
        </div>
      </div>
    </div>
  );
}
