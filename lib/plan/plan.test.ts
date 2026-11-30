import { test } from "node:test";
import assert from "node:assert/strict";
import { generatePlan, dayTitle, weekLongRunKm, weekForDate, dayForDate, moveDay, catchUp, isHard, canAdd, canCopy, copyNote, makeUpCandidates, makeUpDay, makeUpSource, planDateOf, MAKEUP_DAYS, CUTBACK_EVERY, type PlanSettings, type Week } from "./generate.ts";
import { compareDays, dayIntensity, COPY_TOLERANCE } from "./intensity.ts";
import { painWarnings } from "./warnings.ts";
import { parseDuration, duration, pace } from "./format.ts";
import { weekday } from "./dates.ts";
import { videoFor, VIDEOS } from "./videos.ts";
import { EXERCISES, parseLine, videoOf, videoForLine } from "./exercises.ts";
import { builtinRows, customKey, youtubeId } from "./catalog.ts";
import { MUSCLES, regionOf } from "./muscles.ts";
import { EXERCISE_EQUIPMENT, isEquipment } from "./equipment.ts";
import { bestOn, compareSession, sessions, suggestWeight, type SetLike } from "./progress.ts";
import { fitness5k, goalPace } from "./paces.ts";
import { adaptPlan, planFor, planUntil, OPEN_WEEKS_AHEAD } from "./adapt.ts";
import { applySwaps, itemKey, itemLine, rankForSwap, searchScore, swapTarget, swapsShown, targetLine } from "./swaps.ts";
import { consistency, onTrack, wins } from "./ontrack.ts";
import { planToIcs } from "./ics.ts";
import { addDays, daysBetween, dowName, mondayOf } from "./dates.ts";
import { addedKeys, addedTarget, clampEnd, completion, dayExercises, elapsed, finishesDay, heldSeconds, holdPhases, isLocked, nextInRound, READY_SEC, sessionDate, sessionDateFor, sessionState, SWITCH_SEC, withReady, type WorkoutSession } from "./workout.ts";
import { applyEdit, dayGroups, daySlots, daySupersets, editGroup, templateSupersets, type Superset } from "./supersets.ts";
import { ABS, LEGS, UPPER, plainTitle } from "./templates.ts";
import { cleanOwnRuns, formatOwnRuns, LONG_KM, ownHard, ownWeeks, parseOwnRuns, type OwnRun } from "./ownruns.ts";
import { bestsByWeek, fiveKEquivalent, mondaysBetween, paceNeeded, strengthIndex, strengthSeries } from "./stats.ts";
import { countsForDay } from "../types.ts";
import { accountability, canStandIn, classU, doneShare, missedDays, runCredit, standInDays, type AcctLog, type AcctSet, type AccountabilityInput } from "./accountability.ts";
import { applySnapshots, cleanBlocks, snapshotOf } from "./snapshots.ts";
import { cleanDays, DEFAULT_DAYS } from "./shape.ts";
import { fmtDist, fromKm, paceFor, showIn, toKm } from "./format.ts";

const david: PlanSettings = {
  startDate: "2026-11-16",
  recoveryStart: "2026-10-19",
  returningFromInjury: true,
  timeTrialDate: "2027-03-26",
  raceDate: "2027-05-02",
  raceName: "Toronto Marathon: half",
  current5kSec: 35 * 60,
  goal5kSec: 29 * 60 + 59,
  halfGoalMinSec: 2.5 * 3600,
  halfGoalMaxSec: 2.75 * 3600,
};

test("phases land on the right dates", () => {
  const w = generatePlan(david);
  assert.equal(w[0].phase, "recovery");
  assert.equal(w.filter((x) => x.phase === "recovery").length, 4);
  assert.equal(weekForDate(w, "2026-11-16")!.phase, "return");
  assert.equal(weekForDate(w, "2027-03-26")!.phase, "tt");
  assert.equal(weekForDate(w, "2027-05-02")!.phase, "race");
  const tt = w.flatMap((x) => x.days).find((d) => d.date === "2027-03-26")!;
  assert.equal(dayTitle(tt), "5K TIME TRIAL");
  const race = w.flatMap((x) => x.days).find((d) => d.date === "2027-05-02")!;
  assert.equal(dayTitle(race), "Toronto Marathon: half");
});

test("every lift day pairs upper body; long-run day has no lifting", () => {
  const w = generatePlan(david).filter((x) => x.phase === "build");
  for (const wk of w) {
    const kinds = (wd: number) => wk.days.find((d) => weekday(d.date) === wd)!.blocks.map((b) => b.kind);
    assert.ok(kinds(1).includes("upper") && kinds(1).includes("legs"));
    assert.ok(kinds(3).includes("upper"));
    assert.ok(kinds(4).includes("upper"));
    assert.deepEqual(kinds(5).filter((k) => k !== "run" && k !== "test"), []);
  }
});

test("later start re-dates the plan but keeps the time trial", () => {
  const w = generatePlan({ ...david, startDate: "2026-11-30" });
  assert.equal(w.filter((x) => x.phase === "recovery").length, 6);
  assert.equal(weekForDate(w, "2027-03-26")!.phase, "tt");
});

test("long run never exceeds 16 km and only grows gradually", () => {
  const w = generatePlan(david);
  const kms = w.map((x) => Math.max(0, ...x.days.flatMap((d) => d.blocks.map((b) => b.km ?? 0)))).filter(Boolean);
  assert.ok(Math.max(...kms) <= 16);
  // compare with the longest run so far (sharpen and taper weeks dip on purpose)
  let best = kms[0];
  for (let i = 1; i < kms.length; i++) {
    assert.ok(kms[i] - best <= 2, `jump at ${i}: best ${best} → ${kms[i]}`);
    best = Math.max(best, kms[i]);
  }
});

test("skipping Thursday folds back + arms into Monday", () => {
  const w = generatePlan(david, { skips: ["2027-02-11"] });
  const wk = weekForDate(w, "2027-02-11")!;
  const thu = wk.days.find((d) => d.date === "2027-02-11")!;
  const mon = wk.days.find((d) => d.date === "2027-02-08")!;
  assert.equal(thu.skipped, true);
  assert.ok(mon.blocks.some((b) => b.foldedFrom === "Thu" && b.title.includes("back + arms")));
});

test("skipping Friday warns about the long run", () => {
  const w = generatePlan(david, { skips: ["2027-02-12"] });
  assert.ok(weekForDate(w, "2027-02-12")!.notes.some((n) => n.includes("Long run")));
});

test("no injury and no race: plan ends at the time trial", () => {
  const w = generatePlan({ startDate: "2027-01-04", returningFromInjury: false, timeTrialDate: "2027-05-14", current5kSec: 1980, goal5kSec: 1740 });
  assert.equal(w[0].phase, "base");
  assert.equal(w[w.length - 1].phase, "tt");
});

test("pain rules", () => {
  assert.equal(painWarnings([{ date: "2026-12-01", kind: "run", pain: { knee: 2 } }]).length, 0);
  assert.equal(painWarnings([{ date: "2026-12-01", kind: "run", pain: { knee: 3 } }])[0].level, "warn");
  const two = painWarnings([
    { date: "2026-12-01", kind: "run", pain: { knee: 4 } },
    { date: "2026-12-03", kind: "run", pain: { knee: 5 } },
  ]);
  assert.equal(two[0].level, "bad");
});

test("format helpers", () => {
  assert.equal(parseDuration("34:10"), 2050);
  assert.equal(parseDuration("1:02:30"), 3750);
  assert.equal(parseDuration("34.10"), 2050);
  assert.equal(parseDuration("1.02.30"), 3750);
  assert.equal(parseDuration("abc"), null);
  assert.equal(duration(2050), "34:10");
  assert.equal(pace(360), "6:00");
});

test("every strength and core exercise has a video", () => {
  const missing = new Set<string>();
  for (const wk of generatePlan(david)) for (const d of wk.days) for (const b of d.blocks) {
    if (b.kind !== "legs" && b.kind !== "upper" && b.kind !== "abs") continue;
    for (const line of b.items) if (!videoFor(line) && !/^(optional|no sets|half the usual|\d+ min mobility)/i.test(line)) missing.add(line);
  }
  assert.deepEqual([...missing], []);
});

test("video matching picks the specific variation", () => {
  assert.equal(videoFor("Bent-knee single-leg calf raise, 3×12 each")!.key, "calf-bent");
  assert.equal(videoFor("Single-leg DB Romanian deadlift, 3×8 each")!.key, "rdl-single");
  assert.equal(videoFor("Side plank, 3×30s each side")!.key, "side-plank");
  assert.equal(videoFor("DB skull crushers or close-grip push-ups, 3×12")!.key, "skull");
  assert.equal(videoFor("Hammer curls, 3×12")!.key, "hammer");
  assert.ok(VIDEOS.every((v) => v.ids.length >= 2 && v.ids.every((id) => /^[\w-]{11}$/.test(id))));
});

test("every lift line maps to a stable exercise", () => {
  const unmapped = new Set<string>();
  for (const wk of generatePlan(david)) for (const d of wk.days) for (const b of d.blocks) {
    if (b.kind !== "legs" && b.kind !== "upper" && b.kind !== "abs" && b.kind !== "mobility") continue;
    for (const line of b.items) if (/\d+\s*(×|sets?\b)/.test(line) && !parseLine(line)) unmapped.add(line);
  }
  // Templates no profile's own plan shows (the own-runs sessions) are checked too, with their supersets
  for (const [name, b] of [...Object.entries(LEGS), ...Object.entries(UPPER), ...Object.entries(ABS)]) {
    for (const line of b.items) if (/\d+\s*(×|sets?\b)/.test(line) && !parseLine(line)) unmapped.add(line);
    const used = (b.supersets ?? []).flat();
    assert.equal(new Set(used).size, used.length, `${name}: a line is in two supersets`);
    for (const g of b.supersets ?? []) {
      assert.ok(g.length >= 2, `${name}: a superset of one`);
      for (const i of g) assert.ok(parseLine(b.items[i] ?? ""), `${name}: superset line ${i} isn't an exercise`);
    }
    const keys = b.items.flatMap((l) => parseLine(l)?.exercise.key ?? []);
    assert.equal(new Set(keys).size, keys.length, `${name}: an exercise twice`);
  }
  assert.deepEqual([...unmapped], []);
  const keys = EXERCISES.map((e) => e.key);
  assert.equal(new Set(keys).size, keys.length);
  const lines = EXERCISES.flatMap((e) => e.lines.map((l) => l.toLowerCase()));
  assert.equal(new Set(lines).size, lines.length);
});

test("parseLine reads targets", () => {
  assert.deepEqual(parseLine("Romanian deadlift, 3×6–8, moderate-heavy")!.target, { sets: 3, reps: 6, repsMax: 8, sec: null, each: false });
  assert.equal(parseLine("Romanian deadlift, light, 3×8")!.exercise.key, "rdl");
  assert.deepEqual(parseLine("Side plank, 3×30s each side")!.target, { sets: 3, reps: null, repsMax: null, sec: 30, each: true });
  assert.deepEqual(parseLine("Push-ups, 3 sets, stop 2 reps short of failure")!.target, { sets: 3, reps: null, repsMax: null, sec: null, each: false });
  assert.equal(parseLine("30 min flat walk"), null);
});

const set = (date: string, kg: number, reps: number, light = false): SetLike => ({ date, exercise_key: "rdl", set_no: 1, weight: kg, unit: "kg", weight_kg: kg, reps, duration_sec: null, light_week: light });

test("progression: stalled, dropped, improved, light weeks skipped", () => {
  const s = sessions([set("2026-10-26", 40, 8), set("2026-11-02", 40, 8), set("2026-11-09", 40, 8)], "rdl");
  assert.equal(compareSession(s, "2026-11-09")?.kind, "stalled");
  assert.equal(compareSession(sessions([set("2026-11-02", 40, 8), set("2026-11-09", 40, 8)], "rdl"), "2026-11-09"), null, "one flat session isn't a stall");
  assert.equal(compareSession(sessions([set("2026-11-02", 40, 8), set("2026-11-09", 40, 10)], "rdl"), "2026-11-09"), null, "more reps is progress");
  assert.equal(compareSession(sessions([set("2026-11-02", 40, 8), set("2026-11-09", 37.5, 8)], "rdl"), "2026-11-09")?.kind, "dropped");
  assert.equal(compareSession(sessions([set("2026-10-26", 39, 8), set("2026-11-02", 40, 8), set("2026-11-09", 39, 8)], "rdl"), "2026-11-09"), null, "flat after a gain");
  assert.equal(compareSession(sessions([set("2026-10-26", 40, 8), set("2026-11-02", 40, 8), set("2026-11-09", 39, 8)], "rdl"), "2026-11-09")?.kind, "stalled");
  assert.equal(compareSession(sessions([set("2026-11-02", 40, 8), set("2026-11-09", 42.5, 8)], "rdl"), "2026-11-09"), null);
  assert.equal(compareSession(sessions([set("2026-11-02", 40, 8), set("2026-11-09", 30, 8, true)], "rdl"), "2026-11-09"), null, "light week");
  const skipLight = sessions([set("2026-10-26", 40, 8), set("2026-11-02", 40, 8), set("2026-11-09", 30, 8, true), set("2026-11-16", 40, 8)], "rdl");
  assert.equal(compareSession(skipLight, "2026-11-16")?.previous.date, "2026-11-02");
  assert.equal(compareSession(sessions([set("2026-11-02", 40, 8)], "rdl"), "2026-11-02"), null, "first session");
});

test("auto strength logs don't hide a run's pain warning", () => {
  const w = painWarnings([
    { date: "2026-11-18", kind: "run", pain: { knee: 4 } },
    { date: "2026-11-19", kind: "strength", pain: {}, auto: true },
  ]);
  assert.equal(w[0]?.level, "warn");
});

test("exercise database: every built-in has a video, muscles and equipment", () => {
  const muscleIds = new Set<string>(MUSCLES.map((m) => m.id));
  for (const e of EXERCISES) {
    assert.ok(videoOf(e), `${e.key} has no video (add \`video:\` pointing at a VIDEOS key)`);
  }
  for (const r of builtinRows()) {
    assert.match(r.key, /^[a-z0-9-]{1,40}$/);
    assert.ok(r.primary_muscles.length > 0, `${r.key} has no muscles in EXERCISE_MUSCLES`);
    for (const m of [...r.primary_muscles, ...r.secondary_muscles]) assert.ok(muscleIds.has(m), `${r.key}: unknown muscle ${m}`);
    assert.ok(r.equipment.length > 0, `${r.key} has no equipment in EXERCISE_EQUIPMENT`);
    for (const q of r.equipment) assert.ok(isEquipment(q), `${r.key}: unknown equipment ${q}`);
    assert.ok(r.video_ids.length > 0);
  }
  const keys = new Set(EXERCISES.map((e) => e.key));
  assert.deepEqual(Object.keys(EXERCISE_EQUIPMENT).filter((k) => !keys.has(k)), [], "equipment for an exercise that doesn't exist");
  // Plan lines get their video through the catalog
  assert.equal(videoForLine("Romanian deadlift, light, 3×8")!.key, "rdl");
});

test("custom exercise helpers", () => {
  assert.equal(youtubeId("https://www.youtube.com/watch?v=KN5vN3JskqI&t=3"), "KN5vN3JskqI");
  assert.equal(youtubeId("https://youtu.be/KN5vN3JskqI"), "KN5vN3JskqI");
  assert.equal(youtubeId("https://youtube.com/shorts/KN5vN3JskqI"), "KN5vN3JskqI");
  assert.equal(youtubeId("not a link"), null);
  assert.equal(customKey("Goblet Squat (heavy)!", "8cd36a"), "goblet-squat-heavy-8cd36a");
  assert.match(customKey("x".repeat(100), "abcdef"), /^[a-z0-9-]{1,40}$/);
});

test("every built-in falls in upper, lower or core", () => {
  for (const r of builtinRows()) assert.ok(regionOf(r.primary_muscles), `${r.key} has no region`);
  assert.equal(regionOf(["hamstrings", "glutes"]), "Lower");
  assert.equal(regionOf(["delts-front"]), "Upper");
  assert.equal(regionOf(["obliques", "abs"]), "Core");
  assert.equal(regionOf(["lower-back", "glutes"]), "Core", "bird dog");
});

/* ---------- coaching rules, checked on several profiles so nothing depends on one person's dates ---------- */
const OWN_RUNS = parseOwnRuns(`
2026-11-16, 5, 5km Easy Run, easy
2026-11-18, 6, 6km Progressive Long Run, easy
2026-11-21, 5, Rolling 300s, hard
2026-11-23, 6, 6km Easy Run
2026-11-25, 7, 7km Long Run
2026-11-28, 6, 400m Repeats
2026-12-02, 8, 8km Block Long Run
2026-12-05, 6.5, 6.5km Easy Run
2026-12-06, 7, 7km Easy Run
2026-12-07, 4.5, 4.5km Easy Run
2026-12-09, 5, 5km Long Run
2026-12-12, 4.5, Progressive Run
2026-12-14, 7.5, 7.5km Easy Run
2026-12-16, 9, 9km Progressive Repeats
2026-12-19, 6.5, Broken Miles
2026-12-21, 8, 8km Easy Run
2026-12-23, 10, 10km Long Run
2026-12-26, 8, Tempo 2-1-1, hard
2026-12-30, 7, 7km Progressive Long Run
2027-01-02, 6, 6km Easy Run
2027-01-03, 6.5, 6.5km Easy Run
2027-01-04, 6.4, Taper 400s
2027-01-06, 5, 5km Race, race
2027-01-08, 4, 4km Easy Run
2027-01-11, 4.5, 4.5km Easy Run
2027-01-13, 5.5, 5.5km Long Run
2027-01-17, 4, 400m Repeats
`).runs;

const PROFILES: Record<string, PlanSettings> = {
  david,
  september: { startDate: "2027-05-03", returningFromInjury: false, timeTrialDate: "2027-09-17", current5kSec: 1980, goal5kSec: 1740 },
  shortInjury: { startDate: "2027-01-04", recoveryStart: "2026-12-21", returningFromInjury: true, timeTrialDate: "2027-03-26", current5kSec: 2100, goal5kSec: 1900 },
  // Follows another running plan for 9 weeks in the middle of the program (see OWN_RUNS)
  ownRuns: { startDate: "2026-10-05", returningFromInjury: false, timeTrialDate: "2027-03-26", current5kSec: 1980, goal5kSec: 1740, ownRuns: OWN_RUNS },
  // The same, switched to on a Thursday: that week's Monday to Wednesday stay the plan's own
  ownRunsFrom: { startDate: "2026-10-05", returningFromInjury: false, timeTrialDate: "2027-03-26", current5kSec: 1980, goal5kSec: 1740, ownRuns: OWN_RUNS, ownRunsFrom: "2026-11-19" },
  // A Saturday time trial (a parkrun) and a race on a Wednesday: neither is on the day the plan would pick itself
  weekendTrial: { startDate: "2027-05-03", returningFromInjury: false, timeTrialDate: "2027-09-18", raceDate: "2027-11-03", raceName: "Midweek 10 miler", current5kSec: 1500, goal5kSec: 1380 },
  longRace: { startDate: "2027-06-07", returningFromInjury: true, recoveryStart: "2027-05-17", timeTrialDate: "2027-11-05", raceDate: "2027-12-12", current5kSec: 2400, goal5kSec: 2100, halfGoalMinSec: 9600, halfGoalMaxSec: 10200 },
};
const HARD = /^(?!easy|long run|run-walk|shakeout)/i;

test("time trial pacing finishes under the goal", () => {
  assert.equal(pace(goalPace(1799)), "5:58");
  assert.ok(goalPace(1799) * 5 < 1799);
  assert.ok(goalPace(1800) * 5 < 1800);
  const tt = generatePlan(david).flatMap((w) => w.days).flatMap((d) => d.blocks).find((b) => b.title === "5K TIME TRIAL")!;
  assert.match(tt.items.join(" "), /5:58\/km/);
  assert.match(tt.items.join(" "), /29:59 or faster/);
});

test("the time trial and the race are on their own dates, one workout a date, every profile", () => {
  for (const [name, p] of Object.entries(PROFILES)) {
    const weeks = generatePlan(p);
    for (const w of weeks) assert.equal(new Set(w.days.map((d) => d.date)).size, w.days.length, `${name} ${w.label}: one day per date`);
    const tt = weeks.flatMap((w) => w.days).find((d) => d.blocks.some((b) => b.title === "5K TIME TRIAL"));
    // Friday to Sunday as set; earlier in the week, that week's Friday
    const off = daysBetween(mondayOf(p.timeTrialDate!), p.timeTrialDate!);
    if (tt) assert.equal(tt.date, off >= 4 ? p.timeTrialDate! : addDays(mondayOf(p.timeTrialDate!), 4), `${name}: time trial`);
    const raceWeek = weeks.find((w) => w.phase === "race");
    if (raceWeek && p.raceDate) {
      assert.equal(raceWeek.days.at(-1)!.date, p.raceDate, `${name}: nothing after the race that week`);
      assert.ok(raceWeek.days.at(-1)!.fixed, name);
    }
  }
  assert.equal(generatePlan(PROFILES.weekendTrial).flatMap((w) => w.days).find((d) => d.blocks.some((b) => b.title === "5K TIME TRIAL"))!.date, "2027-09-18");
});

test("own runs: a title that says easy isn't a hard session, and dates that don't exist are refused", () => {
  const r = (title: string): OwnRun => ({ date: "2026-11-16", km: 5, title });
  for (const t of ["Easy 3 miles", "Recovery run 4 miles", "8 miles easy", "Easy 5k (Hillside Park)"]) assert.equal(ownHard(r(t)), false, t);
  for (const t of ["Tempo 5 miles", "Hill repeats", "6 x 800"]) assert.equal(ownHard(r(t)), true, t);
  assert.equal(ownHard({ ...r("Easy run"), hard: true }), true, "said outright");
  assert.deepEqual(parseOwnRuns("2026-02-30, 5, Easy Run").bad, ["2026-02-30, 5, Easy Run"]);
});

