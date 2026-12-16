import { useCallback, useEffect, useState } from "react";
import { api, type Skill, type Team } from "../api";
import { SchedulesPage } from "./SchedulesPage";
import { SchedulePage } from "./SchedulePage";
import { StaffPage } from "./StaffPage";
import { DemandPage } from "./DemandPage";
import { RulesPage } from "./RulesPage";
import { MembersPage } from "./MembersPage";

export interface TeamContext {
  team: Team;
  skills: Skill[];
  reload: () => Promise<void>;
}

const TABS: Array<[string, string]> = [
  ["", "Schedules"],
  ["staff", "Staff"],
  ["demand", "Demand"],
  ["rules", "Rules"],
  ["members", "Members"],
];

export function TeamLayout({ teamId, route }: { teamId: number; route: string[] }) {
  const [team, setTeam] = useState<Team | null>(null);
  const [skills, setSkills] = useState<Skill[]>([]);
  const [error, setError] = useState("");

  const reload = useCallback(async () => {
    try {
      setTeam(await api<Team>("GET", `/api/teams/${teamId}`));
      setSkills(await api<Skill[]>("GET", `/api/teams/${teamId}/skills`));
    } catch (err) {
      setError((err as Error).message);
    }
  }, [teamId]);

  useEffect(() => {
    reload();
  }, [reload]);

  if (error) return <main className="page"><p className="error">{error}</p></main>;
  if (!team) return <main className="page">Loading…</main>;
  const ctx: TeamContext = { team, skills, reload };
  const tab = route[0] ?? "";

  let content;
  if (tab === "schedules" && route[1]) content = <SchedulePage ctx={ctx} scheduleId={Number(route[1])} />;
  else if (tab === "staff") content = <StaffPage ctx={ctx} />;
  else if (tab === "demand") content = <DemandPage ctx={ctx} />;
  else if (tab === "rules") content = <RulesPage ctx={ctx} />;
  else if (tab === "members") content = <MembersPage ctx={ctx} />;
  else content = <SchedulesPage ctx={ctx} />;

  return (
    <main className={tab === "schedules" && route[1] ? "page wide" : "page"}>
      <h1>{team.name} <span className="muted small">{team.role}</span></h1>
      <nav className="tabs">
        {TABS.map(([path, label]) => (
          <a key={path} href={`#/teams/${teamId}${path ? `/${path}` : ""}`} className={tab === path || (path === "" && tab === "schedules") ? "active" : ""}>
            {label}
          </a>
        ))}
      </nav>
      {content}
    </main>
  );
}
