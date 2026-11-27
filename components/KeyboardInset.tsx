"use client";

import { useEffect } from "react";

// The iPhone keyboard doesn't shrink the page: anything pinned to the bottom of the screen (every sheet) carries
// on underneath it. This keeps two CSS variables on <html> up to date from the visual viewport, the part of the
// page actually on screen:
//   --kb   how much of the bottom of the screen the keyboard covers (0px with it away)
//   --vvh  the height still visible
// `.sheet-overlay` and `.sheet-max` (globals.css) use them to sit a sheet on top of the keyboard. Where the
// browser has no visual viewport nothing is set and the classes fall back to the whole screen.

/** Smaller changes are the browser's own bars coming and going, not a keyboard */
const MIN_KEYBOARD_PX = 60;

export default function KeyboardInset() {
  useEffect(() => {
    const vv = window.visualViewport;
    if (!vv) return;
    const root = document.documentElement;
    let frame = 0;
    const timers = new Set<ReturnType<typeof setTimeout>>();
    let last = 0;
    const measure = () => {
      frame = 0;
      const covered = root.clientHeight - vv.height - vv.offsetTop;
      const kb = covered >= MIN_KEYBOARD_PX ? Math.round(covered) : 0;
      root.style.setProperty("--kb", `${kb}px`);
      root.style.setProperty("--vvh", `${Math.round(vv.height)}px`);
      if (kb === last) return;
      const opened = kb > last;
      last = kb;
      // A sheet has just shrunk to fit above the keyboard: the field being typed in may have ended up outside
      // what the sheet shows. Bring it back, once the new size is laid out. (Fields on the page itself are
      // scrolled into view by the browser.)
      const el = document.activeElement;
      if (!opened || !(el instanceof HTMLElement) || !el.closest('[role="dialog"]')) return;
      requestAnimationFrame(() => {
        const r = el.getBoundingClientRect();
        if (r.top < vv.offsetTop + 8 || r.bottom > vv.offsetTop + vv.height - 8) el.scrollIntoView({ block: "center" });
      });
    };
    const queue = () => {
      if (!frame) frame = requestAnimationFrame(measure);
    };
    // A field taking or losing focus: iOS reports the new size only once the keyboard has finished sliding
    const nudge = () => {
      queue();
      for (const ms of [150, 400]) {
        const t = setTimeout(() => {
          timers.delete(t);
          queue();
        }, ms);
        timers.add(t);
      }
    };
    measure();
    vv.addEventListener("resize", queue);
    vv.addEventListener("scroll", queue);
    window.addEventListener("focusin", nudge);
    window.addEventListener("focusout", nudge);
    return () => {
      vv.removeEventListener("resize", queue);
      vv.removeEventListener("scroll", queue);
      window.removeEventListener("focusin", nudge);
      window.removeEventListener("focusout", nudge);
      if (frame) cancelAnimationFrame(frame);
      for (const t of timers) clearTimeout(t);
      root.style.removeProperty("--kb");
      root.style.removeProperty("--vvh");
    };
  }, []);
  return null;
}
