// Accountability: how closely the logs follow the plan, as one number for the last 4 weeks plus the
// day-by-day reasons. Nothing is stored: it compares the plan as shown (planFor, swaps applied) with the logs.
//
// Units per plan block: a strength line = its target sets (2 on light or folded blocks), a line without a
// target = 1, "Optional" lines = 0, a walk or gate check = 6, a run = its planned minutes / 2 (runUnits), never
// under 20, or 30 for the long run and tests: missing a two-hour run costs more than missing a short one.
// Score = clamp(A + E + P − D, 0, 100):
//   A  adherence, recent days weigh more (half-life 14 days)        doing the plan = 100
//   E  extra work, up to +8, only when the plan isn't easing off (a 3/10 "hold" still counts; in recovery and
//      return weeks lifting, classes and walks count but extra running doesn't), in full in weeks
//      that are kept (80%+), less below that and nothing at 50% or under.
//      A day adds at most half its own plan (10 at least); a day off, a lifting day's worth (30)
//   P  new bests, +0.5 each up to +3        D  lifts that dropped 5%+, −0.5 each down to −2
// Rest days, cutback weeks, moved days and pain or gate changes all count as doing the plan.
// A day swapped for another day's workout (Day.copy) is scored on the workout done; when its intensity doesn't
// match (intensity.ts), the day's credit is multiplied by fit.credit (0.5 to 1) while its units stay full.
// A workout added on a rest day (Day.added) is never planned: what's logged there counts as extra work (E).
// The exception is a make-up: the added day repeats a day of the MAKEUP_DAYS before it that wasn't finished.
// What's logged there goes to that day, up to what it still asked for, so the Score ends where it would have
// been had the day been done on time; only what's left over is extra.
// On a run day, the runs the plan's run needs go to it; a run beyond that is extra, and so is going well past
// the planned distance or time (RUN_OVER_MIN).
// A class (yoga, spin...) logged on a planned day stands in for whatever of that day's workout wasn't done: its
// units by time and effort (classU), up to what the day still asked for, so never more than doing the plan. Only
// what's left over is extra, and a class on a day whose plan was done is extra as before. The same on a skipped
// day, against its half weight. Never for a test, the time trial or the race, or in NO_EXTRA weeks (canStandIn).

import { addDays, daysBetween, dowName, mondayOf, todayIn, type ISODate } from "./dates.ts";
import { adaptPlan } from "./adapt.ts";
import { dayTitle, isHard, makeUpCandidates, planDateOf, MAKEUP_DAYS, type Day, type Phase, type Week } from "./generate.ts";
import { exerciseByKey, parseLine } from "./exercises.ts";
import { itemKey } from "./swaps.ts";
import { painWarnings } from "./warnings.ts";
import { plannedMinutes } from "./intensity.ts";
import { bestOn, compareSession, sessions, type SetLike } from "./progress.ts";
import type { Block } from "./templates.ts";

/* ---------- inputs ---------- */

export interface AcctSet extends SetLike {
  /** The plan day these sets were for, when done early */
  plan_date?: ISODate | null;
}

export interface AcctLog {
  date: ISODate;
  kind: string;
  title?: string | null;
  km: number | null;
  duration_sec: number | null;
  pain: Record<string, number>;
  auto?: boolean;
  /** Where it came from ("health" for an import): the same run logged by hand and imported isn't two runs */
  source?: string | null;
  /** Effort 1–10: sizes a class's extra credit */
  rpe?: number | null;
}

export interface AcctSkip {
  date: ISODate;
  /** When the skip was made (timestamptz, or a plain date); a skip made after the day is shown as such */
  createdAt?: string | null;
}

/** A workout session (migration 0010). Optional until that table is read */
export interface AcctSession {
  plan_date: ISODate;
  auto_ended: boolean;
}

export interface AcctEvent {
  kind: "log_deleted" | "set_deleted";
  date: ISODate;
  payload: Record<string, unknown>;
  created_at?: string;
}

export interface AccountabilityInput {
  /** planFor(...).weeks: moves, skips, swaps and this week's pain or gate changes already applied */
  weeks: Week[];
  logs: AcctLog[];
  sets: AcctSet[];
  skips?: AcctSkip[];
  sessions?: AcctSession[];
  events?: AcctEvent[];
  gatesPending?: boolean;
  /** The day the last return-to-running gate was ticked, when known: days before it are judged as gates pending */
  gatesPassedOn?: ISODate | null;
  today: ISODate;
  /** The profile's time zone: a skip's timestamp is read as the date it was there */
  timeZone?: string;
  /** Oldest date the loaded history is complete from; nothing before it counts as missed */
  horizon?: ISODate | null;
  /** Exercise names for the feed */
  name?: (key: string) => string;
}

/* ---------- outputs ---------- */

export type Band = "locked" | "steady" | "wobbling" | "restart";
export const BANDS: Record<Band, { label: string; copy: string }> = {
  locked: { label: "Locked in", copy: "You're doing what the plan asks." },
  steady: { label: "Steady", copy: "Most of the plan, most weeks." },
  wobbling: { label: "Wobbling", copy: "A couple of misses. One good week fixes it." },
  restart: { label: "Restart", copy: "Pick up today's session, no catch-up needed." },
};
export const bandOf = (score: number): Band => (score >= 90 ? "locked" : score >= 75 ? "steady" : score >= 60 ? "wobbling" : "restart");

export type Glyph = "done" | "partial" | "missed" | "rest" | "moved" | "extra" | "eased" | "skipped" | "today" | "grace" | "future" | "none";
export const GLYPHS: Record<Glyph, string> = {
  done: "●",
  partial: "◐",
  missed: "○",
  rest: "·",
  moved: "⇢",
  extra: "✚",
  eased: "⏸",
  skipped: "⨯",
  today: "◌",
  grace: "◌",
  future: "",
  none: "",
};

export interface DayCell {
  date: ISODate;
  glyph: Glyph;
  title: string;
}

export interface WeekTally {
  start: ISODate;
  label: string;
  phase: Phase | null;
  cutback: boolean;
  days: DayCell[];
  /** Share of the week's planned work done so far; null when nothing was due */
  pct: number | null;
  inProgress: boolean;
  kept: boolean;
}

export type FeedKind =
  | "done"
  | "missed"
  | "partial"
  | "grace"
  | "skipped"
  | "skipped_late"
  | "done_other_day"
  | "stood_in"
  | "sets_short"
  | "set_extra"
  | "exercise_extra"
  | "extra_workout"
  | "set_deleted"
  | "log_deleted"
  | "ended_early"
  | "run_short"
  | "moved"
  | "swapped"
  | "copied"
  | "weight_up"
  | "weight_same"
  | "weight_down";

export interface FeedItem {
  id: string;
  kind: FeedKind;
  date: ISODate;
  tone: "good" | "neutral" | "bad";
  /** Exercise key: the row opens its history */
  key?: string;
  title: string;
  detail?: string;
  /** The plain consequence on the right: "12/15 sets", "+3 sets", "half credit", "+2.5 kg" */
  delta: string;
  /** Weight change in kg, for showing in the viewer's unit */
  kg?: number;
}

