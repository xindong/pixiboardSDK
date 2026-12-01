import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { animateViewport, interpolateViewport } from "../src/viewport-animation";

type View = { scale: number; offset: { x: number; y: number } };
let frames: Array<(now: number) => void> = [];
const advance = (now: number) => { const pending = frames; frames = []; for (const callback of pending) callback(now); };
const port = (initial: View) => { let value = initial; return { get: () => value, set: (next: View) => { value = next; } }; };

beforeEach(() => {
  frames = [];
  vi.stubGlobal("requestAnimationFrame", (callback: (now: number) => void) => { frames.push(callback); return frames.length; });
  vi.stubGlobal("cancelAnimationFrame", () => undefined);
});
afterEach(() => vi.unstubAllGlobals());

describe("animateViewport", () => {
  const from: View = { scale: 0.25, offset: { x: 0, y: 0 } };
  const to: View = { scale: 1, offset: { x: 400, y: 200 } };

  it("interpolates scale geometrically", () => {
    expect(interpolateViewport(from, to, 0.5).scale).toBeCloseTo(0.5);
  });

  it("moves through intermediate frames and lands exactly on the target", async () => {
    const viewport = port(from);
    const animation = animateViewport(viewport, to, { duration: 400 });
    advance(0);
    advance(200);
    const mid = viewport.get();
    expect(mid.scale).toBeGreaterThan(from.scale);
    expect(mid.scale).toBeLessThan(to.scale);
    advance(400);
    expect(viewport.get()).toEqual(to);
    await expect(animation.finished).resolves.toBe("completed");
  });

  it("yields when something else moves the viewport", async () => {
    const viewport = port(from);
    const animation = animateViewport(viewport, to, { duration: 400 });
    advance(0);
    advance(100);
    viewport.set({ scale: 3, offset: { x: -50, y: -50 } }); // the user zooms
    advance(200);
    await expect(animation.finished).resolves.toBe("interrupted");
    expect(viewport.get().scale).toBe(3);
  });

  it("can be cancelled and jumps when duration is 0", async () => {
    const viewport = port(from);
    const animation = animateViewport(viewport, to, { duration: 400 });
    animation.cancel();
    await expect(animation.finished).resolves.toBe("cancelled");
    const instant = animateViewport(viewport, to, { duration: 0 });
    expect(viewport.get()).toEqual(to);
    await expect(instant.finished).resolves.toBe("completed");
  });
});
