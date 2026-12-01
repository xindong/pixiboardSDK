import type { WorldBounds } from "./types";

/**
 * Snapping math (ADR 0019). Pure functions over world-space rectangles: no
 * renderer, no document access, so hosts, gesture sessions and agent layout
 * can all share them.
 *
 * Bounds snapping collects the six lines of every target (left / centre /
 * right, top / middle / bottom) once, sorted, and then answers each frame
 * with a binary search: the moving box's chosen edges each look up their
 * nearest target line, and the smallest correction within the threshold
 * wins per axis. Guides cover every target line the corrected box ends up
 * aligned with, spanning the box and all aligned targets.
 */

/** Which lines of a box take part: its minimum edge, centre line or maximum edge. */
export type SnapEdgeKind = "min" | "center" | "max";
/** One target line at `at`; `from`/`to` is the target's extent along the line (for guides). */
export type SnapLine = { at: number; from: number; to: number };
/** Sorted target lines: `x` holds vertical lines, `y` horizontal ones. */
export type SnapTargets = { x: SnapLine[]; y: SnapLine[] };
/** A guide in world units: `axis: "x"` is a vertical line at x = `at` from y = `from` to `to`. */
export type SnapGuide = { axis: "x" | "y"; at: number; from: number; to: number };
/** Correction to add to the moving box, plus the guides to show. */
export type SnapResult = { dx: number; dy: number; guides: SnapGuide[] };
/** Which edges of the moving box snap, per axis; an empty list leaves that axis alone. */
export type SnapEdges = { x?: readonly SnapEdgeKind[]; y?: readonly SnapEdgeKind[] };

const ALL_EDGES: readonly SnapEdgeKind[] = ["min", "center", "max"];
/** Lines closer than this (world units) count as the same line when building guides. */
const SAME_LINE = 0.5;

const edgeX = (b: WorldBounds, kind: SnapEdgeKind) => (kind === "min" ? b.minX : kind === "max" ? b.maxX : (b.minX + b.maxX) / 2);
const edgeY = (b: WorldBounds, kind: SnapEdgeKind) => (kind === "min" ? b.minY : kind === "max" ? b.maxY : (b.minY + b.maxY) / 2);

/** Builds sorted target lines from the boxes the moving box may align with. */
export function collectSnapTargets(targets: readonly WorldBounds[]): SnapTargets {
  const x: SnapLine[] = [];
  const y: SnapLine[] = [];
  for (const b of targets) {
    for (const kind of ALL_EDGES) {
      x.push({ at: edgeX(b, kind), from: b.minY, to: b.maxY });
      y.push({ at: edgeY(b, kind), from: b.minX, to: b.maxX });
    }
  }
  x.sort((a, b) => a.at - b.at);
  y.sort((a, b) => a.at - b.at);
  return { x, y };
}

