import { addDays, daysBetween, mondayOf, dowName, weekday, type ISODate } from "./dates.ts";
import { duration, pace, predict, HALF_KM } from "./format.ts";
import { goalPace, trainingPaces } from "./paces.ts";
import { ABS, LEGS, UPPER, light, type Block } from "./templates.ts";
import { compareDays, dayIntensity, type CopyFit } from "./intensity.ts";
import { cleanOwnRuns, ownWeeks, type OwnRun } from "./ownruns.ts";
import { cleanDays, DEFAULT_DAYS, openWeek, runMode, type RunMode } from "./shape.ts";

export type Phase = "recovery" | "return" | "base" | "build" | "sharpen" | "tt" | "half" | "taper" | "race" | "own" | "steady";

export const PHASE_NAMES: Record<Phase, string> = {
  recovery: "Recovery strength",
  return: "Return to running",
  base: "Base",
  build: "Build",
  sharpen: "Sharpen",
  tt: "Time trial",
  half: "Half block",
  taper: "Taper",
  race: "Race week",
  own: "Your running plan",
  steady: "Training",
};

export interface PlanSettings {
  /** Monday running (or the plan) begins */
  startDate: ISODate;
  /** Monday the pre-run strength phase begins; only used when returningFromInjury */
  recoveryStart?: ISODate | null;
  returningFromInjury: boolean;
  /** Whether the person runs, and toward what (shape.ts). Only "program" has a time trial, 5K times and an end */
  runMode?: RunMode;
  /** The weekdays the person trains (0 = Monday), or null for the plan's own */
  trainDays?: number[] | null;
  /** The 5K program only */
  timeTrialDate?: ISODate;
  /** Optional half marathon after the time trial */
  raceDate?: ISODate | null;
  raceName?: string | null;
  current5kSec?: number;
  goal5kSec?: number;
  halfGoalMinSec?: number | null;
  halfGoalMaxSec?: number | null;
  /**
   * Runs from the person's own running plan. From the week of the first to the week of the last, they
   * are the running days and the lifting is placed around them (see ownruns.ts); other weeks are the plan's own.
   */
  ownRuns?: OwnRun[] | null;
  /**
   * The day the person switched to those runs. Days before it keep what the plan had (so a week already under
   * way, and what was logged in it, isn't rewritten); null takes the whole list.
   */
  ownRunsFrom?: ISODate | null;
  /** What the person tracks pain for: knee-specific tests and notes show only when a knee is among them */
  painAreas?: string[] | null;
}

export interface Day {
  date: ISODate;
  blocks: Block[];
  skipped: boolean;
  /** Can this day be skipped on a 4-day week */
  skippable: boolean;
  /** The time trial and the race stay on their day; their dates come from settings */
  fixed: boolean;
  /** The date the plan put this workout on, when the person moved it within the week */
  movedFrom?: ISODate;
  /** A past day showing the blocks saved when it was logged, not today's templates (see snapshots.ts) */
  frozen?: boolean;
  /** This day does another day's workout instead (see DayCopy); `replaced` is its own, for comparing and Undo */
  copy?: { from: ISODate; fit: CopyFit; replaced: Block[] };
  /** A workout added on a rest day (a DayCopy whose planDate the plan leaves free): extra work, never a planned day */
  added?: boolean;
  alerts: string[];
}

export interface Week {
  label: string;
  index: number | null;
  start: ISODate;
  phase: Phase;
  cutback: boolean;
  days: Day[];
  notes: string[];
}

export interface GenerateOptions {
  /** Dates the person chose to skip */
  skips?: Iterable<ISODate>;
  /** Current 5K fitness from logged tests (see fitness5k); paces use it instead of the settings value */
  fitness5kSec?: number;
  /** Workouts the person moved to another day of the same week */
  moves?: Iterable<Move>;
  /** A plan with no end (run modes "easy" and "none") is built up to the week holding this date */
  until?: ISODate;
  /** Days that do another day's workout instead */
  copies?: Iterable<DayCopy>;
}

/** The workout the plan put on `from` is done on `to`, in the same Mon–Sun week. */
export interface Move {
  from: ISODate;
  to: ISODate;
}

/**
 * The workout the plan put on `source` is done on `planDate` instead of that day's own, anywhere in the program.
 * Both are the plan's own dates (before moves), so a copy follows its day when it moves, like exercise swaps.
 * When the plan has no workout on `planDate` (a rest day) the copy adds one there instead (Day.added).
 */
export interface DayCopy {
  planDate: ISODate;
  source: ISODate;
}

/** Weeks between the time trial week and the race week, so the race gets its own taper */
export const MIN_RACE_GAP_WEEKS = 3;

/** Return-to-running ladder, spread over however many run-walk weeks the profile gets */
const RUN_WALK = [
  { run: 1, walk: 1, min: 20 },
  { run: 2, walk: 1, min: 24 },
  { run: 4, walk: 1, min: 28 },
  { run: 8, walk: 1, min: 30 },
];

/** The headline of a day: its run if it has one, otherwise its first block. */
export function dayTitle(d: Day): string {
  const main = d.blocks.find((b) => b.kind === "run" || b.kind === "test" || b.kind === "walk" || b.kind === "gate") ?? d.blocks[0];
  return main ? main.title : "Rest";
}

