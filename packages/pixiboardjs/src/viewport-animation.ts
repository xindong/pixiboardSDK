import type { ViewportSnapshot } from "@pixi-board/core";

export type ViewportAnimationOptions = {
  /** Milliseconds, default 480. */
  duration?: number;
  /** Maps linear progress 0..1 to eased progress. Default ease-in-out cubic. */
  easing?: (t: number) => number;
  signal?: AbortSignal;
};

/**
 * - `completed`: reached the target.
 * - `interrupted`: something else moved the viewport (the user panned or zoomed); the animation yielded.
 * - `cancelled`: cancel(), the signal, or a newer animateTo replaced it.
 */
export type ViewportAnimationResult = "completed" | "interrupted" | "cancelled";
export type ViewportAnimation = { readonly finished: Promise<ViewportAnimationResult>; cancel(): void };

type ViewportPort = { get(): ViewportSnapshot; set(value: ViewportSnapshot): void };

const easeInOutCubic = (t: number) => (t < 0.5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2);
const same = (a: ViewportSnapshot, b: ViewportSnapshot) =>
  Math.abs(a.scale / b.scale - 1) < 1e-6 && Math.abs(a.offset.x - b.offset.x) < 0.01 && Math.abs(a.offset.y - b.offset.y) < 0.01;

/** Scale interpolates geometrically so zooming in and out feel equally fast. */
export function interpolateViewport(from: ViewportSnapshot, to: ViewportSnapshot, t: number): ViewportSnapshot {
  return {
    scale: from.scale * (to.scale / from.scale) ** t,
    offset: { x: from.offset.x + (to.offset.x - from.offset.x) * t, y: from.offset.y + (to.offset.y - from.offset.y) * t },
  };
}

/**
 * Animates a viewport to `target`. Each frame checks that the viewport is
 * still where the last frame put it; if not, the user (or other code) moved it
 * and the animation stops without fighting back. Jumps immediately when
 * motion is reduced, animation frames are unavailable, or duration is 0.
 */
export function animateViewport(
  port: ViewportPort,
  target: ViewportSnapshot,
  options: ViewportAnimationOptions = {},
  /** `board.motion.reduced()` (ADR 0020); standalone callers fall back to the OS setting. */
  reducedMotion: boolean = systemPrefersReducedMotion(),
): ViewportAnimation {
  const duration = options.duration ?? 480;
  const easing = options.easing ?? easeInOutCubic;
  const from = port.get();
  const reduced = reducedMotion;
  if (duration <= 0 || reduced || typeof requestAnimationFrame !== "function" || same(from, target) || options.signal?.aborted) {
    if (!options.signal?.aborted) port.set(target);
    return { finished: Promise.resolve(options.signal?.aborted ? "cancelled" : "completed"), cancel: () => undefined };
  }
  let resolve!: (result: ViewportAnimationResult) => void;
  const finished = new Promise<ViewportAnimationResult>((done) => { resolve = done; });
  let frame = 0;
  let done = false;
  let last = from;
  let start: number | undefined;
  const stop = (result: ViewportAnimationResult) => {
    if (done) return;
    done = true;
    if (frame) cancelAnimationFrame(frame);
    options.signal?.removeEventListener("abort", onAbort);
    resolve(result);
  };
  const onAbort = () => stop("cancelled");
  options.signal?.addEventListener("abort", onAbort, { once: true });
  const tick = (now: number) => {
    frame = 0;
    if (done) return;
    if (!same(port.get(), last)) { stop("interrupted"); return; }
    start ??= now;
    const t = Math.min(1, (now - start) / duration);
    if (t >= 1) { port.set(target); stop("completed"); return; }
    last = interpolateViewport(from, target, easing(t));
    port.set(last);
    // Read back: hosts may clamp scale, and the comparison must use what was applied.
    last = port.get();
    frame = requestAnimationFrame(tick);
  };
  frame = requestAnimationFrame(tick);
  return { finished, cancel: () => stop("cancelled") };
}

/** The OS "reduce motion" setting; false where media queries are unavailable. */
export function systemPrefersReducedMotion(): boolean {
  return globalThis.matchMedia?.("(prefers-reduced-motion: reduce)").matches === true;
}
