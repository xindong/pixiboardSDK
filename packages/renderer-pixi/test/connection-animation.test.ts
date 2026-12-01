import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ConnectionRenderLayer } from "../src/connections";

const curve = { id: "e1", start: { x: 0, y: 0 }, end: { x: 300, y: 0 } };
let frames: Array<(now: number) => void> = [];
let now = 0;

beforeEach(() => {
  frames = [];
  now = 0;
  vi.stubGlobal("requestAnimationFrame", (callback: (now: number) => void) => { frames.push(callback); return frames.length; });
  vi.stubGlobal("cancelAnimationFrame", () => undefined);
  vi.spyOn(performance, "now").mockImplementation(() => now);
});
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

const advance = (to: number) => {
  now = to;
  const pending = frames;
  frames = [];
  for (const callback of pending) callback(now);
};
const shown = (layer: ConnectionRenderLayer, id = "e1") => {
  const entry = (layer as unknown as { entries: Map<string, { length: number }> }).entries.get(id);
  return entry ? (layer as unknown as { shownLength(entry: unknown): number }).shownLength(entry) / entry.length : undefined;
};

describe("ConnectionRenderLayer animation", () => {
  it("draws the whole path immediately without animation", () => {
    const layer = new ConnectionRenderLayer(() => undefined, () => undefined);
    layer.upsert(curve);
    expect(shown(layer)).toBe(1);
    layer.remove("e1");
    expect(shown(layer)).toBeUndefined();
  });

  it("reveals a new connection from source to target", () => {
    const layer = new ConnectionRenderLayer(() => undefined, () => undefined);
    layer.setAnimation({ reveal: 400 });
    layer.upsert(curve, { animate: true });
    expect(shown(layer)).toBe(0);
    advance(200);
    expect(shown(layer)!).toBeGreaterThan(0.5);
    expect(shown(layer)!).toBeLessThan(1);
    advance(400);
    expect(shown(layer)).toBe(1);
    expect(frames).toHaveLength(0);
  });

  it("keeps revealing when the path is redrawn mid-animation (node dragged)", () => {
    const layer = new ConnectionRenderLayer(() => undefined, () => undefined);
    layer.setAnimation({ reveal: 400 });
    layer.upsert(curve, { animate: true });
    advance(100);
    layer.upsert({ ...curve, end: { x: 320, y: 10 } });
    expect(shown(layer)!).toBeGreaterThan(0);
    expect(shown(layer)!).toBeLessThan(1);
  });

  it("retracts a removed connection, ignores clicks on it, then disposes it", () => {
    const layer = new ConnectionRenderLayer(() => undefined, () => undefined);
    layer.setAnimation({ retract: 300 });
    layer.upsert(curve);
    expect(layer.hitTest({ x: 150, y: 0 }, 4)).toBe("e1");
    layer.remove("e1", { animate: true });
    expect(shown(layer)).toBe(1);
    expect(layer.hitTest({ x: 150, y: 0 }, 4)).toBeUndefined();
    advance(150);
    expect(shown(layer)!).toBeLessThan(1);
    advance(300);
    expect(shown(layer)).toBeUndefined();
  });

  it("cancels a retract when the connection is created again", () => {
    const layer = new ConnectionRenderLayer(() => undefined, () => undefined);
    layer.setAnimation({ retract: 300 });
    layer.upsert(curve);
    layer.remove("e1", { animate: true });
    layer.upsert(curve);
    advance(400);
    expect(shown(layer)).toBe(1);
  });
});
