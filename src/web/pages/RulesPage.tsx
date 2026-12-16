import { useState, type FormEvent } from "react";
import { api, can } from "../api";
import type { Rules } from "../../core/model";
import type { TeamContext } from "./TeamLayout";

export function RulesPage({ ctx }: { ctx: TeamContext }) {
  const { team, reload } = ctx;
  const [rules, setRules] = useState<Rules>(team.rules);
  const [msg, setMsg] = useState("");
  const owner = can(team.role, "owner");
  const save = async (e: FormEvent) => {
    e.preventDefault();
    setMsg("");
    try {
      await api("PATCH", `/api/teams/${team.id}`, { rules });
      await reload();
      setMsg("Saved.");
    } catch (err) {
      setMsg((err as Error).message);
    }
  };
  const w = (k: keyof Rules["weights"], label: string, hint: string) => (
    <label>{label}
      <input type="number" min={0} step="any" disabled={!owner} value={rules.weights[k]} onChange={(e) => setRules({ ...rules, weights: { ...rules.weights, [k]: Number(e.target.value) } })} />
      <span className="small">{hint}</span>
    </label>
  );
  return (
    <form onSubmit={save} className="stack">
      <div className="card stack">
        <h3>Hard rules</h3>
        <p className="muted small">The solver never breaks these. Manual edits may, but a schedule with a broken rule cannot be published.</p>
        <div className="row wrap">
          <label>Minimum rest between shifts (hours)
            <input type="number" min={0} step="0.5" disabled={!owner} value={rules.minRestMinutes / 60} onChange={(e) => setRules({ ...rules, minRestMinutes: Math.round(Number(e.target.value) * 60) })} />
          </label>
          <label>Maximum days in a row
            <input type="number" min={1} disabled={!owner} value={rules.maxConsecutiveDays} onChange={(e) => setRules({ ...rules, maxConsecutiveDays: Number(e.target.value) })} />
          </label>
        </div>
        <p className="muted small">Always enforced too: required skill, no overlapping shifts, time off, weekly maximum hours, and no overstaffed shift.</p>
      </div>
      <div className="card stack">
        <h3>Soft goals (penalty weights)</h3>
        <div className="grid">
          {w("underContractHour", "Under contract minimum", "per missing hour in a week")}
          {w("avoidHit", "Avoided time", "per shift in a time someone asked to avoid")}
          {w("preferMiss", "Missed preference", "per shift outside someone's preferred times")}
          {w("weekendFairness", "Weekend fairness", "times the spread of weekend shifts")}
        </div>
      </div>
      {owner ? <div><button type="submit">Save rules</button></div> : <p className="muted">Only owners can change rules.</p>}
      {msg && <p className={msg === "Saved." ? "ok" : "error"}>{msg}</p>}
    </form>
  );
}