export function dayKind(d: Day): Block["kind"] {
  const main = d.blocks.find((b) => b.kind === "run" || b.kind === "test" || b.kind === "walk" || b.kind === "gate") ?? d.blocks[0];
  return main ? main.kind : "mobility";
}

function weekIndex(start: ISODate, date: ISODate): number {
  return Math.floor(daysBetween(start, date) / 7) + 1;
}

const run = (title: string, items: string[], extra: Partial<Block> = {}): Block => ({ kind: "run", title, items, ...extra });
const test = (title: string, items: string[], note?: string): Block => ({ kind: "test", title, items, note });

/** Notes written for a knee, and how they read for anyone not tracking one */
const PLAIN_NOTE: Record<string, string> = {
  "No heavy leg work or hamstring loading until stairs are pain-free.": "No heavy leg work until everyday movement is pain-free.",
  "Hamstring work stays light. Stop any set that pushes back-of-knee pain above 2/10.": "Keep it light. Stop any set that pushes pain above 2/10.",
  "Rail on stairs, sore leg steps down first.": "Light and controlled. Nothing should hurt.",
};

export function generatePlan(s: PlanSettings, opts: GenerateOptions = {}): Week[] {
  const skips = new Set(opts.skips ?? []);
  const knee = !!s.painAreas?.some((a) => /knee/i.test(a));
  const mode = runMode(s.runMode);
  const chosen = cleanDays(s.trainDays, mode);
  if (mode !== "program") return finish(openPlan(mode, chosen ?? DEFAULT_DAYS[mode]));
  const timeTrialDate = s.timeTrialDate!;
  const current5kSec = s.current5kSec!;
  const goal5kSec = s.goal5kSec!;
  const start = mondayOf(s.startDate);
  const ttWeekStart = mondayOf(timeTrialDate);
  const ttIdx = weekIndex(start, ttWeekStart);
  // A race needs a taper week of its own after the time trial week, or it would swallow the time trial
  const raceUsable = !!s.raceDate && weekIndex(start, mondayOf(s.raceDate)) >= ttIdx + MIN_RACE_GAP_WEEKS;
  const raceWeekStart = raceUsable ? mondayOf(s.raceDate!) : null;
  const lastIdx = raceWeekStart ? weekIndex(start, raceWeekStart) : ttIdx;

  // paces (sec/km) come from current fitness: the latest test when there is one, otherwise the profile
  const fitSec = opts.fitness5kSec ?? current5kSec;
  const P = trainingPaces(fitSec);
  const gp = goalPace(goal5kSec);
  const easyRange = `${pace(P.easy[0])}–${pace(P.easy[1])}/km`;
  const paceNote = `Paces from your 5K of ${duration(fitSec)}. Log a test to update them.`;
  const tenKPace = predict(fitSec, 5, 10) / 10;
  const halfMin = s.halfGoalMinSec ? s.halfGoalMinSec / HALF_KM : null;
  const halfMax = s.halfGoalMaxSec ? s.halfGoalMaxSec / HALF_KM : null;
  const halfTempo = halfMin ? `${pace(halfMin - 2)}–${pace(halfMin + 13)}/km` : "half-marathon effort";

  const weeks: Week[] = [];

  /* ---------- recovery weeks before running ---------- */
  if (s.returningFromInjury && s.recoveryStart) {
    let k = 0;
    for (let ws = mondayOf(s.recoveryStart); ws < start; ws = addDays(ws, 7), k++) {
      const days: Day[] = [
        mk(ws, 0, [LEGS.A_gym, UPPER.pull, ABS.gym]),
        mk(ws, 1, [{ kind: "walk", title: "Flat walk", items: ["30–40 min easy flat walk"], note: "No downhill walking." }]),
        mk(ws, 2, [{ kind: "walk", title: "Walk or incline treadmill", items: ["30–40 min, flat or 2–5% incline if pain-free"] }, UPPER.push, ABS.condoA]),
        mk(ws, 3, [LEGS.A_condo, UPPER.backArms, ABS.condoB]),
        mk(ws, 4, [
          {
            kind: "gate",
            title: "Gate check + walk",
            items: knee ? ["Go down a flight of stairs", "Full knee bend", "10 easy hops on each leg", "30 min flat walk"] : ["Walk, take stairs and stand up from a chair", "Move the injured area through its full range", "10 easy hops on each leg, or a brisk 10 min walk", "30 min flat walk"],
            note: "Tick the gates on the Today tab when all three are pain-free.",
          },
        ]),
      ];
      if (k === 1) days[0].alerts.push(knee ? "If stairs still hurt this week, book a physio appointment." : "If everyday movement still hurts this week, book a physio appointment.");
      weeks.push({ label: `R${k + 1}`, index: null, start: ws, phase: "recovery", cutback: false, days, notes: [] });
    }
  }

  /* ---------- running weeks ---------- */
  // Coming back from injury: up to 4 run-walk weeks, fewer only when the time trial is close
  const rtn = s.returningFromInjury ? Math.min(4, Math.max(2, ttIdx - 12)) : 0;
  const baseEnd = rtn + 4;
  // Long runs grow faster in the last 8 weeks before the sharpen week
  const fastRampFrom = ttIdx - 9;
  let longKm: number | null = null;
  let session = 0;
  let test10k: number | null = null;

  const sessions = [
    () => ({ t: "8 × 400 m", x: ["10 min easy warm-up", `8 × 400 m at ${pace(P.rep)}/km (${pace(P.rep * 0.4)} each), 90 s walk/jog between`, "10 min easy cool-down"] }),
    () => ({ t: "Tempo 3 × 6 min", x: ["10 min easy warm-up", `3 × 6 min at ${pace(P.threshold)}/km, 2 min jog between`, "10 min easy cool-down"] }),
    () => ({ t: "5 × 800 m", x: ["10 min easy warm-up", `5 × 800 m at ${pace(P.interval)}/km (${pace(P.interval * 0.8)} each), 2 min jog between`, "10 min easy cool-down"] }),
    () => ({ t: "4 × 1 km", x: ["10 min easy warm-up", `4 × 1 km at ${pace(P.interval)}/km, 3 min jog between`, "10 min easy cool-down"] }),
    () => ({ t: "20 min tempo", x: ["10 min easy warm-up", `20 min steady at ${pace(P.threshold)}/km`, "10 min easy cool-down"] }),
  ];

  for (let i = 1; i <= lastIdx; i++) {
    const ws = addDays(start, (i - 1) * 7);
    const phase: Phase =
      raceWeekStart && i === lastIdx ? "race"
      : raceWeekStart && i === lastIdx - 1 ? "taper"
      : i > ttIdx ? "half"
      : i === ttIdx ? "tt"
      : i === ttIdx - 1 ? "sharpen"
      : i <= rtn ? "return"
      : i <= baseEnd ? "base"
      : "build";
    // Every 4th week of continuous running eases off, counted from this profile's own start
    const cut = (phase === "base" || phase === "build") && (i - rtn) % 4 === 0;

    // This week's long run, grown before the week is built so the 10K test can check it
    if (phase === "base" || phase === "build") {
      if (longKm === null) longKm = 5;
      else if (!cut && test10k !== i - 1) longKm = Math.min(12, longKm + (phase === "build" && i >= fastRampFrom ? 1 : 0.5));
    }
    // One 10K test, once the long run is at least 8 km and with time left to use the result
    if (phase === "build" && test10k === null && !cut && (longKm ?? 0) >= 8 && ttIdx - i >= 5) test10k = i;

    const stage = phase === "tt" || phase === "taper" || phase === "race" ? "L" : s.returningFromInjury && i <= rtn + 2 ? "B" : "C";
    // Cutback weeks deload strength too: 2 sets each
    const isLight = stage === "L" || cut;
    const U = (b: Block) => (isLight ? light(b) : b);

    if (phase === "return") {
      // Always start on the first step and finish on the last, however many weeks there are
      const step = RUN_WALK[rtn === 1 ? RUN_WALK.length - 1 : Math.round(((i - 1) * (RUN_WALK.length - 1)) / (rtn - 1))];
      const rw = (min: number) =>
        run(`Run-walk ${min} min`, [`${step.run} min easy run / ${step.walk} min walk`, "Flat route only"], {
          note: "Next step only if pain stayed at 2/10 or less during and the next morning. Otherwise repeat this week.",
        });
      // Run-walk days never fall back to back: Tue, Fri, Sun
      weeks.push({
        label: `W${i}`,
        index: i,
        start: ws,
        phase,
        cutback: false,
        days: [
          mk(ws, 0, [U(LEGS.B_gym), U(UPPER.pull), U(ABS.gym)]),
          mk(ws, 1, [rw(step.min)]),
          mk(ws, 2, [{ kind: "walk", title: "Walk or bike 30 min", items: ["Easy, no impact"] }, U(UPPER.push), U(ABS.condoA)]),
          mk(ws, 3, [U(LEGS.B_condo), U(UPPER.backArms), U(ABS.condoB)]),
          mk(ws, 4, [rw(step.min + 5)]),
          mk(ws, 6, [rw(step.min)]),
        ],
        notes: [],
      });
      continue;
    }

    // Tue easy
    let m = phase === "half" ? 40 : phase === "taper" ? 30 : phase === "tt" ? 25 : phase === "race" ? 20 : Math.min(40, 25 + 2 * (i - rtn - 1));
    if (cut) m -= 5;
    const tue = run(`Easy ${m} min`, [`Conversational, about ${easyRange}`, phase === "tt" || phase === "race" ? "Finish with 4 × 20 s strides" : "Flat or gently rolling"]);

    // Wed quality: at most one hard session a week, and none in a test week
    let wed: Block;
    if (phase === "base") {
      if (i === rtn + 3) wed = test("5K baseline test", ["15 min easy warm-up with 3 strides", "5K hard, even effort, flat route", "Log it as a Test with 5 km. It sets your paces."], "If pain scores 3+ during, stop and jog home.");
      else wed = run(`Easy 30 min${i >= rtn + 2 ? " + strides" : ""}`, [`Easy, about ${easyRange}`, i >= rtn + 2 ? "4 × 20 s relaxed strides at the end" : "Keep it flat"]);
    } else if (phase === "build") {
      if (cut) wed = run("Easy 25 min + strides", ["Cutback week. Easy running", "4 × 20 s strides"]);
      else if (i === test10k) wed = run("Easy 25 min", [`Easy, about ${easyRange}`, "10K test later this week, so nothing hard today"]);
      else {
        const sx = sessions[session % sessions.length]();
        session++;
        wed = run(sx.t, sx.x, { note: `One hard session a week, maximum. Skip it if pain is above 2/10. ${paceNote}` });
      }
    } else if (phase === "sharpen") wed = run("3 × 1 km at goal pace", ["10 min easy warm-up", `3 × 1 km at ${pace(gp)}/km, 3 min jog between`, "4 strides, 10 min cool-down"]);
    else if (phase === "tt") wed = run("Easy 20 min", ["Very easy. Save it for the time trial"]);
    else if (phase === "half")
      wed = (i - ttIdx) % 2 === 1
        ? run("Half-pace tempo", ["10 min easy", `2 × 10 min at ${halfTempo}, 3 min jog between`, "10 min easy"])
        : run("5 × 1 km at 10K pace", ["10 min easy", `5 × 1 km at about ${pace(tenKPace)}/km, 2 min jog`, "10 min easy"]);
    else if (phase === "taper") wed = run("2 × 1.6 km at half pace", ["10 min easy", `2 × 1.6 km at ${halfMin ? pace(halfMin + 5) + "/km" : "half effort"}, 3 min jog`, "10 min easy"]);
    else wed = run("Easy 20 min + strides", ["Short and easy", "4 × 20 s strides"]);

    // Fri long
    let fri: Block;
    if (phase === "base" || phase === "build") {
      if (i === test10k) fri = test("10K test", ["15 min easy warm-up", "10K at hard, even effort", "Log it as a Test with 10 km. It updates your paces."], "Stop if pain scores 3+.");
      else {
        const km = cut ? Math.max(4, longKm! - 1.5) : longKm!;
        fri = run(`Long run ${km} km`, [`Easy the whole way, about ${easyRange}`, "Flat or gently rolling, no long downhills"], { km });
      }
    } else if (phase === "sharpen") {
      const km = Math.max(6, (longKm ?? 8) - 2);
      fri = run(`Easy ${km} km`, ["Relaxed. Time trial is next week"], { km });
    } else if (phase === "tt")
      fri = test(
        "5K TIME TRIAL",
        ["15 min warm-up with 4 strides", `Go out at ${pace(gp)}/km (first km no faster than ${pace(gp - 5)}), hold it, push the last kilometre`, `Target: ${duration(goal5kSec)} or faster`],
        "This is the goal day.",
      );
    else if (phase === "half") {
      longKm = Math.min(16, Math.max(longKm ?? 10, 11) + 1.5);
      fri = run(`Long run ${longKm} km`, ["Easy pace", `Last 2 km at half pace (${halfTempo}) if nothing hurts`], { km: longKm });
    } else if (phase === "taper") fri = run("Long run 10 km", ["Easy pace", "Last chance to test race-day shoes and fuel"], { km: 10 });
    else fri = run("Shakeout 15 min", ["Very easy", "4 strides"]);

    // The week's five sessions, on the plan's own days (Monday to Friday) or in the same order on the chosen ones
    const liftA = [U(stage === "L" ? LEGS.L_gym : stage === "B" ? LEGS.B_gym : LEGS.C_gym), U(UPPER.pull), U(ABS.gym)];
    const liftB = [U(stage === "L" ? LEGS.L_condo : stage === "B" ? LEGS.B_condo : LEGS.C_condo), U(UPPER.backArms), U(ABS.condoB)];
    const quality = [wed, U(UPPER.push), U(ABS.condoA)];
    const D = chosen ?? DEFAULT_DAYS.program;
    // Nothing heavy late in a goal week: the second lifting day keeps its legs (and its run) only
    const late = (bs: Block[]) => (phase === "tt" || phase === "race" ? bs.filter((b) => b.kind !== "upper" && b.kind !== "abs") : bs);
    const weekPlan: Block[][] =
      D.length === 4
        ? // Four days: the easy run goes before the second lifting session
          [liftA, quality, late([tue, ...liftB]), [fri]]
        : [liftA, [tue], quality, late(liftB), [fri], ...(D.length === 6 ? [[U(LEGS.L_condo)]] : [])];
    const longAt = D.length === 4 ? 3 : 4;
    // The time trial is run on its own date when that's a Friday, Saturday or Sunday (a Saturday parkrun);
    // earlier in the week it stays on the Friday, after the week's easy runs
    const ttOff = Math.max(4, Math.min(6, daysBetween(ws, timeTrialDate)));
    let days: Day[] = weekPlan.map((bs, k) => mk(ws, phase === "tt" && k === longAt ? ttOff : D[k], bs));
    if (phase === "tt") {
      const tt = days[longAt];
      tt.fixed = true;
      // Chosen days that fall on or after the time trial have nothing that week
      days = days.filter((d) => d === tt || d.date < tt.date);
    }
    if (phase === "race" && s.raceDate) {
      const off = daysBetween(ws, s.raceDate);
      const raceItems = [
        s.halfGoalMinSec && s.halfGoalMaxSec ? `Target ${fmtH(s.halfGoalMinSec)}–${fmtH(s.halfGoalMaxSec)}` : "Run your own race",
        halfMin && halfMax ? `Start around ${pace(halfMax - 10)}/km, settle at ${pace((halfMin + halfMax) / 2)}/km after 5 km` : "Start easy, settle after 5 km",
        ...(knee ? ["Watch the knees on any downhill sections"] : []),
      ];
      // A race before Sunday takes its day, and nothing is planned after it that week
      const raceDay = addDays(ws, off);
      days.splice(0, days.length, ...days.filter((d) => d.date < raceDay));
      days.push({ date: raceDay, blocks: [test(s.raceName || "Race", raceItems)], skipped: false, skippable: false, fixed: true, alerts: [] });
    }
    const notes = phase === "tt" && s.raceDate && !raceUsable ? [`${s.raceName || "The race"} is less than ${MIN_RACE_GAP_WEEKS} weeks after the time trial, so it isn't in the plan. Move one of the dates in Settings.`] : [];
    weeks.push({ label: `W${i}`, index: i, start: ws, phase, cutback: cut, days, notes });
  }

  /* ---------- weeks around the person's own runs ---------- */
  const own = cleanOwnRuns(s.ownRuns);
  if (own.length && weeks.length) {
    const from = mondayOf(own[0].date);
    const to = mondayOf(own.at(-1)!.date);
    // The list may run past the plan's last week
    for (let last = weeks.at(-1)!; last.start < to; last = weeks.at(-1)!) {
      const index = (last.index ?? 0) + 1;
      weeks.push({ label: `W${index}`, index, start: addDays(last.start, 7), phase: "own", cutback: false, days: [], notes: [] });
    }
    const since = s.ownRunsFrom ?? null;
    const mine = weeks.filter((w) => w.start >= from && w.start <= to && (!since || addDays(w.start, 6) >= since));
    // The plan's own time trial or race inside these weeks stays, and is treated as a race
    const anchors = mine.flatMap((w) => w.days.filter((d) => d.fixed).map((d) => ({ date: d.date, blocks: d.blocks })));
    const laid = ownWeeks(own, mine.map((w) => w.start), anchors);
    for (const w of mine) {
      const kept = w.days.some((d) => d.fixed);
      const days = laid.get(w.start)!.map((d) => ({ date: d.date, blocks: d.blocks.map((b) => ({ ...b, planDate: d.date })), skipped: false, skippable: !d.fixed, fixed: d.fixed, alerts: [] }));
      // The week the switch falls in: the days before it stay as they were, the rest follow the runs
      w.days = since && since > w.start ? [...w.days.filter((d) => d.date < since), ...days.filter((d) => d.date >= since)] : days;
      if (!kept) w.phase = "own";
      w.cutback = false;
    }
  }

  return finish(weeks);

  /** What the person changed, laid over the weeks as planned */
  function finish(weeks: Week[]): Week[] {
    // Notes written for a knee read plainly for anyone not tracking one, in every week they show
    if (!knee) for (const w of weeks) for (const d of w.days) d.blocks = d.blocks.map((b) => (b.note && PLAIN_NOTE[b.note] ? { ...b, note: PLAIN_NOTE[b.note] } : b));
    // Copies first, on the template, so moves, skips and folds treat a copied day like any other
    applyCopies(weeks, opts.copies ?? []);
    const moves = new Map([...(opts.moves ?? [])].map((m) => [m.from, m.to]));
    for (const w of weeks) {
      // Moves first, so skips and folding see the days where the person does them
      applyMoves(w, moves);
      applySkips(w, skips);
    }
    return weeks;
  }

  /** A plan with no goal and no end: the same week on the chosen days, every fourth one lighter. */
  function openPlan(mode: "easy" | "none", days: number[]): Week[] {
    const start = mondayOf(s.startDate);
    const until = opts.until ?? addDays(start, 7 * (OPEN_WEEKS - 1));
    const out: Week[] = [];
    for (let i = 1, ws = start; ws <= until; i++, ws = addDays(ws, 7)) {
      const cut = i % CUTBACK_EVERY === 0;
      const min = cut ? 25 : 30;
      const easyRun = (longer: boolean) => run(`Easy ${min + (longer ? 10 : 0)} min`, ["Conversational: you can talk in full sentences", "Flat or gently rolling"]);
      const laid = openWeek(days, mode, easyRun).map((d) => mk(ws, d.offset, d.blocks.map((b) => (cut && b.kind !== "run" ? light(b) : b))));
      out.push({ label: `W${i}`, index: i, start: ws, phase: "steady", cutback: cut, days: laid, notes: [] });
    }
    return out;
  }

  function mk(ws: ISODate, offset: number, blocks: Block[]): Day {
    const date = addDays(ws, offset);
    return { date, blocks: blocks.map((b) => ({ ...b, planDate: date })), skipped: false, skippable: true, fixed: false, alerts: [] };
  }
}

