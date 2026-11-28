"use client";

import Link from "next/link";
import { useCallback, useEffect, useMemo, useOptimistic, useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { weekForDate, PHASE_NAMES, type Day, type Move, type PlanSettings, type Week } from "@/lib/plan/generate.ts";
import { addDays, daysBetween, dowName, fmtShort, safeTimeZone, todayIn } from "@/lib/plan/dates.ts";
import { duration, pace, parseDuration, predict } from "@/lib/plan/format.ts";
import { goalPace } from "@/lib/plan/paces.ts";
import { planFor } from "@/lib/plan/adapt.ts";
import { setWeekMoves, toggleSkip, type LogInput } from "@/app/actions";
import { GATES, type ActivityEventRow, type LogRow, type ProfileRow, type SetRow } from "@/lib/types";
import { DockProvider, useDock } from "./Dock";
import { peekGoto, RestTimerProvider, useGotoListener } from "./RestTimer";
import CoachCard, { type SavedReview } from "./CoachCard";
import type { ExerciseInfo } from "@/lib/plan/catalog.ts";
import TodayPanel from "./TodayPanel";
import PlanPanel from "./PlanPanel";
import LogPanel from "./LogPanel";
import ProgressPanel from "./ProgressPanel";
import LibraryPanel from "./LibraryPanel";
import AccountabilityPanel, { type ScoreInputs } from "./AccountabilityPanel";
import { VideoProvider } from "./VideoModal";
import { DateLabelsProvider, useDates } from "./DateLabels";
import { SetsProvider } from "./Sets";
import { SwapProvider, type SwapApi } from "./SwapSheet";
import { SupersetProvider, useSupersets } from "./Superset";
import OfflineBanner, { goLive } from "./OfflineBanner";
import { saveSnapshot } from "@/lib/offline";
import type { Swap } from "@/lib/plan/swaps.ts";
import type { DaySnapshot } from "@/lib/plan/snapshots.ts";
import type { Superset } from "@/lib/plan/supersets.ts";
import type { WorkoutSession } from "@/lib/plan/workout.ts";
import { WorkoutProvider } from "./Workout";
import { CopyProvider, type CopyApi } from "./CopySheet";
import { GoalsToggle, useGoalsHidden } from "./GoalsHidden";
import type { DayCopy } from "@/lib/plan/generate.ts";
import { goalOf, MODE_NAMES, runMode } from "@/lib/plan/shape.ts";
import { CUTBACK_EVERY } from "@/lib/plan/generate.ts";
import { UnitsProvider, useUnits } from "./Units";
import { distUnit } from "@/lib/plan/format.ts";

type Tab = "today" | "plan" | "log" | "score" | "progress" | "library";
const TABS: { id: Tab; label: string }[] = [
  { id: "today", label: "Today" },
  { id: "plan", label: "Plan" },
  { id: "log", label: "Log" },
  { id: "score", label: "Score" },
  { id: "progress", label: "Stats" },
  { id: "library", label: "Library" },
];

export interface DashboardProps {
  profile: ProfileRow;
  settings: PlanSettings;
  logs: LogRow[];
  skips: string[];
  /** Workouts moved to another day of their week */
  moves: Move[];
  /** Exercises swapped for another on one plan day */
  swaps: Swap[];
  /** Saved supersets: groups of exercises done back to back, on any day that has them */
  supersets: Superset[];
  /** Plan days doing another day's workout instead */
  copies: DayCopy[];
  /** Past days as they were shown when logged (lib/plan/snapshots.ts) */
  snapshots: DaySnapshot[];
  /** Started / ended workouts, by the plan's own date */
  workouts: WorkoutSession[];
  sets: SetRow[];
  exercises: ExerciseInfo[];
  today: string;
  /** Whether the AI check-in is available (an AI Gateway key is set) */
  ai: boolean;
  /** This week's AI check-in, if one was made */
  review: SavedReview | null;
  /** Whether "Rest over" notifications are available (VAPID keys are set) */
  push: boolean;
  /** For the Score tab: when each skip was made, deletes, and how far back the loaded history is complete */
  score: { skippedAt: Record<string, string | null>; events: ActivityEventRow[]; horizon: string | null };
}

/**
 * The app. `offline` means it runs from the copy saved on this phone (see lib/offline.ts): writes still go
 * to the outbox, and "refresh" means trying the live app again.
 */
export default function Dashboard({ offline, ...props }: DashboardProps & { offline?: { savedAt: number } }) {
  // Every fresh load from the server is saved on this phone for next time there's no signal
  const { profile, settings, logs, skips, moves, swaps, supersets, copies, snapshots, workouts, sets, exercises, today, ai, review, push, score } = props;
  useEffect(() => {
    if (!offline) void saveSnapshot<DashboardProps>(profile.id, { profile, settings, logs, skips, moves, swaps, supersets, copies, snapshots, workouts, sets, exercises, today, ai, review, push, score });
  }, [offline, profile, settings, logs, skips, moves, swaps, supersets, copies, snapshots, workouts, sets, exercises, today, ai, review, push, score]);

  return (
    <RestTimerProvider userId={profile.id} enabled={profile.rest_timer} seconds={profile.rest_seconds ?? null} push={props.push}>
      <DockProvider userId={profile.id} refresh={offline ? goLive : undefined}>
        {offline && <OfflineBanner savedAt={offline.savedAt} />}
        <DashboardInner {...props} offline={!!offline} />
      </DockProvider>
    </RestTimerProvider>
  );
}

/** A session saved on this phone, shaped like a server row until it syncs */
function queuedLog(i: LogInput): LogRow {
  const km = i.km.trim() ? Number(i.km.replace(",", ".")) : null;
  return {
    id: i.id,
    user_id: "",
    date: i.date,
    kind: i.kind,
    title: i.title.trim() || null,
    km: km != null && Number.isFinite(km) ? km : null,
    duration_sec: i.time.trim() ? parseDuration(i.time) : null,
    rpe: i.rpe.trim() ? Number(i.rpe) : null,
    pain: i.pain,
    notes: i.notes.trim() || null,
    created_at: "",
    auto: false,
    source: "manual",
    external_id: null,
    avg_hr: null,
    queued: true,
  };
}

const swapId = (planDate: string, from: string) => `${planDate}|${from}`;

function DashboardInner({ profile, settings, logs: serverLogs, skips, moves, swaps: serverSwaps, supersets: serverSupersets, copies: serverCopies, snapshots, workouts, sets, exercises, today, ai, review, offline, score }: DashboardProps & { offline: boolean }) {
  const [tab, setTab] = useState<Tab>("today");
  // The rest timer's "Next set": to the tab the set was logged from (that day's view opens the exercise)
  useGotoListener((g) => setTab(g.where));
  useEffect(() => {
    const g = peekGoto();
    if (g) setTab(g.where);
  }, []);
  const [logDate, setLogDate] = useState<string | null>(null);
  const [, startTransition] = useTransition();
  const router = useRouter();
  const { queue, notify, send, onRejected } = useDock();
  const [optimisticSkips, applySkip] = useOptimistic(skips, (cur: string[], { date, skip }: { date: string; skip: boolean }) =>
    skip ? [...cur, date] : cur.filter((d) => d !== date),
  );
  // Each change replaces one week's moves
  const [optimisticMoves, applyMoves] = useOptimistic(moves, (cur: Move[], { week, list }: { week: string; list: Move[] }) => [
    ...cur.filter((m) => m.from < week || m.from >= addDays(week, 7)),
    ...list,
  ]);

  // Sessions still waiting to sync show in the list straight away
  const logs = useMemo(() => {
    const have = new Set(serverLogs.map((l) => l.id));
    const waiting = queue.flatMap((op) => (op.t === "log" && !have.has(op.input.id) ? [queuedLog(op.input)] : []));
    return waiting.length ? [...waiting, ...serverLogs].sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0)) : serverLogs;
  }, [serverLogs, queue]);

  // A home-screen app can sit in memory overnight: when it comes back on a new day, reload today
  useEffect(() => {
    const check = () => {
      if (document.visibilityState === "visible" && todayIn(safeTimeZone(profile.timezone)) !== today) {
        if (offline) goLive();
        else router.refresh();
      }
    };
    check();
    document.addEventListener("visibilitychange", check);
    window.addEventListener("focus", check);
    return () => {
      document.removeEventListener("visibilitychange", check);
      window.removeEventListener("focus", check);
    };
  }, [profile.timezone, today, router, offline]);

  // Swaps: the server's, then any still waiting in the outbox, then ones made here that the server hasn't shown back yet
  const [localSwaps, setLocalSwaps] = useState<Map<string, string | null>>(() => new Map());
  const localRef = useRef(localSwaps);
  localRef.current = localSwaps;
  const swaps = useMemo(() => {
    const m = new Map(serverSwaps.map((s) => [swapId(s.planDate, s.from), s.to] as [string, string | null]));
    for (const op of queue) if (op.t === "swap") m.set(swapId(op.planDate, op.from), op.to);
    for (const [k, to] of localSwaps) m.set(k, to);
    return [...m].flatMap(([k, to]) => (to ? [{ planDate: k.split("|")[0], from: k.split("|")[1], to }] : []));
  }, [serverSwaps, queue, localSwaps]);
  // Once the server agrees, its row takes over
  useEffect(() => {
    setLocalSwaps((cur) => {
      if (!cur.size) return cur;
      const server = new Map(serverSwaps.map((s) => [swapId(s.planDate, s.from), s.to]));
      const next = new Map([...cur].filter(([k, to]) => (server.get(k) ?? null) !== to));
      return next.size === cur.size ? cur : next;
    });
  }, [serverSwaps]);
  useEffect(
    () =>
      onRejected((op) => {
        if (op.t === "swap") setLocalSwaps((cur) => new Map([...cur].filter(([k]) => k !== swapId(op.planDate, op.from))));
      }),
    [onRejected],
  );
  const swapsRef = useRef(swaps);
  swapsRef.current = swaps;
  const supersetApi = useSupersets(serverSupersets);

  // Copied days, the same way: the server's, then the outbox, then ones made here not shown back yet
  const [localCopies, setLocalCopies] = useState<Map<string, string | null>>(() => new Map());
  const localCopiesRef = useRef(localCopies);
  localCopiesRef.current = localCopies;
  const copies = useMemo(() => {
    const m = new Map<string, string | null>(serverCopies.map((c) => [c.planDate, c.source]));
    for (const op of queue) if (op.t === "copy") m.set(op.planDate, op.source);
    for (const [k, source] of localCopies) m.set(k, source);
    return [...m].flatMap(([planDate, source]) => (source ? [{ planDate, source }] : []));
  }, [serverCopies, queue, localCopies]);
  useEffect(() => {
    setLocalCopies((cur) => {
      if (!cur.size) return cur;
      const server = new Map(serverCopies.map((c) => [c.planDate, c.source]));
      const next = new Map([...cur].filter(([k, source]) => (server.get(k) ?? null) !== source));
      return next.size === cur.size ? cur : next;
    });
  }, [serverCopies]);
  useEffect(
    () =>
      onRejected((op) => {
        if (op.t === "copy") setLocalCopies((cur) => new Map([...cur].filter(([k]) => k !== op.planDate)));
      }),
    [onRejected],
  );
  const copiesRef = useRef(copies);
  copiesRef.current = copies;

  const byKey = useMemo(() => new Map(exercises.map((e) => [e.key, e])), [exercises]);
  const gatesPending = settings.returningFromInjury && GATES.some((g) => !profile.gates?.[g.key]);
  const { weeks, fitness, warnings } = useMemo(
    () => planFor({ settings, logs, skips: optimisticSkips, moves: optimisticMoves, gatesPending, today, swaps, exercise: (k) => byKey.get(k), copies, snapshots }),
    [settings, logs, optimisticSkips, optimisticMoves, gatesPending, today, swaps, byKey, copies, snapshots],
  );
  // The day the last gate was ticked, in the person's time zone: days before it were walked with the gates pending
  const gatesPassedOn = useMemo(() => {
    const at = Object.values(profile.gates_at ?? {}).filter((v): v is string => typeof v === "string" && !Number.isNaN(Date.parse(v)));
    return gatesPending || !at.length ? null : todayIn(safeTimeZone(profile.timezone), new Date(at.sort().at(-1)!));
  }, [profile.gates_at, profile.timezone, gatesPending]);
  // A skip made here and not yet reloaded was made today
  const scoreInputs = useMemo<ScoreInputs>(
    () => ({ weeks, logs, skips: optimisticSkips.map((date) => ({ date, createdAt: score.skippedAt[date] ?? today })), events: score.events, sessions: workouts.filter((w) => w.auto_ended), gatesPending, gatesPassedOn, today, timeZone: safeTimeZone(profile.timezone), horizon: score.horizon }),
    [weeks, logs, optimisticSkips, score, workouts, gatesPending, gatesPassedOn, today, profile.timezone],
  );
  const openTab = (t: Tab) => {
    setTab(t);
    window.scrollTo({ top: 0 });
  };
  const thisWeek = weekForDate(weeks, today);
  const goal = goalOf(settings);

  const weeksRef = useRef(weeks);
  weeksRef.current = weeks;

  const onSkip = (date: string, skip: boolean) =>
    startTransition(async () => {
      applySkip({ date, skip });
      try {
        const r = await toggleSkip(date, skip);
        if (!r.ok) notify({ text: r.error, tone: "error" });
        // One tap puts it back, wherever the skip was made from
        else if (skip) notify({ text: `Skipped ${date === today ? "today" : dowName(date)}'s workout.`, action: { label: "Undo", run: () => onSkip(date, false) } });
      } catch {
        notify({ text: "No connection. That day wasn't changed.", tone: "error" });
      }
    });

  const onMoves = (week: string, list: Move[], note?: string) => {
    // What the week looked like before, for the Undo on the confirmation
    const before = optimisticMoves.filter((m) => m.from >= week && m.from < addDays(week, 7));
    startTransition(async () => {
      applyMoves({ week, list });
      try {
        const r = await setWeekMoves(week, list);
        if (!r.ok) notify({ text: r.error, tone: "error" });
        else if (note)
          notify({
            text: note,
            tone: "good",
            action: {
              label: "Undo",
              run: () => {
                // A skip is saved by date: taking the move back from under a day skipped since would leave the skip
                // behind, on a date with no workout to restore
                const dest = (d: Day) => before.find((m) => m.from === (d.movedFrom ?? d.date))?.to ?? d.movedFrom ?? d.date;
                if (weekForDate(weeksRef.current, week)?.days.some((d) => d.skipped && dest(d) !== d.date)) notify({ text: "Restore the skipped day first, then undo the move.", tone: "error" });
                else onMoves(week, before, "Move undone.");
              },
            },
          });
      } catch {
        notify({ text: "No connection. That day wasn't moved.", tone: "error" });
      }
    });
  };

  const swap = useCallback<SwapApi["swap"]>(
    (planDate, from, to, note) => {
      const k = swapId(planDate, from);
      const before = swapsRef.current.find((s) => swapId(s.planDate, s.from) === k)?.to ?? null;
      const hadLocal = localRef.current.has(k);
      const prevLocal = localRef.current.get(k);
      setLocalSwaps((cur) => new Map(cur).set(k, to));
      const undo = { label: "Undo", run: () => swap(planDate, from, before, "Swap undone.") };
      // Through the outbox, so a swap made without signal replays before the sets logged after it
      void send({ id: crypto.randomUUID(), t: "swap", planDate, from, to }).then((r) => {
        if (r === "sent") notify({ text: note, tone: "good", action: undo });
        else if (r === "queued") notify({ text: `${note} Saved on this phone. Syncs when you're back online.`, action: undo });
        else {
          setLocalSwaps((cur) => {
            const next = new Map(cur);
            if (hadLocal) next.set(k, prevLocal ?? null);
            else next.delete(k);
            return next;
          });
          notify({ text: r.error, tone: "error" });
        }
      });
    },
    [notify, send],
  );
  const swapApi = useMemo<SwapApi>(
    () => ({
      swap,
      openLibrary: () => {
        setTab("library");
        window.scrollTo({ top: 0 });
      },
    }),
    [swap],
  );

  const copy = useCallback<CopyApi["copy"]>(
    (planDate, source, note) => {
      const before = copiesRef.current.find((c) => c.planDate === planDate)?.source ?? null;
      const hadLocal = localCopiesRef.current.has(planDate);
      const prevLocal = localCopiesRef.current.get(planDate);
      setLocalCopies((cur) => new Map(cur).set(planDate, source));
      const undo = { label: "Undo", run: () => copy(planDate, before, before ? "Swap changed back." : "Undone.") };
      // Through the outbox like exercise swaps, so it replays before any sets logged on the new workout
      void send({ id: crypto.randomUUID(), t: "copy", planDate, source }).then((r) => {
        if (r === "sent") notify({ text: note, tone: "good", action: undo });
        else if (r === "queued") notify({ text: `${note} Saved on this phone. Syncs when you're back online.`, action: undo });
        else {
          setLocalCopies((cur) => {
            const next = new Map(cur);
            if (hadLocal) next.set(planDate, prevLocal ?? null);
            else next.delete(planDate);
            return next;
          });
          notify({ text: r.error, tone: "error" });
        }
      });
    },
    [notify, send],
  );
  const copyApi = useMemo<CopyApi>(() => ({ weeks, logs, copy }), [weeks, logs, copy]);

  const openLog = (date: string) => {
    setLogDate(date);
    setTab("log");
    window.scrollTo({ top: 0 });
  };

  return (
    <UnitsProvider unit={distUnit(profile.distance_unit)}>
    <DateLabelsProvider hide={profile.hide_dates} weeks={weeks}>
      <VideoProvider>
        <WorkoutProvider initial={workouts}>
        <SetsProvider initial={sets} unit={profile.weight_unit} today={today} weeks={weeks} exercises={exercises} snapshots={snapshots}>
          <SwapProvider value={swapApi}>
          <SupersetProvider value={supersetApi}>
          <CopyProvider value={copyApi}>
          {goal ? <GoalHeader settings={settings} goal={goal} fitness={fitness.sec} thisWeek={thisWeek} daysToTT={daysBetween(today, goal.timeTrialDate)} /> : <PlanHeader settings={settings} thisWeek={thisWeek} today={today} />}

          <nav className="sticky top-[env(safe-area-inset-top,0px)] z-10 grid grid-cols-6 gap-1 bg-bg py-1.5" role="tablist">
            {TABS.map((t) => (
              <button
                key={t.id}
                role="tab"
                aria-selected={tab === t.id}
                onClick={() => {
                  setTab(t.id);
                  window.scrollTo({ top: 0 });
                }}
                className={`min-h-11 rounded-full border px-0.5 py-2 text-[0.75rem] font-semibold sm:text-sm ${tab === t.id ? "border-ink bg-ink text-bg" : "border-line bg-surface"}`}
              >
                {t.label}
              </button>
            ))}
          </nav>

          {tab === "today" && (
            <TodayPanel
              profile={profile}
              settings={settings}
              weeks={weeks}
              logs={logs}
              today={today}
              fitness={fitness}
              warnings={warnings}
              onLog={openLog}
              onSkip={onSkip}
              onMoves={onMoves}
              coach={ai ? <CoachCard initial={review} onSkip={onSkip} skipped={new Set(optimisticSkips)} /> : null}
              score={{ inputs: scoreInputs, open: () => openTab("score") }}
            />
          )}
          {tab === "plan" && <PlanPanel weeks={weeks} logs={logs} today={today} onSkip={onSkip} onMoves={onMoves} />}
          {tab === "log" && <LogPanel weeks={weeks} logs={logs} today={today} painAreas={profile.pain_areas} initialDate={logDate ?? today} mode={runMode(settings.runMode)} />}
          {tab === "score" && <AccountabilityPanel inputs={scoreInputs} onLog={openLog} onToday={() => openTab("today")} mode={runMode(settings.runMode)} />}
          {tab === "library" && <LibraryPanel />}
          {tab === "progress" && <ProgressPanel logs={logs} settings={settings} painAreas={profile.pain_areas} today={today} />}
          </CopyProvider>
          </SupersetProvider>
          </SwapProvider>
        </SetsProvider>
        </WorkoutProvider>
      </VideoProvider>
    </DateLabelsProvider>
    </UnitsProvider>
  );
}

