"use client";

import { usePathname } from "next/navigation";
import OfflineApp from "@/components/OfflineApp";

// Anything that slips past the app's own error handling lands here instead of a blank "Application error".
// On the home screen that's almost always the server or Supabase being unreachable, so show the copy saved on this phone.
export default function Error() {
  const message = (
    <main className="card mt-8 items-start">
      <h1 className="font-display text-2xl font-bold">Something went wrong</h1>
      <p className="text-muted">Usually a dropped connection. Sets you ticked are kept on this phone and sync once you&apos;re back online.</p>
      <div className="flex gap-2">
        {/* A full load, not reset(): with no signal the service worker answers it with the offline page */}
        <button className="btn" onClick={() => window.location.replace(window.location.pathname)}>
          Try again
        </button>
      </div>
    </main>
  );
  return usePathname() === "/" ? <OfflineApp fallback={message} /> : message;
}