function fmtH(sec: number): string {
  const h = Math.floor(sec / 3600);
  const m = Math.round((sec % 3600) / 60);
  return `${h}:${String(m).padStart(2, "0")}`;
}

/** Hard sessions: tests, intervals and tempos. Easy, long, run-walk and shakeouts are not. */
export const isHard = (b: Block) => b.kind === "test" || (b.kind === "run" && (b.hard ?? !/^(easy|long run|run-walk|shakeout)/i.test(b.title)));
const tough = (d: Day) => d.blocks.some((b) => isHard(b) || !!b.km);
const origin = (d: Day) => d.movedFrom ?? d.date;

/**
 * Where each of the week's days lands under `moves` (planned date → new date), in `w.days` order,
 * or null when they can't all apply: outside the week, a fixed day, two workouts on one day,
 * or run-walk days back to back. Works on a week whose moves are already applied too.
 */
export function arrange(w: Week, moves: Map<ISODate, ISODate>): ISODate[] | null {
  const end = addDays(w.start, 7);
  const dates = w.days.map((d) => moves.get(origin(d)) ?? origin(d));
  for (const [i, d] of w.days.entries()) {
    if (dates[i] === origin(d)) continue;
    if (d.fixed || dates[i] < w.start || dates[i] >= end) return null;
  }
  if (new Set(dates).size !== dates.length) return null;
  if (runsBackToBack(w, dates)) return null;
  return dates;
}

