import { test } from "node:test";
import assert from "node:assert/strict";
import { generatePlan, type PlanSettings } from "./generate.ts";
import { addDays, mondayOf } from "./dates.ts";
import { ASK_DAYS, daysAway, unlogged, visitFor } from "./catchup.ts";

// One of each plan shape: the 5K program, lifting only on chosen days, lifting with easy runs
const SHAPES: Record<string, PlanSettings> = {
  program: { startDate: "2027-05-03", returningFromInjury: false, timeTrialDate: "2027-09-17", current5kSec: 1980, goal5kSec: 1740 },
  lift3: { startDate: "2027-03-01", returningFromInjury: false, runMode: "none", trainDays: [1, 3, 5] },
  easy4: { startDate: "2027-03-01", returningFromInjury: false, runMode: "easy", trainDays: [0, 2, 3, 5] },
};

test("catch-up: a visit remembers the last day the app was open, once a day", () => {
  assert.deepEqual(visitFor(null, "2027-06-10"), { day: "2027-06-10", since: null, asked: false, passed: [] });
  // Opened again the same day: the same visit, the question isn't put twice
  assert.deepEqual(visitFor({ day: "2027-06-10", since: "2027-06-07", asked: true, passed: ["2027-06-08", "x" as never] }, "2027-06-10"), { day: "2027-06-10", since: "2027-06-07", asked: true, passed: ["2027-06-08"] });
  // A new day: the last one becomes "since"
  const v = visitFor({ day: "2027-06-07", since: "2027-06-01", asked: true, passed: ["2027-06-04"] }, "2027-06-10");
  assert.deepEqual(v, { day: "2027-06-10", since: "2027-06-07", asked: false, passed: [] });
  assert.equal(daysAway(v), 2);
  assert.equal(daysAway(visitFor({ day: "2027-06-09" }, "2027-06-10")), 0);
  // A stored day ahead of today (clock or time zone moved) or junk is ignored
  assert.equal(visitFor({ day: "2027-06-12" }, "2027-06-10").since, null);
  assert.equal(visitFor({ day: "nope" as never }, "2027-06-10").since, null);
});

test("catch-up: asks about unlogged workouts since the last visit, every plan shape", () => {
  for (const [name, settings] of Object.entries(SHAPES)) {
    // The Thursday of the plan's fourth week
    const today = addDays(settings.startDate, 24);
    const weeks = generatePlan(settings, { until: addDays(today, 28) });
    const days = weeks.flatMap((w) => w.days).filter((d) => d.blocks.length && !d.skipped);
    const planned = (from: string, to: string) => days.filter((d) => d.date >= from && d.date <= to).map((d) => d.date);
    const yesterday = addDays(today, -1);
    const ask = (o: { since: string | null; done?: string[]; from?: string | null }) => unlogged({ weeks, today, done: new Set(o.done ?? []), since: o.since, from: o.from }).map((d) => d.date);

    // Open yesterday, or never on this phone: only yesterday
    assert.deepEqual(ask({ since: yesterday }), planned(yesterday, yesterday), name);
    assert.deepEqual(ask({ since: null }), planned(yesterday, yesterday), name);
    // Away since Monday: every planned day from then to yesterday, oldest first, never today
    const monday = mondayOf(today);
    assert.deepEqual(ask({ since: monday }), planned(monday, yesterday), name);
    assert.ok(ask({ since: monday }).length > 0, `${name}: something was planned`);
    assert.ok(!ask({ since: monday }).includes(today), name);
    // Away for a month: no further back than ASK_DAYS
    assert.deepEqual(ask({ since: addDays(today, -30) }), planned(addDays(today, -ASK_DAYS), yesterday), name);
    // Logged days are left out
    const all = planned(monday, yesterday);
    assert.deepEqual(ask({ since: monday, done: [all[0]] }), all.slice(1), name);
    assert.deepEqual(ask({ since: monday, done: all }), [], name);
    // Nothing before the person's first use
    assert.deepEqual(ask({ since: addDays(today, -30), from: yesterday }), planned(yesterday, yesterday), name);
    assert.deepEqual(ask({ since: addDays(today, -30), from: today }), [], name);
  }
});

test("catch-up: skipped days and rest days are never asked about", () => {
  const settings = SHAPES.lift3;
  const today = addDays(settings.startDate, 24);
  const monday = mondayOf(today);
  const plain = generatePlan(settings, { until: addDays(today, 28) });
  const first = unlogged({ weeks: plain, today, done: new Set(), since: monday })[0].date;
  const weeks = generatePlan(settings, { until: addDays(today, 28), skips: [first] });
  const dates = unlogged({ weeks, today, done: new Set(), since: monday }).map((d) => d.date);
  assert.ok(!dates.includes(first));
  // lift3 trains Tue, Thu, Sat: Monday and Wednesday are rest days
  assert.ok(!dates.includes(monday) && !dates.includes(addDays(monday, 2)));
});