const SettingsLink = () => (
  <Link href="/settings" aria-label="Settings" className="-mr-3 flex h-11 w-11 flex-none items-center justify-center rounded-lg text-muted active:bg-sunk">
    <svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <circle cx="12" cy="12" r="3" />
      <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z" />
    </svg>
  </Link>
);

/** The header for a plan with no 5K goal: where the person is in it, not a countdown */
function PlanHeader({ settings, thisWeek, today }: { settings: PlanSettings; thisWeek: Week | undefined; today: string }) {
  const before = today < settings.startDate;
  const toStart = daysBetween(today, settings.startDate);
  const toLight = thisWeek?.index ? (CUTBACK_EVERY - (thisWeek.index % CUTBACK_EVERY)) % CUTBACK_EVERY : null;
  const days = thisWeek?.days.filter((d) => !d.skipped && !d.added && d.blocks.length).length ?? 0;
  return (
    <header className="flex flex-col gap-3 rounded-md border border-line bg-surface px-[22px] pb-[18px] pt-4" aria-label="Your plan">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0 pt-1.5">
          <div className="label">{MODE_NAMES[runMode(settings.runMode)]}</div>
          <div className="font-display text-[clamp(2.6rem,11vw,3.6rem)] font-bold leading-[0.95] text-accent">{before ? `Starts in ${toStart} day${toStart === 1 ? "" : "s"}` : thisWeek?.index ? `Week ${thisWeek.index}` : "Your plan"}</div>
        </div>
        <SettingsLink />
      </div>
      {!before && thisWeek && (
        <dl className="grid grid-cols-2 gap-2 border-t-2 border-dashed border-line pt-3">
          <Stat label="This week" value={`${days} day${days === 1 ? "" : "s"}${thisWeek.cutback ? " · lighter" : ""}`} />
          <Stat label="Lighter week" value={toLight === 0 ? "This week" : toLight === 1 ? "Next week" : `In ${toLight} weeks`} />
        </dl>
      )}
    </header>
  );
}

