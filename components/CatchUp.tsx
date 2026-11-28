"use client";

// "Did you train and forget to log it?" The first time the app is opened on a day, any planned workout with
// nothing logged since it was last open (lib/plan/catchup.ts) is asked about, one at a time:
//   Yes, I did it         -> the Log form for that day
//   I did something else  -> the class sheet for that day
//   No, I missed it       -> do it today, skip it, or leave it
// The sheet opens by itself once a day; after that a card on Today brings it back. When the phone last had the
// app open is kept on the phone (`wf-visit:<user>`), since only the phone knows.

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { canAdd, catchUp, dayForDate, planDateOf, weekForDate, MAKEUP_DAYS, type Day, type Week } from "@/lib/plan/generate.ts";
import { addDays, daysBetween, dowName, fmtShort, type ISODate } from "@/lib/plan/dates.ts";
import { daysAway, unlogged, visitFor, type Visit } from "@/lib/plan/catchup.ts";
import { standInDays } from "@/lib/plan/accountability.ts";
import type { LogRow } from "@/lib/types";
import { ClassSheet } from "./ClassSheet";
import { useCopy, useMissed } from "./CopySheet";
import { useDates } from "./DateLabels";
import type { OnMoves } from "./DayCard";
import { peekGoto } from "./RestTimer";
import { useDayTitle } from "./Units";

/** When this phone last had the app open, and what was answered today */
function useVisit(userId: string, today: ISODate) {
  const key = `wf-visit:${userId}`;
  const [visit, setVisit] = useState<Visit | null>(null);
  useEffect(() => {
    let stored: Partial<Visit> | null = null;
    try {
      stored = JSON.parse(localStorage.getItem(key) ?? "null");
    } catch {}
    const v = visitFor(stored, today);
    setVisit(v);
    try {
      localStorage.setItem(key, JSON.stringify(v));
    } catch {}
  }, [key, today]);
  const update = useCallback(
    (patch: Partial<Visit>) =>
      setVisit((cur) => {
        if (!cur) return cur;
        const next = { ...cur, ...patch };
        try {
          localStorage.setItem(key, JSON.stringify(next));
        } catch {}
        return next;
      }),
    [key],
  );
  return [visit, update] as const;
}

interface Props {
  userId: string;
  weeks: Week[];
  logs: LogRow[];
  today: ISODate;
  /** Dates with a session or sets logged */
  logged: Set<ISODate>;
  /** The first day that counts for this person: nothing before it is asked about */
  from?: ISODate | null;
  onLog: (date: ISODate) => void;
  onSkip: (date: ISODate, skip: boolean) => void;
  onMoves: OnMoves;
  /** Shown when there is nothing to ask */
  children?: React.ReactNode;
}

