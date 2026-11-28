// "Did you train and forget to log it?": which past workouts to ask about when the app is opened.
// The question covers the days since the app was last open, never further back than ASK_DAYS, and never a day
// before the person's first use. Pure, so the same answer comes out on every screen.

import { addDays, daysBetween, type ISODate } from "./dates.ts";
import { makeUpDay, type Day, type Week } from "./generate.ts";

/** How far back the question goes: the same week a missed workout can still be made up in */
export const ASK_DAYS = 7;

/** A visit to the app on one day: when it was last open before, and whether the question was already put */
export interface Visit {
  day: ISODate;
  /** The last day the app was open before `day`; null on a phone that hasn't opened it before */
  since: ISODate | null;
  asked: boolean;
  /** Days answered "leave it as missed" on this visit: not asked about again today */
  passed: ISODate[];
}

/** Today's visit, from what the phone remembered of the last one */
export function visitFor(stored: Partial<Visit> | null | undefined, today: ISODate): Visit {
  const ok = (d: unknown): d is ISODate => typeof d === "string" && /^\d{4}-\d{2}-\d{2}$/.test(d);
  if (stored && stored.day === today) return { day: today, since: ok(stored.since) ? stored.since : null, asked: !!stored.asked, passed: Array.isArray(stored.passed) ? stored.passed.filter(ok) : [] };
  // A clock set back, or a time zone change, can leave a "last open" day ahead of today: treat it as not known
  return { day: today, since: stored && ok(stored.day) && stored.day < today ? stored.day : null, asked: false, passed: [] };
}

/** Whole days the app wasn't opened before today (0 when it was open yesterday, or was never open on this phone) */
export const daysAway = (v: Visit): number => (v.since ? Math.max(0, daysBetween(v.since, v.day) - 1) : 0);

/**
 * The planned workouts with nothing logged, from the last visit to yesterday, oldest first.
 * `done` holds every date with something logged that answers for its day. `from` is the first day that counts
 * for this person (the Score's horizon): nothing before it is asked about.
 */
export function unlogged(o: { weeks: Week[]; today: ISODate; done: Set<ISODate>; since: ISODate | null; from?: ISODate | null }): Day[] {
  const yesterday = addDays(o.today, -1);
  let start = o.since && o.since < o.today ? o.since : yesterday;
  const floor = addDays(o.today, -ASK_DAYS);
  if (start < floor) start = floor;
  if (o.from && start < o.from) start = o.from;
  return o.weeks
    .flatMap((w) => w.days)
    .filter((d) => d.date >= start && d.date <= yesterday && !d.skipped && !d.added && d.blocks.length > 0 && !o.done.has(d.date) && !makeUpDay(o.weeks, d))
    .sort((a, b) => (a.date < b.date ? -1 : 1));
}
