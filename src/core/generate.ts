// Made-up rostering instances for demos, tests and benchmarks. All names are fictional.
import { DEFAULT_RULES, type Employee, type Instance, type Preference, type Shift, type Unavailability } from "./model.js";
import { addDays, weekday } from "./time.js";
import { pick, randInt, rng } from "./rng.js";

const FIRST = ["Ada", "Bram", "Cleo", "Dario", "Edda", "Fenn", "Gia", "Hugo", "Ines", "Jory", "Kira", "Lev", "Mira", "Noor", "Otto", "Pia", "Quin", "Rosa", "Sami", "Tove", "Ugo", "Vera", "Wim", "Xena", "Yara", "Zeno"];
const LAST = ["Ashdown", "Brook", "Carrow", "Dunmore", "Ellery", "Fairbank", "Glenn", "Harlow", "Ivers", "Jessop", "Kellet", "Lowry", "Marsh", "Nettle", "Orton", "Pryce", "Quill", "Rowan", "Stroud", "Thorne", "Upton", "Vane", "Wren", "Yeats"];

export interface GenerateOptions {
  seed?: number;
  employees?: number;
  days?: number;
  startDate?: string;
  /** Number of skills; skill 1 is the general one most people have. */
  skills?: number;
  /** Include 22:00-06:00 night shifts. */
  nights?: boolean;
  /** Roughly how much of the available staff time the demand uses (0-1). */
  load?: number;
}

export const SKILL_NAMES = ["Floor", "Till", "Stock", "Deli", "Supervisor", "Delivery"];

export function generateInstance(opts: GenerateOptions = {}): Instance & { skillNames: string[] } {
  const r = rng(opts.seed ?? 42);
  const nEmp = opts.employees ?? 20;
  const days = opts.days ?? 14;
  const startDate = opts.startDate ?? "2027-01-04"; // a Monday
  const nSkills = Math.min(opts.skills ?? 4, SKILL_NAMES.length);
  const load = opts.load ?? 0.8;

  const employees: Employee[] = [];
  for (let i = 0; i < nEmp; i++) {
    const skills = [1];
    for (let k = 2; k <= nSkills; k++) if (r() < 0.35) skills.push(k);
    const fullTime = r() < 0.55;
    const max = fullTime ? 40 * 60 : randInt(r, 16, 30) * 60;
    employees.push({
      id: i + 1,
      name: `${FIRST[i % FIRST.length]} ${pick(r, LAST)}`,
      skills,
      minWeekMinutes: fullTime ? 32 * 60 : Math.round(max * 0.5 / 60) * 60,
      maxWeekMinutes: max,
    });
  }
  // Every skill needs at least two people.
  for (let k = 2; k <= nSkills; k++) {
    const holders = employees.filter((e) => e.skills.includes(k));
    for (let n = holders.length; n < 2; n++) {
      const e = pick(r, employees.filter((x) => !x.skills.includes(k)));
      e.skills.push(k);
    }
  }

  // Demand: shift bands per day, scaled so total demand ~ load * total max capacity.
  const bands: Array<[number, number]> = [[6 * 60, 14 * 60], [10 * 60, 18 * 60], [14 * 60, 22 * 60]];
  if (opts.nights) bands.push([22 * 60, 30 * 60]);
  const capacity = employees.reduce((a, e) => a + e.maxWeekMinutes, 0) * (days / 7);
  const perDay = (capacity * load) / days / (8 * 60);
  const shifts: Shift[] = [];
  let id = 1;
  for (let d = 0; d < days; d++) {
    const date = addDays(startDate, d);
    const weekend = weekday(date) >= 5;
    let people = Math.max(bands.length, Math.round(perDay * (weekend ? 1.15 : 0.95)));
    const skillSlots = Math.min(people - bands.length, nSkills - 1);
    // Specialist positions first, one per extra skill, then general positions.
    for (let k = 2; k <= skillSlots + 1; k++) {
      const [start, end] = pick(r, bands);
      shifts.push({ id: id++, date, start, end, skillId: k, headcount: 1 });
      people--;
    }
    const general = new Array(bands.length).fill(0);
    for (let p = 0; p < people; p++) general[p % bands.length]++;
    bands.forEach(([start, end], b) => {
      if (general[b] > 0) shifts.push({ id: id++, date, start, end, skillId: 1, headcount: general[b] });
    });
  }

  const unavailability: Unavailability[] = [];
  for (const e of employees) {
    const off = randInt(r, 0, Math.ceil(days / 7) + 1);
    for (let i = 0; i < off; i++) unavailability.push({ employeeId: e.id, date: addDays(startDate, randInt(r, 0, days - 1)), start: 0, end: 1440 });
  }

  const preferences: Preference[] = [];
  for (const e of employees) {
    if (r() < 0.4) preferences.push({ employeeId: e.id, weekday: randInt(r, 0, 6), start: 0, end: 1440, kind: "avoid" });
    if (r() < 0.3) {
      const [start, end] = pick(r, bands);
      for (let wd = 0; wd < 5; wd++) preferences.push({ employeeId: e.id, weekday: wd, start, end, kind: "prefer" });
    }
  }

  return {
    startDate,
    days,
    employees,
    shifts,
    unavailability: dedupe(unavailability),
    preferences,
    rules: structuredClone(DEFAULT_RULES),
    skillNames: SKILL_NAMES.slice(0, nSkills),
  };
}

function dedupe(xs: Unavailability[]): Unavailability[] {
  const seen = new Set<string>();
  return xs.filter((u) => {
    const k = `${u.employeeId}:${u.date}`;
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}