export interface Accountability {
  /** Null until there's enough to score (see `status`) */
  score: number | null;
  status: "ok" | "building" | "not_started" | "empty";
  band: Band | null;
  /** The plan's last day has passed: the score is frozen on its final 4 weeks */
  finished: boolean;
  parts: { a: number; e: number; p: number; d: number };
  /** Past planned days that count, and how many are needed before a number shows */
  counted: number;
  needed: number;
  sessions: { done: number; planned: number };
  sets: { done: number; planned: number };
  /** Work beyond the plan in the window, as logged (whether or not it added points: that is parts.e) */
  extra: {
    /** Sets beyond the plan on any day: past a line's target, added exercises, lifting on rest days */
    sets: number;
    /** Unplanned sessions: runs, walks, classes and strength logs the plan didn't ask for, plus rest days with sets */
    workouts: number;
    /** Days whose extra work added no points, and the commonest reason */
    unscoredDays: number;
    unscoredWhy: string | null;
  };
  /** Weeks kept (80%+) in a row */
  streak: number;
  from: ISODate;
  weeks: WeekTally[];
  feed: FeedItem[];
}

/* ---------- constants ---------- */

export const WINDOW_DAYS = 28;
export const HALF_LIFE_DAYS = 14;
export const KEPT_PCT = 80;
/** Extra work counts in full in a kept week, in part down to this, and not at all at or under it */
export const EXTRA_FROM_PCT = 50;
/** A run this far past the plan (10%) is extra work, not GPS noise */
const RUN_OVER_MIN = 0.1;
export const MIN_COUNTED = 3;
const E_MAX = 8;
const E_SCALE = 50;
const P_EACH = 0.5;
const P_MAX = 3;
const D_EACH = 0.5;
const D_MAX = 2;
const RUN_U = 20;
const LONG_U = 30;
const WALK_U = 6;
/** Minutes of running to a unit: a set with its rest is about two minutes, so an hour's run is worth 30 sets */
const RUN_MIN_PER_U = 2;
/** A run's units: its planned length, never less than a run (or, for the long run and tests, a long run) is worth */
export const runUnits = (b: Block) => Math.max(b.km || b.kind === "test" ? LONG_U : RUN_U, Math.round(plannedMinutes(b) / RUN_MIN_PER_U));
/** The most extra work one day can add: half the day's own plan (10 at least), or a lifting day's worth on a day off */
const EXTRA_MIN = 10;
const EXTRA_DAY_OFF = 30;
/** Runs this close to the plan get full credit */
const RUN_FULL = 0.9;
/** Intervals, tests and runs without a number: any run this long counts in full */
const RUN_MIN_SEC = 600;
const SHOWN_WEEKS = 6;
const STREAK_WEEKS = 12;

const LIFT = new Set<Block["kind"]>(["legs", "upper", "abs", "mobility"]);
const isRun = (b: Block) => b.kind === "run" || b.kind === "test";
const isWalk = (b: Block) => b.kind === "walk" || b.kind === "gate";
/**
 * Extra units for a class: an easy run's worth (RUN_U) for 45 minutes at moderate effort, scaled by time (up to
 * 45 min) and effort (easy 0.6, moderate 1, hard 1.2; unknown counts as moderate). Still under the day's extra cap.
 * A strength session logged by hand on a day off is sized the same way.
 */
export const CLASS_FULL_MIN = 45;
export function classU(l: { duration_sec: number | null; rpe?: number | null }): number {
  const min = l.duration_sec ? l.duration_sec / 60 : CLASS_FULL_MIN;
  const effort = l.rpe == null ? 1 : l.rpe <= 4 ? 0.6 : l.rpe >= 7 ? 1.2 : 1;
  return RUN_U * Math.min(1, min / CLASS_FULL_MIN) * effort;
}

/** Weeks where the plan wants less: no extra work scores */
const NO_EXTRA: Phase[] = ["tt", "taper", "race"];
/**
 * Can a class stand in for this day's workout? Never for a test, the time trial or the race, in the weeks where
 * the plan wants less (NO_EXTRA), or on a workout added on a rest day (that one is extra work itself).
 */
export const canStandIn = (week: Pick<Week, "phase"> | null | undefined, day: Pick<Day, "blocks" | "fixed" | "added">): boolean =>
  !!week && !NO_EXTRA.includes(week.phase) && !day.fixed && !day.added && day.blocks.length > 0 && !day.blocks.some((b) => b.kind === "test");

/**
 * The planned days a class was logged on and can stand in for (canStandIn), with their classes: "Did 2 classes
 * instead". Skipped days are left out. Whether the day's own workout was logged as well is the caller's to check.
 */
export function standInDays<L extends { date: ISODate; kind: string }>(weeks: Week[], logs: L[]): Map<ISODate, L[]> {
  const out = new Map<ISODate, L[]>();
  const classes = logs.filter((l) => l.kind === "class");
  if (!classes.length) return out;
  const at = new Map(weeks.flatMap((w) => w.days.map((d) => [d.date, { w, d }] as const)));
  for (const l of classes) {
    const hit = at.get(l.date);
    if (hit && !hit.d.skipped && canStandIn(hit.w, hit.d)) push(out, l.date, l);
  }
  return out;
}

/** Weeks that protect an injury: extra lifting, classes and walks score, extra running doesn't */
const NO_EXTRA_RUNS: Phase[] = ["recovery", "return"];
const NO_EXTRA_NAME: Partial<Record<Phase, string>> = { recovery: "Recovery weeks", return: "Return weeks", tt: "Time trial week", taper: "Taper weeks", race: "Race week" };
const isRunLog = (l: AcctLog) => l.kind === "run" || l.kind === "test";
const counts = (s: SetLike) => (s.reps ?? 0) >= 1 || (s.duration_sec ?? 0) >= 1;
const planDay = (s: AcctSet) => s.plan_date ?? s.date;
const r1 = (n: number) => Math.round(n * 10) / 10;
const push = <K, V>(m: Map<K, V[]>, k: K, v: V) => {
  const xs = m.get(k);
  if (xs) xs.push(v);
  else m.set(k, [v]);
};
const fmtNum = (n: number) => String(r1(n));

/* ---------- per-day scoring ---------- */

interface Line {
  key: string | null;
  name: string;
  u: number;
  c: number;
  light: boolean;
}

interface RunMatch {
  block: Block;
  u: number;
  c: number;
  /** Log date when done on another day of the week */
  from?: ISODate;
  /** "24 of 30 min" when short */
  short?: string;
  /** Well past the plan: the extra units and "45 of 30 min" */
  over?: { u: number; text: string };
}

interface Tally {
  date: ISODate;
  week: Week | null;
  day: Day | null;
  blocks: Block[];
  state: "planned" | "rest" | "skipped" | "future";
  eased: boolean;
  /** Planned units and credit as scored (today: u = c) */
  u: number;
  c: number;
  /** Units the day asks for in full, before the today/grace rules */
  fullU: number;
  lines: Line[];
  runs: RunMatch[];
  walkU: number;
  walkC: number;
  active: boolean;
  counted: boolean;
  grace: boolean;
  /** In grace as a workout of the week under way that can still be done or moved (before yesterday) */
  open?: boolean;
  /** Sets beyond the plan, by key */
  extraSets: Map<string, { n: number; onDay: boolean; light: boolean }>;
  /** Unplanned runs and walks */
  extraLogs: AcctLog[];
  extraU: number;
  skipNote?: "late";
  /** Credit multiplier: below 1 on a copied workout whose intensity doesn't match */
  copyF: number;
  /** "W7 Wed": where a copied workout came from */
  copyFrom?: string;
  /** A missed day: the rest day it was made up on */
  madeUpOn?: ISODate;
  /** A rest day: the missed day made up here */
  makesUp?: ISODate;
  /** Units of the day's plan that classes logged on it stood in for, and those classes */
  standU: number;
  standLogs: AcctLog[];
  /** A class that covered the rest of the day with some to spare: the units left over, which are extra */
  leftU: Map<AcctLog, number>;
}