export default function CatchUp({ userId, weeks, logs, today, logged, from, onLog, onSkip, onMoves, children }: Props) {
  const titleOf = useDayTitle();
  const dates = useDates();
  const [visit, update] = useVisit(userId, today);
  const [open, setOpen] = useState(false);

  // A class that stands in for a day's workout answers for it too
  const done = useMemo(() => new Set([...logged, ...standInDays(weeks, logs).keys()]), [logged, weeks, logs]);
  const ask = useMemo(
    () => (visit ? unlogged({ weeks, today, done, since: visit.since, from }).filter((d) => !visit.passed.includes(d.date)) : []),
    [visit, weeks, today, done, from],
  );

  // Once a day, by itself. Not on top of a "Next set" jump from the rest timer: that's a workout under way
  const due = !!visit && !visit.asked && ask.length > 0;
  useEffect(() => {
    if (!due) return;
    update({ asked: true });
    if (!peekGoto()) setOpen(true);
  }, [due, update]);

  if (!ask.length) return <>{children}</>;

  const yesterday = addDays(today, -1);
  const when = (d: ISODate) => (d === yesterday ? "yesterday" : `${dowName(d)}${dates.hide ? "" : ` ${fmtShort(d)}`}`);
  const away = visit ? daysAway(visit) : 0;
  const first = ask[0];

  return (
    <>
      <article className="card gap-2">
        <div className="label">{away > 0 ? "Welcome back" : "Not logged"}</div>
        <p>
          {ask.length === 1 ? (
            <>
              <b>{titleOf(first)}</b> {when(first.date)} has nothing logged.
            </>
          ) : (
            <>
              <b>{ask.length} workouts</b> since {when(first.date)} have nothing logged.
            </>
          )}{" "}
          <span className="text-muted">
            {away > 0 ? `You haven't opened the app ${away === 1 ? "since the day before" : `in ${away} days`}. ` : ""}
            Did you train and forget to log it?
          </span>
        </p>
        <div className="flex flex-wrap items-center gap-2">
          <button className="btn" onClick={() => setOpen(true)}>
            Catch up
          </button>
          <button className="min-h-11 px-1 text-sm text-muted underline underline-offset-2" onClick={() => visit && update({ passed: [...visit.passed, ...ask.map((d) => d.date)] })}>
            Nothing to add
          </button>
        </div>
      </article>
      {open && (
        <CatchUpSheet
          day={first}
          left={ask.length}
          when={when}
          weeks={weeks}
          today={today}
          logged={logged}
          onClose={() => setOpen(false)}
          onLog={(d) => {
            setOpen(false);
            onLog(d);
          }}
          onSkip={onSkip}
          onMoves={onMoves}
          onLeave={(d) => visit && update({ passed: [...visit.passed, d] })}
          titleOf={titleOf}
        />
      )}
    </>
  );
}

/** One row of the sheet: what it does in bold, what that means under it */
function Choice({ title, sub, primary, onClick }: { title: string; sub?: string; primary?: boolean; onClick: () => void }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={`flex min-h-[52px] w-full flex-col justify-center rounded-xl border px-3.5 py-2 text-left ${primary ? "border-ink bg-ink text-bg" : "border-line bg-surface text-ink active:bg-sunk"}`}
    >
      <span className="font-semibold">{title}</span>
      {sub && <span className={`text-sm ${primary ? "opacity-80" : "text-muted"}`}>{sub}</span>}
    </button>
  );
}

