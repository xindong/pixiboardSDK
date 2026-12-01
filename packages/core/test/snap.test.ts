import { describe, expect, it } from "vitest";
import { collectSnapTargets, GRID_DEFAULTS, gridSizeAt, snapBounds, snapBoundsToGrid, type WorldBounds } from "../src";

const box = (x: number, y: number, w: number, h: number): WorldBounds => ({ minX: x, minY: y, maxX: x + w, maxY: y + h });

describe("snapBounds", () => {
  const targets = collectSnapTargets([box(0, 0, 100, 50), box(300, 200, 80, 80)]);

  it("snaps an edge to the nearest target edge and draws a guide across both boxes", () => {
    const result = snapBounds(box(4, 120, 60, 40), targets, 6);
    expect(result.dx).toBe(-4);
    expect(result.dy).toBe(0);
    expect(result.guides).toContainEqual({ axis: "x", at: 0, from: 0, to: 160 });
  });

  it("aligns centre lines", () => {
    const result = snapBounds(box(318, 30, 40, 20), targets, 6); // centre 338 → 340
    expect(result.dx).toBe(2);
    expect(result.guides.some((g) => g.axis === "x" && g.at === 340)).toBe(true);
  });

  it("snaps both axes independently", () => {
    expect(snapBounds(box(103, 197, 50, 50), targets, 6)).toMatchObject({ dx: -3, dy: 3 });
  });

  it("leaves boxes outside the threshold alone", () => {
    expect(snapBounds(box(500, 500, 10, 10), targets, 6)).toEqual({ dx: 0, dy: 0, guides: [] });
  });

  it("prefers the smallest correction", () => {
    const t = collectSnapTargets([box(0, 0, 10, 10), box(13, 100, 10, 10)]);
    expect(snapBounds(box(12, 300, 50, 10), t, 6).dx).toBe(1);
  });

  it("draws guides for lines already aligned, spanning every aligned target", () => {
    const t = collectSnapTargets([box(0, 0, 10, 10), box(0, 500, 10, 10)]);
    const result = snapBounds(box(0, 200, 30, 30), t, 6);
    expect(result.dx).toBe(0);
    expect(result.guides).toContainEqual({ axis: "x", at: 0, from: 0, to: 510 });
  });

  it("only snaps the requested edges (a resize moves one side)", () => {
    // Right edge 98 would snap to 100, but only the left edge is allowed to move.
    const result = snapBounds(box(40, 300, 58, 10), targets, 6, { x: ["min"], y: [] });
    expect(result).toEqual({ dx: 0, dy: 0, guides: [] });
    expect(snapBounds(box(40, 300, 58, 10), targets, 6, { x: ["max"], y: [] }).dx).toBe(2);
  });

  it("works with no targets", () => {
    expect(snapBounds(box(1, 1, 1, 1), collectSnapTargets([]), 6)).toEqual({ dx: 0, dy: 0, guides: [] });
  });
});

describe("snapBoundsToGrid", () => {
  it("rounds the top-left corner by default", () => {
    expect(snapBoundsToGrid(box(13, -7, 40, 40), 12)).toEqual({ dx: -1, dy: -5, guides: [] });
  });

  it("rounds the requested edges, taking the smallest correction", () => {
    // right edge 47 → 48 (+1)
    expect(snapBoundsToGrid(box(13, 0, 34, 10), 12, { x: ["max"], y: [] })).toEqual({ dx: 1, dy: 0, guides: [] });
  });

  it("rejects a non-positive grid", () => {
    expect(() => snapBoundsToGrid(box(0, 0, 1, 1), 0)).toThrow(RangeError);
  });
});

describe("gridSizeAt", () => {
  it("keeps the on-screen spacing within [min, 2 × min)", () => {
    for (const scale of [0.05, 0.2, 0.5, 0.8, 1, 1.5, 3]) {
      const onScreen = gridSizeAt(scale) * scale;
      expect(onScreen).toBeGreaterThanOrEqual(GRID_DEFAULTS.minScreenSize - 1e-9);
      expect(onScreen).toBeLessThan(GRID_DEFAULTS.minScreenSize * 2);
    }
  });

  it("uses the base size at 1× and stops subdividing at minLevel", () => {
    expect(gridSizeAt(1)).toBe(12);
    expect(gridSizeAt(0.5)).toBe(24);
    expect(gridSizeAt(16)).toBe(6);
  });
});