/** Index of the first line with `at >= value`. */
function lowerBound(lines: readonly SnapLine[], value: number): number {
  let lo = 0;
  let hi = lines.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (lines[mid]!.at < value) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

/** Smallest correction that puts one of `values` on a line within `threshold`. */
function nearestCorrection(values: readonly number[], lines: readonly SnapLine[], threshold: number): number | undefined {
  let best: number | undefined;
  for (const value of values) {
    const index = lowerBound(lines, value);
    for (const line of [lines[index - 1], lines[index]]) {
      if (!line) continue;
      const delta = line.at - value;
      if (Math.abs(delta) <= threshold && (best === undefined || Math.abs(delta) < Math.abs(best))) best = delta;
    }
  }
  return best;
}

/** Guides for every value that lies on a target line, each spanning `from`..`to` and all aligned targets. */
function guidesOn(axis: "x" | "y", values: readonly number[], lines: readonly SnapLine[], from: number, to: number): SnapGuide[] {
  const guides: SnapGuide[] = [];
  for (const value of values) {
    if (guides.some((guide) => Math.abs(guide.at - value) < SAME_LINE)) continue;
    let start = from;
    let end = to;
    let hit = false;
    for (let i = lowerBound(lines, value - SAME_LINE); i < lines.length && lines[i]!.at <= value + SAME_LINE; i++) {
      hit = true;
      start = Math.min(start, lines[i]!.from);
      end = Math.max(end, lines[i]!.to);
    }
    if (hit) guides.push({ axis, at: value, from: start, to: end });
  }
  return guides;
}

/**
 * Snaps `bounds` to the nearest target lines within `threshold` (world units).
 * By default all three lines of each axis take part; a resize passes only the
 * edges its handle moves. Lines already aligned without a correction still
 * produce guides.
 */
export function snapBounds(bounds: WorldBounds, targets: SnapTargets, threshold: number, edges: SnapEdges = {}): SnapResult {
  const xKinds = edges.x ?? ALL_EDGES;
  const yKinds = edges.y ?? ALL_EDGES;
  const dx = xKinds.length ? nearestCorrection(xKinds.map((k) => edgeX(bounds, k)), targets.x, threshold) ?? 0 : 0;
  const dy = yKinds.length ? nearestCorrection(yKinds.map((k) => edgeY(bounds, k)), targets.y, threshold) ?? 0 : 0;
  const moved = { minX: bounds.minX + dx, maxX: bounds.maxX + dx, minY: bounds.minY + dy, maxY: bounds.maxY + dy };
  return {
    dx,
    dy,
    guides: [
      ...guidesOn("x", xKinds.map((k) => edgeX(moved, k)), targets.x, moved.minY, moved.maxY),
      ...guidesOn("y", yKinds.map((k) => edgeY(moved, k)), targets.y, moved.minX, moved.maxX),
    ],
  };
}

/**
 * Rounds the chosen edges of `bounds` to the nearest multiple of `gridSize`
 * (default: the top-left corner, i.e. `min` on both axes). With several edges
 * on one axis the smallest correction wins. Grid snapping draws no guides:
 * the grid itself is the guide.
 */
export function snapBoundsToGrid(bounds: WorldBounds, gridSize: number, edges: SnapEdges = { x: ["min"], y: ["min"] }): SnapResult {
  if (!Number.isFinite(gridSize) || gridSize <= 0) throw new RangeError("gridSize must be a positive finite number");
  const correction = (values: number[]) => {
    let best: number | undefined;
    for (const value of values) {
      const delta = Math.round(value / gridSize) * gridSize - value;
      if (best === undefined || Math.abs(delta) < Math.abs(best)) best = delta;
    }
    return best ?? 0;
  };
  return {
    dx: correction((edges.x ?? []).map((k) => edgeX(bounds, k))),
    dy: correction((edges.y ?? []).map((k) => edgeY(bounds, k))),
    guides: [],
  };
}

/**
 * Grid levels: lines sit on multiples of `size` world units; when zooming
 * moves the on-screen spacing outside [`minScreenSize`, 2 × `minScreenSize`)
 * the grid switches level by a factor of two — sparser when zoomed out (never
 * a grey wash), subdivided when zoomed in (down to `size × 2^minLevel`).
 */
export type GridLevels = { size: number; minScreenSize: number; minLevel: number };
export const GRID_DEFAULTS: Readonly<GridLevels> = { size: 12, minScreenSize: 10, minLevel: -1 };

/** World spacing of the grid level shown at `scale` (shared by grid backgrounds and grid snapping). */
export function gridSizeAt(scale: number, levels: Partial<GridLevels> = {}): number {
  const { size, minScreenSize, minLevel } = { ...GRID_DEFAULTS, ...levels };
  if (!Number.isFinite(scale) || scale <= 0) throw new RangeError("scale must be a positive finite number");
  const level = Math.max(minLevel, Math.ceil(Math.log2(minScreenSize / (size * scale))));
  return size * 2 ** level;
}