function CatchUpSheet({
  day,
  left,
  when,
  weeks,
  today,
  logged,
  onClose,
  onLog,
  onSkip,
  onMoves,
  onLeave,
  titleOf,
}: {
  /** The day being asked about: the oldest still open */
  day: Day;
  /** How many are still open, this one included */
  left: number;
  when: (d: ISODate) => string;
  weeks: Week[];
  today: ISODate;
  logged: Set<ISODate>;
  onClose: () => void;
  onLog: (date: ISODate) => void;
  onSkip: (date: ISODate, skip: boolean) => void;
  onMoves: OnMoves;
  onLeave: (date: ISODate) => void;
  titleOf: (d: Day) => string;
}) {
  const copyApi = useCopy();
  const toMakeUp = useMissed(today);
  const closeRef = useRef<HTMLButtonElement>(null);
  const [step, setStep] = useState<"ask" | "missed">("ask");
  const [classing, setClassing] = useState(false);
  // Each day starts on the question
  useEffect(() => setStep("ask"), [day.date]);

  useEffect(() => {
    if (classing) return;
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    document.addEventListener("keydown", onKey);
    const overflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    closeRef.current?.focus({ preventScroll: true });
    return () => {
      document.removeEventListener("keydown", onKey);
      document.body.style.overflow = overflow;
    };
  }, [onClose, classing]);

  // The class sheet takes over; saving there answers for the day, and the next one comes up
  if (classing) return <ClassSheet date={day.date} today={today} onClose={() => setClassing(false)} />;

  const name = titleOf(day);
  const week = weekForDate(weeks, today);
  const todays = dayForDate(weeks, today);
  const live = todays && !todays.skipped && todays.blocks.length ? todays : undefined;

  // "Do it today": moved within this week, or made up on today's rest day
  let doToday: { sub: string; run: () => void } | null = null;
  if (!logged.has(today)) {
    const moves = week && week.days.includes(day) && !day.fixed ? catchUp(week, day.date, today) : null;
    if (week && moves) {
      const to = live ? moves.find((x) => x.from === planDateOf(live))?.to : undefined;
      doToday = {
        sub: live && to ? (to > today ? `Today's ${titleOf(live)} moves to ${dowName(to)}.` : `It takes the place of today's ${titleOf(live)}.`) : "Today is free for it.",
        run: () => onMoves(week.start, moves, `Moved ${name} from ${dowName(day.date)} to today.${live && to ? ` ${titleOf(live)} moves to ${dowName(to)}.` : ""}`),
      };
    } else if (copyApi && !todays && toMakeUp.some((m) => planDateOf(m) === planDateOf(day)) && !canAdd(weeks, today, planDateOf(day), today, logged)) {
      doToday = {
        sub: "Today is a rest day. Making it up gives that day its Score credit back.",
        run: () => copyApi.copy(today, planDateOf(day), `Making up ${dowName(day.date)}'s ${name} today.`),
      };
    }
  }
  const daysLeft = MAKEUP_DAYS - daysBetween(day.date, today);

  return (
    <div className="fixed inset-0 z-50 sheet-overlay flex items-end justify-center overscroll-contain bg-black/60 sm:items-center sm:p-4" onClick={onClose} role="presentation">
      <div
        role="dialog"
        aria-modal="true"
        aria-label={`Catch up on ${name}`}
        onClick={(e) => e.stopPropagation()}
        className="sheet-max flex w-full max-w-[520px] flex-col gap-3 overflow-y-auto rounded-t-2xl border border-line bg-surface p-4 pb-[max(16px,env(safe-area-inset-bottom,0px))] sm:rounded-2xl"
      >
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <div className="label">
              Catch up{left > 1 ? ` · ${left} to go` : ""}
            </div>
            <h3 className="font-display text-xl font-bold">{name}</h3>
            <p className="text-sm text-muted first-letter:uppercase">{when(day.date)}</p>
          </div>
          <button ref={closeRef} className="btn-ghost flex-none" onClick={onClose}>
            Not now
          </button>
        </div>

        {step === "ask" ? (
          <>
            <p>Nothing is logged for it. Did you train that day?</p>
            <Choice primary title="Yes, I did it" sub="Log it now. It counts as done on time." onClick={() => onLog(day.date)} />
            <Choice title="I did something else" sub="A class, a swim, a game: log it and it counts for this workout." onClick={() => setClassing(true)} />
            <Choice title="No, I missed it" sub="Do it today, skip it, or leave it." onClick={() => setStep("missed")} />
          </>
        ) : (
          <>
            <p>It happens. What should become of it?</p>
            {doToday && (
              <Choice
                primary
                title="Do it today"
                sub={doToday.sub}
                onClick={() => {
                  doToday.run();
                  onClose();
                }}
              />
            )}
            {day.skippable && <Choice title="Skip it" sub="Takes it off the plan. Costs your Score half of what a miss does, and you can undo it." onClick={() => onSkip(day.date, true)} />}
            <Choice
              title="Leave it as missed"
              sub={!doToday && daysLeft > 0 ? `You can still make it up on a rest day in the next ${daysLeft} day${daysLeft === 1 ? "" : "s"}.` : "It stays on the plan as not done."}
              onClick={() => onLeave(day.date)}
            />
            <button className="min-h-11 self-start px-1 text-sm text-muted underline underline-offset-2" onClick={() => setStep("ask")}>
              Back
            </button>
          </>
        )}
      </div>
    </div>
  );
}
