// `npm run bench`: solve a fixed set of generated instances and print the scores.
// The numbers are a baseline to compare solver changes against: same instances,
// same seeds, same iteration budget. `npm run bench -- --iterations 500000`.
import { generateInstance, type GenerateOptions } from "../src/core/generate.js";
import { solve } from "../src/core/solve.js";

const arg = (name: string, dflt: number) => {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? Number(process.argv[i + 1]) : dflt;
};
const iterations = arg("iterations", 200_000);
const seeds = arg("seeds", 3);

const SUITE: Array<[string, GenerateOptions]> = [
  ["small-1w", { seed: 101, employees: 10, days: 7 }],
  ["store-2w", { seed: 102, employees: 26, days: 14, skills: 5 }],
  ["store-4w-nights", { seed: 103, employees: 40, days: 28, skills: 5, nights: true }],
  ["tight-2w", { seed: 104, employees: 18, days: 14, skills: 4, load: 0.95 }],
  ["large-4w", { seed: 105, employees: 120, days: 28, skills: 6, nights: true }],
];

console.log(`iterations per run: ${iterations.toLocaleString()}, seeds: 1..${seeds}\n`);
console.log("instance            shifts  positions  hard  open  penalty(min/avg)   ms(avg)");
for (const [name, opts] of SUITE) {
  const inst = generateInstance(opts);
  const positions = inst.shifts.reduce((a, s) => a + s.headcount, 0);
  const runs = Array.from({ length: seeds }, (_, i) => solve(inst, [], { seed: i + 1, iterations, timeLimitMs: 120_000 }));
  const hard = Math.max(...runs.map((r) => r.score.hard));
  const open = Math.max(...runs.map((r) => r.score.uncovered));
  const soft = runs.map((r) => r.score.soft);
  const ms = runs.reduce((a, r) => a + r.stats.ms, 0) / runs.length;
  console.log(
    `${name.padEnd(18)} ${String(inst.shifts.length).padStart(7)} ${String(positions).padStart(10)} ${String(hard).padStart(5)} ${String(open).padStart(5)}  ${`${Math.min(...soft).toFixed(1)} / ${(soft.reduce((a, b) => a + b, 0) / soft.length).toFixed(1)}`.padStart(16)} ${ms.toFixed(0).padStart(9)}`,
  );
}
