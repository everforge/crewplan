-- Crewplan schema, version 1.
-- Times of day are minutes after local midnight. A shift belongs to the date it
-- starts on and may end after midnight (end_min up to start_min + 1440).

CREATE TABLE users (
  id            bigserial PRIMARY KEY,
  email         text NOT NULL,
  name          text NOT NULL,
  password_hash text NOT NULL,
  created_at    timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX users_email_lower ON users (lower(email));

CREATE TABLE sessions (
  token      text PRIMARY KEY,
  user_id    bigint NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at timestamptz NOT NULL
);
CREATE INDEX sessions_user ON sessions (user_id);

-- A team is one workplace with its own staff, skills, rules and schedules.
CREATE TABLE teams (
  id         bigserial PRIMARY KEY,
  name       text NOT NULL CHECK (length(trim(name)) > 0),
  rules      jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

-- owner: everything incl. members; manager: edit staff and schedules; viewer: read only.
CREATE TABLE team_members (
  team_id bigint NOT NULL REFERENCES teams(id) ON DELETE CASCADE,
  user_id bigint NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role    text NOT NULL CHECK (role IN ('owner', 'manager', 'viewer')),
  PRIMARY KEY (team_id, user_id)
);

CREATE TABLE skills (
  id      bigserial PRIMARY KEY,
  team_id bigint NOT NULL REFERENCES teams(id) ON DELETE CASCADE,
  name    text NOT NULL CHECK (length(trim(name)) > 0),
  color   text NOT NULL DEFAULT '#2459d6' CHECK (color ~ '^#[0-9a-f]{6}$'),
  UNIQUE (team_id, id)
);
CREATE UNIQUE INDEX skills_team_name ON skills (team_id, lower(name));

CREATE TABLE employees (
  id               bigserial PRIMARY KEY,
  team_id          bigint NOT NULL REFERENCES teams(id) ON DELETE CASCADE,
  name             text NOT NULL CHECK (length(trim(name)) > 0),
  min_week_minutes int NOT NULL DEFAULT 0 CHECK (min_week_minutes >= 0),
  max_week_minutes int NOT NULL DEFAULT 2400 CHECK (max_week_minutes BETWEEN 0 AND 10080),
  active           boolean NOT NULL DEFAULT true,
  created_at       timestamptz NOT NULL DEFAULT now(),
  UNIQUE (team_id, id),
  CHECK (min_week_minutes <= max_week_minutes)
);

-- Composite keys keep every reference inside one team.
CREATE TABLE employee_skills (
  team_id     bigint NOT NULL,
  employee_id bigint NOT NULL,
  skill_id    bigint NOT NULL,
  PRIMARY KEY (employee_id, skill_id),
  FOREIGN KEY (team_id, employee_id) REFERENCES employees (team_id, id) ON DELETE CASCADE,
  FOREIGN KEY (team_id, skill_id) REFERENCES skills (team_id, id) ON DELETE CASCADE
);

CREATE TABLE unavailability (
  id          bigserial PRIMARY KEY,
  team_id     bigint NOT NULL,
  employee_id bigint NOT NULL,
  date        date NOT NULL,
  start_min   int NOT NULL DEFAULT 0 CHECK (start_min BETWEEN 0 AND 1439),
  end_min     int NOT NULL DEFAULT 1440 CHECK (end_min BETWEEN 1 AND 1440),
  note        text NOT NULL DEFAULT '',
  FOREIGN KEY (team_id, employee_id) REFERENCES employees (team_id, id) ON DELETE CASCADE,
  CHECK (end_min > start_min)
);
CREATE INDEX unavailability_employee_date ON unavailability (employee_id, date);

-- Recurring wishes. weekday: 0 = Monday ... 6 = Sunday.
CREATE TABLE preferences (
  id          bigserial PRIMARY KEY,
  team_id     bigint NOT NULL,
  employee_id bigint NOT NULL,
  weekday     int NOT NULL CHECK (weekday BETWEEN 0 AND 6),
  start_min   int NOT NULL CHECK (start_min BETWEEN 0 AND 1439),
  end_min     int NOT NULL CHECK (end_min BETWEEN 1 AND 1440),
  kind        text NOT NULL CHECK (kind IN ('prefer', 'avoid')),
  FOREIGN KEY (team_id, employee_id) REFERENCES employees (team_id, id) ON DELETE CASCADE,
  CHECK (end_min > start_min)
);

-- Weekly demand template: how many people with which skill, per weekday and time band.
CREATE TABLE demand (
  id        bigserial PRIMARY KEY,
  team_id   bigint NOT NULL,
  weekday   int NOT NULL CHECK (weekday BETWEEN 0 AND 6),
  start_min int NOT NULL CHECK (start_min BETWEEN 0 AND 1439),
  end_min   int NOT NULL,
  skill_id  bigint NOT NULL,
  headcount int NOT NULL CHECK (headcount BETWEEN 1 AND 200),
  FOREIGN KEY (team_id, skill_id) REFERENCES skills (team_id, id) ON DELETE CASCADE,
  CHECK (end_min > start_min AND end_min - start_min <= 1440)
);

CREATE TABLE schedules (
  id           bigserial PRIMARY KEY,
  team_id      bigint NOT NULL REFERENCES teams(id) ON DELETE CASCADE,
  name         text NOT NULL CHECK (length(trim(name)) > 0),
  start_date   date NOT NULL,
  days         int NOT NULL CHECK (days BETWEEN 1 AND 42),
  status       text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'published')),
  -- Bumped on every change to the schedule, its shifts or assignments (optimistic concurrency).
  version      int NOT NULL DEFAULT 1,
  published_at timestamptz,
  created_by   bigint REFERENCES users(id) ON DELETE SET NULL,
  created_at   timestamptz NOT NULL DEFAULT now(),
  UNIQUE (team_id, id)
);