// Plans with no running goal: lifting only or lifting with easy runs, on the days the person picks, with no end
const OPEN_PROFILES: Record<string, PlanSettings> = {
  lift3: { startDate: "2027-03-01", returningFromInjury: false, runMode: "none", trainDays: [1, 3, 5] },
  lift4own: { startDate: "2027-03-01", returningFromInjury: false, runMode: "none" },
  lift4weekend: { startDate: "2027-03-01", returningFromInjury: false, runMode: "none", trainDays: [1, 3, 5, 6] },
  lift5: { startDate: "2027-03-01", returningFromInjury: false, runMode: "none", trainDays: [0, 1, 2, 3, 4] },
  lift6: { startDate: "2027-03-01", returningFromInjury: false, runMode: "none", trainDays: [0, 1, 2, 3, 4, 5] },
  liftLateWeek: { startDate: "2027-03-01", returningFromInjury: false, runMode: "none", trainDays: [0, 5, 6] },
  easy3: { startDate: "2027-03-01", returningFromInjury: false, runMode: "easy", trainDays: [0, 2, 4] },
  easy4: { startDate: "2027-03-01", returningFromInjury: false, runMode: "easy", trainDays: [0, 2, 3, 5] },
  easy5own: { startDate: "2027-03-01", returningFromInjury: false, runMode: "easy" },
  easy6: { startDate: "2027-03-01", returningFromInjury: false, runMode: "easy", trainDays: [0, 1, 2, 4, 5, 6] },
};

test("open plans: the chosen days, legs apart, every muscle group, a lighter week every fourth, every shape", () => {
  for (const [name, p] of Object.entries(OPEN_PROFILES)) {
    const mode = p.runMode as "easy" | "none";
    const days = p.trainDays ?? DEFAULT_DAYS[mode];
    const today = "2027-06-16";
    const weeks = generatePlan(p, { until: planUntil(today) });
    assert.equal(weeks[0].start, "2027-03-01", name);
    assert.ok(weeks.at(-1)!.start >= mondayOf(planUntil(today)), `${name}: built ${OPEN_WEEKS_AHEAD} weeks past today`);
    let lastLeg: string | null = null;
    for (const w of weeks) {
      assert.equal(w.phase, "steady", name);
      assert.equal(w.cutback, w.index! % CUTBACK_EVERY === 0, `${name} ${w.label}: cutback`);
      assert.deepEqual(w.days.map((d) => daysBetween(w.start, d.date)), days, `${name} ${w.label}: only the chosen days, one workout each`);
      const blocks = w.days.flatMap((d) => d.blocks);
      // Every lifting line is a known exercise, and the week covers legs, push, pull and core
      const keys = blocks.flatMap((b) => (b.kind === "run" ? [] : b.items.map((_, i) => itemKey(b, i)))).filter((k): k is string => !!k);
      const muscles = new Set(keys.flatMap((k) => KNOWN.get(k)?.primary_muscles ?? []));
      for (const m of [["quads"], ["glutes", "hamstrings"], ["chest-upper", "chest-lower"], ["lats", "upper-back"], ["abs", "obliques"]]) assert.ok(m.some((x) => muscles.has(x as never)), `${name} ${w.label}: trains ${m[0]}`);
      for (const d of w.days.filter((x) => x.blocks.some((b) => b.kind === "legs"))) {
        if (lastLeg) assert.ok(daysBetween(lastLeg, d.date) >= 2, `${name}: legs ${lastLeg} and ${d.date} are a day apart at least`);
        lastLeg = d.date;
      }
      assert.equal(w.days.filter((d) => d.blocks.some((b) => b.kind === "legs")).length, 2, `${name} ${w.label}: legs twice`);
      const runs = blocks.filter((b) => b.kind === "run");
      assert.equal(runs.length, mode === "none" ? 0 : days.length >= 5 ? 3 : 2, `${name} ${w.label}: easy runs`);
      assert.ok(runs.every((b) => !isHard(b) && !/\/km/.test(b.items.join(" "))), `${name}: easy, with no paces`);
      assert.ok(!blocks.some((b) => b.kind === "test"), name);
      if (w.cutback) assert.ok(blocks.filter((b) => b.kind !== "run").every((b) => b.light), `${name} ${w.label}: lighter lifting`);
    }
    // Everything logged scores 100, and the plan never ends
    const from = addDays(mondayOf(today), -21);
    const r = acct(weeks, today, logPlan(weeks, from, addDays(today, -1)), { horizon: from });
    assert.equal(r.score, 100, name);
    assert.equal(r.finished, false, name);
    // The Today verdict has no time trial to count down to
    const t = onTrack({ settings: p, weeks, logs: [], activeDates: new Set(), painAreas: [], warnings: [], gatesPassed: 0, gatesTotal: 3, fitness: { sec: 0, source: "settings" }, today });
    assert.match(t.headline, /^Week \d+/, name);
    // Moves, skips and day swaps work on these weeks like any other
    const w = weeks.find((x) => x.start === mondayOf(today))!;
    const skipped = generatePlan(p, { until: planUntil(today), skips: [w.days[0].date] }).find((x) => x.start === w.start)!;
    assert.ok(skipped.days[0].skipped, name);
  }
  // Three days isn't enough for the 5K program's runs and leg days: its own days apply instead
  assert.equal(cleanDays([0, 2, 4], "program"), null);
  assert.deepEqual(cleanDays([4, 0, 2, 2], "none"), [0, 2, 4]);
  assert.equal(cleanDays([0, 1, 2, 3, 4, 5, 6], "none"), null, "one rest day at least");
});

test("5K program on chosen days: the same sessions in the same order, time trial on its date", () => {
  const base = PROFILES.september;
  for (const days of [[1, 2, 3, 5, 6], [0, 2, 4, 6], [0, 1, 2, 3, 4, 5]]) {
    const name = days.join("");
    const own = generatePlan(base);
    const mine = generatePlan({ ...base, trainDays: days });
    assert.equal(mine.length, own.length, name);
    for (const [i, w] of mine.entries()) {
      assert.equal(w.phase, own[i].phase, name);
      assert.equal(new Set(w.days.map((d) => d.date)).size, w.days.length, `${name} ${w.label}: one workout a date`);
      if (w.phase === "tt") {
        const tt = w.days.find((d) => d.blocks.some((b) => b.kind === "test"))!;
        assert.equal(tt.date, base.timeTrialDate, name);
        assert.ok(w.days.every((d) => d === tt || d.date < tt.date), `${name}: nothing after the time trial`);
        continue;
      }
      assert.ok(w.days.every((d) => days.includes(daysBetween(w.start, d.date))), `${name} ${w.label}: only the chosen days`);
      // The same work as on the plan's own days, whatever days it's on
      const titles = (x: Week) => x.days.flatMap((d) => d.blocks.map((b) => b.title)).filter((t) => t !== "Mobility + calves").sort();
      assert.deepEqual(titles(w), titles(own[i]), `${name} ${w.label}`);
      const hard = w.days.flatMap((d) => d.blocks).filter((b) => b.kind === "test" || (b.kind === "run" && HARD.test(b.title)));
      assert.ok(hard.length <= 1, `${name} ${w.label}`);
    }
    const today = addDays(mine[5].start, 7);
    assert.equal(acct(mine, today, logPlan(mine, mine[0].start, addDays(today, -1))).score, 100, name);
  }
  // The plan's own days saved as chosen days change nothing
  assert.deepEqual(generatePlan({ ...base, trainDays: [0, 1, 2, 3, 4] }), generatePlan(base));
});

test("miles: plan text reads in miles, the engine stays in km, every profile", () => {
  assert.equal(showIn("Long run 8 km", "mi"), "Long run 5 mi");
  assert.equal(showIn("Easy the whole way, about 6:30–7:00/km", "mi"), "Easy the whole way, about 10:28–11:16/mi");
  assert.equal(showIn("Go out at 5:58/km, hold it", "mi"), "Go out at 9:36/mi, hold it");
  assert.equal(showIn("8 × 400 m at 5K pace · 5K TIME TRIAL · 10K test", "mi"), "8 × 400 m at 5K pace · 5K TIME TRIAL · 10K test", "track reps and race names stay");
  assert.equal(showIn("Long run 8 km at 6:30/km", "km"), "Long run 8 km at 6:30/km");
  assert.equal(fmtDist(5, "mi"), "3.1 mi");
  assert.equal(paceFor(360, "mi"), "9:39/mi");
  assert.ok(Math.abs(toKm(fromKm(7.5, "mi"), "mi") - 7.5) < 1e-9);
  // A 5K logged as 3.1 miles is still read as a 5K test
  assert.ok(Math.abs(toKm(3.1, "mi") - 5) <= 0.3 && Math.abs(toKm(6.2, "mi") - 10) <= 0.5);
  for (const [name, p] of Object.entries({ ...PROFILES, ...OPEN_PROFILES })) {
    for (const b of generatePlan(p).flatMap((w) => w.days.flatMap((d) => d.blocks))) {
      const text = showIn([b.title, ...b.items, b.note ?? ""].join(" | "), "mi");
      assert.ok(!/\d\s?km\b|\/km/.test(text), `${name}: ${text}`);
    }
  }
  // The own-runs list in miles: typed either way, saved in km, and shown back as typed
  const runs = parseOwnRuns("2026-11-16, 3.1 mi, Easy Run\n2026-11-18, 5, Long Run\n2026-11-20, 8 km, Tempo", "mi").runs;
  assert.deepEqual(runs.map((r) => r.km), [5, 8, 8]);
  assert.deepEqual(parseOwnRuns(formatOwnRuns(OWN_RUNS, "mi"), "mi").runs, OWN_RUNS, "round trip");
  assert.deepEqual(parseOwnRuns("2026-11-16, 5, Easy Run").runs[0].km, 5);
});

test("never more than one hard session or test a week", () => {
  for (const [name, p] of Object.entries(PROFILES)) {
    // Weeks that follow the person's own running plan keep whatever sessions it sets
    for (const w of generatePlan(p).filter((x) => x.phase !== "own")) {
      const hard = w.days.flatMap((d) => d.blocks).filter((b) => b.kind === "test" || (b.kind === "run" && HARD.test(b.title)));
      assert.ok(hard.length <= 1, `${name} ${w.label}: ${hard.map((b) => b.title).join(", ")}`);
    }
  }
});

test("run-walk weeks: no runs on back-to-back days, first step is the easiest", () => {
  for (const [name, p] of Object.entries(PROFILES)) {
    const ret = generatePlan(p).filter((w) => w.phase === "return");
    if (!p.returningFromInjury) continue;
    assert.ok(ret.length >= 2, name);
    assert.match(ret[0].days.find((d) => d.blocks.some((b) => b.kind === "run"))!.blocks[0].items[0], /^1 min easy run/);
    for (const w of ret) {
      const runDays = w.days.filter((d) => d.blocks.some((b) => b.kind === "run")).map((d) => weekday(d.date));
      for (let i = 1; i < runDays.length; i++) assert.ok((runDays[i] - runDays[i - 1] + 7) % 7 > 1, `${name} ${w.label}: ${runDays}`);
    }
  }
});

test("cutback weeks are every 4th running week and deload strength", () => {
  for (const [name, p] of Object.entries(PROFILES)) {
    const w = generatePlan(p);
    const firstRun = w.find((x) => x.phase === "base")!.index!;
    for (const wk of w.filter((x) => x.cutback)) {
      assert.equal((wk.index! - firstRun + 1) % 4, 0, `${name} ${wk.label}`);
      assert.ok(wk.days.flatMap((d) => d.blocks).filter((b) => b.kind === "legs" || b.kind === "upper").every((b) => b.light), `${name} ${wk.label} strength not light`);
    }
  }
});

test("10K test comes with a long run of 8 km+ behind it and weeks to spare", () => {
  for (const [name, p] of Object.entries(PROFILES)) {
    const w = generatePlan(p);
    const i = w.findIndex((x) => x.days.some((d) => d.blocks.some((b) => b.title === "10K test")));
    if (i < 0) continue;
    const longest = Math.max(0, ...w.slice(0, i).flatMap((x) => x.days.flatMap((d) => d.blocks.map((b) => b.km ?? 0))));
    assert.ok(longest >= 7.5, `${name}: longest before 10K test ${longest}`);
    const tt = w.findIndex((x) => x.phase === "tt");
    assert.ok(tt - i >= 5, name);
  }
  // The rule follows the profile's own dates, not the calendar
  assert.ok(generatePlan(PROFILES.september).some((x) => x.days.some((d) => d.blocks.some((b) => b.title === "10K test"))));
});

test("a race too soon after the time trial never replaces it", () => {
  const w = generatePlan({ ...david, raceDate: "2027-04-04" });
  assert.equal(weekForDate(w, "2027-03-26")!.phase, "tt");
  assert.ok(weekForDate(w, "2027-03-26")!.notes.some((n) => n.includes("less than 3 weeks")));
  assert.equal(w.at(-1)!.phase, "tt");
});

test("paces follow the latest test", () => {
  const logs = [{ date: "2027-01-06", kind: "test", km: 5, duration_sec: 33 * 60 }];
  assert.equal(fitness5k(2100, logs, "2027-01-10").sec, 33 * 60);
  assert.equal(fitness5k(2100, logs, "2027-06-10").source, "settings", "stale tests stop counting");
  assert.equal(fitness5k(2100, [{ date: "2027-01-06", kind: "test", km: 10, duration_sec: 68 * 60 }], "2027-01-10").source, "10K test");
  const slow = generatePlan(david).flatMap((w) => w.days).flatMap((d) => d.blocks).find((b) => b.title === "Tempo 3 × 6 min")!;
  const fast = generatePlan(david, { fitness5kSec: 31 * 60 }).flatMap((w) => w.days).flatMap((d) => d.blocks).find((b) => b.title === "Tempo 3 × 6 min")!;
  assert.notEqual(slow.items[1], fast.items[1]);
  assert.match(slow.items[1], /7:19/, "threshold for a 35:00 5K is about 7:15–7:25");
});

test("pain and gates change the coming week", () => {
  const w = generatePlan(david);
  const today = "2026-11-16";
  const gated = adaptPlan(w, { today, gatesPending: true, warnings: [] });
  const tue = gated.flatMap((x) => x.days).find((d) => d.date === "2026-11-17")!;
  assert.ok(tue.blocks.every((b) => b.kind !== "run"), "runs wait for the gates");
  assert.ok(generatePlan(david).flatMap((x) => x.days).find((d) => d.date === "2026-11-17")!.blocks.some((b) => b.kind === "run"), "original untouched");

  const buildDay = "2027-02-08";
  const stop = adaptPlan(w, { today: buildDay, gatesPending: false, warnings: [{ level: "bad", code: "stop", message: "" }] });
  const days = stop.flatMap((x) => x.days).filter((d) => d.date >= buildDay && d.date < addDays(buildDay, 7));
  assert.ok(days.every((d) => d.blocks.every((b) => b.kind !== "run" && b.kind !== "test")));

  const ease = adaptPlan(w, { today: buildDay, gatesPending: false, warnings: [{ level: "warn", code: "ease", message: "" }] });
  const wed = ease.flatMap((x) => x.days).find((d) => d.date === "2027-02-10")!;
  assert.equal(wed.blocks[0].title, "Easy 20 min");
  assert.ok(ease.flatMap((x) => x.days).find((d) => d.date === "2027-02-12")!.blocks.some((b) => b.km), "long run stays");
});

test("pain warnings only look at the last week, and morning check-ins count", () => {
  const old = [{ date: "2026-12-01", kind: "run", pain: { knee: 4 } }];
  assert.equal(painWarnings(old, "2026-12-03")[0]?.code, "ease");
  assert.equal(painWarnings(old, "2026-12-20").length, 0);
  assert.equal(painWarnings([...old, { date: "2026-12-02", kind: "check", pain: { knee: 0 } }], "2026-12-03").length, 0, "a pain-free morning clears it");
  assert.equal(painWarnings([{ date: "2026-12-02", kind: "check", pain: { heel: 3 } }], "2026-12-03")[0]?.code, "hold");
});

test("bests and wins", () => {
  const s = sessions([set("2026-11-02", 40, 8), set("2026-11-09", 42.5, 8), set("2026-11-16", 42.5, 10)], "rdl");
  assert.equal(bestOn(s, "2026-11-09"), "weight");
  assert.equal(bestOn(s, "2026-11-16"), "reps");
  assert.equal(bestOn(s, "2026-11-02"), null);
  const runs = [
    { date: "2026-11-01", kind: "run", km: 5, duration_sec: 2400, pain: {} },
    { date: "2026-11-08", kind: "run", km: 6, duration_sec: 2900, pain: {} },
  ];
  const w = wins(runs, [set("2026-11-02", 40, 8), set("2026-11-09", 42.5, 8)], () => "RDL", "2026-11-05", "2026-11-12");
  assert.deepEqual(w.map((x) => x.text), ["RDL: heaviest yet", "Longest run yet: 6 km"]);
});

test("on-track verdict", () => {
  const w = generatePlan(david);
  const base = { settings: david, weeks: w, logs: [], activeDates: new Set<string>(), painAreas: ["knee"], warnings: [], gatesPassed: 1, gatesTotal: 3 };
  const before = onTrack({ ...base, fitness: { sec: 2100, source: "settings" }, today: "2026-11-12" });
  assert.match(before.headline, /Running starts in 4 days/);
  assert.equal(before.status, "hold", "gates not passed a few days out");
  // Halfway from 35:00 to 29:59 the line is at about 32:30
  const ahead = onTrack({ ...base, fitness: { sec: 32 * 60, source: "5K test", date: "2027-01-20" }, today: "2027-01-22" });
  assert.ok(ahead.predicted!.target > 32 * 60);
  assert.match(ahead.lines[0], /ahead/);
  const behind = onTrack({ ...base, fitness: { sec: 34 * 60, source: "5K test", date: "2027-01-20" }, today: "2027-01-22" });
  assert.equal(behind.status, "hold");
});

test("suggested weight: only after every set hit the top of the range", () => {
  const t = { sets: 3, reps: 6, repsMax: 8 };
  const three = (kg: number, reps: number[]) => sessions(reps.map((r, i) => ({ ...set("2026-11-02", kg, r), set_no: i + 1 })), "rdl")[0];
  assert.equal(suggestWeight(three(40, [8, 8, 8]), t, "kg"), 42.5);
  assert.equal(suggestWeight(three(40, [8, 8, 7]), t, "kg"), null);
  assert.equal(suggestWeight(three(10, [8, 8, 8]), t, "kg"), 11, "light dumbbells step by 1 kg");
  assert.equal(suggestWeight(three(40, [8, 8, 8]), t, "lb"), 93, "88 lb + 5");
  assert.equal(suggestWeight(undefined, t, "kg"), null);
});

test("calendar feed: one event per training day, valid lines", () => {
  const ics = planToIcs(generatePlan(david, { skips: ["2027-02-11"] }), { name: "WorkoutFlex", uidSeed: "abc", now: new Date("2026-10-25T12:00:00Z") });
  assert.ok(ics.startsWith("BEGIN:VCALENDAR\r\n") && ics.endsWith("END:VCALENDAR\r\n"));
  assert.ok(ics.includes("DTSTART;VALUE=DATE:20270326"));
  assert.ok(!ics.includes("UID:2027-02-11-abc"), "skipped days are left out");
  for (const line of ics.split("\r\n")) assert.ok(new TextEncoder().encode(line).length <= 75, line);
  assert.ok(/SUMMARY:W19 · 5K TIME TRIAL/.test(ics.replace(/\r\n /g, "")));
});

/* ---------- moving days within a week ---------- */
const at = (w: Week, offset: number) => addDays(w.start, offset);
const titles = (w: Week) => w.days.map((d) => `${d.date} ${d.blocks.map((b) => b.title).join(" + ")}`);

test("moving days: swap two days, or move to a free day, every profile", () => {
  for (const [name, p] of Object.entries(PROFILES)) {
    const wk = generatePlan(p).find((w) => w.phase === "build" && !w.cutback)!;
    // Swap Mon and Fri
    const swap = moveDay(wk, at(wk, 0), at(wk, 4))!;
    assert.equal(swap.length, 2, name);
    const sw = weekForDate(generatePlan(p, { moves: swap }), wk.start)!;
    assert.deepEqual(sw.days.map((d) => d.date), [...sw.days.map((d) => d.date)].sort(), `${name}: days stay in date order`);
    assert.equal(sw.days[0].movedFrom, at(wk, 4), name);
    assert.equal(sw.days[0].blocks[0].title, wk.days[4].blocks[0].title, `${name}: Friday's workout is on Monday`);
    assert.deepEqual([...titles(wk).map((t) => t.slice(11))].sort(), [...titles(sw).map((t) => t.slice(11))].sort(), `${name}: same workouts`);
    // Move Fri to Sat: Fri is rest
    const sat = weekForDate(generatePlan(p, { moves: moveDay(wk, at(wk, 4), at(wk, 5))! }), wk.start)!;
    assert.ok(!sat.days.some((d) => d.date === at(wk, 4)), name);
    assert.ok(sat.days.find((d) => d.date === at(wk, 5))!.blocks.some((b) => b.km), `${name}: long run on Saturday`);
    // Moving it back undoes it
    const back = moveDay(sat, at(wk, 5), at(wk, 4))!;
    assert.deepEqual(back, [], name);
  }
});

test("moving days: time trial, race, other weeks and run-walk clashes are refused", () => {
  for (const [name, p] of Object.entries(PROFILES)) {
    const plan = generatePlan(p);
    const tt = plan.find((w) => w.phase === "tt")!;
    const ttDay = tt.days.find((d) => d.blocks.some((b) => b.title === "5K TIME TRIAL"))!;
    assert.equal(moveDay(tt, ttDay.date, ttDay.date === at(tt, 5) ? at(tt, 6) : at(tt, 5)), null, `${name}: time trial stays`);
    assert.equal(moveDay(tt, at(tt, 0), ttDay.date), null, `${name}: nothing lands on the time trial`);
    assert.equal(moveDay(tt, at(tt, 0), at(tt, 7)), null, `${name}: not into next week`);
    const race = plan.find((w) => w.phase === "race");
    if (race) assert.equal(moveDay(race, race.days.find((d) => !d.skippable)!.date, at(race, 5)), null, `${name}: race day stays`);
    // Stored moves that don't fit are ignored, not an error
    const across = generatePlan(p, { moves: [{ from: at(tt, 0), to: at(tt, 7) }, { from: ttDay.date, to: at(tt, 5) }] });
    assert.deepEqual(titles(weekForDate(across, tt.start)!), titles(tt), name);
    const rw = plan.find((w) => w.phase === "return");
    // Tue run-walk onto Wed would put runs on Wed and Fri: fine. Onto Thu: back to back with Fri
    if (rw) assert.equal(moveDay(rw, at(rw, 1), at(rw, 3)), null, `${name}: run-walk days stay apart`);
  }
});