/** Return weeks only: run-walk days on `dates` (in `w.days` order) would fall back to back */
function runsBackToBack(w: Week, dates: ISODate[], blocks = w.days.map((d) => d.blocks)): boolean {
  if (w.phase !== "return") return false;
  const runs = w.days.flatMap((_, i) => (blocks[i].some((b) => b.kind === "run") ? [dates[i]] : [])).sort();
  return runs.some((r, i) => i > 0 && daysBetween(runs[i - 1], r) === 1);
}

/**
 * The week's full list of moves after the workouts shown on each `[from, to]` pair go to their new day,
 * or null if that can't apply. Saved as the week's moves, replacing the old ones.
 */
export function rearrange(w: Week, place: [ISODate, ISODate][]): Move[] | null {
  const moves = new Map(w.days.filter((d) => d.movedFrom).map((d) => [d.movedFrom!, d.date]));
  for (const [from, to] of place) {
    const d = w.days.find((x) => x.date === from);
    if (!d) return null;
    // A skip is saved by date: moving a skipped day would leave the skip behind, on a day with nothing to restore
    if (d.skipped && to !== from) return null;
    moves.set(origin(d), to);
  }
  if (!arrange(w, moves)) return null;
  return [...moves].filter(([from, to]) => from !== to).map(([from, to]) => ({ from, to }));
}