/** Planned minutes or km, and the credit for what was logged. */
export function runCredit(b: Block, u: number, logs: AcctLog[]): { c: number; short?: string; over?: number } {
  if (!logs.length) return { c: 0 };
  const km = logs.reduce((t, l) => t + (l.km ?? 0), 0);
  const sec = logs.reduce((t, l) => t + (l.duration_sec ?? 0), 0);
  const min = !isHard(b) && b.kind === "run" && !b.km && !b.dist ? Number(/(\d+) min/.exec(b.title)?.[1] ?? 0) : 0;
  let f: number | null = null;
  let short: string | undefined;
  const planKm = b.km ?? b.dist;
  if (planKm && km > 0) {
    f = km / planKm;
    short = `${fmtNum(km)} of ${fmtNum(planKm)} km`;
  } else if (min && sec > 0) {
    f = sec / 60 / min;
    short = `${Math.round(sec / 60)} of ${min} min`;
  }
  if (f == null) return { c: !sec || sec >= RUN_MIN_SEC ? u : (u * sec) / RUN_MIN_SEC };
  if (f >= RUN_FULL) return { c: u, short, over: Math.max(0, f - 1) };
  return { c: u * Math.min(1, f), short };
}

function blockLines(b: Block, sized: boolean, name: (k: string) => string): Line[] {
  if (!LIFT.has(b.kind)) return [];
  return b.items.flatMap((line, i) => {
    if (/^optional/i.test(line.trim())) return [];
    const target = b.swaps?.[i]?.target ?? parseLine(line)?.target;
    const key = itemKey(b, i);
    if (!target) return [{ key: null, name: line, u: 1, c: 0, light: !!b.light }];
    const u = sized && (b.light || b.foldedFrom) ? Math.min(target.sets, 2) : target.sets;
    return [{ key, name: b.swaps?.[i]?.name ?? (key ? name(key) : line), u, c: 0, light: !!b.light || !!b.foldedFrom }];
  });
}

const blockUnits = (b: Block, name: (k: string) => string) =>
  isRun(b) ? runUnits(b) : isWalk(b) ? WALK_U : blockLines(b, true, name).reduce((t, l) => t + l.u, 0);

/* ---------- making up a missed day ---------- */

/** A day counts as missed while less than this share of its work is logged */
export const MAKEUP_MAX = 0.3;

/**
 * The share (0–1) of a day's workout that is logged on the day itself, in the Score's units. With `standIn`
 * (see canStandIn), classes logged that day count toward what's left of it, as they do in the Score.
 */
export function doneShare(day: Pick<Day, "date" | "blocks">, sets: AcctSet[], logs: AcctLog[], standIn = false): number {
  const n = new Map<string, number>();
  for (const s of sets) if (counts(s) && planDay(s) === day.date) n.set(s.exercise_key, (n.get(s.exercise_key) ?? 0) + 1);
  const dayLogs = logs.filter((l) => l.date === day.date && l.kind !== "check" && l.kind !== "class");
  const runs = dayLogs.filter((l) => !l.auto && (l.kind === "run" || l.kind === "test"));
  const active = n.size > 0 || dayLogs.length > 0;
  const lines = day.blocks.flatMap((b) => blockLines(b, true, (k) => k));
  creditLines(lines, day.blocks, n, active);
  let u = lines.reduce((t, l) => t + l.u, 0);
  let c = lines.reduce((t, l) => t + l.c, 0);
  for (const [i, b] of day.blocks.filter(isRun).entries()) {
    const bu = runUnits(b);
    u += bu;
    c += runCredit(b, bu, i === 0 ? runs : []).c;
  }
  for (const b of day.blocks.filter(isWalk)) {
    u += WALK_U;
    if (active) c += WALK_U;
  }
  if (standIn && c < u) c += Math.min(u - c, logs.reduce((t, l) => t + (l.kind === "class" && l.date === day.date ? classU(l) : 0), 0));
  return u > 0 ? c / u : 1;
}

/** The missed workouts a rest day `date` can make up, newest first (see MAKEUP_DAYS, MAKEUP_MAX) */
export function missedDays(weeks: Week[], date: ISODate, sets: AcctSet[], logs: AcctLog[]): Day[] {
  // A day that classes stood in for isn't missed
  return makeUpCandidates(weeks, date).filter((d) => doneShare(d, sets, logs, canStandIn(weeks.find((w) => w.days.includes(d)), d)) < MAKEUP_MAX);
}

/** Credits each line with the sets logged for it (or for the exercise it was swapped from), taking them out of `daySets` */
function creditLines(lines: Line[], blocks: Block[], daySets: Map<string, number>, active: boolean): Map<string, string> {
  const swapFrom = new Map<string, string>();
  for (const b of blocks) for (const s of Object.values(b.swaps ?? {})) swapFrom.set(s.to, s.from);
  for (const l of lines) {
    if (!l.key) {
      l.c = active ? l.u : 0;
      continue;
    }
    for (const k of [l.key, swapFrom.get(l.key)]) {
      if (!k || l.c >= l.u) continue;
      const take = Math.min(l.u - l.c, daySets.get(k) ?? 0);
      l.c += take;
      daySets.set(k, (daySets.get(k) ?? 0) - take);
    }
  }
  return swapFrom;
}

/* ---------- the whole thing ---------- */