test("moving days: back-to-back hard days get a note, and skips fold onto the new days", () => {
  const wk = generatePlan(david).find((w) => w.phase === "build" && !w.cutback && w.days[2].blocks[0].note?.includes("One hard session"))!;
  // Wednesday's intervals onto Thursday, next to Friday's long run
  const moved = weekForDate(generatePlan(david, { moves: moveDay(wk, at(wk, 2), at(wk, 3))! }), wk.start)!;
  assert.match(moved.days.find((d) => d.date === at(wk, 3))!.alerts.join(" "), /Two hard days in a row/);
  // Swap Mon and Tue, then skip Tuesday (now Monday's lifting): its upper body folds onto another lift day
  const moves = moveDay(wk, at(wk, 0), at(wk, 1))!;
  const skipped = weekForDate(generatePlan(david, { moves, skips: [at(wk, 1)] }), wk.start)!;
  assert.ok(skipped.days.find((d) => d.date === at(wk, 1))!.skipped);
  assert.ok(skipped.days.some((d) => d.blocks.some((b) => b.foldedFrom === "Tue" && b.kind === "upper")));
});

test("catch up: a missed workout moves to today, today's goes to a free day", () => {
  for (const [name, p] of Object.entries(PROFILES)) {
    const wk = generatePlan(p).find((w) => w.phase === "build" && !w.cutback)!;
    // Missed Tuesday's easy run; today is Wednesday
    const moves = catchUp(wk, at(wk, 1), at(wk, 2))!;
    const w = weekForDate(generatePlan(p, { moves }), wk.start)!;
    assert.equal(w.days.find((d) => d.date === at(wk, 2))!.blocks[0].title, wk.days[1].blocks[0].title, name);
    assert.equal(w.days.find((d) => d.date === at(wk, 5))?.blocks[0].title, wk.days[2].blocks[0].title, `${name}: Wednesday's workout goes to Saturday`);
    assert.equal(w.days.length, wk.days.length, name);
  }
});

test("moved days: pain changes and the calendar follow the new date", () => {
  const wk = generatePlan(david).find((w) => w.phase === "build" && !w.cutback && w.days[2].blocks[0].note?.includes("One hard session"))!;
  const moves = moveDay(wk, at(wk, 2), at(wk, 5))!;
  const plan = generatePlan(david, { moves });
  const ease = adaptPlan(plan, { today: wk.start, gatesPending: false, warnings: [{ level: "warn", code: "ease", message: "" }] });
  assert.equal(ease.flatMap((x) => x.days).find((d) => d.date === at(wk, 5))!.blocks[0].title, "Easy 20 min");
  const ics = planToIcs(plan, { name: "WorkoutFlex", uidSeed: "abc", now: new Date("2026-10-25T12:00:00Z") });
  assert.ok(ics.includes(`UID:${at(wk, 5)}-abc`) && !ics.includes(`UID:${at(wk, 2)}-abc`));
});

/* ---------- exercise swaps ---------- */
const KNOWN = new Map(builtinRows().map((e) => [e.key, e] as const));
// A custom exercise has no template lines; swaps must still work for it
KNOWN.set("goblet-squat-abc123", { key: "goblet-squat-abc123", name: "Goblet squat", load: "weight", primary_muscles: ["quads", "glutes"], secondary_muscles: [], equipment: ["dumbbell"], video_ids: [], video_query: null, lines: [], owner: "u1" });
const lookup = (k: string) => KNOWN.get(k);
const firstLift = (d: Week["days"][number]) => {
  for (const b of d.blocks) for (const [i, l] of b.items.entries()) { const p = parseLine(l); if (p) return { b, i, p }; }
  return null;
};
const findSwap = (w: Week, from: string) => w.days.flatMap((d) => d.blocks.flatMap((b) => Object.values(b.swaps ?? {}).filter((s) => s.from === from).map((s) => ({ d, b, s }))));

test("swaps: shown on the day, keep sets, follow a move, every profile", () => {
  for (const [name, p] of Object.entries(PROFILES)) {
    const wk = generatePlan(p).find((w) => w.phase === "build" && !w.cutback)!;
    const mon = firstLift(wk.days[0])!;
    const from = mon.p.exercise.key;
    const swap = { planDate: at(wk, 0), from, to: "goblet-squat-abc123" };
    const w = weekForDate(applySwaps(generatePlan(p), [swap], lookup), wk.start)!;
    const s = w.days[0].blocks.find((b) => b.title === mon.b.title)!.swaps![mon.i];
    assert.equal(s.to, "goblet-squat-abc123", name);
    assert.equal(s.target.sets, mon.p.target.sets, `${name}: sets stay`);
    assert.match(itemLine(w.days[0].blocks.find((b) => b.title === mon.b.title)!, mon.i), /^Goblet squat, \d×/);
    assert.equal(itemKey(w.days[0].blocks.find((b) => b.title === mon.b.title)!, mon.i), "goblet-squat-abc123");
    // Template text is untouched
    assert.equal(w.days[0].blocks.find((b) => b.title === mon.b.title)!.items[mon.i], mon.b.items[mon.i]);

    // Monday's workout moved to Tuesday: the swap goes with it
    const moved = weekForDate(applySwaps(generatePlan(p, { moves: moveDay(wk, at(wk, 0), at(wk, 1))! }), [swap], lookup), wk.start)!;
    const hit = findSwap(moved, from);
    assert.equal(hit.length, 1, name);
    assert.equal(hit[0].d.date, at(wk, 1), `${name}: swap shows on the day the workout moved to`);
  }
});

test("swaps: follow upper body folded after a skip, every profile", () => {
  for (const [name, p] of Object.entries(PROFILES)) {
    const wk = generatePlan(p).find((w) => w.phase === "build" && !w.cutback)!;
    const thu = wk.days.find((d) => d.date === at(wk, 3))!;
    const upper = thu.blocks.find((b) => b.carry)!;
    const from = parseLine(upper.items[0])!.exercise.key;
    const w = weekForDate(applySwaps(generatePlan(p, { skips: [at(wk, 3)] }), [{ planDate: at(wk, 3), from, to: "lateral-raise" }], lookup), wk.start)!;
    const hit = findSwap(w, from).filter((x) => !x.d.skipped);
    assert.equal(hit.length, 1, name);
    assert.equal(hit[0].b.foldedFrom, "Thu", name);
    assert.equal(hit[0].b.planDate, at(wk, 3), `${name}: folded block keeps its plan date`);
  }
});

test("swaps: stale rows are ignored, targets convert, light weeks, applying twice", () => {
  for (const [name, p] of Object.entries(PROFILES)) {
    const plan = generatePlan(p);
    const wk = plan.find((w) => w.phase === "build" && !w.cutback)!;
    const mon = firstLift(wk.days[0])!;
    const from = mon.p.exercise.key;
    // Original not on that plan day any more (Tuesday is a run), or an exercise that's gone
    assert.equal(findSwap(weekForDate(applySwaps(plan, [{ planDate: at(wk, 1), from, to: "plank" }], lookup), wk.start)!, from).length, 0, name);
    assert.equal(findSwap(weekForDate(applySwaps(plan, [{ planDate: at(wk, 0), from, to: "deleted-thing-abc123" }], lookup), wk.start)!, from).length, 0, name);

    // Reps to seconds and back: same sets, 30 s or 10 reps
    const timed = findSwap(weekForDate(applySwaps(plan, [{ planDate: at(wk, 0), from, to: "plank" }], lookup), wk.start)!, from)[0].s;
    assert.deepEqual([timed.target.sets, timed.target.sec, timed.target.reps], [mon.p.target.sets, 30, null], name);
    const wed = wk.days[2].blocks.flatMap((b) => b.items.map((l, i) => ({ b, i, p: parseLine(l) }))).find((x) => x.p?.exercise.load === "time")!;
    const reps = findSwap(weekForDate(applySwaps(plan, [{ planDate: at(wk, 2), from: wed.p!.exercise.key, to: "dead-bug" }], lookup), wk.start)!, wed.p!.exercise.key)[0].s;
    assert.deepEqual([reps.target.sets, reps.target.reps, reps.target.sec], [wed.p!.target.sets, 10, null], name);

    // Light week: the block stays light, so the row shows at most 2 sets whatever the exercise
    const cut = plan.find((w) => w.cutback);
    if (cut) {
      const cm = firstLift(cut.days[0])!;
      const hit = findSwap(weekForDate(applySwaps(plan, [{ planDate: at(cut, 0), from: cm.p.exercise.key, to: "goblet-squat-abc123" }], lookup), cut.start)!, cm.p.exercise.key)[0];
      assert.ok(hit.b.light, name);
      assert.equal(Math.min(hit.s.target.sets, hit.b.light ? 2 : 99), 2, name);
    }

    // Idempotent, and putting it back (no row) removes the overlay
    const once = applySwaps(plan, [{ planDate: at(wk, 0), from, to: "plank" }], lookup);
    assert.deepEqual(applySwaps(once, [{ planDate: at(wk, 0), from, to: "plank" }], lookup), once, name);
    assert.equal(findSwap(weekForDate(applySwaps(once, [], lookup), wk.start)!, from).length, 0, name);
  }
});

test("swaps: same-kind targets keep reps and range, and the calendar shows the new name", () => {
  const t = swapTarget({ sets: 3, reps: 8, repsMax: 10, sec: null, each: true }, "bodyweight");
  assert.deepEqual(t, { sets: 3, reps: 8, repsMax: 10, sec: null, each: true });
  assert.equal(targetLine("Hammer curl", t), "Hammer curl, 3×8–10 each");
  assert.equal(targetLine("Side plank", { sets: 2, reps: null, repsMax: null, sec: 30, each: false }), "Side plank, 2×30s");
  const wk = generatePlan(david).find((w) => w.phase === "build" && !w.cutback)!;
  const mon = firstLift(wk.days[0])!;
  const plan = applySwaps(generatePlan(david), [{ planDate: at(wk, 0), from: mon.p.exercise.key, to: "goblet-squat-abc123" }], lookup);
  const ics = planToIcs(plan, { name: "WorkoutFlex", uidSeed: "abc", now: new Date("2026-10-25T12:00:00Z") });
  assert.ok(ics.replace(/\r\n /g, "").includes("Goblet squat\\, 3×"));
  // planFor applies them as well
  const shown = planFor({ settings: david, logs: [], skips: [], moves: [], gatesPending: false, today: wk.start, swaps: [{ planDate: at(wk, 0), from: mon.p.exercise.key, to: "goblet-squat-abc123" }], exercise: lookup });
  assert.equal(swapsShown(shown.weeks).filter((s) => s.date === at(wk, 0)).length, 1);
});

test("swap picker: same muscles first, forgiving search", () => {
  const all = [...KNOWN.values()];
  const rdl = KNOWN.get("rdl")!;
  const top = rankForSwap(all, rdl, "").slice(0, 8).map((e) => e.key);
  assert.ok(top.includes("db-rdl") && top.includes("sl-db-rdl") && top.includes("deadlift"), top.join());
  assert.ok(!rankForSwap(all, rdl, "").some((e) => e.key === "rdl"), "never offers itself");
  assert.equal(rankForSwap(all, rdl, "").length, all.length - 1, "everything else follows A–Z");
  assert.equal(rankForSwap(all, rdl, "db rdl")[0].key, "db-rdl");
  assert.equal(rankForSwap(all, rdl, "bulgarain")[0].key, "bulgarian-split-squat", "one typo");
  assert.ok(rankForSwap(all, rdl, "hamstrings", (id) => MUSCLES.find((m) => m.id === id)?.name ?? id).some((e) => e.key === "leg-curl"), "by muscle");
  assert.ok(rankForSwap(all, rdl, "goblet").some((e) => e.key === "goblet-squat-abc123"), "custom exercises too");
  assert.deepEqual(rankForSwap(all, rdl, "zzqx"), []);
  assert.ok(searchScore("lat pull", "Lat pulldown", []) > searchScore("lt", "Lat pulldown", []));
});

/* ---------- workout sessions, completion, hold timer, weighted holds ---------- */
const T0 = "2026-11-02T18:00:00.000Z";
const ms = (h: number) => Date.parse(T0) + h * 3600e3;
const ws = (ended: string | null = null, auto = false): WorkoutSession => ({ plan_date: "2026-11-02", started_at: T0, ended_at: ended, auto_ended: auto });

test("workout sessions: auto-end after 4 hours, locked 12 hours after the end", () => {
  const open = sessionState(ws(), ms(1));
  assert.equal(open.active, true);
  assert.equal(open.locked, false);
  assert.equal(open.needsAutoEnd, false);

  // Left open: reads as ended at start + 4 h, and asks to be saved that way
  const late = sessionState(ws(), ms(5));
  assert.equal(late.active, false);
  assert.equal(late.endedAt, ms(4));
  assert.equal(late.autoEnded, true);
  assert.equal(late.needsAutoEnd, true);
  assert.equal(late.locked, false);
  assert.equal(sessionState(ws(), ms(16) - 1).locked, false);
  assert.equal(sessionState(ws(), ms(16)).locked, true, "never ended: locked 12 h after the automatic end");

  const ended = ws(new Date(ms(1)).toISOString());
  assert.equal(sessionState(ended, ms(2)).needsAutoEnd, false);
  assert.equal(sessionState(ended, ms(13) - 1).locked, false);
  assert.equal(sessionState(ended, ms(13)).locked, true);
  assert.equal(isLocked(ended, ms(20)), true);
  assert.equal(isLocked(undefined, ms(20)), false, "no session, no lock");

  // "Unlock to edit": open for 12 h from the unlock, then locked again
  const unlocked = { ...ended, unlocked_at: new Date(ms(20)).toISOString() };
  assert.equal(sessionState(unlocked, ms(21)).locked, false);
  assert.equal(sessionState(unlocked, ms(21)).unlockedUntil, ms(32));
  assert.equal(sessionState(unlocked, ms(32) - 1).locked, false);
  assert.equal(sessionState(unlocked, ms(32)).locked, true, "locks again 12 h after the unlock");
  assert.equal(sessionState(unlocked, ms(32)).unlockedUntil, null);
  assert.equal(sessionState(ended, ms(2)).unlockedUntil, null, "never unlocked");

  // End times are kept between the start and the 4-hour mark
  assert.deepEqual(clampEnd(T0, new Date(ms(1)).toISOString(), false), { ended_at: new Date(ms(1)).toISOString(), auto_ended: false });
  assert.deepEqual(clampEnd(T0, new Date(ms(-1)).toISOString(), false), { ended_at: T0, auto_ended: false });
  assert.deepEqual(clampEnd(T0, new Date(ms(9)).toISOString(), false), { ended_at: new Date(ms(4)).toISOString(), auto_ended: true });
  assert.equal(elapsed(65e3), "1:05");
  assert.equal(elapsed(3723e3), "1:02:03");
});

test("workout sessions: stored under the plan's own date, so they follow a move, every profile", () => {
  for (const [name, p] of Object.entries(PROFILES)) {
    const wk = generatePlan(p).find((w) => w.phase === "build" && !w.cutback)!;
    const moves = moveDay(wk, at(wk, 0), at(wk, 1))!;
    const w = weekForDate(generatePlan(p, { moves }), wk.start)!;
    const tue = w.days.find((d) => d.date === at(wk, 1))!;
    assert.equal(sessionDate(tue), at(wk, 0), `${name}: Monday's workout on Tuesday keeps Monday's session`);
    assert.equal(sessionDateFor(at(wk, 1), moves), at(wk, 0), name);
    assert.equal(sessionDateFor(at(wk, 3), moves), at(wk, 3), name);
    assert.equal(sessionDate(wk.days[3]), at(wk, 3), name);
  }
});

const logSets = (date: string, key: string, n: number, planDate: string | null = null) =>
  Array.from({ length: n }, (_, i) => ({ date, plan_date: planDate, exercise_key: key, set_no: i + 1 }));

test("completion: every set, more than planned, or something missing, every profile", () => {
  for (const [name, p] of Object.entries(PROFILES)) {
    const wk = generatePlan(p).find((w) => w.phase === "build" && !w.cutback)!;
    const day = wk.days.find((d) => dayExercises(d).length >= 2)!;
    const list = dayExercises(day);
    const all = list.flatMap((x) => logSets(day.date, x.key, x.sets));
    const planned = list.reduce((a, x) => a + x.sets, 0);

    assert.deepEqual(completion(day, []), { planned, done: 0, extraSets: 0, extraExercises: 0, status: "incomplete" }, name);
    assert.equal(completion(day, all.slice(1)).status, "incomplete", `${name}: one set short`);
    assert.deepEqual(completion(day, all), { planned, done: planned, extraSets: 0, extraExercises: 0, status: "complete" }, name);
    // An extra set of something planned
    const more = [...all, { date: day.date, plan_date: null, exercise_key: list[0].key, set_no: 99 }];
    assert.equal(completion(day, more).status, "beyond", name);
    assert.equal(completion(day, more).extraSets, 1, name);
    // An exercise the day doesn't ask for
    const bonus = completion(day, [...all, ...logSets(day.date, "burpee", 2)]);
    assert.equal(bonus.status, "beyond", name);
    assert.deepEqual([bonus.extraSets, bonus.extraExercises], [2, 1], name);
    // Extras don't make up for a missing set
    assert.equal(completion(day, [...all.slice(1), ...logSets(day.date, "burpee", 3)]).status, "incomplete", name);
    // Done early: sets saved under another date count through plan_date; other days' sets don't
    assert.equal(completion(day, list.flatMap((x) => logSets(addDays(day.date, -2), x.key, x.sets, day.date))).status, "complete", `${name}: early`);
    assert.equal(completion(day, list.flatMap((x) => logSets(addDays(day.date, -2), x.key, x.sets))).status, "incomplete", name);
    // A day with nothing to log
    const run = wk.days.find((d) => d.blocks.length && !dayExercises(d).length);
    if (run) assert.equal(completion(run, all).status, "none", name);
  }
});

test("completion: swaps count the exercise shown, light weeks ask for 2 sets", () => {
  for (const [name, p] of Object.entries(PROFILES)) {
    const wk = generatePlan(p).find((w) => w.phase === "build" && !w.cutback)!;
    const mon = firstLift(wk.days[0])!;
    const from = mon.p.exercise.key;
    const swapped = weekForDate(applySwaps(generatePlan(p), [{ planDate: at(wk, 0), from, to: "goblet-squat-abc123" }], lookup), wk.start)!.days[0];
    const list = dayExercises(swapped);
    assert.ok(list.some((x) => x.key === "goblet-squat-abc123") && !list.some((x) => x.key === from), name);
    const all = list.flatMap((x) => logSets(swapped.date, x.key, x.sets));
    // Sets logged for the original before the swap are neither progress nor extra
    const c = completion(swapped, [...all, ...logSets(swapped.date, from, 2)]);
    assert.equal(c.status, "complete", name);

    const cut = generatePlan(p).find((w) => w.cutback && w.days.some((d) => dayExercises(d).length));
    if (!cut) continue;
    const light = cut.days.find((d) => dayExercises(d).length)!;
    assert.ok(dayExercises(light).every((x) => x.sets <= 2), `${name}: light week`);
  }
});

/* ---------- supersets ---------- */
const keyAt = (b: Week["days"][number]["blocks"][number], i: number) => parseLine(b.items[i])!.exercise.key;
const liftBlocks = (d: Week["days"][number]) => d.blocks.filter((b) => dayExercises({ blocks: [b] }).length >= 3);
const groupsOf = (d: Week["days"][number], list: Superset[], added: string[] = []) => dayGroups(daySlots(d, added), list).map((g) => g.rows);