/** Move the workout on `from` to `to`; a workout already on `to` trades places with it. */
export function moveDay(w: Week, from: ISODate, to: ISODate): Move[] | null {
  return rearrange(w, w.days.some((d) => d.date === to) ? [[from, to], [to, from]] : [[from, to]]);
}

/**
 * Do a missed workout today. Today's own workout goes to the next free day this week,
 * or to the missed day when there is none. Not while today is skipped (restore it first).
 */
export function catchUp(w: Week, missed: ISODate, today: ISODate): Move[] | null {
  if (!w.days.some((d) => d.date === today)) return rearrange(w, [[missed, today]]);
  const free = [1, 2, 3, 4, 5, 6].map((n) => addDays(today, n)).filter((x) => x < addDays(w.start, 7) && !w.days.some((d) => d.date === x));
  for (const to of [...free, missed]) {
    const r = rearrange(w, [[missed, today], [today, to]]);
    if (r) return r;
  }
  return null;
}

function applyMoves(w: Week, moves: Map<ISODate, ISODate>) {
  if (!w.days.some((d) => moves.has(d.date))) return;
  const dates = arrange(w, moves);
  // Moves that no longer fit the plan (e.g. after a settings change) are ignored, not an error
  if (!dates) return;
  w.days.forEach((d, i) => {
    if (dates[i] !== d.date) {
      d.movedFrom = d.date;
      d.date = dates[i];
    }
  });
  w.days.sort((a, b) => (a.date < b.date ? -1 : 1));
  // Advice, never a block: two hard or long days in a row
  for (const d of w.days.filter((x) => x.movedFrom && tough(x))) {
    const next = w.days.find((x) => x !== d && tough(x) && Math.abs(daysBetween(d.date, x.date)) === 1);
    if (next) d.alerts.push(`${dayTitle(next)} is the day ${next.date > d.date ? "after" : "before"}. Two hard days in a row: keep one easy if your legs feel heavy.`);
  }
}

