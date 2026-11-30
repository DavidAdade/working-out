"use client";

import { useEffect, useRef, useState } from "react";
import { addDays, dowName, fmtShort, type ISODate } from "@/lib/plan/dates.ts";
import { dayTitle, moveDay, type Day, type Move, type Week } from "@/lib/plan/generate.ts";
import type { BlockKind } from "@/lib/plan/templates.ts";
import { Chip, DayBlocks } from "./DayView";
import { useDates } from "./DateLabels";
import { CopiedLine, CopySheet, copyable, restDay, useCopy } from "./CopySheet";
import type { LogRow } from "@/lib/types";
import { useDayTitle, useUnits } from "./Units";

/** Saves a week's moves; `note` is shown once it's saved, with an Undo */
export type OnMoves = (week: ISODate, moves: Move[], note?: string) => void;

/** "Moved Long run 7 km from Fri to Sat." and, for a swap, where the other workout went */
export function moveNote(week: Week, day: Day, to: ISODate, today?: ISODate): string {
  const there = week.days.find((d) => d.date === to && d !== day);
  const name = (d: ISODate) => (d === today ? "today" : dowName(d));
  return `Moved ${dayTitle(day)} from ${name(day.date)} to ${name(to)}.${there ? ` ${dayTitle(there)} moves to ${name(day.date)}.` : ""}`;
}

/**
 * Where the workout on `from` can go: later this week (or today), onto a day with nothing logged or skipped.
 * A day that already has a workout trades places with it.
 */
export function moveTargets(week: Week, from: ISODate, today: ISODate, logged: Set<ISODate>) {
  return [0, 1, 2, 3, 4, 5, 6].map((n) => {
    const date = addDays(week.start, n);
    const there = week.days.find((d) => d.date === date);
    const ok = date !== from && date >= today && !logged.has(date) && !there?.skipped;
    const moves = ok ? moveDay(week, from, date) : null;
    return { date, there, moves };
  });
}

/** The week's workouts that can go to `to` (a rest day, from today on): not done, skipped or fixed */
export function moveSources(week: Week, to: ISODate, today: ISODate, logged: Set<ISODate>) {
  return week.days.flatMap((day) => {
    if (day.skipped || day.fixed || logged.has(day.date)) return [];
    const moves = moveTargets(week, day.date, today, logged).find((t) => t.date === to)?.moves;
    return moves ? [{ day, moves }] : [];
  });
}