test("supersets: any exercises on the day, saved for the workout, follow a move and a fold, survive a swap, every profile", () => {
  for (const [name, p] of Object.entries(PROFILES)) {
    const plan = generatePlan(p);
    const wk = plan.find((w) => w.phase === "build" && !w.cutback)!;
    const day = wk.days[0];
    const [first, second] = liftBlocks(day);
    const bi = day.blocks.indexOf(first);
    const bj = day.blocks.indexOf(second);
    const slots = daySlots(day);
    assert.deepEqual(slots.map((s) => s.id), dayExercises(day).map((x) => x.id), `${name}: one slot per loggable row`);

    // A pair of neighbours, a pair that aren't, and a group across two blocks
    const pair: Superset[] = [{ id: "p", keys: [keyAt(first, 0), keyAt(first, 1)] }];
    assert.deepEqual(groupsOf(day, pair), [[`${bi}-0`, `${bi}-1`]], name);
    assert.deepEqual(groupsOf(day, [{ id: "q", keys: [keyAt(first, 2), keyAt(first, 0)] }]), [[`${bi}-0`, `${bi}-2`]], `${name}: not adjacent, day order`);
    const across: Superset[] = [{ id: "x", keys: [keyAt(first, 2), keyAt(second, 0), keyAt(second, 1)] }];
    assert.deepEqual(groupsOf(day, across), [[`${bi}-2`, `${bj}-0`, `${bj}-1`]], `${name}: across blocks`);
    // Letters follow where the groups start on the day, not the order they were saved in
    assert.deepEqual(dayGroups(slots, [...across, ...pair]).map((g) => [g.letter, g.id]), [["A", "p"], ["B", "x"]], name);
    // A row is in one group at most: the older one keeps it, and what's left of the newer is too small to count
    assert.deepEqual(groupsOf(day, [...pair, { id: "dup", keys: [keyAt(first, 1), keyAt(first, 2)] }]), [[`${bi}-0`, `${bi}-1`]], name);

    // Saved for the workout: it's there every week that day comes round, and nowhere the exercises aren't
    const same = plan.filter((w) => w !== wk && w.days.some((d) => d.blocks.some((b) => b.title === first.title && b.items.join() === first.items.join())));
    for (const w of same) assert.ok(w.days.some((d) => groupsOf(d, pair).length === 1), `${name}: week of ${w.start}`);
    assert.ok(plan.every((w) => w.days.every((d) => groupsOf(d, pair).length <= 1)), name);
    assert.ok(plan.every((w) => w.days.every((d) => groupsOf(d, [{ id: "s", keys: [keyAt(first, 0), "deleted-thing-abc123"] }]).length === 0)), `${name}: one exercise left is no superset`);

    // Monday's workout moved to Tuesday, and Thursday's upper body folded into another day: the groups go along
    const moved = weekForDate(generatePlan(p, { moves: moveDay(wk, at(wk, 0), at(wk, 1))! }), wk.start)!;
    assert.deepEqual(moved.days.filter((d) => groupsOf(d, pair).length).map((d) => d.date), [at(wk, 1)], name);
    const upper = wk.days[3].blocks.find((b) => b.carry)!;
    const folded = weekForDate(generatePlan(p, { skips: [at(wk, 3)] }), wk.start)!;
    const hit = folded.days.filter((d) => !d.skipped && groupsOf(d, [{ id: "u", keys: [keyAt(upper, 0), keyAt(upper, 1)] }]).length);
    assert.equal(hit.length, 1, `${name}: fold`);

    // Swapping either exercise keeps the group (it's keyed by the template's exercise), and it logs under the one swapped in
    for (const i of [0, 1]) {
      const swapped = weekForDate(applySwaps(plan, [{ planDate: at(wk, 0), from: keyAt(first, i), to: "goblet-squat-abc123" }], lookup), wk.start)!.days[0];
      assert.deepEqual(groupsOf(swapped, pair), [[`${bi}-0`, `${bi}-1`]], `${name}: swap ${i}`);
      assert.equal(dayExercises(swapped).find((x) => x.id === `${bi}-${i}`)!.key, "goblet-squat-abc123", name);
    }

    // An exercise added mid-workout can join
    assert.deepEqual(groupsOf(day, [{ id: "a", keys: [keyAt(first, 0), "burpee"] }], ["burpee"]), [[`${bi}-0`, "add-burpee"]], name);
    assert.deepEqual(groupsOf(day, [{ id: "a", keys: [keyAt(first, 0), "burpee"] }]), [], name);

    // Grouping changes the order of logging, never how much the day asks for
    const all = dayExercises(day).flatMap((x) => logSets(day.date, x.key, x.sets));
    assert.equal(completion(day, all).status, "complete", name);
  }
});

test("supersets: making one, adding to it, taking one exercise out, moving between groups", () => {
  for (const [name, p] of Object.entries(PROFILES)) {
    const wk = generatePlan(p).find((w) => w.phase === "build" && !w.cutback)!;
    const day = wk.days[0];
    const [first, second] = liftBlocks(day);
    const bi = day.blocks.indexOf(first);
    const bj = day.blocks.indexOf(second);
    const slots = daySlots(day);
    let n = 0;
    const id = () => `new-${++n}`;
    const r = (i: number, b = bi) => `${b}-${i}`;
    let list: Superset[] = [];
    const change = (row: string, chosen: string[]) => {
      const e = editGroup(list, slots, row, chosen, id);
      if (e) list = applyEdit(list, e);
      return e;
    };
    const now = () => dayGroups(slots, list).map((g) => g.rows);

    change(r(0), [r(0), r(2)]);
    assert.deepEqual(now(), [[r(0), r(2)]], name);
    assert.equal(change(r(0), [r(2), r(0)]), null, `${name}: nothing changed`);
    assert.equal(change(r(1), [r(1)]), null, `${name}: alone and not in one`);
    // A third joins, from another block
    change(r(2), [r(0), r(2), r(0, bj)]);
    assert.deepEqual(now(), [[r(0), r(2), r(0, bj)]], name);
    assert.equal(list.length, 1, name);
    // The middle one leaves: the other two stay together (the old "unlink" took out the wrong one)
    change(r(2), [r(2)]);
    assert.deepEqual(now(), [[r(0), r(0, bj)]], name);
    // A second group takes a row from the first, which is then too small and goes
    change(r(1), [r(1), r(0)]);
    assert.deepEqual(now(), [[r(0), r(1)]], name);
    assert.equal(list.length, 1, `${name}: no leftovers`);
    // The last pair splits
    change(r(0), [r(0)]);
    assert.deepEqual(now(), [], name);
    assert.equal(list.length, 0, name);

    // A saved group also holding an exercise that isn't on this day keeps it (another day's workout may use it)
    list = [{ id: "far", keys: [keyAt(first, 0), keyAt(first, 1), "somewhere-else"] }];
    change(r(0), [r(0)]);
    assert.deepEqual(list.map((s) => s.keys), [[keyAt(first, 1), "somewhere-else"]], name);

    // Applying a change twice is the same as once (outbox replays)
    const e = editGroup([], slots, r(0), [r(0), r(1)], id)!;
    assert.deepEqual(applyEdit(applyEdit([], e), e), applyEdit([], e), name);
  }
});

test("supersets: round by round on counts, rest after the round, any starting order, uneven groups, extra sets", () => {
  const ex = (id: string, sets: number) => ({ id, key: id, sets });
  const counts = (m: Record<string, number>) => (k: string) => m[k] ?? 0;
  const pair = [ex("a", 3), ex("b", 3)];
  // `counts` include the set just logged
  assert.deepEqual(nextInRound(pair, "a", counts({ a: 1 })), { next: "b", rest: false, groupDone: false, round: 1 }, "A1 → A2, no rest");
  assert.deepEqual(nextInRound(pair, "b", counts({ a: 1, b: 1 })), { next: "a", rest: true, groupDone: false, round: 1 }, "A2 rests, back to A1");
  assert.deepEqual(nextInRound(pair, "b", counts({ a: 3, b: 3 })), { next: null, rest: true, groupDone: true, round: 3 }, "group done");
  assert.deepEqual(nextInRound(pair, "a", counts({ a: 4, b: 3 })), { next: null, rest: true, groupDone: false, round: 4 }, "an extra set rests and stays");
  assert.deepEqual(nextInRound(pair, "c", counts({})), { next: null, rest: true, groupDone: false, round: 1 }, "not in the group");

  // Starting the round on the second exercise: one rest per round, not two
  assert.deepEqual(nextInRound(pair, "b", counts({ b: 1 })), { next: "a", rest: false, groupDone: false, round: 1 });
  assert.deepEqual(nextInRound(pair, "a", counts({ a: 1, b: 1 })), { next: "a", rest: true, groupDone: false, round: 1 });
  assert.deepEqual(nextInRound(pair, "b", counts({ a: 1, b: 2 })), { next: "a", rest: false, groupDone: false, round: 2 });

  // The partner's machine is taken: doing one exercise alone rests after each set and stays on it
  assert.deepEqual(nextInRound(pair, "a", counts({ a: 2 })), { next: "a", rest: true, groupDone: false, round: 2 });
  assert.deepEqual(nextInRound(pair, "a", counts({ a: 3 })), { next: "b", rest: true, groupDone: false, round: 3 }, "then on to the one left");
  assert.deepEqual(nextInRound(pair, "b", counts({ a: 3, b: 1 })), { next: "b", rest: true, groupDone: false, round: 1 });
  assert.deepEqual(nextInRound(pair, "b", counts({ a: 3, b: 3 })).groupDone, true);
  // An extra set on one while the other is still going doesn't end the group early
  assert.equal(nextInRound(pair, "a", counts({ a: 4, b: 2 })).groupDone, false);
  assert.equal(nextInRound(pair, "b", counts({ a: 4, b: 3 })).groupDone, true);

  // 3 sets and 4: round 4 is B alone, resting after each
  const uneven = [ex("a", 3), ex("b", 4)];
  assert.deepEqual(nextInRound(uneven, "a", counts({ a: 3, b: 2 })), { next: "b", rest: false, groupDone: false, round: 3 });
  assert.deepEqual(nextInRound(uneven, "b", counts({ a: 3, b: 3 })), { next: "b", rest: true, groupDone: false, round: 3 });
  assert.deepEqual(nextInRound(uneven, "b", counts({ a: 3, b: 4 })), { next: null, rest: true, groupDone: true, round: 4 });
  // 4 and 3 the other way: A's fourth set ends it
  assert.deepEqual(nextInRound([ex("a", 4), ex("b", 3)], "a", counts({ a: 4, b: 3 })), { next: null, rest: true, groupDone: true, round: 4 });

  // A group of three: A1 → A2 → A3, then rest and back to A1; started in the middle, it wraps round
  const three = [ex("a", 3), ex("b", 3), ex("c", 3)];
  assert.deepEqual(nextInRound(three, "a", counts({ a: 2, b: 1, c: 1 })), { next: "b", rest: false, groupDone: false, round: 2 });
  assert.deepEqual(nextInRound(three, "b", counts({ a: 2, b: 2, c: 1 })), { next: "c", rest: false, groupDone: false, round: 2 });
  assert.deepEqual(nextInRound(three, "c", counts({ a: 2, b: 2, c: 2 })), { next: "a", rest: true, groupDone: false, round: 2 });
  assert.deepEqual(nextInRound(three, "c", counts({ a: 1, c: 1 })), { next: "b", rest: false, groupDone: false, round: 1 }, "C before B: B is still owed");
  assert.deepEqual(nextInRound(three, "b", counts({ b: 1 })), { next: "c", rest: false, groupDone: false, round: 1 });
  assert.deepEqual(nextInRound(three, "c", counts({ b: 1, c: 1 })), { next: "a", rest: false, groupDone: false, round: 1 });
});

test("supersets: the ones a workout comes with show without saving, can be split and put back, and yield to your own", () => {
  const day = { blocks: [{ ...UPPER.fullA }] };
  const slots = daySlots(day);
  const key = (i: number) => parseLine(UPPER.fullA.items[i])!.exercise.key;
  const rows = (saved: Superset[]) => dayGroups(slots, daySupersets(day, saved)).map((g) => g.rows);
  assert.deepEqual(rows([]), [["0-0", "0-1"], ["0-2", "0-3"], ["0-4", "0-5"], ["0-6", "0-7"]]);
  assert.equal(templateSupersets(day).length, 4);
  // A swapped exercise stays in its pair (pairs go by the template's exercise), and a light block keeps them
  const swapped = { blocks: [{ ...UPPER.fullA, light: true, swaps: { 0: { from: key(0), to: "push-up", name: "Push-ups", load: "bodyweight" as const, target: { sets: 4, reps: 10, repsMax: null, sec: null, each: false }, line: "Push-ups, 4×10" } } }] };
  assert.equal(dayGroups(daySlots(swapped), daySupersets(swapped, [])).length, 4);

  // "Remove from superset" on a plan pair saves a row that switches it off: nothing is deleted
  let n = 0;
  const id = () => `new-${++n}`;
  let saved: Superset[] = [];
  const leave = editGroup(daySupersets(day, saved), slots, "0-0", ["0-0"], id)!;
  assert.deepEqual(leave, { remove: [], add: [{ id: "new-1", keys: [key(0), key(1)], off: true }] });
  saved = applyEdit(saved, leave);
  assert.deepEqual(rows(saved), [["0-2", "0-3"], ["0-4", "0-5"], ["0-6", "0-7"]]);
  // Undo deletes that row and the pair is back
  assert.equal(rows(applyEdit(saved, { remove: ["new-1"], add: [] })).length, 4);
  // Re-pairing across two plan pairs: yours is saved, both plan pairs go off, the two left over stay single
  const mix = editGroup(daySupersets(day, []), slots, "0-2", ["0-2", "0-5"], id)!;
  assert.deepEqual(mix.remove, []);
  assert.deepEqual(rows(applyEdit([], mix)), [["0-0", "0-1"], ["0-2", "0-5"], ["0-6", "0-7"]]);
  // Your own group that takes one exercise of a plan pair wins it; what's left of the pair is no superset
  assert.deepEqual(rows([{ id: "mine", keys: [key(1), key(7)] }]), [["0-1", "0-7"], ["0-2", "0-3"], ["0-4", "0-5"]]);
  // A workout with no pairs of its own has none
  assert.deepEqual(daySupersets({ blocks: [{ ...ABS.gym }] }, []), []);
});

test("hold timer: one hold, or both sides with a switch; logs one side's time", () => {
  assert.deepEqual(holdPhases(30, false).map((p) => p.sec), [30]);
  const both = holdPhases(30, true);
  assert.deepEqual(both.map((p) => [p.sec, p.hold]), [[30, true], [SWITCH_SEC, false], [30, true]]);
  assert.equal(heldSeconds(holdPhases(30, false), 0, 30), 30);
  assert.equal(heldSeconds(holdPhases(30, false), 0, 12.4), 12, "stopped early");
  assert.equal(heldSeconds(both, 0, 20), 20, "stopped on the first side");
  assert.equal(heldSeconds(both, 1, 2), 30, "stopped while switching: the first side counts");
  assert.equal(heldSeconds(both, 2, 0), 30, "second side not started");
  assert.equal(heldSeconds(both, 2, 18), 18, "the shorter side");
  assert.equal(heldSeconds(both, 2, 30), 30);
});

test("hold timer: a 5-second get-ready before the hold logs nothing", () => {
  const one = withReady(holdPhases(30, false));
  assert.deepEqual(one.map((p) => [p.sec, p.hold]), [[READY_SEC, false], [30, true]]);
  assert.equal(heldSeconds(one, 0, 3), 0, "stopped while getting ready");
  assert.equal(heldSeconds(one, 1, 30), 30);
  const both = withReady(holdPhases(30, true));
  assert.equal(heldSeconds(both, 1, 20), 20, "first side");
  assert.equal(heldSeconds(both, 3, 18), 18, "the shorter side");
  assert.deepEqual(withReady(holdPhases(30, false), 0), holdPhases(30, false));
});

test("rest timer: no rest after the set that finishes the day, every profile", () => {
  for (const [name, p] of Object.entries(PROFILES)) {
    const wk = generatePlan(p).find((w) => w.phase === "build" && !w.cutback)!;
    const day = wk.days.find((d) => dayExercises(d).length >= 2)!;
    const list = dayExercises(day);
    const all = list.flatMap((x) => logSets(day.date, x.key, x.sets));
    const last = list[list.length - 1];
    const allButOne = all.filter((s) => !(s.exercise_key === last.key && s.set_no === last.sets));
    assert.equal(finishesDay(day, allButOne, last.key), true, `${name}: the last planned set`);
    assert.equal(finishesDay(day, allButOne, list[0].key === last.key ? "burpee" : list[0].key), false, `${name}: an extra set of another exercise`);
    assert.equal(finishesDay(day, all.slice(2), last.key), false, `${name}: more than one set left`);
    assert.equal(finishesDay(day, all, last.key), false, `${name}: already done, extra sets still rest`);
    assert.equal(finishesDay(day, allButOne, "burpee"), false, `${name}: an added exercise`);
  }
});

test("added exercises: picked ones first, then anything else logged on the day, every profile", () => {
  for (const [name, p] of Object.entries(PROFILES)) {
    const wk = generatePlan(p).find((w) => w.phase === "build" && !w.cutback)!;
    const day = wk.days.find((d) => dayExercises(d).length >= 2)!;
    const shown = dayExercises(day)[0].key;
    assert.deepEqual(addedKeys(day, [], []), [], name);
    assert.deepEqual(addedKeys(day, [], ["burpee", shown]), ["burpee"], `${name}: one the day already shows isn't added`);
    const sets = [...logSets(day.date, "dead-hang", 2), ...logSets(addDays(day.date, -1), "jump-rope", 1), ...logSets(addDays(day.date, -1), "farmer-carry", 1, day.date)];
    assert.deepEqual(addedKeys(day, sets, ["burpee", "dead-hang"]), ["burpee", "dead-hang", "farmer-carry"], `${name}: by plan day, no repeats`);
  }
  assert.deepEqual(addedTarget({ load: "weight", lines: [] }), { sets: 3, reps: 10, repsMax: null, sec: null, each: false });
  assert.deepEqual(addedTarget({ load: "time", lines: [] }), { sets: 3, reps: null, repsMax: null, sec: 30, each: false });
});

test("weighted holds: optional weight never turns seconds into a weight lift", () => {
  const hold = (date: string, kg: number | null, sec: number): SetLike => ({ date, exercise_key: "plank", set_no: 1, weight: kg, unit: "kg", weight_kg: kg, reps: null, duration_sec: sec, light_week: false });
  const s = sessions([hold("2026-11-02", null, 40), hold("2026-11-09", 10, 45)], "plank");
  assert.equal(s[0].topKg, null, "weight without reps isn't a working set");
  assert.equal(s[0].best, 45);
  assert.equal(compareSession(s, "2026-11-09"), null);
  assert.equal(bestOn(s, "2026-11-09"), "reps", "longest hold yet");
  assert.equal(bestOn(sessions([hold("2026-11-02", null, 50), hold("2026-11-09", 20, 45)], "plank"), "2026-11-09"), null);
  // A weighted bodyweight move (dip belt) still compares by weight
  const dip = (date: string, kg: number, reps: number): SetLike => ({ date, exercise_key: "pull-up", set_no: 1, weight: kg, unit: "kg", weight_kg: kg, reps, duration_sec: null, light_week: false });
  assert.equal(bestOn(sessions([dip("2026-11-02", 5, 6), dip("2026-11-09", 7.5, 6)], "pull-up"), "2026-11-09"), "weight");
});

/* ---------- accountability (Score tab) ---------- */

interface LogOpts {
  /** Weight for a key on a date (default 20 kg) */
  kg?: (key: string, date: string) => number;
  /** Extra sets on every logged line */
  extra?: number;
  /** Only log these dates */
  only?: (date: string) => boolean;
}

/** Logs every planned day between `from` and `to` exactly as shown: target sets, runs at plan length, walks. */
function logPlan(weeks: Week[], from: string, to: string, o: LogOpts = {}): { sets: AcctSet[]; logs: AcctLog[] } {
  const sets: AcctSet[] = [];
  const logs: AcctLog[] = [];
  for (const d of weeks.flatMap((w) => w.days)) {
    if (d.date < from || d.date > to || d.skipped || !d.blocks.length || (o.only && !o.only(d.date))) continue;
    const n = new Map<string, number>();
    for (const b of d.blocks) {
      if (b.kind === "run" || b.kind === "test") {
        const min = isHard(b) ? 45 : Number(/(\d+) min/.exec(b.title)?.[1] ?? 40);
        logs.push({ date: d.date, kind: b.kind, km: b.kind === "test" ? 5 : b.km ?? null, duration_sec: min * 60, pain: {} });
      } else if (b.kind === "walk" || b.kind === "gate") logs.push({ date: d.date, kind: "walk", km: null, duration_sec: 1800, pain: {} });
      else
        b.items.forEach((_, i) => {
          const key = itemKey(b, i);
          const t = b.swaps?.[i]?.target ?? parseLine(b.items[i])?.target;
          if (!key || !t) return;
          const count = (b.light || b.foldedFrom ? Math.min(t.sets, 2) : t.sets) + (o.extra ?? 0);
          for (let k = 0; k < count; k++) {
            const setNo = (n.get(key) ?? 0) + 1;
            n.set(key, setNo);
            const kg = o.kg?.(key, d.date) ?? 20;
            sets.push({ date: d.date, exercise_key: key, set_no: setNo, weight: t.sec ? null : kg, unit: "kg", weight_kg: t.sec ? null : kg, reps: t.sec ? null : 10, duration_sec: t.sec, light_week: !!b.light });
          }
        });
    }
    if (d.blocks.some((b) => ["legs", "upper", "abs", "mobility"].includes(b.kind))) logs.push({ date: d.date, kind: "strength", km: null, duration_sec: null, pain: {}, auto: n.size > 0 });
  }
  return { sets, logs };
}

type History = { sets: AcctSet[]; logs: AcctLog[] };
const acct = (weeks: Week[], today: string, data: History, more: Partial<AccountabilityInput> = {}) => accountability({ weeks, today, ...data, ...more });
const merge = (a: History, b: History): History => ({ sets: [...a.sets, ...b.sets], logs: [...a.logs, ...b.logs] });
/** Adherence by the spec's formula, for checking the engine against hand-worked numbers */
const weightedA = (days: { date: string; u: number; c: number }[], today: string) => {
  const w = (d: string) => 0.5 ** (daysBetween(d, today) / 14);
  return Math.round((1000 * days.reduce((s, d) => s + w(d.date) * d.c, 0)) / days.reduce((s, d) => s + w(d.date) * d.u, 0)) / 10;
};
const dayOf = (weeks: Week[], date: string) => weeks.flatMap((w) => w.days).find((d) => d.date === date)!;
const check = (date: string, knee: number): AcctLog => ({ date, kind: "check", km: null, duration_sec: null, pain: { knee } });
const shift = (p: PlanSettings, days: number): PlanSettings => ({
  ...p,
  startDate: addDays(p.startDate, days),
  recoveryStart: p.recoveryStart ? addDays(p.recoveryStart, days) : p.recoveryStart,
  timeTrialDate: addDays(p.timeTrialDate!, days),
  raceDate: p.raceDate ? addDays(p.raceDate, days) : p.raceDate,
  ownRuns: p.ownRuns?.map((r) => ({ ...r, date: addDays(r.date, days) })),
  ownRunsFrom: p.ownRunsFrom ? addDays(p.ownRunsFrom, days) : p.ownRunsFrom,
});

test("accountability: everything logged scores 100 in every profile and week type", () => {
  for (const [name, p] of Object.entries(PROFILES)) {
    const weeks = generatePlan(p);
    const all = logPlan(weeks, weeks[0].start, weeks.at(-1)!.days.at(-1)!.date);
    const kinds = new Set<string>();
    for (const w of weeks.slice(1)) {
      // Mid-week and the Monday after, so each week type is the newest in the window once
      for (const today of [addDays(w.start, 3), addDays(w.start, 7)]) {
        const r = acct(weeks, today, all);
        assert.equal(r.score, 100, `${name} ${w.label} (${w.phase}${w.cutback ? ", cutback" : ""}) on ${today}: ${JSON.stringify(r.parts)}`);
      }
      kinds.add(w.cutback ? "cutback" : w.phase);
    }
    assert.ok(kinds.size >= 5, `${name}: ${[...kinds]}`);
  }
  const weeks = generatePlan(PROFILES.september);
  const r = acct(weeks, "2027-07-14", logPlan(weeks, weeks[0].start, "2027-07-13"));
  assert.equal(r.band, "locked");
  assert.equal(r.weeks.length, 6);
  assert.ok(r.weeks[1].days.every((c) => c.glyph === "done" || c.glyph === "rest"));
  assert.ok(r.streak >= 6, String(r.streak));
});