function GoalHeader({ settings, goal: g, fitness, thisWeek, daysToTT }: { settings: PlanSettings; goal: NonNullable<ReturnType<typeof goalOf>>; fitness: number; thisWeek: Week | undefined; daysToTT: number }) {
  const dates = useDates();
  const units = useUnits();
  const goal = g.goal5kSec;
  const tenK = predict(goal, 5, 10, 1.06);
  // Hidden for screenshots (GoalsHidden.tsx)
  const [hidden, hide] = useGoalsHidden();
  if (hidden)
    return (
      <header className="flex items-center justify-between gap-2 rounded-md border border-line bg-surface pl-2 pr-[22px]" aria-label="Goal">
        <span className="label min-w-0 flex-1 px-2">Goals hidden</span>
        <GoalsToggle hidden onChange={hide} />
        <SettingsLink />
      </header>
    );
  return (
    <header className="relative flex flex-col gap-3 rounded-md border border-line bg-surface px-[22px] pb-[18px] pt-4" aria-label="Goal">
      <span className="bib-pin left-[9px] top-[9px]" />
      <span className="bib-pin bottom-[9px] left-[9px]" />
      <span className="bib-pin bottom-[9px] right-[9px]" />
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0 pt-1.5">
          <div className="label">5K time trial</div>
          <div className="text-sm font-semibold">{dates.long(g.timeTrialDate)}</div>
        </div>
        <div className="flex flex-none items-center">
          <GoalsToggle hidden={false} onChange={hide} />
          <SettingsLink />
        </div>
      </div>
      <div className="flex items-end justify-between gap-4">
        <div className="min-w-0">
          <div className="font-display text-[clamp(3.6rem,15vw,5.6rem)] font-bold leading-[0.9] text-accent">{goal % 60 === 0 ? `SUB-${goal / 60}` : duration(goal)}</div>
          {thisWeek && (
            <div className="label mt-1.5">
              {PHASE_NAMES[thisWeek.phase]}
              {thisWeek.index ? ` · week ${thisWeek.index}` : ""}
            </div>
          )}
        </div>
        <div className="flex flex-none flex-col items-end pb-1">
          <span className="font-display text-[2.2rem] font-bold leading-none">{daysToTT > 0 ? (dates.hide ? Math.ceil(daysToTT / 7) : daysToTT) : daysToTT === 0 ? "Today" : "Done"}</span>
          <span className="label">{dates.hide ? "weeks to go" : "days to go"}</span>
        </div>
      </div>
      <dl className="grid grid-cols-3 gap-2 border-t-2 border-dashed border-line pt-3">
        <Stat label="Now" value={duration(fitness)} />
        <Stat label="Goal pace" value={units.pace(goalPace(goal))} />
        <Stat label="10K" value={`~${duration(Math.round(tenK / 30) * 30)}`} />
      </dl>
      {settings.raceDate && (
        <p className="-mt-1 text-sm text-muted">
          Then {settings.raceName || "the race"} · {dates.hide ? dates.long(settings.raceDate) : fmtShort(settings.raceDate)}
        </p>
      )}
    </header>
  );
}

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div className="min-w-0">
      <dt className="label">{label}</dt>
      <dd className="truncate font-mono text-base font-medium">{value}</dd>
    </div>
  );
}