/** One day of the plan: a one-line summary that opens to its workout, with Skip and Move. */
export default function DayCard({
  week,
  day,
  today,
  logged,
  onSkip,
  onMoves,
  todayAbove = false,
  classes,
}: {
  week: Week;
  day: Day;
  today: ISODate;
  logged: Set<ISODate>;
  onSkip: (date: ISODate, skip: boolean) => void;
  onMoves: OnMoves;
  /** A past day nothing else was logged on: the classes done in place of its workout */
  classes?: LogRow[];
  /** On the Today tab, today's workout is already shown above, so this card just points to it */
  todayAbove?: boolean;
}) {
  const titleOf = useDayTitle();
  const dates = useDates();
  const isToday = day.date === today;
  const done = logged.has(day.date);
  // Closed days render nothing inside, so a week stays light
  const [isOpen, setOpen] = useState(isToday && !todayAbove);
  const [moving, setMoving] = useState(false);
  const [copying, setCopying] = useState(false);
  const canCopy = !!useCopy() && copyable(day) && !done && day.date >= today;
  const kinds = [...new Set(day.blocks.map((b) => b.kind))] as BlockKind[];
  const canMove = !day.skipped && !day.fixed && !done && moveTargets(week, day.date, today, logged).some((t) => t.moves);
  const undo = day.movedFrom && !done && !logged.has(day.movedFrom) ? moveDay(week, day.date, day.movedFrom) : null;

  return (
    <details
      open={isOpen}
      onToggle={(e) => setOpen(e.currentTarget.open)}
      className={`group/day rounded-[10px] border bg-surface ${isToday ? "border-accent" : "border-line"} ${day.skipped ? "opacity-60" : ""}`}
    >
      <summary className="grid min-h-11 cursor-pointer list-none grid-cols-[2.75rem_1fr_auto] items-center gap-2.5 px-3 py-2.5 [&::-webkit-details-marker]:hidden">
        <span className="flex flex-col leading-tight">
          <b>{dowName(day.date)}</b>
          {!dates.hide && <span className="text-xs text-muted">{fmtShort(day.date)}</span>}
        </span>
        <span className="flex min-w-0 flex-col gap-1">
          <span className={`truncate font-semibold ${day.skipped ? "line-through" : ""}`}>{titleOf(day)}</span>
          <span className="flex flex-wrap gap-1">
            {kinds.map((k) => (
              <Chip key={k} kind={k} />
            ))}
          </span>
        </span>
        <span className="flex items-center gap-1.5">
          {done ? (
            <span className="font-bold text-good" aria-label="Done">
              ✓
            </span>
          ) : classes?.length && !day.skipped ? (
            <span className="whitespace-nowrap text-xs font-semibold text-good" aria-label={`Done: ${classes.length === 1 ? "a class" : `${classes.length} classes`} instead`}>
              ✓ Class
            </span>
          ) : day.skipped ? (
            <span className="text-xs font-semibold text-muted">Skipped</span>
          ) : isToday ? (
            <span className="text-xs font-semibold text-accent-ink">Today</span>
          ) : day.movedFrom ? (
            <span className="text-xs font-semibold text-muted">Moved</span>
          ) : day.copy ? (
            <span className="text-xs font-semibold text-muted">{day.added ? "Added" : "Swapped"}</span>
          ) : null}
          <span aria-hidden className="text-muted transition-transform group-open/day:rotate-180">
            ▾
          </span>
        </span>
      </summary>
      {isOpen && (
        <div className="flex flex-col gap-2 border-t border-line px-3 py-2.5">
          {day.movedFrom && (
            <div className="flex items-center justify-between gap-2 text-sm text-muted">
              <span>Moved from {dates.hide ? dowName(day.movedFrom) : `${dowName(day.movedFrom)} ${fmtShort(day.movedFrom)}`}</span>
              {undo && (
                <button className="min-h-11 px-1 font-semibold text-ink underline underline-offset-2" onClick={() => onMoves(week.start, undo, moveNote(week, day, day.movedFrom!))}>
                  Undo
                </button>
              )}
            </div>
          )}
          <CopiedLine day={day} logged={logged} />
          {!!classes?.length && !day.skipped && (
            <p className="text-sm">
              <span className="font-bold text-good">✓</span> Did {classes.map((l) => `${l.title ?? "a class"}${l.duration_sec ? ` ${Math.round(l.duration_sec / 60)} min` : ""}`).join(" + ")} instead.{" "}
              <span className="text-muted">Counts for this day in your Score, up to what the workout asked for.</span>
            </p>
          )}
          {todayAbove && isToday ? (
            <div className="flex flex-wrap items-center justify-between gap-x-3">
              <p className="text-sm text-muted">Today&apos;s workout is above.</p>
              {canMove && (
                <button className="btn-ghost" onClick={() => setMoving(true)}>
                  Move to another day
                </button>
              )}
            </div>
          ) : (
            <DayBlocks day={day} onSkip={onSkip} today={today} onMove={canMove ? () => setMoving(true) : undefined} onCopy={canCopy ? () => setCopying(true) : undefined} />
          )}
        </div>
      )}
      {copying && <CopySheet day={day} today={today} logged={logged} onClose={() => setCopying(false)} />}
      {moving && (
        <MoveSheet
          week={week}
          day={day}
          today={today}
          logged={logged}
          onClose={() => setMoving(false)}
          onPick={(moves, to) => {
            setMoving(false);
            onMoves(week.start, moves, moveNote(week, day, to));
          }}
        />
      )}
    </details>
  );
}