test("accountability: cutback weeks ask for 2 sets, and a third isn't extra", () => {
  const weeks = generatePlan(PROFILES.september);
  const cut = weeks.find((w) => w.cutback && w.phase === "build")!;
  const before = logPlan(weeks, weeks[0].start, addDays(cut.start, -1));
  const today = addDays(cut.start, 7);
  assert.equal(acct(weeks, today, merge(before, logPlan(weeks, cut.start, addDays(cut.start, 6)))).score, 100);
  const r = acct(weeks, today, merge(before, logPlan(weeks, cut.start, addDays(cut.start, 6), { extra: 1 })), { horizon: cut.start });
  assert.equal(r.parts.e, 0);
  assert.equal(r.score, 100);
  assert.ok(r.feed.some((f) => f.kind === "set_extra" && f.delta === "not counted"));
});

test("accountability: a swapped exercise scores like the template one", () => {
  const plain = generatePlan(PROFILES.september);
  const mon = "2027-05-31";
  const from = parseLine(dayOf(plain, mon).blocks[0].items[0])!.exercise.key;
  const swapped = applySwaps(plain, [{ planDate: mon, from, to: "goblet-squat" }], (k) => (k === "goblet-squat" ? { name: "Goblet squat", load: "weight" } : undefined));
  const today = "2027-06-02";
  const a = acct(plain, today, logPlan(plain, plain[0].start, "2027-06-01"));
  const b = acct(swapped, today, logPlan(swapped, plain[0].start, "2027-06-01"));
  assert.ok(logPlan(swapped, mon, mon).sets.some((s) => s.exercise_key === "goblet-squat"));
  assert.equal(b.score, a.score);
  assert.equal(b.parts.a, 100);
  assert.ok(b.feed.some((f) => f.kind === "swapped" && f.date === mon));
});

test("accountability: a moved day logged where it was moved to scores 100", () => {
  for (const [name, p] of Object.entries(PROFILES)) {
    const w = generatePlan(p).find((x) => x.phase === "base")!;
    const moves = moveDay(w, addDays(w.start, 1), addDays(w.start, 3));
    assert.ok(moves, name);
    const weeks = generatePlan(p, { moves: moves! });
    const today = addDays(w.start, 7);
    const r = acct(weeks, today, logPlan(weeks, weeks[0].start, addDays(today, -1)));
    assert.equal(r.score, 100, name);
    assert.ok(r.weeks[1].days.some((c) => c.glyph === "moved"), name);
  }
});

test("accountability: skipped days count half, carry work counts where it was folded", () => {
  const ws = "2027-05-10"; // september's base week 2
  const thu = addDays(ws, 3);
  const weeks = generatePlan(PROFILES.september, { skips: [thu] });
  assert.ok(dayOf(weeks, ws).blocks.some((b) => b.foldedFrom === "Thu"));
  const today = addDays(ws, 4);
  const data = logPlan(weeks, ws, addDays(today, -1));
  // Skipped ahead of time: the folded block (2 sets each) counts on Monday, the rest of Thursday counts half
  const early = acct(weeks, today, data, { horizon: ws, skips: [{ date: thu, createdAt: `${ws}T08:00:00Z` }] });
  const days = (monU: number, thuU: number) => [
    { date: ws, u: monU, c: monU },
    { date: addDays(ws, 1), u: 20, c: 20 },
    { date: addDays(ws, 2), u: 44, c: 44 },
    { date: thu, u: thuU, c: 0 },
  ];
  assert.equal(early.parts.a, weightedA(days(36 + 8, 0.5 * (15 + 9)), today));
  assert.ok(early.feed.some((f) => f.kind === "skipped" && f.delta === "half credit"));
  // Skipped after Monday had passed: Monday couldn't have done it, so all of Thursday counts half
  const late = acct(weeks, today, data, { horizon: ws, skips: [{ date: thu, createdAt: `${today}T08:00:00Z` }] });
  assert.equal(late.parts.a, weightedA(days(36, 18), today));
  assert.ok(late.feed.some((f) => f.kind === "skipped_late"));
});

test("accountability: a skipped run costs half, an unlogged one all of it", () => {
  const ws = "2027-05-17"; // september's base week 3 (5K test on Wednesday)
  const tue = addDays(ws, 1);
  const today = addDays(ws, 7);
  const days = (tueU: number) => [
    { date: ws, u: 36, c: 36 },
    { date: tue, u: tueU, c: 0 },
    { date: addDays(ws, 2), u: 30 + 24, c: 30 + 24 },
    { date: addDays(ws, 3), u: 36, c: 36 },
    { date: addDays(ws, 4), u: 30, c: 30 },
  ];
  const skipped = generatePlan(PROFILES.september, { skips: [tue] });
  const s = acct(skipped, today, logPlan(skipped, ws, addDays(today, -1)), { horizon: ws });
  assert.equal(s.parts.a, weightedA(days(10), today));
  const plain = generatePlan(PROFILES.september);
  const u = acct(plain, today, logPlan(plain, ws, addDays(today, -1), { only: (d) => d !== tue }), { horizon: ws });
  assert.equal(u.parts.a, weightedA(days(20), today));
  assert.ok(u.parts.a < s.parts.a);
  assert.ok(u.feed.some((f) => f.kind === "missed" && f.date === tue));
});

test("accountability: yesterday gets a grace day, today only adds", () => {
  const weeks = generatePlan(PROFILES.september);
  const today = "2027-06-03"; // Thu
  const full = logPlan(weeks, weeks[0].start, addDays(today, -2));
  const r = acct(weeks, today, full);
  assert.equal(r.score, 100);
  assert.ok(r.feed.some((f) => f.kind === "grace" && f.date === addDays(today, -1)));
  assert.equal(r.weeks[0].days[2].glyph, "grace");
  assert.equal(r.weeks[0].days[3].glyph, "today");
  // A workout with nothing done isn't a miss while its week is under way: it can still be done or moved
  const fri = acct(weeks, addDays(today, 1), full);
  assert.equal(fri.score, 100, "an undone workout costs nothing before the week ends");
  assert.equal(fri.weeks[0].days[2].glyph, "grace");
  assert.ok(fri.feed.some((f) => f.kind === "grace" && f.date === addDays(today, -1) && /not done yet/.test(f.title)));
  assert.ok(!fri.feed.some((f) => f.kind === "missed"));
  // Once the week is over it is one (Sunday is yesterday then, with its own grace day)
  const monday = addDays(mondayOf(today), 7);
  const after = acct(weeks, monday, full);
  assert.ok(after.parts.a < 100, "an undone workout counts once the week is over");
  assert.ok(after.feed.some((f) => f.kind === "missed" && f.date === addDays(today, -1)));
  const part = logPlan(weeks, today, today);
  assert.equal(acct(weeks, today, { sets: [...full.sets, ...part.sets.slice(0, 4)], logs: [...full.logs, ...part.logs] }).score, 100, "part of today never lowers it");
  // Logging on yesterday late never lowers the Score there and then: part of its workout counts as far as it goes,
  // and extra work alone (a set of something the day didn't ask for) leaves it in grace
  const late = logPlan(weeks, addDays(today, -1), addDays(today, -1));
  assert.ok(late.sets.length + late.logs.length > 0);
  const some = late.sets.length ? { sets: late.sets.slice(0, 1), logs: [] } : { sets: [], logs: late.logs.slice(0, 1) };
  assert.equal(acct(weeks, today, { sets: [...full.sets, ...some.sets], logs: [...full.logs, ...some.logs] }).score, 100, "part of yesterday never lowers it");
  if (full.sets.length) {
    const other = { ...full.sets[0], date: addDays(today, -1), plan_date: null, exercise_key: "not-in-the-plan" };
    const x = acct(weeks, today, { sets: [...full.sets, other], logs: full.logs });
    assert.equal(x.score, 100, "extra work on yesterday never lowers it");
    assert.equal(x.weeks[0].days[2].glyph, "grace");
  }
});

test("accountability: an undone workout isn't a miss until its week is over, every profile and plan shape", () => {
  for (const [name, p] of Object.entries({ ...PROFILES, ...OPEN_PROFILES })) {
    const weeks = generatePlan(p);
    const a = p.runMode ? weeks[1] : weeks.filter((w) => w.phase === "build" && !w.cutback).at(-1)!;
    const d = a.days.find((x) => !x.fixed)!;
    const from = addDays(a.start, -7);
    // The week's last day, with every other workout before it done
    const sun = addDays(a.start, 6);
    assert.ok(d.date < addDays(sun, -1), name);
    const all = logPlan(weeks, from, addDays(sun, -1));
    const missed = without(all, d.date);
    const mid = acct(weeks, sun, missed, { horizon: from });
    assert.equal(mid.parts.a, acct(weeks, sun, all, { horizon: from }).parts.a, `${name}: costs nothing while it can still be done`);
    assert.equal(glyphAt(mid, d.date), "grace", name);
    // The Monday after, it's a miss
    const next = addDays(a.start, 7);
    const late = acct(weeks, next, missed, { horizon: from });
    assert.ok(late.parts.a < acct(weeks, next, all, { horizon: from }).parts.a, `${name}: counts once the week is over`);
    assert.equal(glyphAt(late, d.date), "missed", name);
  }
  // The time trial and the race can't move: not done, they count from the day after yesterday
  for (const [name, p] of Object.entries(PROFILES)) {
    const weeks = generatePlan(p);
    for (const w of weeks)
      for (const d of w.days.filter((x) => x.fixed && x.blocks.length && x.date < addDays(w.start, 5))) {
        const today = addDays(d.date, 2);
        const r = acct(weeks, today, without(logPlan(weeks, addDays(w.start, -7), addDays(today, -1)), d.date), { horizon: addDays(w.start, -7) });
        assert.equal(glyphAt(r, d.date), "missed", `${name} ${d.date}`);
      }
  }
});

test("accountability: runs get full credit from 90% of the plan", () => {
  const easy = { kind: "run" as const, title: "Easy 30 min", items: [] };
  const run = (min: number): AcctLog => ({ date: "2027-01-01", kind: "run", km: null, duration_sec: min * 60, pain: {} });
  assert.equal(runCredit(easy, 20, [run(27)]).c, 20);
  assert.equal(runCredit(easy, 20, [run(24)]).c, 16);
  assert.equal(runCredit({ ...easy, title: "Long run 8 km", km: 8 }, 30, [{ ...run(50), km: 6 }]).c, 22.5);
  assert.equal(runCredit({ ...easy, title: "Tempo 3 × 6 min" }, 20, [run(12)]).c, 20, "intervals: any run of 10 min+");
  assert.equal(runCredit(easy, 20, []).c, 0);
});

test("accountability: extras count in full in kept weeks, less under 80%, and never when the plan eases off", () => {
  const weeks = generatePlan(PROFILES.september);
  const ws = "2027-05-31"; // build
  const today = addDays(ws, 7);
  const lots = acct(weeks, today, logPlan(weeks, weeks[0].start, addDays(today, -1), { extra: 3 }));
  assert.equal(lots.parts.e, 8, "capped at +8");
  assert.equal(lots.score, 100);
  const low = acct(weeks, today, logPlan(weeks, ws, addDays(today, -1), { extra: 2, only: (d) => d !== addDays(ws, 2) && d !== addDays(ws, 3) }), { horizon: ws });
  const kept = acct(weeks, today, logPlan(weeks, ws, addDays(today, -1), { extra: 2 }), { horizon: ws });
  const lowPct = low.weeks[1].pct!;
  assert.ok(lowPct < 80 && lowPct > 50);
  assert.ok(low.parts.e > 0 && low.parts.e < kept.parts.e, "under 80%: in part");
  assert.ok(low.feed.some((f) => f.detail === `Week at ${lowPct}%: counts in part, in full from 80%`));
  // Most of the week missed: nothing
  const bad = acct(weeks, today, logPlan(weeks, ws, addDays(today, -1), { extra: 2, only: (d) => d === ws }), { horizon: ws });
  assert.ok(bad.weeks[1].pct! <= 50);
  assert.equal(bad.parts.e, 0, "50% or under");
  assert.ok(bad.feed.some((f) => f.detail === "Week under 50% done: extra work isn't scored"));
  const withPain = (score: number) => {
    const sore = logPlan(weeks, ws, addDays(today, -1), { extra: 2 });
    for (const d of [-1, 1, 3, 5]) sore.logs.push(check(addDays(ws, d), score));
    return acct(weeks, today, sore, { horizon: ws });
  };
  const pained = withPain(4);
  assert.equal(pained.parts.e, 0, "pain the plan eases off for");
  assert.ok(pained.feed.some((f) => f.detail === "Extra logged. Plan says ease off"));
  assert.equal(withPain(3).parts.e, kept.parts.e, "3/10 holds the plan's volume: extra still counts");
  const iw = generatePlan(PROFILES.shortInjury);
  const ret = iw.find((w) => w.phase === "return")!;
  const r = acct(iw, addDays(ret.start, 7), logPlan(iw, iw[0].start, addDays(ret.start, 6), { extra: 2 }), { horizon: ret.start });
  assert.ok(r.parts.e > 0, "run-walk weeks: extra lifting counts");
  assert.equal(r.score, 100);
  // ...but an extra run there doesn't, and neither does anything in a taper week
  const base = logPlan(iw, iw[0].start, addDays(ret.start, 6));
  const off = [0, 1, 2, 3, 4, 5, 6].map((i) => addDays(ret.start, i)).find((d) => !ret.days.some((x) => x.date === d && x.blocks.length));
  if (off) {
    const ran = acct(iw, addDays(ret.start, 7), merge(base, { sets: [], logs: [{ date: off, kind: "run", km: 5, duration_sec: 1800, pain: {} }] }), { horizon: ret.start });
    assert.equal(ran.parts.e, 0, "an extra run in a return week");
    assert.equal(ran.extra.unscoredWhy, "Return weeks: extra running isn't scored");
  }
  const taper = weeks.find((w) => w.phase === "taper");
  if (taper) {
    const t = acct(weeks, addDays(taper.start, 7), logPlan(weeks, taper.start, addDays(taper.start, 6), { extra: 2 }), { horizon: taper.start });
    assert.equal(t.parts.e, 0, "taper");
  }
});

test("accountability: the extra figure counts sets on workout days and sizes a day off by what was done", () => {
  for (const [name, p] of Object.entries(PROFILES)) {
    const weeks = generatePlan(p);
    const w = weeks.filter((x) => x.phase === "build" && !x.cutback).at(-1)!;
    const sun = addDays(w.start, 6);
    const today = addDays(w.start, 7);
    const from = addDays(w.start, -14);
    const plain = logPlan(weeks, from, sun);
    const base = acct(weeks, today, plain, { horizon: from });
    assert.deepEqual(base.extra, { sets: 0, workouts: 0, unscoredDays: 0, unscoredWhy: null }, name);
    // One more set on every line of every workout: all of it shows, none of it as a workout
    const more = logPlan(weeks, from, sun, { extra: 1 });
    const r = acct(weeks, today, more, { horizon: from });
    assert.equal(r.extra.sets, more.sets.length - plain.sets.length, `${name}: every extra set`);
    assert.equal(r.extra.workouts, 0, name);
    assert.ok(r.parts.e > 0, name);
    // A day off in the last week (none in a plan that trains all seven days)
    const off = [0, 1, 2, 3, 4, 5, 6].map((i) => addDays(w.start, i)).find((d) => !w.days.some((x) => x.date === d && x.blocks.length));
    if (!off) continue;
    const day = (logs: AcctLog[], sets: AcctSet[] = []) => acct(weeks, today, merge(plain, { logs, sets }), { horizon: from });
    const lift = (n: number): AcctSet[] => Array.from({ length: n }, (_, i) => ({ date: off, exercise_key: "goblet-squat", set_no: i + 1, weight: 20, unit: "kg", weight_kg: 20, reps: 10, duration_sec: null, light_week: false }));
    const klass = (min: number, rpe: number): AcctLog => ({ date: off, kind: "class", title: "Spin", km: null, duration_sec: min * 60, pain: {}, rpe });
    assert.ok(day([], lift(25)).parts.e > day([], lift(8)).parts.e, `${name}: 25 sets on a day off beat 8`);
    assert.deepEqual([day([], lift(25)).extra.sets, day([], lift(25)).extra.workouts], [25, 1], name);
    assert.ok(day([klass(45, 8)]).parts.e > day([klass(25, 5)]).parts.e, `${name}: a long hard class beats a short one`);
    // A strength session logged by hand, no sets: extra work, sized like a class
    const gym = day([{ date: off, kind: "strength", km: null, duration_sec: 3600, pain: {} }]);
    assert.equal(gym.extra.workouts, 1, name);
    assert.ok(gym.parts.e > 0, name);
    assert.ok(gym.feed.some((f) => f.date === off && f.kind === "extra_workout" && f.title === "Strength session 60 min"), name);
    // A walk is worth a planned walk, not a run
    const walk = day([{ date: off, kind: "walk", km: null, duration_sec: 1800, pain: {} }]);
    const run = day([{ date: off, kind: "run", km: null, duration_sec: 1800, pain: {} }]);
    assert.ok(walk.parts.e > 0 && walk.parts.e < run.parts.e, `${name}: an extra walk counts less than an extra run`);
  }
});

test("accountability: extra work the score leaves out is still shown, with the reason", () => {
  for (const [name, p] of Object.entries(PROFILES)) {
    const weeks = generatePlan(p);
    const cut = weeks.find((w) => w.cutback);
    if (!cut) continue;
    const today = addDays(cut.start, 7);
    const data = logPlan(weeks, cut.start, addDays(cut.start, 6));
    const day = cut.days.find((d) => d.blocks.length)!.date;
    data.logs.push({ date: day, kind: "class", title: "Yoga", km: null, duration_sec: 2700, pain: {} });
    const r = acct(weeks, today, data, { horizon: cut.start });
    assert.equal(r.parts.e, 0, name);
    assert.deepEqual(r.extra, { sets: 0, workouts: 1, unscoredDays: 1, unscoredWhy: "Cutback week: the plan says less" }, name);
  }
});

test("accountability: a skip made in the evening isn't after the day", () => {
  const weeks0 = generatePlan(PROFILES.september);
  const ws = weeks0.find((w) => w.phase === "build" && !w.cutback)!.start;
  const day = weeks0.find((w) => w.start === ws)!.days.find((d) => d.blocks.length)!.date;
  const weeks = generatePlan(PROFILES.september, { skips: [day] });
  const today = addDays(ws, 7);
  const data = logPlan(weeks, ws, addDays(ws, 6));
  // 21:30 in Toronto on the day itself is already the next day in UTC
  const at = `${addDays(day, 1)}T02:30:00Z`;
  const late = (more: Partial<AccountabilityInput>) => acct(weeks, today, data, { horizon: ws, skips: [{ date: day, createdAt: at }], ...more }).feed.some((f) => f.kind === "skipped_late");
  assert.equal(late({ timeZone: "America/Toronto" }), false);
  assert.equal(late({ timeZone: "Europe/London" }), true, "02:30 in London is the next day");
  assert.equal(acct(weeks, today, data, { horizon: ws, timeZone: "America/Toronto", skips: [{ date: day, createdAt: addDays(day, 1) }] }).feed.some((f) => f.kind === "skipped_late"), true, "a plain date is read as it is");
});

test("accountability: a second run on a run day, or going well past the plan, is extra work", () => {
  for (const [name, p] of Object.entries(PROFILES)) {
    const weeks = generatePlan(p);
    const w = weeks.filter((x) => x.phase === "build" && !x.cutback).at(-1)!;
    const sun = addDays(w.start, 6);
    const today = addDays(w.start, 7);
    const plain = logPlan(weeks, w.start, sun);
    const base = acct(weeks, today, plain, { horizon: w.start });
    const day = w.days.find((d) => d.blocks.filter((b) => b.kind === "run").length === 1 && !d.blocks.some((b) => b.kind === "test"));
    if (!day) continue;
    const mine = plain.logs.find((l) => l.date === day.date && l.kind === "run")!;
    const again = acct(weeks, today, merge(plain, { sets: [], logs: [{ ...mine }] }), { horizon: w.start });
    assert.equal(again.extra.workouts, base.extra.workouts + 1, `${name}: the second run is an extra workout`);
    assert.ok(again.parts.e > base.parts.e, name);
    assert.equal(again.parts.a, base.parts.a, name);
    // The same run imported from Health as well isn't a second run
    const twice = acct(weeks, today, merge(plain, { sets: [], logs: [{ ...mine, source: "health" }] }), { horizon: w.start });
    assert.deepEqual([twice.extra.workouts, twice.parts.e], [base.extra.workouts, base.parts.e], `${name}: logged twice`);
    // One run, half as long again as planned (where the plan gives a number)
    const b = day.blocks.find((x) => x.kind === "run")!;
    if (runCredit(b, 20, [mine]).over == null) continue;
    const longer = { sets: plain.sets, logs: plain.logs.map((l) => (l === mine ? { ...l, km: l.km ? l.km * 1.5 : null, duration_sec: l.duration_sec! * 1.5 } : l)) };
    const far = acct(weeks, today, longer, { horizon: w.start });
    assert.ok(far.parts.e > base.parts.e, `${name}: further than planned`);
    assert.ok(far.feed.some((f) => f.date === day.date && f.detail === "Further than planned"), name);
    const bit = { sets: plain.sets, logs: plain.logs.map((l) => (l === mine ? { ...l, km: l.km ? l.km * 1.05 : null, duration_sec: l.duration_sec! * 1.05 } : l)) };
    assert.equal(acct(weeks, today, bit, { horizon: w.start }).parts.e, base.parts.e, `${name}: 5% over is just the run`);
  }
});