export function accountability(input: AccountabilityInput): Accountability {
  const { weeks, logs, sets } = input;
  const name = input.name ?? ((k: string) => exerciseByKey(k)?.name ?? k);
  const empty = (status: Accountability["status"], from: ISODate, extra: Partial<Accountability> = {}): Accountability => ({
    score: null,
    status,
    band: null,
    finished: false,
    parts: { a: 0, e: 0, p: 0, d: 0 },
    counted: 0,
    needed: MIN_COUNTED,
    sessions: { done: 0, planned: 0 },
    sets: { done: 0, planned: 0 },
    extra: { sets: 0, workouts: 0, unscoredDays: 0, unscoredWhy: null },
    streak: 0,
    from,
    weeks: [],
    feed: [],
    ...extra,
  });
  if (!weeks.length) return empty("empty", input.today);
  const planStart = weeks[0].start;
  const planEnd = addDays(weeks.at(-1)!.start, 7);
  if (input.today < planStart) return empty("not_started", planStart);
  const finished = input.today >= planEnd;
  const today = finished ? planEnd : input.today;
  const yesterday = addDays(today, -1);
  const thisWeek = mondayOf(today);
  const horizon = input.horizon && input.horizon > planStart ? input.horizon : planStart;
  const from = [addDays(today, -(WINDOW_DAYS - 1)), horizon].sort().at(-1)!;
  const tallyFrom = [addDays(mondayOf(today), -7 * (STREAK_WEEKS - 1)), horizon].sort().at(-1)!;

  /* index the plan and the history once */
  const dayAt = new Map<ISODate, { day: Day; week: Week }>();
  const weekAt = new Map<ISODate, Week>();
  for (const w of weeks) {
    weekAt.set(w.start, w);
    for (const d of w.days) dayAt.set(d.date, { day: d, week: w });
  }
  const setsByDay = new Map<ISODate, Map<string, number>>();
  const setsByKey = new Map<string, AcctSet[]>();
  for (const s of sets) {
    push(setsByKey, s.exercise_key, s);
    if (!counts(s)) continue;
    const m = setsByDay.get(planDay(s)) ?? new Map<string, number>();
    m.set(s.exercise_key, (m.get(s.exercise_key) ?? 0) + 1);
    setsByDay.set(planDay(s), m);
  }
  const logsByDay = new Map<ISODate, AcctLog[]>();
  // Classes (yoga, spin...) never make a planned day active or take a run's place in pass 2: they stand in for
  // what the day's plan still asks for in pass 3 (standIn), and are extra work otherwise
  const classesByDay = new Map<ISODate, AcctLog[]>();
  for (const l of logs) if (l.kind === "class") push(classesByDay, l.date, l);
  for (const l of logs) if (l.kind !== "check" && l.kind !== "class") push(logsByDay, l.date, l);
  const runLogs = (date: ISODate) => (logsByDay.get(date) ?? []).filter((l) => !l.auto && (l.kind === "run" || l.kind === "test"));
  // The day a skip was made, where the person is: an evening skip isn't "after the day" because UTC has moved on
  const madeOn = (at: string): ISODate => {
    const ms = at.length > 10 && input.timeZone ? Date.parse(at) : NaN;
    return Number.isNaN(ms) ? at.slice(0, 10) : todayIn(input.timeZone!, new Date(ms));
  };
  const skipMade = new Map((input.skips ?? []).map((s) => [s.date, s.createdAt ? madeOn(s.createdAt) : null]));

  // Pain as it stood on a day: the plan eased off from what was logged before it
  const painMemo = new Map<ISODate, boolean>();
  const painOn = (date: ISODate) => {
    if (!painMemo.has(date)) painMemo.set(date, painWarnings(logs.filter((l) => l.date < date), date).length > 0);
    return painMemo.get(date)!;
  };

  // Extra work only stops counting when the plan eases off or pauses running; "hold" (3/10) still counts it
  const easeMemo = new Map<ISODate, boolean>();
  const easingOn = (date: ISODate) => {
    if (!easeMemo.has(date)) easeMemo.set(date, painOn(date) && painWarnings(logs.filter((l) => l.date < date), date).some((w) => w.code !== "hold"));
    return easeMemo.get(date)!;
  };

  // The gates as they stood on a day: still pending now, or passed only after it
  const pendingOn = (date: ISODate) => !!input.gatesPending || (!!input.gatesPassedOn && date < input.gatesPassedOn);

  /** A past day as the plan showed it then: pain and gate changes from that day's own point of view */
  const shownThen = (date: ISODate, w: Week, d: Day): Day => {
    // A frozen day already is what was shown that day
    if (date >= input.today || d.skipped || d.frozen || !d.blocks.some(isRun)) return d;
    const gated = pendingOn(date) && w.phase === "return";
    if (!gated && !painOn(date)) return d;
    const warnings = painWarnings(logs.filter((l) => l.date < date), date);
    return adaptPlan([w], { today: date, gatesPending: pendingOn(date), warnings })[0].days.find((x) => x.date === date) ?? d;
  };

  /* pass 1: each day's plan, lift credit and same-day runs */
  const tallies: Tally[] = [];
  for (let date = tallyFrom; date <= today; date = addDays(date, 1)) {
    const hit = dayAt.get(date);
    const week = hit?.week ?? weekAt.get(mondayOf(date)) ?? null;
    const t: Tally = {
      date,
      week,
      day: hit?.day ?? null,
      blocks: [],
      state: "rest",
      eased: false,
      u: 0,
      c: 0,
      fullU: 0,
      lines: [],
      runs: [],
      walkU: 0,
      walkC: 0,
      active: false,
      counted: false,
      grace: false,
      extraSets: new Map(),
      extraLogs: [],
      extraU: 0,
      copyF: hit?.day.copy && !hit.day.copy.fit.match ? hit.day.copy.fit.credit : 1,
      copyFrom: hit?.day.copy ? `${weekAt.get(mondayOf(hit.day.copy.from))?.label ?? ""} ${dowName(hit.day.copy.from)}`.trim() : undefined,
      standU: 0,
      standLogs: [],
      leftU: new Map(),
    };
    tallies.push(t);
    const daySets = new Map(setsByDay.get(date) ?? []);
    const dayLogs = logsByDay.get(date) ?? [];
    t.active = daySets.size > 0 || dayLogs.length > 0;
    if (hit && hit.day.skipped) t.state = "skipped";
    // A workout added on a rest day is extra work, scored like anything else done on a rest day
    else if (hit && hit.day.blocks.length && !hit.day.added) {
      t.state = "planned";
      const shown = shownThen(date, week!, hit.day);
      t.eased = shown !== hit.day;
      // A carry block folded onto a day that had already passed when the skip was made doesn't count here
      t.blocks = shown.blocks.filter((b) => !b.foldedFrom || foldCounts(week!, b, date));
    }

    const lines = t.blocks.flatMap((b) => blockLines(b, true, name));
    const swapFrom = creditLines(lines, t.blocks, daySets, t.active);
    t.lines = lines;
    const onDay = new Map(lines.flatMap((l) => (l.key ? [[l.key, l.light] as const] : [])));
    for (const [k, n] of daySets) if (n > 0) t.extraSets.set(k, { n, onDay: onDay.has(k) || [...swapFrom.values()].includes(k), light: !!onDay.get(k) });

    const runs = runLogs(date);
    const runBlocks = t.blocks.filter(isRun);
    // The day's runs go to its first run block until it has what it asks for; any run after that is extra
    let spare: AcctLog[] = [];
    for (const [i, b] of runBlocks.entries()) {
      const u = runUnits(b);
      const taken: AcctLog[] = [];
      if (i === 0)
        for (const l of runs) {
          if (taken.length && runCredit(b, u, taken).c >= u) spare.push(l);
          else taken.push(l);
        }
      const r = runCredit(b, u, taken);
      // Further than planned in one go: the part beyond the plan is extra, up to a run's worth
      const over = r.over && r.over >= RUN_OVER_MIN && r.short ? { u: RUN_U * Math.min(1, r.over), text: r.short } : undefined;
      t.runs.push({ block: b, u, c: r.c, short: r.c < u ? r.short : undefined, over });
      // The same run logged by hand and imported from Health isn't a second run
      if (i === 0) spare = spare.filter((l) => !taken.some((x) => (x.source ?? null) !== (l.source ?? null)));
    }
    if (!runBlocks.length || t.state !== "planned") t.extraLogs.push(...runs);
    else t.extraLogs.push(...spare);
    for (const b of t.blocks.filter(isWalk)) {
      t.walkU += WALK_U;
      if (t.active || (b.kind === "gate" && !pendingOn(date))) t.walkC += WALK_U;
    }
    // Walks logged on a day without one are extra
    if (!t.blocks.some(isWalk)) t.extraLogs.push(...dayLogs.filter((l) => !l.auto && l.kind === "walk"));
    t.extraLogs.push(...(classesByDay.get(date) ?? []));
    // A strength session logged by hand (no sets) on a day with no lifting is extra too
    if (!daySets.size && !t.blocks.some((b) => LIFT.has(b.kind))) t.extraLogs.push(...dayLogs.filter((l) => !l.auto && l.kind === "strength"));
  }

  /* pass 1b: a missed day made up on a rest day gets its credit back from what was logged there, never more */
  for (const m of tallies) {
    const d = m.day;
    if (!d?.added || !d.copy || !m.active) continue;
    const src = tallies.find((t) => t.day && !t.day.added && planDateOf(t.day) === d.copy!.from);
    const gap = src ? daysBetween(src.date, m.date) : 0;
    if (!src || src.state !== "planned" || src.madeUpOn || gap < 1 || gap > MAKEUP_DAYS) continue;
    const full = src.lines.reduce((s, l) => s + l.u, 0) + src.runs.reduce((s, r) => s + r.u, 0) + src.walkU;
    const own = src.lines.reduce((s, l) => s + l.c, 0) + src.runs.reduce((s, r) => s + r.c, 0) + src.walkC;
    // Done in full on its own day: the repeat is extra work like any other added workout
    if (!full || own >= full - 1e-9) continue;
    let took = 0;
    // Either day may show an exercise swapped: sets under the plan's exercise or what it was swapped for all count
    const srcFrom = new Map<string, string>();
    for (const b of src.blocks) for (const s of Object.values(b.swaps ?? {})) srcFrom.set(s.to, s.from);
    const hereTo = new Map<string, string>();
    for (const b of d.blocks) for (const s of Object.values(b.swaps ?? {})) hereTo.set(s.from, s.to);
    for (const l of src.lines) {
      if (!l.key) continue;
      const orig = srcFrom.get(l.key) ?? l.key;
      for (const k of new Set([l.key, orig, hereTo.get(orig)])) {
        const e = k ? m.extraSets.get(k) : undefined;
        if (!k || !e || l.c >= l.u) continue;
        const take = Math.min(l.u - l.c, e.n);
        l.c += take;
        took += take;
        e.n -= take;
        if (e.n <= 0) m.extraSets.delete(k);
      }
    }
    const spare = m.extraLogs.filter((l) => l.kind === "run" || l.kind === "test");
    const open = src.runs.find((r) => r.c === 0);
    if (open && spare.length) {
      const credit = runCredit(open.block, open.u, spare);
      Object.assign(open, { c: credit.c, short: credit.c < open.u ? credit.short : undefined, from: m.date });
      m.extraLogs = m.extraLogs.filter((l) => !spare.includes(l));
      took += credit.c;
    }
    // Nothing of that day was done here: it isn't a make-up, and what was logged stays extra
    if (!took && (src.lines.some((l) => l.key) || src.runs.length)) continue;
    for (const l of src.lines) if (!l.key) l.c = l.u;
    src.walkC = src.walkU;
    src.active = true;
    src.madeUpOn = m.date;
    m.makesUp = src.date;
  }

  /* pass 2: a run logged on another day of the same week stands for a missed run (logs have no plan date) */
  for (const w of new Set(tallies.map((t) => t.week))) {
    if (!w) continue;
    const inWeek = tallies.filter((t) => t.week === w);
    const open = inWeek.flatMap((t) => (t.state === "planned" ? t.runs.filter((r) => r.c === 0).map((r) => ({ t, r })) : []));
    for (const { t, r } of open) {
      const spare = inWeek
        .flatMap((x) => x.extraLogs.filter((l) => l.kind === "run" || l.kind === "test").map((l) => ({ x, l })))
        .sort((a, b) => Math.abs(daysBetween(t.date, a.l.date)) - Math.abs(daysBetween(t.date, b.l.date)))[0];
      if (!spare) break;
      spare.x.extraLogs = spare.x.extraLogs.filter((l) => l !== spare.l);
      const credit = runCredit(r.block, r.u, [spare.l]);
      Object.assign(r, { c: credit.c, short: credit.c < r.u ? credit.short : undefined, from: spare.l.date });
      t.active = true;
    }
  }

  /**
   * Classes logged on the day stand in for the `need` units its plan still asks for. A class used up whole is no
   * longer extra work; one with units to spare keeps only those as extra.
   */
  const standIn = (t: Tally, need: number): number => {
    if (need <= 1e-9 || !t.day || !canStandIn(t.week, t.day)) return 0;
    for (const l of classesByDay.get(t.date) ?? []) {
      const u = classU(l);
      const take = Math.min(u, need - t.standU);
      if (take <= 1e-9) break;
      t.standU += take;
      t.standLogs.push(l);
      if (take >= u - 1e-9) t.extraLogs = t.extraLogs.filter((x) => x !== l);
      else t.leftU.set(l, u - take);
    }
    return t.standU;
  };

  /* pass 3: units, credit and what counts */
  for (const t of tallies) {
    const liftU = t.lines.reduce((s, l) => s + l.u, 0);
    const liftC = t.lines.reduce((s, l) => s + l.c, 0);
    const runU = t.runs.reduce((s, r) => s + r.u, 0);
    const runC = t.runs.reduce((s, r) => s + r.c, 0);
    if (t.state === "skipped") {
      // Half the day's work, except carry blocks done on another day this week
      const d = t.day!;
      t.fullU = 0.5 * d.blocks.filter((b) => !(b.carry && foldedAway(t.week!, d, b))).reduce((s, b) => s + blockUnits(b, name), 0);
      t.u = t.fullU;
      // A class done instead gets the day its credit back, up to the half it counts for
      t.c = standIn(t, t.fullU);
      t.counted = t.date < today;
      const made = skipMade.get(t.date);
      if (made && made > t.date) t.skipNote = "late";
    } else if (t.state === "planned") {
      t.fullU = liftU + runU + t.walkU;
      const own = liftC + runC + t.walkC;
      const raw = own + standIn(t, t.fullU - own);
      const c = raw * t.copyF;
      // A workout can be shuffled around its week, so one with nothing done isn't a miss until the week is over:
      // it can still be moved to a day that's left (never the time trial or the race, which stay on their day)
      const open = !finished && t.date >= thisWeek && t.date < today && !t.day?.fixed;
      // Yesterday with nothing toward its workout is in grace for the whole of today, whatever else was logged on
      // it: saving late (extra work on it, say) never lowers the Score there and then
      if ((t.date === yesterday || open) && !(c > 0) && t.madeUpOn !== today) {
        t.grace = true;
        t.open = open && t.date < yesterday;
      } else if (t.date === today || t.date === yesterday) {
        // Today's own workout, or yesterday's still being logged or made up: only what's done so far counts
        t.u = raw;
        t.c = c;
        t.counted = c > 0;
      } else {
        t.u = t.fullU;
        t.c = c;
        t.counted = t.fullU > 0;
      }
    }
  }

  /* extras: only in weeks already kept, when the plan isn't easing off */
  const weekPct = new Map<Week, number | null>();
  for (const w of new Set(tallies.map((t) => t.week))) {
    if (!w) continue;
    // A workout still open this week isn't in the Score yet, but the week isn't "kept" without it: extra work
    // done in its place scores once it's done (as it did when the day counted as missed)
    const xs = tallies.filter((t) => t.week === w && (t.counted || t.open));
    const u = xs.reduce((s, t) => s + (t.open ? t.fullU : t.u), 0);
    weekPct.set(w, u > 0 ? (100 * xs.reduce((s, t) => s + t.c, 0)) / u : null);
  }
  const whyNoExtra = (t: Tally): string | null => {
    const w = t.week;
    if (!w) return "Outside the plan: extra work isn't scored";
    if (NO_EXTRA.includes(w.phase)) return `${NO_EXTRA_NAME[w.phase] ?? "This week"}: extra work isn't scored`;
    if (w.cutback) return "Cutback week: the plan says less";
    if (easingOn(t.date)) return "Extra logged. Plan says ease off";
    const pct = weekPct.get(w);
    if (pct != null && pct <= EXTRA_FROM_PCT) return `Week under ${EXTRA_FROM_PCT}% done: extra work isn't scored`;
    return null;
  };
  /** Extra running that doesn't score where the rest does: the weeks that bring running back */
  const whyNoRuns = (t: Tally): string | null => (t.week && NO_EXTRA_RUNS.includes(t.week.phase) ? `${NO_EXTRA_NAME[t.week.phase]}: extra running isn't scored` : null);
  /** How much of a day's extra work counts: all of it in a kept week, sliding to none at EXTRA_FROM_PCT */
  const weekShare = (t: Tally): number => {
    const pct = t.week ? weekPct.get(t.week) : null;
    return pct == null || pct >= KEPT_PCT ? 1 : Math.max(0, (pct - EXTRA_FROM_PCT) / (KEPT_PCT - EXTRA_FROM_PCT));
  };
  const partNote = (t: Tally): string | null => {
    const pct = t.week ? weekPct.get(t.week) : null;
    return pct != null && pct < KEPT_PCT && pct > EXTRA_FROM_PCT ? `Week at ${Math.round(pct)}%: counts in part, in full from ${KEPT_PCT}%` : null;
  };
  const unplannedU = (l: AcctLog) => {
    if (l.kind === "class" || l.kind === "strength") return classU(l);
    // A walk is worth what a planned walk is, never a run's worth
    const walk = l.kind === "walk";
    const min = l.duration_sec ? l.duration_sec / 60 : l.km ? l.km * (walk ? 12 : 7) : 30;
    return (walk ? WALK_U : RUN_U) * Math.min(1, min / 30);
  };
  const unscored = new Map<ISODate, string>();
  for (const t of tallies) {
    let x = 0;
    let ran = 0;
    for (const e of t.extraSets.values()) if (!e.light) x += e.n;
    for (const l of t.extraLogs) if (isRunLog(l)) ran += unplannedU(l);
    else x += t.leftU.get(l) ?? unplannedU(l);
    for (const r of t.runs) ran += r.over?.u ?? 0;
    const why = whyNoExtra(t);
    const noRuns = whyNoRuns(t);
    if (why) {
      if (x + ran > 0) unscored.set(t.date, why);
      continue;
    }
    if (!noRuns) x += ran;
    else if (ran > 0 && x === 0) unscored.set(t.date, noRuns);
    // A day off has no plan to take half of: it can add a lifting day's worth
    t.extraU = weekShare(t) * Math.min(x, t.fullU > 0 ? Math.max(0.5 * t.fullU, EXTRA_MIN) : EXTRA_DAY_OFF);
  }

  /* the score */
  const inWindow = tallies.filter((t) => t.date >= from);
  const weight = (d: ISODate) => Math.pow(0.5, daysBetween(d, today) / HALF_LIFE_DAYS);
  let wu = 0;
  let wc = 0;
  let wx = 0;
  for (const t of inWindow) {
    const w = weight(t.date);
    if (t.counted) {
      wu += w * t.u;
      wc += w * t.c;
    }
    wx += w * t.extraU;
  }

  // New bests and drops, from each lift's own sessions (grouped once by key)
  let bests = 0;
  let drops = 0;
  const feed: FeedItem[] = [];
  const shownFrom = [addDays(mondayOf(today), -7 * (SHOWN_WEEKS - 1)), tallyFrom].sort().at(-1)!;
  for (const [key, rows] of setsByKey) {
    const all = sessions(rows, key);
    for (const [i, s] of all.entries()) {
      if (s.date < shownFrom || s.date > today) continue;
      const scored = s.date >= from;
      const best = bestOn(all, s.date);
      // A best in a light week isn't one (Stats leaves them out too)
      if (best && scored && !s.light) bests++;
      const change = compareSession(all, s.date);
      const ph = weekAt.get(mondayOf(s.date))?.phase;
      const dropCounts = change?.kind === "dropped" && ph !== "recovery" && ph !== "return" && !painOn(s.date);
      if (dropCounts && scored) drops++;
      if (s.light || s.topKg == null) continue;
      const prev = all.slice(i + 1).find((p) => !p.light && p.topKg != null);
      if (!prev) continue;
      const diff = s.topKg - prev.topKg!;
      const nm = name(key);
      if (diff > 0.25) feed.push({ id: `up|${s.date}|${key}`, kind: "weight_up", date: s.date, tone: "good", key, title: `${nm}: heavier`, detail: best ? "New best" : undefined, delta: `+${fmtNum(diff)} kg`, kg: diff });
      else if (diff >= -0.25) feed.push({ id: `same|${s.date}|${key}`, kind: "weight_same", date: s.date, tone: "good", key, title: `${nm}: weight held`, detail: best ? "More reps: new best" : undefined, delta: "held" });
      else
        feed.push({
          id: `down|${s.date}|${key}`,
          kind: "weight_down",
          date: s.date,
          tone: dropCounts ? "bad" : "neutral",
          key,
          title: `${nm}: lighter`,
          detail: change?.kind === "dropped" ? (dropCounts ? `${Math.round(-change.pct)}% lighter` : "Lighter while the plan eased off: not counted") : undefined,
          delta: `${fmtNum(diff)} kg`,
          kg: diff,
        });
    }
  }
  // A faster 5K test counts as a best too
  const fives = logs.filter((l) => l.kind === "test" && l.km && Math.abs(l.km - 5) <= 0.3 && l.duration_sec);
  for (const l of fives) if (l.date >= from && l.date <= today && fives.some((x) => x.date < l.date) && fives.every((x) => x.date >= l.date || x.duration_sec! > l.duration_sec!)) bests++;

  const a = wu > 0 ? (100 * wc) / wu : 0;
  const e = wu > 0 ? Math.min(E_MAX, (E_SCALE * wx) / wu) : 0;
  const p = Math.min(P_MAX, P_EACH * bests);
  const d = Math.min(D_MAX, D_EACH * drops);
  const counted = inWindow.filter((t) => t.counted && t.date < today).length;

  /* weeks, newest first */
  const tallyWeeks: WeekTally[] = [];
  for (let ws = mondayOf(today); ws >= mondayOf(tallyFrom); ws = addDays(ws, -7)) {
    const w = weekAt.get(ws) ?? null;
    const cells: DayCell[] = [0, 1, 2, 3, 4, 5, 6].map((i) => {
      const date = addDays(ws, i);
      const t = tallies.find((x) => x.date === date);
      return { date, glyph: t ? glyphOf(t, today) : date > today ? "future" : "none", title: t?.day ? dayTitle(t.day) : "Rest" };
    });
    const pct = w ? weekPct.get(w) ?? null : null;
    tallyWeeks.push({ start: ws, label: w?.label ?? "", phase: w?.phase ?? null, cutback: !!w?.cutback, days: cells, pct: pct == null ? null : Math.round(pct), inProgress: ws === mondayOf(today) && !finished, kept: pct != null && pct >= KEPT_PCT });
  }
  let streak = 0;
  for (const [i, w] of tallyWeeks.entries()) {
    if (w.pct == null) continue;
    if (w.kept) streak++;
    else if (i === 0 && w.inProgress) continue;
    else break;
  }

  /* the feed: what changed it */
  for (const t of tallies.filter((x) => x.date >= shownFrom)) feed.push(...feedFor(t, whyNoExtra(t), whyNoExtra(t) ?? whyNoRuns(t), partNote(t), name, today));
  for (const s of input.sessions ?? [])
    if (s.auto_ended && s.plan_date >= shownFrom && s.plan_date <= today)
      feed.push({ id: `ended|${s.plan_date}`, kind: "ended_early", date: s.plan_date, tone: "neutral", title: "Session closed on its own", detail: "Sets logged still count", delta: "no change" });
  const liveSet = new Set(sets.map((s) => `${planDay(s)}|${s.date}|${s.exercise_key}|${s.set_no}`));
  for (const [i, ev] of (input.events ?? []).entries()) {
    if (ev.date < shownFrom || ev.date > today) continue;
    const pl = ev.payload as Record<string, string | number | null>;
    if (ev.kind === "set_deleted") {
      // Put back since (an undo or a re-log): nothing to show
      if (liveSet.has(`${ev.date}|${pl.date}|${pl.exercise_key}|${pl.set_no}`)) continue;
      const key = String(pl.exercise_key ?? "");
      feed.push({ id: `sdel|${ev.date}|${key}|${pl.set_no}|${i}`, kind: "set_deleted", date: ev.date, tone: "neutral", key: key || undefined, title: `${name(key)}: set ${pl.set_no} removed`, delta: "removed" });
    } else {
      const sets = Number(pl.sets ?? 0);
      feed.push({
        id: `ldel|${ev.date}|${i}`,
        kind: "log_deleted",
        date: ev.date,
        tone: "neutral",
        title: `${pl.title || pl.kind || "Session"} deleted`,
        detail: sets ? `With its ${sets} set${sets === 1 ? "" : "s"}` : undefined,
        delta: "removed",
      });
    }
  }
  const order: Record<FeedKind, number> = {
    done: 0, partial: 0, missed: 0, grace: 0, skipped: 0, skipped_late: 0, done_other_day: 1, stood_in: 1, moved: 1, run_short: 2, sets_short: 3, swapped: 4, copied: 1,
    weight_up: 5, weight_same: 5, weight_down: 5, set_extra: 6, exercise_extra: 6, extra_workout: 6, ended_early: 7, set_deleted: 8, log_deleted: 8,
  };
  feed.sort((x, y) => (x.date !== y.date ? (x.date < y.date ? 1 : -1) : order[x.kind] - order[y.kind]));

  const whys = inWindow.flatMap((t) => unscored.get(t.date) ?? []);
  const windowSets = inWindow.filter((t) => t.counted).flatMap((t) => t.lines.filter((l) => l.key));
  const planned = inWindow.filter((t) => t.counted && (t.date < today || t.c > 0));
  const base: Accountability = {
    score: null,
    status: "building",
    band: null,
    finished,
    parts: { a: r1(a), e: r1(e), p, d },
    counted,
    needed: MIN_COUNTED,
    sessions: { done: planned.filter((t) => t.c > 0).length, planned: planned.length },
    sets: { done: windowSets.reduce((s, l) => s + l.c, 0), planned: windowSets.reduce((s, l) => s + l.u, 0) },
    extra: {
      sets: inWindow.reduce((s, t) => s + [...t.extraSets.values()].reduce((n, x) => n + x.n, 0), 0),
      workouts: inWindow.reduce((s, t) => s + t.extraLogs.length + (t.state !== "planned" && t.extraSets.size ? 1 : 0), 0),
      unscoredDays: whys.length,
      unscoredWhy: whys.length ? [...new Set(whys)].sort((x, y) => whys.filter((w) => w === y).length - whys.filter((w) => w === x).length)[0] : null,
    },
    streak,
    from,
    weeks: tallyWeeks.slice(0, SHOWN_WEEKS),
    feed,
  };
  if (counted < MIN_COUNTED || wu <= 0) return base;
  const score = Math.round(Math.max(0, Math.min(100, a + e + p - d)));
  return { ...base, score, status: "ok", band: bandOf(score) };

  /** A block folded here from a skipped day counts unless the skip was made after this day */
  function foldCounts(w: Week, b: Block, date: ISODate): boolean {
    const src = w.days.find((x) => x.skipped && dowName(x.date) === b.foldedFrom);
    const made = src ? skipMade.get(src.date) : null;
    return !made || made <= date;
  }
  /** The carry block from skipped day `d` landed (and counts) on another day */
  function foldedAway(w: Week, d: Day, b: Block): boolean {
    const target = w.days.find((x) => !x.skipped && x.blocks.some((y) => y.foldedFrom === dowName(d.date) && y.title === b.title));
    return !!target && foldCounts(w, { ...b, foldedFrom: dowName(d.date) }, target.date);
  }
}

