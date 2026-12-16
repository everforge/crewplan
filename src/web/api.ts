import type { Assignment, Employee, Preference, Rules, Score, Shift, Unavailability, Violation } from "../core/model";

export class ApiError extends Error {
  constructor(public status: number, message: string, public details?: unknown) {
    super(message);
  }
}

export async function api<T = any>(method: string, url: string, body?: unknown): Promise<T> {
  const res = await fetch(url, {
    method,
    headers: body === undefined ? {} : { "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
    credentials: "same-origin",
  });
  if (res.status === 204) return undefined as T;
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new ApiError(res.status, data.error ?? res.statusText, data.details);
  return data as T;
}

export type Role = "owner" | "manager" | "viewer";
export interface User { id: number; email: string; name: string }
export interface Team {
  id: number;
  name: string;
  role: Role;
  rules: Rules;
  members: Array<{ id: number; name: string; email: string; role: Role }>;
}
export interface Skill { id: number; name: string; color: string }
export interface StaffMember { id: number; name: string; minWeekMinutes: number; maxWeekMinutes: number; active: boolean; skillIds: number[] }
export interface Unavailable { id: number; employeeId: number; date: string; start: number; end: number; note: string }
export interface Pref { id: number; employeeId: number; weekday: number; start: number; end: number; kind: "prefer" | "avoid" }
export interface DemandRow { id: number; weekday: number; start: number; end: number; skillId: number; headcount: number }
export interface ScheduleSummary { id: number; name: string; startDate: string; days: number; status: "draft" | "published"; version: number; positions: number; filled: number }
export interface ScheduleView {
  id: number;
  name: string;
  startDate: string;
  days: number;
  status: "draft" | "published";
  version: number;
  publishedAt: string | null;
  rules: Rules;
  employees: Employee[];
  shifts: Shift[];
  unavailability: Unavailability[];
  preferences: Preference[];
  assignments: Array<Assignment & { source: "manual" | "solver" }>;
  score: Score;
  violations: Violation[];
  weekMinutes: Record<string, Record<string, number>>;
  lastRun: { seed: number; iterations: number; ms: number; before: Score; after: Score; createdAt: string } | null;
}

export const WEEKDAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
export const hours = (minutes: number) => `${Math.round((minutes / 60) * 10) / 10}h`;
export const can = (role: Role, need: "manager" | "owner") => (need === "owner" ? role === "owner" : role !== "viewer");