/* ---------- copying another day's workout ---------- */

/** Tests, the time trial and the race set paces and goals: they're never copied, or copied over */
const copyLocked = (d: Day) => d.fixed || ownBlocks(d).some((b) => b.kind === "test");

/** A day's own workout as the plan wrote it: before a copy replaced it, without folded blocks or swaps */
export function ownBlocks(d: Day): Block[] {
  return (d.copy?.replaced ?? d.blocks.filter((b) => !b.foldedFrom)).map(({ swaps: _s, ...b }) => b);
}

/** The plan's own date for a shown day (before moves): what copies and swaps are keyed by */
export const planDateOf = (d: Day): ISODate => d.movedFrom ?? d.date;

function applyCopies(weeks: Week[], copies: Iterable<DayCopy>) {
  const at = new Map(weeks.flatMap((w) => w.days.map((d) => [d.date, { w, d, own: d.blocks }] as const)));
  for (const c of copies) {
    const to = at.get(c.planDate);
    const from = at.get(c.source);
    // Copies that no longer fit (a settings change, a test day) are ignored, like moves. Always the template: no chains
    if (!from || copyLocked(from.d)) continue;
    if (!to) {
      addDay(weeks, c.planDate, from.d.date, from.own);
      continue;
    }
    if (to === from || copyLocked(to.d)) continue;
    const i = to.w.days.indexOf(to.d);
    const blocks = from.own.map((b) => ({ ...b, planDate: to.d.date }));
    if (runsBackToBack(to.w, to.w.days.map((d) => d.date), to.w.days.map((d, j) => (j === i ? blocks : d.blocks)))) continue;
    to.d.copy = { from: from.d.date, fit: compareDays(dayIntensity({ blocks: to.own }), dayIntensity({ blocks: from.own })), replaced: to.own };
    to.d.blocks = blocks;
  }
}