test("snapshots: a logged day keeps the workout it showed, whatever the templates say later, every profile", () => {
  for (const [name, p] of Object.entries(PROFILES)) {
    const live = generatePlan(p);
    const w = live.filter((x) => x.phase === "build" && !x.cutback).at(-1)!;
    const day = w.days.find((d) => d.blocks.some((b) => b.kind === "legs" || b.kind === "upper"))!;
    const today = addDays(w.start, 7);
    // As it was shown and logged: the first lifting block had one line fewer than the template has now
    const bi = day.blocks.findIndex((b) => b.kind === "legs" || b.kind === "upper");
    const then = day.blocks.map((b, i) => (i === bi ? { ...b, items: b.items.slice(0, -1) } : b));
    const snapshots = [{ planDate: day.date, blocks: snapshotOf({ blocks: then }) }];
    const settings = { settings: p, logs: [], skips: [], moves: [], gatesPending: false, today };
    const kept = planFor({ ...settings, snapshots }).weeks;
    const shown = dayOf(kept, day.date);
    assert.ok(shown.frozen, name);
    assert.deepEqual(shown.blocks[bi].items, then[bi].items, `${name}: the saved lines`);
    assert.ok(!dayOf(planFor({ ...settings, today: day.date, snapshots }).weeks, day.date).frozen, `${name}: the day itself is still the live plan`);
    // Everything that was shown was done: full marks with the snapshot, a line short without it
    const done = logPlan(kept, w.start, addDays(w.start, 6));
    assert.equal(acct(kept, today, done, { horizon: w.start }).score, 100, name);
    const without = acct(planFor(settings).weeks, today, done, { horizon: w.start });
    assert.ok(without.sets.done < without.sets.planned, `${name}: the live template would call it short`);
    // A swap made on that day still shows on the saved lines
    const from = parseLine(then[bi].items[0])?.exercise.key;
    if (from) {
      const swapped = planFor({ ...settings, snapshots, swaps: [{ planDate: day.blocks[bi].planDate ?? day.date, from, to: "goblet-squat" }], exercise: lookup }).weeks;
      if (from !== "goblet-squat") assert.equal(dayOf(swapped, day.date).blocks[bi].swaps?.[0]?.to, "goblet-squat", name);
    }
  }
  // What comes back from the database is checked, not trusted
  assert.equal(cleanBlocks([{ kind: "nope", title: "x", items: [] }]), null);
  assert.equal(cleanBlocks([{ kind: "legs", title: "x", items: [1] }]), null);
  assert.equal(cleanBlocks("x"), null);
  assert.deepEqual(cleanBlocks([{ kind: "legs", title: "Legs", items: ["Goblet squat, 3×10"], light: true, junk: 1, swaps: { 0: {} } }]), [{ kind: "legs", title: "Legs", items: ["Goblet squat, 3×10"], light: true }]);
});

test("accountability: weeks walked while the gates were pending stay kept after the gates are ticked", () => {
  const p = PROFILES.shortInjury;
  const weeks = generatePlan(p);
  const ret = weeks.find((w) => w.phase === "return")!;
  const today = addDays(ret.start, 7);
  // What the plan showed that week with the gates unticked: walks where the run-walks are
  const shown = adaptPlan([ret], { today: ret.start, gatesPending: true, warnings: [] });
  assert.ok(shown[0].days.some((d) => d.blocks.some((b) => b.kind === "walk" && /on hold/.test(b.title))));
  const done = logPlan(shown, ret.start, addDays(ret.start, 6));
  const pending = acct(weeks, today, done, { horizon: ret.start, gatesPending: true });
  assert.equal(pending.score, 100);
  const ticked = acct(weeks, today, done, { horizon: ret.start, gatesPending: false, gatesPassedOn: today });
  assert.equal(ticked.score, 100, "judged by the gates as they stood that week");
  assert.ok(!ticked.feed.some((f) => f.kind === "missed"));
  // Ticked from the start (or before times were kept): the run-walks were due
  const always = acct(weeks, today, done, { horizon: ret.start, gatesPending: false });
  assert.ok(always.score! < 100);
});

test("accountability: bests add up to +3, drops take up to −2", () => {
  const weeks = generatePlan(PROFILES.september);
  const mon = "2027-06-14"; // build
  const today = addDays(mon, 2);
  const keys = dayOf(weeks, mon).blocks.flatMap((b) => b.items.flatMap((l) => (parseLine(l)?.target.sec ? [] : parseLine(l)?.exercise.key ?? [])));
  assert.ok(keys.length >= 10);
  const run = (n: number, kg: number) => acct(weeks, today, logPlan(weeks, weeks[0].start, addDays(today, -1), { kg: (k, d) => (d === mon && keys.slice(0, n).includes(k) ? kg : 20) }));
  assert.equal(run(5, 25).parts.p, 2.5);
  assert.equal(run(10, 25).parts.p, 3);
  assert.equal(run(1, 25).feed.find((f) => f.kind === "weight_up")?.delta, "+5 kg");
  const dropped = run(5, 18);
  assert.equal(dropped.parts.d, 2);
  assert.equal(dropped.score, 98);
  assert.ok(dropped.feed.some((f) => f.kind === "weight_down" && f.tone === "bad"));
  // Lighter in a cutback week, or with pain logged: not a drop
  const cut = weeks.find((w) => w.cutback && w.phase === "build")!;
  const light = acct(weeks, addDays(cut.start, 2), logPlan(weeks, weeks[0].start, addDays(cut.start, 1), { kg: (_, d) => (d === cut.start ? 15 : 20) }));
  assert.equal(light.parts.d, 0);
  const sore = logPlan(weeks, weeks[0].start, addDays(today, -1), { kg: (k, d) => (d === mon && keys.slice(0, 5).includes(k) ? 18 : 20) });
  sore.logs.push(check(addDays(mon, -1), 3));
  assert.equal(acct(weeks, today, sore).parts.d, 0);
  // The same weight week after week (stalled) is full marks
  assert.equal(acct(weeks, today, logPlan(weeks, weeks[0].start, addDays(today, -1))).score, 100);
});

test("accountability: no number until 3 planned days have passed", () => {
  for (const [name, p] of Object.entries(PROFILES)) {
    const weeks = generatePlan(p);
    const start = weeks[0].start;
    assert.equal(acct(weeks, addDays(start, -3), { sets: [], logs: [] }).status, "not_started", name);
    const early = acct(weeks, addDays(start, 2), logPlan(weeks, start, addDays(start, 1)));
    assert.equal(early.score, null, name);
    assert.equal(early.status, "building", name);
    assert.equal(acct(weeks, addDays(start, 4), logPlan(weeks, start, addDays(start, 3))).score, 100, name);
  }
});

test("accountability: the worked example scores 79", () => {
  const p = PROFILES.september;
  const w1 = "2027-05-31"; // build week, then another
  const w2 = addDays(w1, 7);
  const today = addDays(w2, 2);
  const tue1 = addDays(w1, 1);
  const lift = (date: string, key: string, n: number): AcctSet => ({ date, exercise_key: key, set_no: n, weight: 20, unit: "kg", weight_kg: 20, reps: 10, duration_sec: null, light_week: false });
  const fixture = (weeks: Week[]) => {
    const kg = (k: string, d: string) => (d === w2 && k === "bulgarian-split-squat" ? 25 : d === w2 && k === "rdl" ? 18.6 : 20);
    // W1 Mon: everything plus 3 extra curl sets
    const out = logPlan(weeks, w1, w1, { kg });
    out.sets.push(lift(w1, "curl", 4), lift(w1, "curl", 5), lift(w1, "curl", 6));
    // W1 Wed: the run and 14 of 24 sets
    const wed = logPlan(weeks, addDays(w1, 2), addDays(w1, 2));
    out.logs.push(...wed.logs);
    out.sets.push(...wed.sets.slice(0, 14));
    // W1 Fri: 95% of the long run
    out.logs.push({ date: addDays(w1, 4), kind: "run", km: dayOf(weeks, addDays(w1, 4)).blocks[0].km! * 0.95, duration_sec: 3600, pain: {} });
    // W2 Mon: 33 of 36 sets (the last abs line left out), split squat heavier, RDL 7% lighter
    const lastAbs = parseLine(dayOf(weeks, w2).blocks[2].items.at(-1)!)!.exercise.key;
    const mon2 = logPlan(weeks, w2, w2, { kg });
    out.sets.push(...mon2.sets.filter((s) => s.exercise_key !== lastAbs));
    out.logs.push(...mon2.logs);
    // W2 Tue: the run and 3 sets that weren't planned
    out.logs.push(...logPlan(weeks, addDays(w2, 1), addDays(w2, 1)).logs);
    out.sets.push(lift(addDays(w2, 1), "sl-calf-raise", 1), lift(addDays(w2, 1), "sl-calf-raise", 2), lift(addDays(w2, 1), "sl-calf-raise", 3));
    // W2 Wed (today): the run and 9 sets so far
    const wed2 = logPlan(weeks, today, today);
    out.logs.push(...wed2.logs);
    out.sets.push(...wed2.sets.slice(0, 9));
    return out;
  };
  const weeks = generatePlan(p, { skips: [tue1] });
  const r = acct(weeks, today, fixture(weeks), { horizon: w1, skips: [{ date: tue1, createdAt: `${w1}T07:00:00Z` }] });
  assert.equal(r.parts.a, 78.1);
  assert.equal(r.parts.e, 1); // 0.745 from W2, plus W1's curls at (65 − 50) / 30 of their worth
  assert.equal(r.parts.p, 0.5);
  assert.equal(r.parts.d, 0.5);
  assert.equal(r.score, 79);
  assert.equal(r.band, "steady");
  assert.equal(r.weeks[1].pct, 65);
  assert.equal(r.weeks[0].pct, 97);
  assert.deepEqual(r.weeks[1].days.map((c) => c.glyph), ["done", "skipped", "partial", "missed", "done", "rest", "rest"]);
  assert.ok(r.feed.some((f) => f.kind === "set_extra" && f.key === "curl" && f.detail === "Week at 65%: counts in part, in full from 80%"), "W1 is under 80%");
  assert.ok(r.feed.some((f) => f.kind === "exercise_extra" && f.delta === "+3 sets"));
  assert.ok(r.feed.some((f) => f.kind === "weight_down" && f.key === "rdl"));
  assert.ok(r.feed.some((f) => f.kind === "weight_same" && f.tone === "good"));
  // Thursday skipped (after Monday had passed) instead of left unlogged
  const thu = addDays(w1, 3);
  const both = generatePlan(p, { skips: [tue1, thu] });
  const r2 = acct(both, today, fixture(both), { horizon: w1, skips: [{ date: tue1, createdAt: `${w1}T07:00:00Z` }, { date: thu, createdAt: `${thu}T21:00:00Z` }] });
  assert.equal(r2.parts.a, 83.7);
});

test("accountability: the same history scores the same from any profile's start", () => {
  for (const [name, p] of Object.entries(PROFILES)) {
    const scores = [0, 7 * 9, 7 * 52].map((off) => {
      const weeks = generatePlan(shift(p, off));
      const start = weeks[0].start;
      const today = addDays(start, 26);
      return acct(weeks, today, logPlan(weeks, start, addDays(today, -1), { only: (d) => ![0, 7, 14].includes(daysBetween(start, d)) })).score;
    });
    assert.ok(scores[0] != null && scores[0] < 100, `${name}: ${scores}`);
    assert.equal(new Set(scores).size, 1, `${name}: ${scores}`);
  }
});

/* ---------- swap for another day: intensity and day copies ---------- */
const own = (d: Week["days"][number]) => d.blocks.map((b) => b.title);
const fitOf = (a: Week["days"][number], b: Week["days"][number]) => compareDays(dayIntensity(a), dayIntensity(b));

test("intensity: cutback lift days are lighter, build sessions match, long runs grow, every profile", () => {
  for (const [name, p] of Object.entries(PROFILES)) {
    const weeks = generatePlan(p);
    for (const cut of weeks.filter((w) => w.cutback)) {
      const before = weeks[weeks.indexOf(cut) - 1];
      // After weeks around the person's own runs, Monday isn't the same kind of day
      if (before.phase === "own") continue;
      // Monday's legs + pull + core, deloaded to 2 sets: more than the tolerance below the week before
      const fit = fitOf(before.days[0], cut.days[0]);
      assert.equal(fit.reason, "easier", `${name} ${cut.label}: ${fit.ratio}`);
      assert.ok(fit.ratio < 1 - COPY_TOLERANCE, `${name} ${cut.label}`);
    }
    const sessionDays = weeks.filter((w) => w.phase === "build" && !w.cutback).map((w) => w.days[2]).filter((d) => dayIntensity(d).hard);
    assert.ok(sessionDays.length >= 2, name);
    for (const a of sessionDays) for (const b of sessionDays) assert.ok(fitOf(a, b).match, `${name}: ${dayTitle(a)} vs ${dayTitle(b)}`);
    const longs = weeks.flatMap((w) => w.days).filter((d) => d.blocks.length === 1 && d.blocks[0].km).sort((a, b) => a.blocks[0].km! - b.blocks[0].km!);
    for (let i = 1; i < longs.length; i++) assert.ok(dayIntensity(longs[i]).total >= dayIntensity(longs[i - 1]).total, `${name}: ${dayTitle(longs[i])}`);
  }
});

test("intensity: a different kind of day or effort never matches, and credit stays at half or more", () => {
  const weeks = generatePlan(PROFILES.september);
  const wk = weeks.find((w) => w.phase === "build" && !w.cutback && w.days[2].blocks.some(isHard))!;
  const [mon, tue, wed] = wk.days;
  assert.equal(fitOf(mon, tue).reason, "type", "lift day vs run day");
  assert.equal(fitOf(mon, tue).credit, 0.5);
  const easyWed = weeks.find((w) => w.phase === "base" && !w.days[2].blocks.some((b) => b.kind === "test"))!.days[2];
  assert.equal(fitOf(easyWed, wed).reason, "hard", "easy Wednesday vs a session");
  const all = weeks.flatMap((w) => w.days);
  for (const a of all)
    for (const b of all) {
      const f = fitOf(a, b);
      assert.ok(f.credit >= 0.5 && f.credit <= 1, `${a.date} vs ${b.date}`);
      assert.equal(f.match, f.credit === 1);
    }
});

test("day copies: blocks replaced and keyed to the target, follow a move and a skip, every profile", () => {
  for (const [name, p] of Object.entries(PROFILES)) {
    const plain = generatePlan(p);
    const builds = plain.filter((w) => w.phase === "build" && !w.cutback);
    const [a, b] = [builds[0], builds.at(-1)!];
    // Tuesday does the other week's long run
    const copy = { planDate: at(a, 1), source: at(b, 4) };
    const copied = generatePlan(p, { copies: [copy] });
    const tue = weekForDate(copied, a.start)!.days[1];
    assert.deepEqual(own(tue), own(b.days[4]), name);
    assert.ok(tue.blocks.every((x) => x.planDate === at(a, 1)), `${name}: keyed to the target`);
    assert.equal(tue.copy?.from, at(b, 4));
    assert.deepEqual(tue.copy?.replaced.map((x) => x.title), own(a.days[1]));
    assert.equal(tue.copy?.fit.reason, "harder", name);
    // The source keeps its own workout
    assert.deepEqual(own(weekForDate(copied, b.start)!.days[4]), own(b.days[4]));

    // Tuesday moved to Thursday (they trade places): the copy goes with it
    const moved = weekForDate(generatePlan(p, { copies: [copy], moves: moveDay(a, at(a, 1), at(a, 3))! }), a.start)!;
    const thu = moved.days.find((d) => d.movedFrom === at(a, 1))!;
    assert.equal(thu.date, at(a, 3), name);
    assert.deepEqual(own(thu), own(b.days[4]), `${name}: copy follows the move`);

    // Thursday does another week's Wednesday and is skipped: its push work still folds, onto Monday
    const skipped = weekForDate(generatePlan(p, { copies: [{ planDate: at(a, 3), source: at(b, 2) }], skips: [at(a, 3)] }), a.start)!;
    const carry = b.days[2].blocks.filter((x) => x.carry).map((x) => x.title);
    assert.ok(carry.length, name);
    const folded = skipped.days.flatMap((d) => d.blocks.filter((x) => x.foldedFrom === "Thu"));
    assert.deepEqual(folded.map((x) => x.title), carry, `${name}: the copied carry block folds`);
    assert.ok(folded.every((x) => x.planDate === at(a, 3)), name);
  }
});

test("day copies: no chains, and tests, the time trial and the race are never copied or replaced", () => {
  for (const [name, p] of Object.entries(PROFILES)) {
    const plain = generatePlan(p);
    const builds = plain.filter((w) => w.phase === "build" && !w.cutback);
    const [a, b, c] = [builds[0], builds[1], builds.at(-1)!];
    // a Tue ← b Fri and b Fri ← c Fri: a's Tuesday gets b's own long run, not c's
    const w = generatePlan(p, { copies: [{ planDate: at(a, 1), source: at(b, 4) }, { planDate: at(b, 4), source: at(c, 4) }] });
    assert.deepEqual(own(dayForDate(w, at(a, 1))!), own(b.days[4]), name);
    assert.deepEqual(own(dayForDate(w, at(b, 4))!), own(c.days[4]), name);

    const tt = plain.flatMap((x) => x.days).find((d) => d.fixed)!;
    const testDay = plain.flatMap((x) => x.days).find((d) => !d.fixed && d.blocks.some((x) => x.kind === "test"))!;
    for (const copy of [{ planDate: tt.date, source: at(a, 1) }, { planDate: at(a, 1), source: tt.date }, { planDate: testDay.date, source: at(a, 1) }, { planDate: at(a, 1), source: testDay.date }]) {
      const g = generatePlan(p, { copies: [copy] });
      assert.deepEqual(own(dayForDate(g, copy.planDate)!), own(dayForDate(plain, copy.planDate)!), `${name}: ${JSON.stringify(copy)}`);
      assert.equal(dayForDate(g, copy.planDate)!.copy, undefined);
      assert.equal(canCopy(plain, copy.planDate, copy.source, plain[0].start, new Set()), "Tests, the time trial and the race stay as planned.");
    }
  }
});

test("day copies: canCopy refuses past, logged and same days and run-walk clashes", () => {
  for (const [name, p] of Object.entries(PROFILES)) {
    const plain = generatePlan(p);
    const builds = plain.filter((w) => w.phase === "build" && !w.cutback);
    const [a, b] = [builds[0], builds.at(-1)!];
    const before = addDays(a.start, -1);
    assert.equal(canCopy(plain, at(a, 1), at(b, 1), before, new Set()), null, name);
    // The same week is fine too
    assert.equal(canCopy(plain, at(a, 1), at(a, 0), before, new Set()), null, name);
    assert.equal(canCopy(plain, at(a, 1), at(a, 1), before, new Set()), "That's this day's own workout.");
    assert.equal(canCopy(plain, at(a, 1), at(b, 1), at(a, 2), new Set()), "That day has passed.");
    assert.equal(canCopy(plain, at(a, 1), at(b, 1), before, new Set([at(a, 1)])), "Something is already logged that day.");
    assert.equal(canCopy(plain, at(a, 1), "2001-01-01", before, new Set()), "That day isn't in the plan.");
    assert.equal(canCopy(generatePlan(p, { skips: [at(a, 1)] }), at(a, 1), at(b, 1), before, new Set()), "Restore the day first.");
    // A moved day is found by its plan date and judged on the date it's shown on
    const moved = generatePlan(p, { moves: moveDay(a, at(a, 1), at(a, 3))! });
    assert.equal(canCopy(moved, at(a, 1), at(b, 1), at(a, 2), new Set()), null, `${name}: shown on Thursday, still ahead`);
    assert.equal(canCopy(moved, at(a, 1), at(b, 1), before, new Set([at(a, 3)])), "Something is already logged that day.");

    const ret = plain.find((w) => w.phase === "return");
    if (!ret) continue;
    // A run-walk on Monday sits next to Tuesday's
    const runDay = ret.days.find((d) => d.blocks.some((x) => x.kind === "run"))!;
    assert.equal(canCopy(plain, at(ret, 0), runDay.date, addDays(ret.start, -1), new Set()), "Run-walk days can't fall back to back.", name);
    assert.deepEqual(own(dayForDate(generatePlan(p, { copies: [{ planDate: at(ret, 0), source: runDay.date }] }), at(ret, 0))!), own(ret.days[0]), `${name}: ignored by the plan`);
  }
});

test("added workouts: a rest day repeats a plan workout, follows a move, every profile", () => {
  for (const [name, p] of Object.entries(PROFILES)) {
    const plain = generatePlan(p);
    const builds = plain.filter((w) => w.phase === "build" && !w.cutback);
    const [a, b] = [builds[0], builds.at(-1)!];
    const sat = at(a, 5);
    assert.equal(dayForDate(plain, sat), undefined, `${name}: Saturday is a rest day`);
    const add = { planDate: sat, source: at(b, 0) };
    const g = generatePlan(p, { copies: [add] });
    const w = weekForDate(g, a.start)!;
    const day = dayForDate(g, sat)!;
    assert.ok(day?.added, name);
    assert.deepEqual(own(day), own(b.days[0]), name);
    assert.ok(day.blocks.every((x) => x.planDate === sat), `${name}: keyed to Saturday`);
    assert.equal(day.copy?.from, at(b, 0));
    assert.equal(day.skippable, false);
    // The planned days are untouched, and the week is one day longer, in date order
    assert.deepEqual(w.days.filter((d) => !d.added).map(own), a.days.map(own), name);
    assert.deepEqual(w.days.map((d) => d.date), [...w.days.map((d) => d.date)].sort());
    // It moves like any other day, and its plan date keys it
    const moved = dayForDate(generatePlan(p, { copies: [add], moves: moveDay(w, sat, at(a, 6))! }), at(a, 6))!;
    assert.ok(moved.added && moved.movedFrom === sat, name);
    // A copy onto a planned day is still a swap, not an add
    assert.ok(!dayForDate(generatePlan(p, { copies: [{ planDate: at(a, 1), source: at(b, 0) }] }), at(a, 1))!.added);
    // Tests, the time trial and the race are never added
    const testDay = plain.flatMap((x) => x.days).find((d) => d.blocks.some((x) => x.kind === "test"))!;
    assert.equal(dayForDate(generatePlan(p, { copies: [{ planDate: sat, source: testDay.date }] }), sat), undefined, name);
  }
});

