"use client";

// "Skip this day?": asked before a day is skipped, because the link sits next to "Move to another day" and one
// tap used to skip at once. Moving comes first whenever the day can move (it costs nothing in the Score);
// skipping is the second choice and can be put back from the day ("Restore") or the confirmation's Undo.

import { useEffect, useRef } from "react";

export function SkipSheet({ title, carries, onMove, onSkip, onClose }: { title: string; /** Its upper-body work folds onto another day */ carries: boolean; /** Opens the move sheet; left out when the day can't move */ onMove?: () => void; onSkip: () => void; onClose: () => void }) {
  const closeRef = useRef<HTMLButtonElement>(null);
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
        aria-label={`Skip ${title}`}
        onClick={(e) => e.stopPropagation()}
        className="sheet-max flex w-full max-w-[520px] flex-col gap-3 overflow-y-auto rounded-t-2xl border border-line bg-surface p-4 pb-[max(16px,env(safe-area-inset-bottom,0px))] sm:rounded-2xl"
      >
        <div className="flex items-center justify-between gap-3">
          <div className="min-w-0">
            <div className="label">Not doing this one?</div>
            <h3 className="truncate font-display text-xl font-bold">{title}</h3>
          </div>
          <button ref={closeRef} className="btn-ghost" onClick={onClose}>
            Cancel
          </button>
        </div>
        {onMove ? (
          <>
            <button className="btn" onClick={onMove}>
              Move it to another day
            </button>
            <p className="text-sm text-muted">Moving keeps the workout in your week and costs nothing in your Score.</p>
          </>
        ) : (
          <p className="text-sm text-muted">There&apos;s no day left this week to move it to.</p>
        )}
        <button className={onMove ? "btn-ghost" : "btn"} onClick={onSkip}>
          Skip it this week
        </button>
        <p className="text-sm text-muted">
          A skipped workout counts half as much as a missed one.{carries ? " Its upper-body work moves to another lifting day." : ""} You can restore it from the day at any time.
        </p>
      </div>
    </div>
  );
}