/** Pick a day this week. An empty day takes the workout; a day with one swaps with it. */
export function MoveSheet({ week, day, today, logged, onClose, onPick }: { week: Week; day: Day; today: ISODate; logged: Set<ISODate>; onClose: () => void; onPick: (moves: Move[], to: ISODate) => void }) {
  const titleOf = useDayTitle();
  const dates = useDates();
  const closeRef = useRef<HTMLButtonElement>(null);
  const targets = moveTargets(week, day.date, today, logged);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    document.addEventListener("keydown", onKey);
    const overflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    closeRef.current?.focus({ preventScroll: true });
    return () => {
      document.removeEventListener("keydown", onKey);
      document.body.style.overflow = overflow;
    };
  }, [onClose]);

  return (
    <div className="fixed inset-0 z-50 sheet-overlay flex items-end justify-center overscroll-contain bg-black/60 sm:items-center sm:p-4" onClick={onClose} role="presentation">
      <div
        role="dialog"
        aria-modal="true"
        aria-label={`Move ${titleOf(day)}`}
        onClick={(e) => e.stopPropagation()}
        className="sheet-max flex w-full max-w-[520px] flex-col gap-3 overflow-y-auto rounded-t-2xl border border-line bg-surface p-4 pb-[max(16px,env(safe-area-inset-bottom,0px))] sm:rounded-2xl"
      >
        <div className="flex items-center justify-between gap-3">
          <div className="min-w-0">
            <div className="label">Move to another day</div>
            <h3 className="truncate font-display text-xl font-bold">{titleOf(day)}</h3>
          </div>
          <button ref={closeRef} className="btn-ghost" onClick={onClose}>
            Cancel
          </button>
        </div>
        <ul className="flex flex-col gap-1.5">
          {targets.map(({ date, there, moves }) => {
            const self = date === day.date;
            return (
              <li key={date}>
                <button
                  disabled={!moves}
                  onClick={() => moves && onPick(moves, date)}
                  className={`grid min-h-11 w-full grid-cols-[3.5rem_1fr_auto] items-center gap-2 rounded-lg border px-3 py-2 text-left ${self ? "border-ink" : "border-line"} ${moves ? "active:bg-sunk" : "opacity-45"}`}
                >
                  <span className="flex flex-col leading-tight">
                    <b>{dowName(date)}</b>
                    {!dates.hide && <span className="text-xs text-muted">{fmtShort(date)}</span>}
                  </span>
                  <span className="truncate text-sm text-muted">{self ? "Now" : there ? (there.skipped ? "Skipped" : titleOf(there)) : "Rest"}</span>
                  {moves && <span className="text-sm font-semibold text-accent-ink">{there ? "Swap" : "Move here"}</span>}
                </button>
              </li>
            );
          })}
        </ul>
        <p className="text-xs text-muted">Workouts stay in their week. Past days, logged days and the time trial or race can&apos;t take a move.</p>
      </div>
    </div>
  );
}