test("added workouts: canAdd refuses past, logged, taken and vacated days, tests and run-walk clashes", () => {
  for (const [name, p] of Object.entries(PROFILES)) {
    const plain = generatePlan(p);
    const builds = plain.filter((w) => w.phase === "build" && !w.cutback);
    const [a, b] = [builds[0], builds.at(-1)!];
    const before = addDays(a.start, -1);
    const sat = at(a, 5);
    assert.equal(canAdd(plain, sat, at(b, 0), before, new Set()), null, name);
    // canCopy hands a rest day to canAdd, so the server checks both with one call
    assert.equal(canCopy(plain, sat, at(b, 0), before, new Set()), null, name);
    assert.equal(canAdd(plain, sat, at(b, 0), at(a, 6), new Set()), "That day has passed.");
    assert.equal(canAdd(plain, sat, at(b, 0), before, new Set([sat])), "Something is already logged that day.");
    assert.equal(canAdd(plain, at(a, 1), at(b, 0), before, new Set()), "That day already has a workout.");
    assert.equal(canAdd(plain, "2001-01-06", at(b, 0), before, new Set()), "That day isn't in the plan.");
    const testDay = plain.flatMap((x) => x.days).find((d) => d.blocks.some((x) => x.kind === "test"))!;
    assert.equal(canAdd(plain, sat, testDay.date, before, new Set()), "Tests, the time trial and the race stay as planned.");
    // Friday's workout moved to Saturday: Saturday is taken, and Friday still keys the moved workout
    const moved = generatePlan(p, { moves: moveDay(a, at(a, 4), sat)! });
    assert.equal(canAdd(moved, sat, at(b, 0), before, new Set()), "That day already has a workout.");
    assert.equal(canAdd(moved, at(a, 4), at(b, 0), before, new Set()), "This day's own workout was moved. Move it back to train here.");
    // An added day has no workout of its own to add again
    const added = generatePlan(p, { copies: [{ planDate: sat, source: at(b, 0) }] });
    assert.equal(canAdd(added, at(a, 6), sat, before, new Set()), "That day has no workout of its own.");

    const ret = plain.find((w) => w.phase === "return");
    if (!ret) continue;
    // A run-walk on the rest day after one is refused, and ignored by the plan
    const runDay = ret.days.find((d) => d.blocks.some((x) => x.kind === "run") && !ret.days.some((o) => o.date === addDays(d.date, 1)) && addDays(d.date, 1) < addDays(ret.start, 7));
    if (!runDay) continue;
    const next = addDays(runDay.date, 1);
    assert.equal(canAdd(plain, next, runDay.date, addDays(ret.start, -1), new Set()), "Run-walk days can't fall back to back.", name);
    assert.equal(dayForDate(generatePlan(p, { copies: [{ planDate: next, source: runDay.date }] }), next), undefined, name);
  }
});

test("added workouts: a hard one next to a hard day gets a note", () => {
  const plain = generatePlan(PROFILES.september);
  const a = plain.find((w) => w.phase === "build" && !w.cutback && w.days[4].blocks.some((b) => !!b.km))!;
  // Saturday after Friday's long run, doing the long run again
  assert.match(copyNote(plain, at(a, 5), at(a, 4)) ?? "", /Two hard days in a row/);
  // Sunday, two days later: nothing to say
  assert.equal(copyNote(plain, at(a, 6), at(a, 4)), null);
});