/** The program week a date falls in (Mon–Sun), moved days or not */
const weekOf = (weeks: Week[], date: ISODate) => weeks.find((w) => date >= w.start && date < addDays(w.start, 7));

/** An added day: nothing of its own to compare with, so it's always a "match" and its own blocks are empty */
const ADDED_FIT: CopyFit = { ratio: 1, match: true, reason: "ok", credit: 1 };

function addDay(weeks: Week[], date: ISODate, source: ISODate, own: Block[]) {
  const w = weekOf(weeks, date);
  if (!w || w.days.some((d) => d.date === date) || !own.length) return;
  const day: Day = {
    date,
    blocks: own.map((b) => ({ ...b, planDate: date })),
    skipped: false,
    // Undo removes it; skipped work never folds onto it
    skippable: false,
    fixed: false,
    added: true,
    copy: { from: source, fit: ADDED_FIT, replaced: [] },
    alerts: [],
  };
  const days = [...w.days, day].sort((a, b) => (a.date < b.date ? -1 : 1));
  if (runsBackToBack(w, days.map((d) => d.date), days.map((d) => d.blocks))) return;
  w.days = days;
}

/**
 * Why the day the plan put on `planDate` can't do `source`'s workout instead, or null when it can (both plan dates).
 * `weeks` is the plan as shown (moves and copies applied); `logged` holds shown dates with anything logged
 * (sets by their plan day). The server also refuses a day whose workout has started.
 */
export function canCopy(weeks: Week[], planDate: ISODate, source: ISODate, today: ISODate, logged: Set<ISODate>): string | null {
  const all = weeks.flatMap((w) => w.days.map((d) => ({ w, d })));
  const to = all.find((x) => planDateOf(x.d) === planDate);
  if (!to) return canAdd(weeks, planDate, source, today, logged);
  const from = all.find((x) => planDateOf(x.d) === source);
  if (!from) return "That day isn't in the plan.";
  if (to === from) return "That's this day's own workout.";
  if (!ownBlocks(from.d).length) return "That day has no workout of its own.";
  if (copyLocked(to.d) || copyLocked(from.d)) return "Tests, the time trial and the race stay as planned.";
  if (to.d.date < today) return "That day has passed.";
  if (to.d.skipped) return "Restore the day first.";
  if (logged.has(to.d.date)) return "Something is already logged that day.";
  const blocks = to.w.days.map((d) => (d === to.d ? ownBlocks(from.d) : d.blocks));
  if (runsBackToBack(to.w, to.w.days.map((d) => d.date), blocks)) return "Run-walk days can't fall back to back.";
  return null;
}

/**
 * Why `source`'s workout can't be added on the rest day `date` (a shown date with no workout), or null when it can.
 * Same rules as copying, plus: inside the program, and not a day whose own workout was moved away (that date
 * still keys the moved workout, so move it back instead).
 */
export function canAdd(weeks: Week[], date: ISODate, source: ISODate, today: ISODate, logged: Set<ISODate>): string | null {
  const w = weekOf(weeks, date);
  const all = weeks.flatMap((x) => x.days);
  const from = all.find((d) => planDateOf(d) === source);
  if (!w) return "That day isn't in the plan.";
  if (!from) return "That day isn't in the plan.";
  if (all.some((d) => d.date === date)) return "That day already has a workout.";
  if (all.some((d) => planDateOf(d) === date)) return "This day's own workout was moved. Move it back to train here.";
  if (!ownBlocks(from).length) return "That day has no workout of its own.";
  if (copyLocked(from)) return "Tests, the time trial and the race stay as planned.";
  if (date < today) return "That day has passed.";
  if (logged.has(date)) return "Something is already logged that day.";
  const days = [...w.days.map((d) => ({ date: d.date, blocks: d.blocks })), { date, blocks: ownBlocks(from) }].sort((a, b) => (a.date < b.date ? -1 : 1));
  if (runsBackToBack(w, days.map((d) => d.date), days.map((d) => d.blocks))) return "Run-walk days can't fall back to back.";
  return null;
}

/** A missed workout can be made up on a rest day up to this many days later */
export const MAKEUP_DAYS = 7;
const makesUp = (missed: ISODate, on: ISODate) => daysBetween(missed, on) >= 1 && daysBetween(missed, on) <= MAKEUP_DAYS;

/**
 * The day an added day repeats, when that day fell in the MAKEUP_DAYS before it: doing it is making that day up
 * (the Score gives that day its credit back when it was missed, instead of counting extra work; accountability.ts).
 */
export function makeUpSource(weeks: Week[], added: Day): Day | null {
  if (!added.added || !added.copy) return null;
  const src = weeks.flatMap((w) => w.days).find((d) => !d.added && planDateOf(d) === added.copy!.from);
  return src && !src.skipped && makesUp(src.date, added.date) ? src : null;
}

