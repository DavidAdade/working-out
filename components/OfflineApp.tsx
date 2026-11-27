"use client";

// The app from the copy saved on this phone, for when the server can't be reached: the error screen on "/"
// and the /offline page the service worker opens with no signal. Without a saved copy, `fallback` shows.
// Never blank: a line while the copy is read, and `fallback` if the phone's storage doesn't answer.

import { useEffect, useState } from "react";
import { loadSnapshot } from "@/lib/offline";
import { safeTimeZone, todayIn } from "@/lib/plan/dates.ts";
import Dashboard, { type DashboardProps } from "./Dashboard";

/** How long the saved copy may take to open before `fallback` shows instead (it still opens if it arrives later) */
const LOAD_MAX_MS = 3000;

export default function OfflineApp({ fallback }: { fallback: React.ReactNode }) {
  const [state, setState] = useState<{ data: DashboardProps; savedAt: number } | null | "loading">("loading");

  useEffect(() => {
    let live = true;
    // IndexedDB can hang on a cold launch (it never answers): don't sit on "Opening…" for ever
    const slow = setTimeout(() => live && setState((cur) => (cur === "loading" ? null : cur)), LOAD_MAX_MS);
    void loadSnapshot<DashboardProps>().then((snap) => {
      clearTimeout(slow);
      if (!live) return;
      // "Today" moves on even when the data can't
      setState(snap ? { data: { ...snap.data, today: todayIn(safeTimeZone(snap.data.profile.timezone)) }, savedAt: snap.savedAt } : null);
    });
    return () => {
      live = false;
      clearTimeout(slow);
    };
  }, []);

  if (state === "loading")
    return (
      <>
        <p role="status" className="mt-8 text-center text-muted">
          Opening your saved workouts…
        </p>
        {/* This is also what the saved /offline page shows before its scripts run. If they never do (not saved on
            this phone, no signal to fetch them), the fallback comes up by itself after a few seconds: shown by
            default and held back by an animation, so it's there at once where animations are off. */}
        <style>{`@keyframes wf-late{0%,99%{opacity:0;visibility:hidden}100%{opacity:1;visibility:visible}}`}</style>
        <div style={{ animation: `wf-late ${LOAD_MAX_MS + 1000}ms linear` }}>{fallback}</div>
      </>
    );
  if (!state) return <>{fallback}</>;
  return <Dashboard {...state.data} offline={{ savedAt: state.savedAt }} />;
}