CREATE TABLE shifts (
  id          bigserial PRIMARY KEY,
  team_id     bigint NOT NULL,
  schedule_id bigint NOT NULL,
  date        date NOT NULL,
  start_min   int NOT NULL CHECK (start_min BETWEEN 0 AND 1439),
  end_min     int NOT NULL,
  skill_id    bigint NOT NULL,
  headcount   int NOT NULL CHECK (headcount BETWEEN 1 AND 200),
  FOREIGN KEY (team_id, schedule_id) REFERENCES schedules (team_id, id) ON DELETE CASCADE,
  FOREIGN KEY (team_id, skill_id) REFERENCES skills (team_id, id),
  CHECK (end_min > start_min AND end_min - start_min <= 1440),
  UNIQUE (schedule_id, id)
);
CREATE INDEX shifts_schedule ON shifts (schedule_id, date);

CREATE TABLE assignments (
  schedule_id bigint NOT NULL,
  shift_id    bigint NOT NULL,
  team_id     bigint NOT NULL,
  employee_id bigint NOT NULL,
  locked      boolean NOT NULL DEFAULT false,
  source      text NOT NULL CHECK (source IN ('manual', 'solver')),
  PRIMARY KEY (shift_id, employee_id),
  FOREIGN KEY (schedule_id, shift_id) REFERENCES shifts (schedule_id, id) ON DELETE CASCADE,
  FOREIGN KEY (team_id, employee_id) REFERENCES employees (team_id, id) ON DELETE CASCADE
);
CREATE INDEX assignments_schedule_employee ON assignments (schedule_id, employee_id);

CREATE TABLE solver_runs (
  id          bigserial PRIMARY KEY,
  schedule_id bigint NOT NULL REFERENCES schedules(id) ON DELETE CASCADE,
  started_by  bigint REFERENCES users(id) ON DELETE SET NULL,
  seed        int NOT NULL,
  iterations  int NOT NULL,
  ms          int NOT NULL,
  before      jsonb NOT NULL,
  after       jsonb NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now()
);

-- Invariants the database itself enforces on assignments, whatever the client:
--   * the employee holds the shift's skill;
--   * the employee is not on two overlapping shifts of the same schedule;
--   * the shift is not over its headcount.
-- Softer rules (rest, weekly hours, availability, consecutive days) may be broken
-- in a draft and are reported by the validator; publishing requires none.
CREATE FUNCTION check_assignment() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  s shifts%ROWTYPE;
  n int;
BEGIN
  SELECT * INTO s FROM shifts WHERE id = NEW.shift_id;
  IF s.team_id <> NEW.team_id THEN
    RAISE EXCEPTION 'shift and employee belong to different teams' USING ERRCODE = 'check_violation';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM employee_skills WHERE employee_id = NEW.employee_id AND skill_id = s.skill_id) THEN
    RAISE EXCEPTION 'employee % lacks the skill for shift %', NEW.employee_id, NEW.shift_id USING ERRCODE = 'check_violation';
  END IF;
  -- Serialize concurrent writers on the same employee within this schedule.
  PERFORM pg_advisory_xact_lock(NEW.schedule_id::int, NEW.employee_id::int);
  IF EXISTS (
    SELECT 1 FROM assignments a JOIN shifts o ON o.id = a.shift_id
    WHERE a.schedule_id = NEW.schedule_id AND a.employee_id = NEW.employee_id AND a.shift_id <> NEW.shift_id
      AND (o.date - s.date) * 1440 + o.start_min < s.end_min
      AND (s.date - o.date) * 1440 + s.start_min < o.end_min
  ) THEN
    RAISE EXCEPTION 'employee % already works at that time', NEW.employee_id USING ERRCODE = 'exclusion_violation';
  END IF;
  PERFORM pg_advisory_xact_lock(NEW.schedule_id::int, -NEW.shift_id::int);
  SELECT count(*) INTO n FROM assignments WHERE shift_id = NEW.shift_id AND employee_id <> NEW.employee_id;
  IF n >= s.headcount THEN
    RAISE EXCEPTION 'shift % is already fully staffed', NEW.shift_id USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;

CREATE TRIGGER assignments_check BEFORE INSERT OR UPDATE ON assignments
  FOR EACH ROW EXECUTE FUNCTION check_assignment();

-- Published schedules are frozen: reopen one (status back to draft) to change it.
CREATE FUNCTION guard_published() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  sid bigint := COALESCE(NEW.schedule_id, OLD.schedule_id);
BEGIN
  IF EXISTS (SELECT 1 FROM schedules WHERE id = sid AND status = 'published') THEN
    RAISE EXCEPTION 'schedule % is published; reopen it before changing it', sid USING ERRCODE = 'object_not_in_prerequisite_state';
  END IF;
  RETURN COALESCE(NEW, OLD);
END $$;

CREATE TRIGGER shifts_guard BEFORE INSERT OR UPDATE OR DELETE ON shifts
  FOR EACH ROW EXECUTE FUNCTION guard_published();
CREATE TRIGGER assignments_guard BEFORE INSERT OR UPDATE OR DELETE ON assignments
  FOR EACH ROW EXECUTE FUNCTION guard_published();
