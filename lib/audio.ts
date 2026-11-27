// Short beeps that play on top of Apple Music or Spotify, the way running apps do, or not at all.
// iOS gives a web page the "playback" audio session by default, and starting an AudioContext with it
// pauses whatever else is playing. The Audio Session API (Safari 16.4+) lets the page ask for "ambient"
// instead, which mixes with other apps (and stays quiet with the silent switch on). Without that API
// there is no way to promise we won't stop the music, so we play nothing.
//
// Rules: nothing here runs on page load or when the app comes back to the screen. A context is only made
// inside a tap (`prime()`, or a sound played from a tap); a sound played later, e.g. from a timer, reuses that
// context or stays silent. Sounds only play while the page is on screen.
//
// One context is kept for the whole workout (LINGER_MS after its last use), not one per rest: every new
// context makes iOS start the page's audio session again, and that start is the moment music can be cut off.
// A superset showed it: the first exercise's tick ends the rest (which used to close the context) and the
// second one's starts the next rest (a new context, a new session), so the music stopped on the second tick.
// It is closed when the app leaves the screen with no timer counting, so iOS has nothing to resume on return.

type SessionNavigator = Navigator & { audioSession?: { type: string } };

let ctx: AudioContext | null = null;
/** Kept open between sounds (a rest timer is counting down) instead of closing when idle */
let held = false;
let idle: ReturnType<typeof setTimeout> | null = null;
/** How long an unused context stays open: longer than any rest or the gap between two sets */
const LINGER_MS = 15 * 60_000;
let watching = false;

/** Whether this browser can mix sounds with other apps' audio. False means every call here is silent. */
export function canPlay(): boolean {
  return typeof navigator !== "undefined" && !!(navigator as SessionNavigator).audioSession && typeof AudioContext !== "undefined";
}

/** Ask for the ambient session. Must happen before any context is created or resumed. */
function ambient(): boolean {
  if (!canPlay()) return false;
  const s = (navigator as SessionNavigator).audioSession!;
  try {
    // Before a new context the type is set again even when it already reads "ambient": the session it starts
    // must be an ambient one, and a session iOS ended with the last context isn't promised to remember
    if (!ctx && s.type === "ambient") s.type = "auto";
    if (s.type !== "ambient") s.type = "ambient";
    return s.type === "ambient";
  } catch {
    return false;
  }
}

/**
 * Get audio ready during a tap, so a later sound (the end of a rest) is allowed to play.
 * `hold` keeps the context open until `release()`. Returns false when sound is off for this browser.
 */
export function prime(hold = false): boolean {
  if (!ambient()) return false;
  if (hold) held = true;
  try {
    ctx ??= new AudioContext();
    watch();
    linger();
    if (ctx.state !== "running") void ctx.resume().catch(() => {});
    return true;
  } catch {
    ctx = null;
    return false;
  }
}

/** Done with audio for now. The context stays for the next set's rest; it closes after LINGER_MS unused. */
export function release() {
  held = false;
  linger();
}

function linger() {
  if (idle) clearTimeout(idle);
  idle = setTimeout(() => {
    idle = null;
    if (!held) close();
  }, LINGER_MS);
}

/** Leaving the screen with no timer counting: close, so iOS has no audio of ours to bring back on return */
function watch() {
  if (watching) return;
  watching = true;
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden" && !held) close();
  });
}

function close() {
  if (idle) clearTimeout(idle);
  idle = null;
  const c = ctx;
  ctx = null;
  void c?.close().catch(() => {});
}

/** Whether we're inside a tap. Safari 16.4+ has the User Activation API; without it, assume not. */
const tapping = () => !!(navigator as Navigator & { userActivation?: { isActive: boolean } }).userActivation?.isActive;

type Note = [at: number, freq: number, len: number, vol: number, wave?: OscillatorType];

function play(notes: Note[]) {
  if (typeof document === "undefined" || document.visibilityState !== "visible") return;
  // Outside a tap, only an already-open context is used: a sound never creates one on load or on return
  if (ctx ? !ambient() : !tapping() || !prime()) return;
  const c = ctx!;
  const go = () => {
    if (c.state !== "running" || c !== ctx) return;
    try {
      const t0 = c.currentTime + 0.02;
      for (const [at, f, len, vol, wave] of notes) {
        const o = c.createOscillator();
        const g = c.createGain();
        o.type = wave ?? "sine";
        o.frequency.value = f;
        // A 10 ms fade-in, so no note starts with a click
        g.gain.setValueAtTime(0.0001, t0 + at);
        g.gain.linearRampToValueAtTime(vol, t0 + at + 0.01);
        g.gain.exponentialRampToValueAtTime(0.001, t0 + at + len);
        o.connect(g).connect(c.destination);
        o.start(t0 + at);
        o.stop(t0 + at + len);
      }
    } catch {}
    linger();
  };
  // Only play right away: a suspended context would otherwise play stale beeps whenever it resumes
  if (c.state === "running") go();
  else {
    const asked = Date.now();
    void c.resume().then(() => Date.now() - asked < 400 && go(), () => {});
  }
}

/** A short tick: the last seconds of a countdown */
export const tick = () => play([[0, 1000, 0.06, 0.12]]);

/** Time's up: two beeps and a higher one */
export const chime = () =>
  play([
    [0, 880, 0.2, 0.2],
    [0.25, 880, 0.2, 0.2],
    [0.5, 1320, 0.35, 0.2],
  ]);

/** A rising arpeggio for a win, such as a new best */
export const celebrate = () =>
  play([
    [0, 660, 0.12, 0.15],
    [0.1, 880, 0.12, 0.15],
    [0.2, 1100, 0.12, 0.15],
    [0.3, 1320, 0.3, 0.18],
  ]);

/** A whole workout done: a quick rising C-major run that lands on a ringing chord, about 1.8 s */
export const fanfare = () =>
  play([
    [0, 523.25, 0.3, 0.11, "triangle"],
    [0.11, 659.25, 0.3, 0.11, "triangle"],
    [0.22, 783.99, 0.3, 0.11, "triangle"],
    [0.36, 1046.5, 1.45, 0.13, "triangle"],
    [0.36, 659.25, 1.3, 0.06],
    [0.36, 783.99, 1.3, 0.06],
    [0.36, 2093, 0.8, 0.025],
  ]);