function glyphOf(t: Tally, today: ISODate): Glyph {
  if (t.date > today) return "future";
  const extra = t.extraLogs.length > 0 || t.extraSets.size > 0;
  if (t.state === "skipped") return "skipped";
  if (t.state === "rest") return extra ? "extra" : t.makesUp ? "moved" : "rest";
  if (t.grace) return "grace";
  const full = t.fullU > 0 && t.c >= t.fullU * t.copyF - 1e-9;
  if (t.date === today) return full ? "done" : "today";
  if (t.c <= 0) return "missed";
  if (!full) return "partial";
  if (t.eased) return "eased";
  if (t.day?.movedFrom) return "moved";
  return "done";
}

function feedFor(t: Tally, noExtra: string | null, noRun: string | null, part: string | null, name: (k: string) => string, today: ISODate): FeedItem[] {
  const out: FeedItem[] = [];
  const title = t.day ? dayTitle(t.day) : "Rest day";
  const id = (k: string, x = "") => `${k}|${t.date}|${x}`;
  // Classes that took the place of the day's workout, or of what was left of it
  const stood = t.standU > 0;
  const classes = t.standLogs.length > 2 ? `${t.standLogs.length} classes` : t.standLogs.map((l) => `${l.title || "Class"}${l.duration_sec ? ` ${Math.round(l.duration_sec / 60)} min` : ""}`).join(" + ");
  if (t.state === "skipped") {
    const late = t.skipNote === "late";
    out.push({ id: id("skip"), kind: late ? "skipped_late" : "skipped", date: t.date, tone: "neutral", title: `Skipped: ${title}`, detail: late ? "Skipped after the day" : "Skipping counts half: better than a miss", delta: "half credit" });
    if (stood) out.push({ id: id("standin"), kind: "stood_in", date: t.date, tone: "good", title: `${classes} instead`, detail: "Counts for the skipped workout, not as extra work", delta: t.c >= t.u - 1e-9 ? "credit back" : `${Math.round((100 * t.c) / t.u)}% back` });
  } else if (t.state === "planned") {
    const liftU = t.lines.reduce((s, l) => s + l.u, 0);
    const liftC = t.lines.reduce((s, l) => s + l.c, 0);
    // All of it done: a mismatched copy's lower credit counts as all of it here
    const want = t.fullU * t.copyF;
    // Still in the week under way: it can be done, or moved to a day that's left
    if (t.grace && t.date >= mondayOf(today) && !t.day?.fixed) out.push({ id: id("grace"), kind: "grace", date: t.date, tone: "neutral", title: `${title}: not done yet`, detail: "Do it or move it before the week ends and it counts in full", delta: "not counted yet" });
    else if (t.grace) out.push({ id: id("grace"), kind: "grace", date: t.date, tone: "neutral", title: `${title}: not logged yet`, detail: "Log it today and it counts in full", delta: "not counted yet" });
    else if (t.date === today) {
      if (t.c > 0) out.push({ id: id("today"), kind: t.c >= want - 1e-9 ? "done" : "partial", date: t.date, tone: "good", title: `${title}: in progress`, delta: liftU && !stood ? `${liftC}/${liftU} sets` : "counted" });
    } else if (t.c <= 0) out.push({ id: id("miss"), kind: "missed", date: t.date, tone: "bad", title: `Missed: ${title}`, delta: "missed" });
    else if (t.c >= want - 1e-9) out.push({ id: id("done"), kind: "done", date: t.date, tone: "good", title: liftU && !stood ? `${title}: all ${liftU} sets` : title, detail: t.eased ? "Eased by the plan: counts as kept" : undefined, delta: "full credit" });
    else out.push({ id: id("part"), kind: "partial", date: t.date, tone: "neutral", title: liftU && liftC < liftU && !stood ? `${title}: ${liftC} of ${liftU} sets` : `${title}: part done`, delta: liftU && liftC < liftU && !stood ? `${liftC}/${liftU} sets` : `${Math.round((100 * t.c) / t.fullU)}%` });
    // Today's total can still change (the workout may yet be done, which makes the class extra): no share shown
    if (stood && !t.grace) out.push({ id: id("standin"), kind: "stood_in", date: t.date, tone: "good", title: `${classes} instead`, detail: "Counts as this day's workout, not as extra work", delta: t.date === today ? "counted" : t.c >= want - 1e-9 ? "full credit" : `${Math.round((100 * t.standU) / t.fullU)}% of the day` });

    if (t.day?.movedFrom && t.date <= today) out.push({ id: id("moved"), kind: "moved", date: t.date, tone: "neutral", title: `Moved from ${dowName(t.day.movedFrom)}`, delta: "no change" });
    if (t.madeUpOn) out.push({ id: id("makeup"), kind: "done_other_day", date: t.date, tone: "good", title: `Made up on ${dowName(t.madeUpOn)}`, detail: "Counts as this day's workout, not as extra work", delta: "credit back" });
    for (const r of t.runs) {
      if (r.from && r.from !== t.madeUpOn) out.push({ id: id("other", r.block.title), kind: "done_other_day", date: t.date, tone: "good", title: `${r.block.title}: done ${dowName(r.from)}`, delta: r.c >= r.u ? "full credit" : `${Math.round((100 * r.c) / r.u)}%` });
      if (r.over) out.push({ id: id("over", r.block.title), kind: "extra_workout", date: t.date, tone: noRun ? "neutral" : "good", title: `${r.block.title}: ${r.over.text}`, detail: noRun ?? part ?? "Further than planned", delta: noRun ? "not counted" : "counts extra" });
      if (r.c > 0 && r.c < r.u && r.short) out.push({ id: id("short", r.block.title), kind: "run_short", date: t.date, tone: "neutral", title: `${r.block.title}: ${r.short}`, delta: `${Math.round((100 * r.c) / r.u)}%` });
    }
    // The sets a class stood in for aren't listed as short
    if (!t.grace && t.c > 0 && !stood)
      for (const l of t.lines)
        if (l.key && l.c < l.u) out.push({ id: id("short", l.key), kind: "sets_short", date: t.date, tone: "neutral", key: l.key, title: `${l.name}: ${l.c} of ${l.u} sets`, delta: `${l.c}/${l.u} sets` });
    const copy = t.day?.copy;
    if (copy && t.date <= today && !t.grace && (copy.fit.match || t.c > 0))
      out.push(
        copy.fit.match
          ? { id: id("copy"), kind: "copied", date: t.date, tone: "neutral", title: `Did ${t.copyFrom}'s workout instead`, detail: "Intensity matches this day's", delta: "same credit" }
          : { id: id("copy"), kind: "copied", date: t.date, tone: "bad", title: `Did ${t.copyFrom}'s workout instead`, detail: "Intensity doesn't match this day's", delta: `${Math.round(copy.fit.credit * 100)}% credit` },
      );
    for (const b of t.blocks)
      for (const s of Object.values(b.swaps ?? {})) if (t.date <= today) out.push({ id: id("swap", s.from), kind: "swapped", date: t.date, tone: "neutral", key: s.to, title: `${name(s.from)} swapped for ${s.name}`, delta: "same credit" });
  }
  for (const [key, e] of t.extraSets) {
    const kind = t.state === "planned" && e.onDay ? "set_extra" : "exercise_extra";
    const why = noExtra ?? (e.light ? "Light week: the plan says less" : null);
    out.push({
      id: id(kind, key),
      kind,
      date: t.date,
      tone: why ? "neutral" : "good",
      key,
      title: `${name(key)}: ${e.n} extra set${e.n === 1 ? "" : "s"}`,
      detail: why ?? part ?? (kind === "exercise_extra" ? (t.day?.added ? `Added ${t.copyFrom}'s workout` : "Not in the plan that day") : undefined),
      delta: why ? "not counted" : `+${e.n} set${e.n === 1 ? "" : "s"}`,
    });
  }
  for (const [i, l] of t.extraLogs.entries()) {
    const min = l.duration_sec ? Math.round(l.duration_sec / 60) : null;
    const no = isRunLog(l) ? noRun : noExtra;
    out.push({
      id: id("xlog", String(i)),
      kind: "extra_workout",
      date: t.date,
      tone: no ? "neutral" : "good",
      title: l.kind === "class" || l.kind === "strength" ? `${l.title || (l.kind === "class" ? "Class" : "Strength session")}${min ? ` ${min} min` : ""}` : `Extra ${l.kind === "walk" ? "walk" : "run"}${l.km ? ` ${fmtNum(l.km)} km` : min ? ` ${min} min` : ""}`,
      detail: no ?? part ?? (t.leftU.has(l) ? "More than the day's workout asked for: the rest is extra" : undefined),
      delta: no ? "not counted" : "counts extra",
    });
  }
  return out;
}
