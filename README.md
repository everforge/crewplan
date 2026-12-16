# Crewplan

Shift rostering for teams that work in shifts: shops, cafés, warehouses, front
desks. A manager keeps the staff list (skills, contract hours, time off, wishes)
and a weekly demand template, creates a schedule for a period, and lets the
solver fill it. The result never breaks a labor rule, covers every position it
can, and then trades off contract hours, personal wishes and weekend fairness.
Managers adjust by hand, lock what must stay, re-run the solver around the locks,
and publish.

> Built with AI assistance (Claude) and reviewed by the maintainer.

## What works today

- **Accounts and teams.** Email/password sign-up (scrypt), cookie sessions. Each
  team has owners, managers (edit staff and schedules) and viewers (read only).
  Non-members get 404 for everything in a team.
- **Staff.** Employees with skills, a weekly minimum and maximum of paid hours,
  dated time off (whole day or a time window) and recurring weekly wishes
  ("avoid Sundays", "prefer early shifts on weekdays").
- **Demand template.** Positions per weekday, time band and skill, including
  shifts that cross midnight (22:00-06:00).
- **Schedules.** A schedule covers 1-42 days. Creating one copies the template
  into concrete shifts, which can then be edited one by one.
- **Rule checks.** One validator (`src/core/validate.ts`) is the source of truth
  for the API, the UI and the tests. Hard rules: required skill, no overlapping
  shifts, time off, minimum rest between shifts (default 11 h), weekly maximum
  hours (Monday-Sunday weeks), maximum days in a row (default 6), no overstaffed
  shift. Soft goals, with weights the owner can change: hours under the weekly
  contract minimum (prorated for partial weeks), shifts at avoided times, shifts
  outside preferred times, and the spread of weekend shifts across staff.
- **Solver** (`src/core/solve.ts`). Greedy construction (hardest shifts first),
  then simulated annealing over fill / hand-over / swap moves that are checked
  for feasibility before they are applied, with incremental cost bookkeeping.
  Score order: hard violations, then open positions, then soft penalty. Seeded
  and deterministic for a given iteration budget. Locked assignments are never
  moved; "Improve" starts from the current schedule instead of from scratch.
- **Roster grid.** Staff by day with coverage per day, open positions, time off
  shading and flagged rule breaks. Clicking a shift shows who is on it and, for
  everyone else with the skill, what assigning them would do to the score (which
  rule it would break, or how much penalty it adds), computed in the browser by
  the same validator.
- **Database invariants.** PostgreSQL itself refuses an assignment without the
  skill, a double booking of one person (concurrent writers are serialized with
  advisory locks), an overstaffed shift, cross-team references (composite foreign
  keys), and any change to a published schedule.
- **Concurrent editing.** Every change bumps the schedule's version; a client
  sending a stale version gets 409 and reloads instead of overwriting.
- **Publish / reopen / CSV export.** Publishing is refused while any hard rule is
  broken.

Not built yet: time zones and daylight-saving changes (times are wall clock),
rules that look across schedule boundaries (rest and days in a row at the start
of a period), shift swaps between staff, solving in the background for large
teams, a lower bound to tell how far a solution is from optimal, minimal-change
re-solving after a sick call, break rules inside long shifts, a staff-facing view
and notifications, and an audit history of edits.

## Stack

TypeScript everywhere. Node 22, Fastify 5, `pg`, Zod on the server; React 19 and
Vite on the client; PostgreSQL 14+ (tested on 16). The solver and validator in
`src/core` are plain TypeScript with no dependencies and run on both sides.
Vitest for unit/API tests, Playwright for the browser test. No Docker.

## Getting started

```bash
npm install
npm run db          # terminal 1: local PostgreSQL in ./.pgdata on port 5433
npm run seed        # demo users and a fictional 26-person grocery team
npm run build && npm start      # http://127.0.0.1:3000
```

Log in as `demo@example.com` / `demo-password-1` (owner; `sam@example.com` /
`demo-password-2` is a viewer), open *Harbor Street Market*, then the schedule
*January, weeks 1-2*, and press **Auto-fill**. All names and data are made up.

`npm run db` uses the PostgreSQL binaries on your machine (`PG_BIN`, `PATH`, or
`/usr/lib/postgresql/*/bin`). On a machine without PostgreSQL, run
`npm install --no-save embedded-postgres` and it is used instead (force it with
`PG_EMBEDDED=1`). To use another server, set `DATABASE_URL` (see
`.env.example`). Migrations run when the server starts, or with
`npm run migrate`.

**Offline package mirrors.** `package-lock.json` pins current releases. If a
mirror is missing one of them, delete the lockfile and run `npm install`: the
ranges in `package.json` reach back to late-2025 releases.

For development with hot reload, run `npm run dev:server` and `npm run dev:web`
and open http://127.0.0.1:5173.

## Tests and benchmark

```bash
npm test            # validator, solver and API tests; starts its own throwaway PostgreSQL
npm run typecheck   # server and web
npm run e2e         # browser test; needs `npm run db` running
npm run bench       # solver scores on a fixed suite of generated instances
```

`npm test` runs PostgreSQL as the current user, which PostgreSQL refuses for
root; as root, point `TEST_DATABASE_URL` at an existing server instead. The e2e
test uses Playwright's Chromium; set `CHROME_PATH` to use an installed Chrome.

`npm run bench` prints, per instance, open positions, hard violations and the
soft penalty over several seeds, so solver changes can be compared on the same
inputs (`--iterations N`, `--seeds N`).

## Layout

```
src/core/      model, time helpers, validator, solver, instance generator (shared)
src/server/    Fastify API: auth, teams, staff, schedules
src/web/       React app
migrations/    SQL schema and triggers
scripts/       local PostgreSQL, seed, benchmark
test/, e2e/    Vitest and Playwright tests
```

## License

MIT