test("day copies: a hard copy into a week with a session gets a note", () => {
  const plain = generatePlan(PROFILES.september);
  const [a, b] = plain.filter((w) => w.phase === "build" && !w.cutback && w.days[2].blocks.some(isHard));
  assert.match(copyNote(plain, at(a, 1), at(b, 2)) ?? "", /already this week's hard session/);
  assert.equal(copyNote(plain, at(a, 2), at(b, 2)), null, "replacing the session itself");
  assert.equal(copyNote(plain, at(a, 1), at(b, 1)), null);
});

test("day copies: swaps on a copied day only apply to exercises it shows", () => {
  for (const [name, p] of Object.entries(PROFILES)) {
    const plain = generatePlan(p);
    const builds = plain.filter((w) => w.phase === "build" && !w.cutback);
    const [a, b] = [builds[0], builds.at(-1)!];
    const monKey = firstLift(a.days[0])!.p.exercise.key;
    // Monday swapped an exercise, then took a run instead: the swap has nothing to apply to
    const ran = applySwaps(generatePlan(p, { copies: [{ planDate: at(a, 0), source: at(b, 1) }] }), [{ planDate: at(a, 0), from: monKey, to: "goblet-squat-abc123" }], lookup);
    assert.equal(findSwap(weekForDate(ran, a.start)!, monKey).length, 0, name);
    // Thursday takes Monday's lifts: a swap keyed to Thursday applies to them
    const key = firstLift(b.days[0])!.p.exercise.key;
    const lifted = applySwaps(generatePlan(p, { copies: [{ planDate: at(a, 3), source: at(b, 0) }] }), [{ planDate: at(a, 3), from: key, to: "goblet-squat-abc123" }], lookup);
    const hit = findSwap(weekForDate(lifted, a.start)!, key);
    assert.equal(hit.length, 1, name);
    assert.equal(hit[0].d.date, at(a, 3));
  }
});

test("accountability: a matched copy done scores like the plan, a mismatched one counts for less", () => {
  for (const [name, p] of Object.entries(PROFILES)) {
    const builds = generatePlan(p).filter((w) => w.phase === "build" && !w.cutback);
    const a = builds.at(-1)!;
    const target = at(a, 1);
    // Only the copied day is in the window, so adherence is its own credit
    const score = (source: string) => {
      const weeks = generatePlan(p, { copies: [{ planDate: target, source }] });
      return acct(weeks, addDays(target, 1), logPlan(weeks, target, target), { horizon: target });
    };
    // Another week's Tuesday within the tolerance: a match
    const tue = builds.filter((w) => w !== a).map((w) => w.days[1]).find((d) => fitOf(a.days[1], d).match);
    assert.ok(tue, name);
    const matched = score(tue!.date);
    assert.equal(matched.parts.a, 100, name);
    const same = matched.feed.find((f) => f.kind === "copied");
    assert.equal(same?.tone, "neutral");
    assert.equal(same?.delta, "same credit");
    // Tuesday's easy run swapped for a lift day: a different type, so half credit
    const lift = score(at(builds[0], 0));
    assert.equal(lift.parts.a, 50, name);
    const bad = lift.feed.find((f) => f.kind === "copied");
    assert.equal(bad?.tone, "bad");
    assert.equal(bad?.delta, "50% credit");
    assert.ok(lift.feed.some((f) => f.kind === "done" && f.date === target), `${name}: all of it was done`);
    // This week's long run on its easy day: harder by more than the tolerance, credit 1 − the gap
    const fit = dayForDate(generatePlan(p, { copies: [{ planDate: target, source: at(a, 4) }] }), target)!.copy!.fit;
    assert.ok(!fit.match && fit.credit < 1, name);
    assert.equal(score(at(a, 4)).parts.a, Math.round(fit.credit * 1000) / 10, name);
    // Not done: a plain miss, nothing more
    const missed = acct(generatePlan(p, { copies: [{ planDate: target, source: at(builds[0], 0) }] }), addDays(a.start, 7), { sets: [], logs: [] }, { horizon: target });
    assert.ok(missed.feed.some((f) => f.kind === "missed" && f.date === target), name);
    assert.ok(!missed.feed.some((f) => f.kind === "copied"), name);
  }
});

test("accountability: an added workout counts as extra work, never as a planned day", () => {
  for (const [name, p] of Object.entries(PROFILES)) {
    const builds = generatePlan(p).filter((w) => w.phase === "build" && !w.cutback);
    const a = builds.at(-1)!;
    const sat = at(a, 5);
    const sun = at(a, 6);
    const plain = generatePlan(p);
    const added = generatePlan(p, { copies: [{ planDate: sat, source: at(builds[0], 0) }] });
    // The whole week done, plus Saturday's added lifts
    const without = acct(plain, sun, logPlan(plain, a.start, sun), { horizon: a.start });
    const withAdd = acct(added, sun, logPlan(added, a.start, sun), { horizon: a.start });
    assert.equal(withAdd.parts.a, without.parts.a, `${name}: adherence unchanged`);
    assert.equal(withAdd.sessions.planned, without.sessions.planned, name);
    assert.ok(withAdd.parts.e > without.parts.e, `${name}: extra work counts`);
    const extra = withAdd.feed.find((f) => f.kind === "exercise_extra" && f.date === sat);
    assert.match(extra?.detail ?? "", /^Added W\d+ Mon's workout$/, name);
    // Not done: no miss
    const skippedIt = acct(added, sun, logPlan(plain, a.start, sun), { horizon: a.start });
    assert.equal(skippedIt.parts.a, without.parts.a, name);
    assert.ok(!skippedIt.feed.some((f) => f.date === sat && f.kind === "missed"), name);
  }
});

test("make-up: a missed day done on a rest day within 7 days gets its credit back, never extra, every profile", () => {
  for (const [name, p] of Object.entries(PROFILES)) {
    const plain = generatePlan(p);
    const a = plain.filter((w) => w.phase === "build" && !w.cutback).at(-1)!;
    const from = addDays(a.start, -14);
    const dates = Array.from({ length: 14 }, (_, i) => addDays(a.start, i));
    const isRest = (d: string) => !plain.some((w) => w.days.some((x) => x.date === d));
    // A rest day with a missed workout it can make up: the newest plan day before it that the rules let it repeat
    const pick = dates.flatMap((rest) => {
      if (!isRest(rest)) return [];
      const src = makeUpCandidates(plain, rest).find((d) => !canAdd(plain, rest, planDateOf(d), from, new Set()));
      return src ? [{ rest, src }] : [];
    })[0];
    assert.ok(pick, `${name}: a rest day with something to make up`);
    const { rest, src } = pick;
    const today = addDays(rest, 2);
    const made = generatePlan(p, { copies: [{ planDate: rest, source: planDateOf(src) }] });
    assert.equal(makeUpSource(made, dayOf(made, rest))?.date, src.date, name);
    assert.equal(makeUpDay(made, dayOf(made, src.date))?.date, rest, name);

    const onTime = logPlan(plain, from, today);
    const without = (h: History, date: string): History => ({ sets: h.sets.filter((s) => s.date !== date), logs: h.logs.filter((l) => l.date !== date) });
    const missed = without(onTime, src.date);
    const madeUp = without(logPlan(made, from, today), src.date);
    const full = acct(plain, today, onTime, { horizon: from });
    const miss = acct(made, today, missed, { horizon: from });
    const back = acct(made, today, madeUp, { horizon: from });
    assert.ok(miss.parts.a < full.parts.a, `${name}: the miss costs`);
    assert.equal(back.parts.a, full.parts.a, `${name}: made up scores like done on time`);
    assert.equal(back.parts.e, full.parts.e, `${name}: and adds nothing extra`);
    assert.equal(back.score, full.score, name);
    assert.ok(back.feed.some((f) => f.date === src.date && f.title === `Made up on ${dowName(rest)}`), name);
    assert.ok(!back.feed.some((f) => f.date === rest && (f.kind === "exercise_extra" || f.kind === "extra_workout")), `${name}: nothing left over on the rest day`);
    assert.ok(!back.feed.some((f) => f.date === src.date && f.kind === "missed"), name);

    // Offered only while it's missed, and only for 7 days
    assert.ok(missedDays(plain, rest, missed.sets, missed.logs).some((d) => d.date === src.date), name);
    assert.ok(!missedDays(plain, rest, onTime.sets, onTime.logs).some((d) => d.date === src.date), `${name}: done days aren't offered`);
    assert.ok(!missedDays(made, rest, missed.sets, missed.logs).some((d) => d.date === src.date), `${name}: not offered twice`);
    assert.ok(makeUpCandidates(plain, rest).every((d) => daysBetween(d.date, rest) >= 1 && daysBetween(d.date, rest) <= MAKEUP_DAYS && !d.fixed), name);
    assert.equal(doneShare(src, onTime.sets, onTime.logs), 1, name);
    assert.equal(doneShare(src, missed.sets, missed.logs), 0, name);

    // Half done on its day, then repeated in full: the day is topped up to full, not left short with a capped extra
    const own = onTime.sets.filter((x) => x.date === src.date);
    const half = own.slice(0, Math.floor(own.length / 2));
    if (half.length) {
      const topped = acct(made, today, merge(madeUp, { sets: half, logs: onTime.logs.filter((l) => l.date === src.date && l.kind === "strength") }), { horizon: from });
      assert.equal(topped.parts.a, full.parts.a, `${name}: a half-done day made up scores like done on time`);
      assert.ok(topped.feed.some((f) => f.date === src.date && f.title === `Made up on ${dowName(rest)}`), name);
    }
    // The day was done on time as well: the repeat is extra work, like any added workout
    const both = acct(made, today, logPlan(made, from, today), { horizon: from });
    assert.equal(both.parts.a, full.parts.a, name);
    assert.ok(!both.feed.some((f) => f.title.startsWith("Made up")), name);
    assert.ok(both.feed.some((f) => f.date === rest && (f.kind === "exercise_extra" || f.kind === "extra_workout")), `${name}: counted as extra`);

    // Older than 7 days: extra work, the miss stays
    const old = plain.flatMap((w) => w.days).filter((d) => daysBetween(d.date, rest) > MAKEUP_DAYS && !d.fixed && !canAdd(plain, rest, planDateOf(d), from, new Set())).at(-1);
    if (old) {
      const late = generatePlan(p, { copies: [{ planDate: rest, source: planDateOf(old) }] });
      assert.equal(makeUpSource(late, dayOf(late, rest)), null, name);
      const r = acct(late, today, without(logPlan(late, from, today), old.date), { horizon: from });
      assert.ok(r.feed.some((f) => f.date === old.date && f.kind === "missed"), `${name}: still missed`);
    }
  }
});

const yoga = (date: string, min = 45, rpe: number | null = null): AcctLog => ({ date, kind: "class", title: "Yoga", km: null, duration_sec: min * 60, pain: {}, rpe });

test("classes: extra work by time and effort on a day off, every profile", () => {
  assert.equal(classU({ duration_sec: 45 * 60, rpe: null }), 20);
  assert.equal(classU({ duration_sec: 90 * 60, rpe: 8 }), 24, "capped at 45 min, hard ×1.2");
  assert.ok(Math.abs(classU({ duration_sec: 30 * 60, rpe: 3 }) - 8) < 1e-9, "two thirds, easy ×0.6");
  assert.ok(countsForDay({ kind: "run" }) && !countsForDay({ kind: "class" }) && !countsForDay({ kind: "check" }) && !countsForDay({ kind: "walk", auto: true }));
  for (const [name, p] of Object.entries(PROFILES)) {
    const weeks = generatePlan(p);
    const builds = weeks.filter((w) => w.phase === "build" && !w.cutback);
    const a = builds.at(-1)!;
    const sat = at(a, 5);
    const sun = at(a, 6);
    const done = logPlan(weeks, a.start, sun);
    const base = acct(weeks, sun, done, { horizon: a.start });
    // A class on a rest day of a kept week: extra, adherence unchanged
    const plus = acct(weeks, sun, merge(done, { sets: [], logs: [yoga(sat)] }), { horizon: a.start });
    assert.equal(plus.parts.a, base.parts.a, name);
    assert.ok(plus.parts.e > base.parts.e, `${name}: a class adds extra`);
    const line = plus.feed.find((f) => f.kind === "extra_workout" && f.date === sat);
    assert.equal(line?.title, "Yoga 45 min");
    assert.equal(line?.delta, "counts extra");
    // A class on a planned day never locks it ("logged" is what stops a move or a swap): see the stand-in test below
    const tue = at(a, 1);
    const onlyClass = { sets: done.sets.filter((s) => s.date !== tue), logs: [...done.logs.filter((l) => l.date !== tue), yoga(tue)] };
    const r = acct(weeks, sun, onlyClass, { horizon: a.start });
    // It stands in for its own day only: never for a missed run on another day (runs can, classes can't)
    assert.ok(!r.feed.some((f) => f.kind === "done_other_day"), name);
    // In a cutback week it's logged but not counted
    const cut = weeks.find((w) => w.cutback && w.phase === "build");
    if (cut) {
      const cs = at(cut, 5);
      const cdone = logPlan(weeks, cut.start, at(cut, 6));
      const c = acct(weeks, at(cut, 6), merge(cdone, { sets: [], logs: [yoga(cs)] }), { horizon: cut.start });
      assert.equal(c.feed.find((f) => f.kind === "extra_workout" && f.date === cs)?.delta, "not counted", name);
    }
  }
});

const without = (h: History, date: string): History => ({ sets: h.sets.filter((s) => s.date !== date && s.plan_date !== date), logs: h.logs.filter((l) => l.date !== date) });
const glyphAt = (r: ReturnType<typeof accountability>, date: string) => r.weeks.flatMap((w) => w.days).find((c) => c.date === date)?.glyph;
const hardClasses = (date: string, n = 4): AcctLog[] => Array.from({ length: n }, () => yoga(date, 60, 8));

test("classes: one done in place of a planned day's workout stands in for it, never for more than the workout, every profile and plan shape", () => {
  for (const [name, p] of Object.entries({ ...PROFILES, ...OPEN_PROFILES })) {
    const weeks = generatePlan(p);
    const a = p.runMode ? weeks[1] : weeks.filter((w) => w.phase === "build" && !w.cutback).at(-1)!;
    const ok = (d: Week["days"][number]) => !d.fixed && !d.blocks.some((b) => b.kind === "test");
    const d = a.days.find((x) => ok(x) && x.blocks.some((b) => b.kind === "legs")) ?? a.days.find(ok)!;
    assert.ok(d && canStandIn(a, d), name);
    // The Monday after, so the day is well behind (the bug: a class logged for a day that has passed)
    const today = addDays(a.start, 7);
    const from = addDays(a.start, -7);
    const done = logPlan(weeks, from, addDays(today, -1));
    const missed = without(done, d.date);
    const plus = (h: History, logs: AcctLog[]): History => merge(h, { sets: [], logs });
    const full = acct(weeks, today, done, { horizon: from });
    const miss = acct(weeks, today, missed, { horizon: from });
    assert.ok(miss.feed.some((f) => f.kind === "missed" && f.date === d.date), name);
    assert.equal(glyphAt(miss, d.date), "missed", name);

    // One 45-minute class: an easy run's worth toward the day, which is no longer missed
    const one = acct(weeks, today, plus(missed, [yoga(d.date)]), { horizon: from });
    assert.ok(!one.feed.some((f) => f.kind === "missed" && f.date === d.date), `${name}: not missed`);
    assert.ok(["done", "partial", "moved", "eased"].includes(glyphAt(one, d.date)!), `${name}: ${glyphAt(one, d.date)}`);
    const line = one.feed.find((f) => f.kind === "stood_in" && f.date === d.date);
    assert.equal(line?.title, "Yoga 45 min instead", name);
    assert.ok(one.parts.a > miss.parts.a && one.parts.a <= full.parts.a, `${name}: ${miss.parts.a} < ${one.parts.a} <= ${full.parts.a}`);
    assert.ok(!one.feed.some((f) => f.kind === "sets_short" && f.date === d.date), `${name}: the sets it stood in for aren't listed as short`);

    // More class than the workout asked for: the day is done, never more than done, and only the rest is extra
    const lots = acct(weeks, today, plus(missed, hardClasses(d.date)), { horizon: from });
    assert.equal(lots.parts.a, full.parts.a, `${name}: capped at the day's plan`);
    assert.equal(glyphAt(lots, d.date), glyphAt(full, d.date), name);
    assert.equal(lots.feed.find((f) => f.kind === "stood_in" && f.date === d.date)?.delta, "full credit", name);
    assert.ok(lots.feed.some((f) => f.kind === "extra_workout" && f.date === d.date), `${name}: what's left over is extra`);
    assert.ok(lots.extra.workouts <= miss.extra.workouts + 4 && lots.extra.workouts >= miss.extra.workouts + 2, `${name}: a class used up whole isn't an extra workout too`);

    // The workout was done as well: the class is plain extra work, as before
    const both = acct(weeks, today, plus(done, [yoga(d.date)]), { horizon: from });
    assert.equal(both.parts.a, full.parts.a, name);
    assert.ok(!both.feed.some((f) => f.kind === "stood_in"), name);
    assert.equal(both.feed.find((f) => f.kind === "extra_workout" && f.date === d.date)?.title, "Yoga 45 min", name);

    // A day frozen by a snapshot (something else was logged on it) scores the same
    const frozen = applySnapshots(weeks, [{ planDate: d.date, blocks: snapshotOf(d) }], today);
    assert.ok(dayOf(frozen, d.date).frozen, name);
    assert.equal(acct(frozen, today, plus(missed, [yoga(d.date)]), { horizon: from }).parts.a, one.parts.a, `${name}: frozen day`);

    // Nowhere else is it missed: the lists, "Make up a missed workout", consistency
    const logs = [...missed.logs, yoga(d.date)];
    assert.deepEqual([...standInDays(weeks, logs).keys()], [d.date], name);
    assert.ok(doneShare(d, missed.sets, logs, true) > 0 && doneShare(d, missed.sets, logs) === 0, name);
    const rest = addDays(d.date, 3);
    if (makeUpCandidates(weeks, rest).some((x) => x.date === d.date)) {
      assert.ok(missedDays(weeks, rest, missed.sets, missed.logs).some((x) => x.date === d.date), name);
      assert.ok(!missedDays(weeks, rest, missed.sets, [...missed.logs, ...hardClasses(d.date)]).some((x) => x.date === d.date), `${name}: nothing to make up`);
    }
    const active = new Set([...missed.sets.map((x) => x.plan_date ?? x.date), ...missed.logs.filter(countsForDay).map((l) => l.date)]);
    const short = consistency(weeks, active, today)!;
    const kept = consistency(weeks, new Set([...active, ...standInDays(weeks, logs).keys()]), today)!;
    assert.equal(short.done, short.planned - 1, name);
    assert.equal(kept.done, kept.planned, `${name}: counts as a session done`);
  }
});

test("classes: never stand in for a test, the time trial or the race, or in the weeks where the plan wants less, every profile", () => {
  for (const [name, p] of Object.entries(PROFILES)) {
    const weeks = generatePlan(p);
    const cases = [
      ...weeks.flatMap((w) => w.days.filter((d) => d.blocks.some((b) => b.kind === "test")).map((d) => ({ w, d }))).slice(0, 2),
      ...weeks.flatMap((w) => w.days.filter((d) => d.fixed).map((d) => ({ w, d }))),
      ...weeks.filter((w) => ["tt", "taper", "race"].includes(w.phase)).flatMap((w) => w.days.filter((d) => !d.fixed).slice(0, 1).map((d) => ({ w, d }))),
    ];
    assert.ok(cases.some((c) => c.d.fixed) && cases.some((c) => !c.d.fixed), name);
    for (const { w, d } of cases) {
      assert.ok(!canStandIn(w, d), `${name} ${d.date}`);
      const today = addDays(w.start, 7);
      const from = addDays(w.start, -7);
      const missed = without(logPlan(weeks, from, addDays(today, -1)), d.date);
      const classes = hardClasses(d.date);
      const r = acct(weeks, today, merge(missed, { sets: [], logs: classes }), { horizon: from });
      assert.equal(r.parts.a, acct(weeks, today, missed, { horizon: from }).parts.a, `${name} ${d.date}: no credit`);
      // (the plan's last day is "not logged yet" the day after: still open, not done)
      assert.ok(["missed", "grace"].includes(glyphAt(r, d.date)!) && !r.feed.some((f) => f.kind === "stood_in"), `${name} ${d.date}: still missed`);
      assert.equal(standInDays(weeks, classes).size, 0, name);
      assert.equal(doneShare(d, missed.sets, [...missed.logs, ...classes]), 0, name);
    }
  }
});

test("skips: today's isn't charged until the day is over, and a class done instead gets the half it counts for back, every profile", () => {
  for (const [name, p] of Object.entries(PROFILES)) {
    const plain = generatePlan(p);
    const a = plain.filter((w) => w.phase === "build" && !w.cutback).at(-1)!;
    const d = a.days.find((x) => x.skippable && x.date > a.start && !x.blocks.some((b) => b.kind === "test"))!;
    const from = addDays(a.start, -14);
    const weeks = generatePlan(p, { skips: [d.date] });
    const skips = [{ date: d.date, createdAt: d.date }];
    const data = logPlan(weeks, from, addDays(d.date, -1));
    // The day it's made: nothing is taken off
    const onDay = acct(weeks, d.date, data, { horizon: from, skips });
    assert.equal(onDay.parts.a, 100, name);
    assert.equal(glyphAt(onDay, d.date), "skipped", name);
    // The day after: it counts half, with nothing done
    const next = addDays(d.date, 1);
    const after = acct(weeks, next, data, { horizon: from, skips });
    assert.ok(after.parts.a < 100, name);
    assert.equal(after.feed.find((f) => f.kind === "skipped" && f.date === d.date)?.delta, "half credit", name);
    // A class that day stands in for it, up to that half and never past it
    const some = acct(weeks, next, merge(data, { sets: [], logs: [yoga(d.date, 20, 3)] }), { horizon: from, skips });
    assert.ok(some.parts.a > after.parts.a && some.parts.a < 100, `${name}: ${after.parts.a} < ${some.parts.a} < 100`);
    const all = acct(weeks, next, merge(data, { sets: [], logs: hardClasses(d.date) }), { horizon: from, skips });
    assert.equal(all.parts.a, 100, `${name}: credit back`);
    assert.equal(all.feed.find((f) => f.kind === "stood_in" && f.date === d.date)?.delta, "credit back", name);
    assert.equal(glyphAt(all, d.date), "skipped", name);
    // Restored the same day: exactly as if it had never been skipped
    assert.deepEqual(acct(plain, d.date, data, { horizon: from }).parts, acct(generatePlan(p, { skips: [] }), d.date, data, { horizon: from, skips: [] }).parts, name);
  }
});

test("skips: a skipped day stays where it is, so a skip is never left on a day with nothing to restore, every profile", () => {
  for (const [name, p] of Object.entries(PROFILES)) {
    const plain = generatePlan(p);
    const a = plain.filter((w) => w.phase === "build" && !w.cutback).at(-1)!;
    const tue = at(a, 1);
    const sat = at(a, 5);
    assert.ok(moveDay(a, tue, sat), `${name}: it can move while it isn't skipped`);
    const w = weekForDate(generatePlan(p, { skips: [tue] }), a.start)!;
    assert.ok(dayOf([w], tue).skipped, name);
    assert.equal(moveDay(w, tue, sat), null, `${name}: not moved while skipped`);
    assert.equal(moveDay(w, at(a, 2), tue), null, `${name}: nothing trades places with it`);
    assert.equal(catchUp(w, a.start, tue), null, `${name}: no catch-up onto a skipped today`);
    assert.ok(moveDay(w, at(a, 2), sat), `${name}: the other days still move`);
    // A skip saved for a date with no workout (left by an older build) changes nothing
    assert.deepEqual(generatePlan(p, { skips: [sat] }), plain, name);
  }
});

test("stats: strength index moves with weight or reps, not with how much is logged", () => {
  const s = (date: string, key: string, kg: number, reps: number, light = false): SetLike => ({ date, exercise_key: key, set_no: 1, weight: kg, unit: "kg", weight_kg: kg, reps, duration_sec: null, light_week: light });
  const flat = strengthIndex([s("2026-11-02", "rdl", 40, 8), s("2026-11-09", "rdl", 40, 8), s("2026-11-10", "rdl", 40, 8), s("2026-11-12", "rdl", 40, 8)], ["rdl"]);
  assert.equal(Math.round(flat.get("2026-11-09")!), 100, "three sessions in a week at the same weight is not progress");
  const reps = strengthIndex([s("2026-11-02", "rdl", 40, 8), s("2026-11-09", "rdl", 40, 12)], ["rdl"]);
  assert.ok(reps.get("2026-11-09")! > 105, "more reps at the same weight counts");
  // A new exercise starts level; a light week is left out rather than read as a drop
  const mixed = strengthIndex([s("2026-11-02", "rdl", 40, 8), s("2026-11-09", "rdl", 30, 8, true), s("2026-11-09", "db-ohp", 10, 10), s("2026-11-16", "rdl", 44, 8), s("2026-11-16", "db-ohp", 10, 10)], ["rdl", "db-ohp"]);
  assert.equal(Math.round(mixed.get("2026-11-09")!), 100);
  assert.equal(Math.round(mixed.get("2026-11-16")!), 105, "one of two lifts up 10% is about 5% overall");
  assert.deepEqual(strengthSeries(sessions([s("2026-11-02", "rdl", 40, 8), s("2026-11-09", "rdl", 30, 8, true)], "rdl")).map((p) => p.date), ["2026-11-02"]);
});

test("stats: bests per week and the pace needed for the goal", () => {
  const s = (date: string, kg: number, reps: number): SetLike => ({ date, exercise_key: "rdl", set_no: 1, weight: kg, unit: "kg", weight_kg: kg, reps, duration_sec: null, light_week: false });
  const run = (date: string, km: number, kind = "run", duration_sec: number | null = null) => ({ date, kind, km, duration_sec });
  const b = bestsByWeek([s("2026-11-02", 40, 8), s("2026-11-09", 42.5, 8), s("2026-11-16", 42.5, 8)], [run("2026-11-03", 5), run("2026-11-10", 6), run("2026-11-11", 5, "test", 1800), run("2026-11-18", 5, "test", 1750)]);
  assert.equal(b.get("2026-11-02"), undefined, "first sessions have nothing to beat");
  assert.equal(b.get("2026-11-09"), 2, "heavier lift + longest run");
  assert.equal(b.get("2026-11-16"), 1, "faster 5K only: the same weight again is no best");
  assert.equal(fiveKEquivalent(run("2026-11-11", 10, "test", 3700))! < 1850, true);
  const course = { start: "2026-11-02", target: "2026-12-28", startSec: 2100, goalSec: 1800 };
  assert.equal(paceNeeded(course, "2026-11-30"), 1950);
  assert.equal(paceNeeded(course, "2027-02-01"), 1800, "flat after the target day");
  assert.equal(mondaysBetween("2026-11-04", "2026-11-17").length, 3);
});

/** Every rule a week around the person's own runs must keep, whatever the run days are */
function checkOwnWeeks(name: string, allRuns: OwnRun[], weeks: Week[], since: string | null = null) {
  // Days before the switch are the plan's own and follow its rules, not these
  const runs = allRuns.filter((r) => !since || r.date >= since);
  const runOn = new Map(runs.map((r) => [r.date, r]));
  const days = weeks.filter((w) => w.phase === "own").flatMap((w) => w.days).filter((d) => !since || d.date >= since);
  for (const r of runs) {
    const d = days.find((x) => x.date === r.date);
    assert.ok(d, `${name}: ${r.date} run missing`);
    assert.equal(d.blocks[0].title, r.title, `${name}: ${r.date} run comes first, unchanged`);
    assert.equal(d.blocks[0].km ?? d.blocks[0].dist ?? r.km, r.km);
    const rest = d.blocks.slice(1);
    if (r.race) assert.ok(d.fixed && !rest.length && d.blocks[0].kind === "test", `${name}: race day carries nothing else`);
    else if (r.km >= LONG_KM) assert.ok(rest.every((b) => b.kind === "abs"), `${name}: ${r.date} ${r.km} km gets abs only, has ${rest.map((b) => b.title)}`);
    else assert.ok(rest.every((b) => b.kind === "abs" || (b.kind === "legs" && !ownHard(r))), `${name}: ${r.date} short run`);
  }
  for (const d of days) {
    const legs = d.blocks.some((b) => b.kind === "legs");
    if (legs) assert.ok(!runOn.has(addDays(d.date, 1)), `${name}: legs on ${d.date}, the day before a run`);
    for (const r of runs.filter((x) => x.race)) {
      const n = daysBetween(d.date, r.date);
      if (legs) assert.ok(n > 3 || n < -1, `${name}: legs ${n} days before the race`);
      if (n === 1) assert.ok(d.blocks.every((b) => b.kind === "run"), `${name}: nothing but a run the day before the race`);
      if (n >= 1 && n <= 3) assert.ok(d.blocks.filter((b) => b.kind !== "run").every((b) => b.light), `${name}: light before the race`);
    }
    assert.ok(d.blocks.every((b) => b.planDate === d.date && !b.carry));
  }
  const legDays = days.filter((d) => d.blocks.some((b) => b.kind === "legs")).map((d) => d.date);
  for (let i = 1; i < legDays.length; i++) assert.ok(daysBetween(legDays[i - 1], legDays[i]) >= 2, `${name}: legs on ${legDays[i - 1]} and ${legDays[i]}`);
  const upperDays = days.filter((d) => d.blocks.some((b) => b.kind === "upper"));
  for (const d of upperDays) assert.ok(d.blocks.every((b) => b.kind === "upper"), `${name}: upper on ${d.date} has a day of its own`);
  for (let i = 1; i < upperDays.length; i++) {
    assert.ok(daysBetween(upperDays[i - 1].date, upperDays[i].date) >= 2, `${name}: upper on ${upperDays[i - 1].date} and ${upperDays[i].date}`);
    assert.notEqual(upperDays[i].blocks[0].title, upperDays[i - 1].blocks[0].title, `${name}: A and B take turns (${upperDays[i].date})`);
  }
  for (const w of weeks.filter((x) => x.phase === "own" && (!since || x.start >= since))) {
    const ran = runs.filter((r) => r.date >= w.start && r.date < addDays(w.start, 7)).length;
    assert.ok(w.days.length <= Math.max(6, ran), `${name} ${w.label}: lifting never takes the last rest day`);
    assert.ok(w.days.filter((d) => d.blocks.some((b) => b.kind === "upper")).length <= 2, `${name} ${w.label}: upper twice at most`);
    const legs = w.days.flatMap((d) => d.blocks.filter((b) => b.kind === "legs"));
    assert.ok(legs.filter((b) => b.title === LEGS.short.title).length <= 1 && legs.filter((b) => b.title !== LEGS.short.title).length <= 1, `${name} ${w.label}: one full leg day, one short at most`);
  }
}

test("own runs: the lifting goes around them, and the weeks outside are untouched", () => {
  const p = PROFILES.ownRuns;
  const { ownRuns: _o, ...bare } = p;
  const weeks = generatePlan(p);
  const plain = generatePlan(bare);
  checkOwnWeeks("ownRuns", OWN_RUNS, weeks);
  const mine = weeks.filter((w) => w.phase === "own");
  assert.deepEqual([mine[0].start, mine.at(-1)!.start, mine.length], ["2026-11-16", "2027-01-11", 9]);
  for (const w of weeks.filter((x) => x.phase !== "own")) assert.deepEqual(w, plain.find((x) => x.start === w.start), `${w.label} changed`);
  // 5 or 6 training days, legs at least once and upper twice every week of this calendar
  for (const w of mine) {
    assert.ok(w.days.length >= 5, `${w.label}: ${w.days.length} days`);
    assert.ok(w.days.some((d) => d.blocks.some((b) => b.kind === "legs")), `${w.label}: no legs`);
    assert.equal(w.days.filter((d) => d.blocks.some((b) => b.kind === "upper")).length, 2, `${w.label}: upper`);
  }
  const titles = (date: string) => dayForDate(weeks, date)?.blocks.map((b) => b.title + (b.light ? " (light)" : "")) ?? [];
  assert.deepEqual(titles("2026-11-16"), ["5km Easy Run", "Legs: short (after your run)"]);
  assert.deepEqual(titles("2026-11-17"), ["Upper A: chest + back"]);
  assert.deepEqual(titles("2026-11-19"), ["Legs: strength"], "legs have the day to themselves");
  assert.deepEqual(titles("2026-11-20"), [], "rest before the hard run");
  assert.deepEqual(titles("2026-11-22"), ["Upper B: shoulders + arms"]);
  assert.deepEqual(titles("2026-12-04"), ["Upper B: shoulders + arms"], "Friday when the weekend is two easy runs");
  assert.deepEqual(titles("2026-12-31"), ["Legs: strength (light)"], "legs ease off a week out");
  // Depth: each upper session is 8 exercises in 4 supersets, and a week gives chest and back 10+ direct sets
  for (const d of ["2026-11-17", "2026-11-22"]) {
    const day = dayForDate(weeks, d)!;
    assert.equal(dayExercises(day).length, 8, d);
    assert.equal(dayGroups(daySlots(day), daySupersets(day, [])).length, 4, d);
  }
  assert.deepEqual(titles("2027-01-05"), [], "rest the day before the race");
  assert.deepEqual(titles("2027-01-13"), ["5.5km Long Run", "Abs"], "exactly 5.5 km counts as long");
  // Hard and long are what the list says, not what the title looks like
  assert.equal(isHard(dayForDate(weeks, "2026-11-16")!.blocks[0]), false);
  assert.equal(isHard(dayForDate(weeks, "2026-11-21")!.blocks[0]), true);
  assert.equal(weekLongRunKm(weekForDate(weeks, "2026-12-21")!), 10);
  // Switched to on a Thursday: Monday to Wednesday stay the plan's own, the rest follows the runs, and so does every week after
  const late = generatePlan(PROFILES.ownRunsFrom);
  checkOwnWeeks("ownRunsFrom", OWN_RUNS, late, "2026-11-19");
  const cut = weekForDate(late, "2026-11-19")!;
  assert.deepEqual(cut.days.filter((d) => d.date < "2026-11-19"), weekForDate(plain, "2026-11-19")!.days.filter((d) => d.date < "2026-11-19"));
  assert.deepEqual(cut.days.filter((d) => d.date >= "2026-11-19"), weekForDate(weeks, "2026-11-19")!.days.filter((d) => d.date >= "2026-11-19"));
  for (const w of late.filter((x) => x.start > "2026-11-19" || x.start < "2026-11-16")) assert.deepEqual(w, weeks.find((x) => x.start === w.start), `${w.label}`);
  // A switch date after the whole list leaves the plan as it was
  assert.deepEqual(generatePlan({ ...p, ownRunsFrom: "2027-02-01" }).filter((w) => w.start <= "2027-01-11"), plain.filter((w) => w.start <= "2027-01-11"));
  // Skips, moves and logging by distance work as on any other week
  const skipped = generatePlan(p, { skips: ["2026-11-17"], moves: [{ from: "2026-11-19", to: "2026-11-20" }] });
  assert.ok(dayForDate(skipped, "2026-11-17")!.skipped);
  assert.equal(dayForDate(skipped, "2026-11-20")!.movedFrom, "2026-11-19");
  assert.equal(runCredit(dayForDate(weeks, "2026-11-16")!.blocks[0], 20, [{ km: 2.5, duration_sec: 900 } as AcctLog]).short, "2.5 of 5 km");
});

test("own runs: any calendar keeps the rules, every profile", () => {
  const calendars: Record<string, string> = {
    tueThuSun: "2027-02-02, 5, Easy\n2027-02-04, 8, Tempo, hard\n2027-02-07, 12, Long Run\n2027-02-09, 4, Easy\n2027-02-11, 6, Intervals, hard\n2027-02-14, 5, 5K Race, race",
    daily: [1, 2, 3, 4, 5, 6, 7].map((d) => `2027-02-0${d}, ${d % 2 ? 4 : 9}, Run`).join("\n"),
    oneRun: "2027-02-03, 3, Easy Run\n2027-02-17, 3, Easy Run",
  };
  for (const [cal, text] of Object.entries(calendars)) {
    const runs = parseOwnRuns(text).runs;
    for (const [name, p] of Object.entries(PROFILES)) {
      const weeks = generatePlan({ ...p, ownRuns: runs });
      // The plan's own time trial or race inside these weeks stays put
      const kept = weeks.flatMap((w) => w.days).filter((d) => d.fixed && !runs.some((r) => r.date === d.date));
      assert.equal(kept.length, generatePlan({ ...p, ownRuns: null }).flatMap((w) => w.days).filter((d) => d.fixed).length, `${cal} ${name}`);
      checkOwnWeeks(`${cal} ${name}`, runs.filter((r) => weeks.some((w) => w.phase === "own" && r.date >= w.start && r.date < addDays(w.start, 7))), weeks);
    }
  }
});

test("own runs: the list is read from Settings text and cleaned", () => {
  const { runs, bad } = parseOwnRuns("2026-11-16, 5 km, Easy Run\n\n2026-11-21, 5, Rolling 300s\nnext tuesday, 5\n2026-11-16, 9, Duplicate\n2026-11-18, 0, Nothing");
  assert.deepEqual(bad, ["next tuesday, 5", "2026-11-18, 0, Nothing"]);
  assert.deepEqual(runs.map((r) => [r.date, r.km, r.title]), [["2026-11-16", 5, "Easy Run"], ["2026-11-21", 5, "Rolling 300s"]]);
  assert.equal(ownHard(runs[0]), false);
  assert.equal(ownHard(runs[1]), true, "read from the title when not said");
  assert.deepEqual(parseOwnRuns(formatOwnRuns(OWN_RUNS)).runs, OWN_RUNS);
  assert.deepEqual(cleanOwnRuns([{ date: "2026-11-16", km: "5" }, { date: "nope", km: 5 }, null, 7]), [{ date: "2026-11-16", km: 5, title: "5 km run" }]);
  assert.deepEqual(cleanOwnRuns(undefined), []);
  assert.equal(ownWeeks([], ["2026-11-16"]).get("2026-11-16")!.filter((d) => d.blocks.some((b) => b.kind === "legs")).length, 2, "a week with no runs still lifts");
});

test("nothing is written for one person: no place in a title, no run in a lifting-only plan, knee wording only for a knee", () => {
  const blocksOf = (p: PlanSettings) => generatePlan(p, { until: planUntil("2027-06-16") }).flatMap((w) => w.days.flatMap((d) => d.blocks));
  for (const [name, p] of Object.entries({ ...PROFILES, ...OPEN_PROFILES })) {
    for (const b of blocksOf(p)) {
      assert.doesNotMatch(b.title, /gym|home|condo/i, `${name}: ${b.title}`);
      assert.doesNotMatch(`${b.note ?? ""} ${b.items.join(" ")}`, /condo|at home|the gym|dumbbells only/i, `${name}: ${b.note}`);
      if (p.runMode === "none") assert.doesNotMatch(`${b.title} ${b.note ?? ""}`, /\brun\b/i, `${name}: ${b.title}: ${b.note}`);
      if (p.runMode && p.runMode !== "program") assert.doesNotMatch(b.note ?? "", /long run|hard run|key run/i, `${name}: ${b.note}`);
      // Nobody here but a profile tracking a knee reads about knees, hamstrings or stairs
      if (!p.painAreas?.some((a) => /knee/i.test(a))) assert.doesNotMatch(b.note ?? "", /knee|hamstring|stairs/i, `${name}: ${b.note}`);
    }
  }
  // Days saved under the old titles read like the plan does now
  assert.equal(plainTitle("Legs: protect (gym)"), "Legs: protect A");
  assert.equal(plainTitle("Legs: rebuild (home)"), "Legs: rebuild B");
  assert.equal(plainTitle("Legs: strength (gym) (light)"), "Legs: strength (light)");
  assert.equal(plainTitle("Abs (condo)"), "Abs");
  assert.equal(plainTitle("Upper: pull"), "Upper: pull");
  assert.equal(cleanBlocks([{ kind: "upper", title: "Upper: push (home)", items: ["Push-ups, 3×10"] }])![0].title, "Upper: push");
  assert.equal(cleanBlocks([{ kind: "run", title: "Loop (home)", items: ["Easy"] }])![0].title, "Loop (home)", "a run's own name is left alone");
  // The pain warning only talks about a hard run to someone whose plan has them
  const sore = [{ date: "2027-06-15", kind: "check", pain: { shoulder: 5 } }];
  assert.match(painWarnings(sore, "2027-06-16")[0].message, /hard run/);
  assert.doesNotMatch(painWarnings(sore, "2027-06-16", false)[0].message, /run/);
});