/** Pick one of the week's workouts to do on a rest day; the day it leaves becomes the rest day. */
export function MoveHereSheet({ week, date, today, logged, onClose, onPick }: { week: Week; date: ISODate; today: ISODate; logged: Set<ISODate>; onClose: () => void; onPick: (moves: Move[], day: Day) => void }) {
  const titleOf = useDayTitle();
  const dates = useDates();
  const closeRef = useRef<HTMLButtonElement>(null);
  const sources = moveSources(week, date, today, logged);
  const name = (d: ISODate) => (d === today ? "today" : dowName(d));

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    document.addEventListener("keydown", onKey);
    const overflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    closeRef.current?.focus({ preventScroll: true });
    return () => {
      document.removeEventListener("keydown", onKey);
      document.body.style.overflow = overflow;
    };
  }, [onClose]);

  return (
    <div className="fixed inset-0 z-50 sheet-overlay flex items-end justify-center overscroll-contain bg-black/60 sm:items-center sm:p-4" onClick={onClose} role="presentation">
      <div
        role="dialog"
        aria-modal="true"
        aria-label={`Move a workout to ${name(date)}`}
        onClick={(e) => e.stopPropagation()}
        className="sheet-max flex w-full max-w-[520px] flex-col gap-3 overflow-y-auto rounded-t-2xl border border-line bg-surface p-4 pb-[max(16px,env(safe-area-inset-bottom,0px))] sm:rounded-2xl"
      >
        <div className="flex items-center justify-between gap-3">
          <div className="min-w-0">
            <div className="label">Move a workout here</div>
            <h3 className="truncate font-display text-xl font-bold">
              {date === today ? "Today" : dowName(date)}
              {dates.hide ? "" : ` ${fmtShort(date)}`}
            </h3>
          </div>
          <button ref={closeRef} className="btn-ghost" onClick={onClose}>
            Cancel
          </button>
        </div>
        <ul className="flex flex-col gap-1.5">
          {sources.map(({ day, moves }) => (
            <li key={day.date}>
              <button onClick={() => onPick(moves, day)} className="grid min-h-11 w-full grid-cols-[3.5rem_1fr_auto] items-center gap-2 rounded-lg border border-line px-3 py-2 text-left active:bg-sunk">
                <span className="flex flex-col leading-tight">
                  <b>{day.date === today ? "Today" : dowName(day.date)}</b>
                  {!dates.hide && <span className="text-xs text-muted">{fmtShort(day.date)}</span>}
                </span>
                <span className="truncate text-sm">{titleOf(day)}</span>
                <span className="text-sm font-semibold text-accent-ink">{day.date < today ? "Do it here" : "Move here"}</span>
              </button>
            </li>
          ))}
        </ul>
        <p className="text-xs text-muted">The day it leaves becomes a rest day. Workouts stay in their week; a missed one only counts against your Score once the week is over.</p>
      </div>
    </div>
  );
}

/**
 * A rest day from today on. "Move a workout here" brings one of the week's workouts to it (the two days trade
 * places); "Add a workout" repeats any workout from the plan here as extra work (an added day).
 */
export function RestRow({ week, date, today, logged, onMoves, canAdd = true }: { week: Week; date: ISODate; today: ISODate; logged: Set<ISODate>; onMoves: OnMoves; canAdd?: boolean }) {
  const dates = useDates();
  const [adding, setAdding] = useState(false);
  const [moving, setMoving] = useState(false);
  const canMove = moveSources(week, date, today, logged).length > 0;
  const link = "min-h-11 px-1 text-sm font-semibold text-ink underline underline-offset-2";
  return (
    <div className="grid min-h-11 grid-cols-[2.75rem_1fr] items-center gap-x-2.5 rounded-[10px] border border-dashed border-line px-3 py-1.5">
      <span className="flex flex-col leading-tight text-muted">
        <b>{dowName(date)}</b>
        {!dates.hide && <span className="text-xs">{fmtShort(date)}</span>}
      </span>
      <div className="flex min-w-0 flex-wrap items-center justify-between gap-x-3">
        <span className="text-sm text-muted">{date === today ? "Rest day · today" : "Rest day"}</span>
        <span className="flex flex-wrap gap-x-3">
          {canMove && (
            <button className={link} onClick={() => setMoving(true)}>
              Move a workout here
            </button>
          )}
          {canAdd && (
            <button className={link} onClick={() => setAdding(true)}>
              Add a workout
            </button>
          )}
        </span>
      </div>
      {adding && <CopySheet day={restDay(date)} today={today} logged={logged} onClose={() => setAdding(false)} />}
      {moving && (
        <MoveHereSheet
          week={week}
          date={date}
          today={today}
          logged={logged}
          onClose={() => setMoving(false)}
          onPick={(moves, day) => {
            setMoving(false);
            onMoves(week.start, moves, moveNote(week, day, date, today));
          }}
        />
      )}
    </div>
  );
}