/** The added day that repeats `day`'s workout within MAKEUP_DAYS after it, if there is one */
export function makeUpDay(weeks: Week[], day: Day): Day | null {
  if (day.added || day.skipped) return null;
  return weeks.flatMap((w) => w.days).find((d) => d.added && d.copy?.from === planDateOf(day) && makesUp(day.date, d.date)) ?? null;
}

/** The workouts a rest day `date` could make up, newest first: the plan's days of the MAKEUP_DAYS before it, as planned (no test, race or swapped day) */
export function makeUpCandidates(weeks: Week[], date: ISODate): Day[] {
  return weeks
    .flatMap((w) => w.days)
    .filter((d) => !d.added && !d.skipped && !d.copy && !copyLocked(d) && makesUp(d.date, date) && ownBlocks(d).length > 0 && !makeUpDay(weeks, d))
    .reverse();
}

/** Advice, never a block: a hard workout copied into a week that already has one, or added next to a hard day */
export function copyNote(weeks: Week[], planDate: ISODate, source: ISODate): string | null {
  const shown = weeks.flatMap((x) => x.days).find((d) => planDateOf(d) === planDate);
  const w = shown ? weeks.find((x) => x.days.includes(shown)) : weekOf(weeks, planDate);
  const from = weeks.flatMap((x) => x.days).find((d) => planDateOf(d) === source);
  if (!w || !from) return null;
  const own = ownBlocks(from);
  if (!shown || shown.added) {
    // Added on a rest day: the rest was there for a reason
    const date = shown?.date ?? planDate;
    const next = w.days.find((d) => d !== shown && !d.skipped && d.blocks.some((b) => isHard(b) || !!b.km) && Math.abs(daysBetween(date, d.date)) === 1);
    if (next && own.some((b) => isHard(b) || !!b.km)) return `${dayTitle(next)} is the day ${next.date > date ? "after" : "before"}. Two hard days in a row: keep one easy if your legs feel heavy.`;
    return next ? `${dayTitle(next)} is the day ${next.date > date ? "after" : "before"}: keep this one easy if you're sore.` : null;
  }
  if (!own.some(isHard)) return null;
  const other = w.days.find((d) => planDateOf(d) !== planDate && !d.skipped && d.blocks.some(isHard));
  return other ? `${dayTitle(other)} is already this week's hard session. Two in one week: keep one easy if your legs feel heavy.` : null;
}

/** An open plan built without a window (tests, scripts) runs this many weeks */
const OPEN_WEEKS = 12;
/** Every fourth week of an open plan is a lighter one */
export const CUTBACK_EVERY = 4;

/**
 * Where skipped upper-body work looks for a new home: lifting-only days first, then days that also have a run,
 * then run-only days, each in week order. Never the long run's or a test's day. On the plan's own days that is
 * Monday, Thursday, Wednesday, Tuesday.
 */
const foldRank = (d: Day): number | null => {
  if (d.blocks.some((b) => b.kind === "test" || (b.kind === "run" && b.km))) return null;
  const lifts = d.blocks.some((b) => b.kind === "legs" || b.kind === "upper");
  const runs = d.blocks.some((b) => b.kind === "run" || b.kind === "walk" || b.kind === "gate");
  return lifts && !runs ? 0 : lifts ? 1 : 2;
};

function applySkips(w: Week, skips: Set<ISODate>) {
  const skipped = w.days.filter((d) => d.skippable && skips.has(d.date));
  if (!skipped.length) return;
  for (const d of skipped) d.skipped = true;
  const open = w.days.filter((d) => !d.skipped && d.skippable);

  for (const d of skipped) {
    const name = dowName(d.date);
    const hadLong = d.blocks.some((b) => b.kind === "run" && b.km);
    const hadTest = d.blocks.some((b) => b.kind === "test");
    if (hadLong) w.notes.push(`Long run skipped on ${name}. It's the key run of the week, so skip Tuesday instead next time if you can.`);
    if (hadTest) w.notes.push(`${name}'s test was skipped. Do it on the next easy-run day instead.`);

    for (const b of d.blocks.filter((x) => x.carry)) {
      const target = open
        .map((o) => ({ o, rank: foldRank(o) }))
        .filter((x): x is { o: Day; rank: number } => x.rank != null)
        .sort((x, y) => x.rank - y.rank || (x.o.date < y.o.date ? -1 : 1))[0]?.o;
      if (!target) {
        w.notes.push(`${b.title} from ${name} was dropped this week.`);
        continue;
      }
      if (target.blocks.some((x) => x.title === b.title)) continue;
      target.blocks.push({ ...b, carry: false, foldedFrom: name, note: "Moved from " + name + ": 2 sets each to keep the session short." });
    }
  }
}

export function weekLongRunKm(w: Week): number {
  return Math.max(0, ...w.days.filter((d) => !d.skipped).flatMap((d) => d.blocks.map((b) => b.km ?? 0)));
}

export function weekForDate(weeks: Week[], date: ISODate): Week | undefined {
  return weeks.find((w) => date >= w.start && date < addDays(w.start, 7));
}

export function dayForDate(weeks: Week[], date: ISODate): Day | undefined {
  return weeks.flatMap((w) => w.days).find((d) => d.date === date);
}
