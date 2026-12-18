import { Container, Graphics } from "pixi.js";
import { GridSpatialIndex } from "./spatial";
import type { Point, WorldBounds } from "@pixi-board/core";

import type { ConnectionCurve, ConnectionEdgeVisual, ConnectionStyle, ConnectionVisualState } from "@pixi-board/core";
export type { ConnectionCurve, ConnectionEdgeVisual, ConnectionStyle, ConnectionVisualState } from "@pixi-board/core";

export const defaultConnectionStyle: ConnectionStyle = {
  startColor: "#6366f1",
  endColor: "#06b6d4",
  startOpacity: 1,
  endOpacity: 1,
  width: 2,
  lineType: "solid",
};

const PREVIEW_ID = "__connection_preview__";
const GRADIENT_STEP = 6;
const SELECTION_PADDING = 2;

type PathSample = Point & { distance: number };
type ConnectionEntry = { id: string; view: Graphics; points: PathSample[]; length: number; keys: string[] };
/** Durations in milliseconds; 0 or omitted disables that direction. */
export type ConnectionAnimation = { reveal?: number; retract?: number };
type Progress = { start: number; mode: "in" | "out" };
const easeOut = (t: number) => 1 - (1 - t) ** 3;
const easeIn = (t: number) => t ** 3;
const prefersReducedMotion = () => globalThis.matchMedia?.("(prefers-reduced-motion: reduce)").matches === true;
type ConnectionSegment = { id: string; a: Point; b: Point };

/** One world-space layer: pan/zoom use the parent's matrix, never regenerate paths. */
export class ConnectionRenderLayer {
  readonly container = new Container();
  private readonly entries = new Map<string, ConnectionEntry>();
  private readonly index = new GridSpatialIndex();
  private readonly segments = new Map<string, ConnectionSegment>();
  private visibleIds = new Set<string>();
  private visible = true;
  private selected?: string;
  private style: ConnectionStyle = { ...defaultConnectionStyle };
  private bounds?: WorldBounds;
  private destroyed = false;
  private animation: ConnectionAnimation = {};
  private reducedMotion: () => boolean = prefersReducedMotion;
  private readonly progress = new Map<string, Progress>();
  private readonly edgeVisuals = new Map<string, ConnectionEdgeVisual>();
  private readonly runningIds = new Set<string>();
  private frame = 0;

  constructor(private invalidate: () => void, private detach: () => void) {
    this.container.zIndex = -1_000_000;
    this.container.eventMode = "none";
  }

  setStyle(style: Partial<ConnectionStyle>): void {
    if (this.destroyed) return;
    this.style = normalizeConnectionStyle({ ...this.style, ...style });
    for (const [id, entry] of this.entries) this.draw(entry, id === this.selected);
    this.setVisibleBounds(this.bounds);
    this.invalidate();
  }

  setSelected(id?: string): void {
    if (this.destroyed) return;
    const next = id === PREVIEW_ID ? undefined : id;
    if (this.selected === next) return;
    const previous = this.selected;
    this.selected = next;
    for (const key of [previous, next]) {
      const entry = key === undefined ? undefined : this.entries.get(key);
      if (entry) this.draw(entry, key === next);
    }
    this.invalidate();
  }

  setEnabled(enabled: boolean): void {
    if (this.destroyed) return;
    this.visible = enabled;
    this.container.visible = enabled;
    this.invalidate();
  }

  /** Sets or clears ephemeral per-edge visual state/style without touching document revision. */
  setEdgeVisual(id: string, visual?: ConnectionEdgeVisual): void {
    if (this.destroyed) return;
    this.applyEdgeVisual(id, visual);
    const entry = this.entries.get(id);
    if (entry) this.draw(entry, id === this.selected);
    this.invalidate();
    this.syncRunningLoop();
  }

  /** Batch updates ephemeral per-edge visual states/styles in a single redraw. */
  setEdgeVisuals(
    visuals: ReadonlyMap<string, ConnectionEdgeVisual> | Record<string, ConnectionEdgeVisual | undefined>,
  ): void {
    if (this.destroyed) return;
    const pairs: Iterable<[string, ConnectionEdgeVisual | undefined]> =
      visuals instanceof Map ? visuals.entries() : Object.entries(visuals);
    for (const [id, visual] of pairs) {
      this.applyEdgeVisual(id, visual);
      const entry = this.entries.get(id);
      if (entry) this.draw(entry, id === this.selected);
    }
    this.invalidate();
    this.syncRunningLoop();
  }

  /** Clears all per-edge ephemeral visual overrides and stops running flow animations. */
  clearEdgeVisuals(): void {
    if (this.destroyed || this.edgeVisuals.size === 0) return;
    const touched = [...this.edgeVisuals.keys()];
    this.edgeVisuals.clear();
    this.runningIds.clear();
    for (const id of touched) {
      const entry = this.entries.get(id);
      if (entry) this.draw(entry, id === this.selected);
    }
    this.invalidate();
  }

  private applyEdgeVisual(id: string, visual?: ConnectionEdgeVisual): void {
    if (!visual || (visual.state === undefined && visual.style === undefined) || (visual.state === "idle" && visual.style === undefined)) {
      this.edgeVisuals.delete(id);
      this.runningIds.delete(id);
      return;
    }
    this.edgeVisuals.set(id, {
      ...(visual.state === undefined ? {} : { state: visual.state }),
      ...(visual.style === undefined ? {} : { style: { ...visual.style } }),
    });
    if (visual.state === "running") this.runningIds.add(id);
    else this.runningIds.delete(id);
  }

  private hasVisibleRunning(): boolean {
    if (this.runningIds.size === 0 || !this.visible) return false;
    for (const id of this.runningIds) {
      if (this.entries.has(id) && this.visibleIds.has(id)) return true;
    }
    return false;
  }

  private syncRunningLoop(): void {
    if (this.hasVisibleRunning() && !this.reducedMotion() && typeof requestAnimationFrame === "function") {
      this.schedule();
    }
  }

  setVisibleBounds(bounds?: WorldBounds): void {
    if (this.destroyed) return;
    this.bounds = bounds ? { ...bounds } : undefined;
    const next = new Set<string>();
    if (this.bounds) {
      for (const key of this.index.query(this.paddedBounds(this.bounds))) {
        const segment = this.segments.get(key);
        if (segment) next.add(segment.id);
      }
    } else {
      for (const id of this.entries.keys()) next.add(id);
    }
    // Panning touches only views that were or will be visible, never every entry.
    for (const id of new Set([...this.visibleIds, ...next])) {
      const entry = this.entries.get(id);
      if (entry) entry.view.visible = next.has(id);
    }
    this.visibleIds = next;
    this.syncRunningLoop();
  }

  /** Reveal new connections along their path, retract removed ones back to the source. */
  /** Decides whether animations are skipped (`board.motion.reduced()`, ADR 0020); defaults to the OS setting. */
  setReducedMotion(reduced: () => boolean): void {
    this.reducedMotion = reduced;
  }

  setAnimation(animation: ConnectionAnimation = {}): void {
    this.animation = { ...animation };
  }

  /** `animate` reveals the connection from source to target (see setAnimation). */
  upsert(curve: ConnectionCurve, options: { animate?: boolean } = {}): void {
    if (this.destroyed) return;
    // Re-created while retracting: the retract is cancelled.
    if (this.progress.get(curve.id)?.mode === "out") this.progress.delete(curve.id);
    if (options.animate && this.canAnimate("reveal")) this.progress.set(curve.id, { start: performance.now(), mode: "in" });
    this.disposeEntry(curve.id, false);
    const points = sampleCurve(curve);
    const view = new Graphics();
    const keys: string[] = [];
    const bounds = this.bounds ? this.paddedBounds(this.bounds) : undefined;
    let visible = !bounds;
    for (let i = 1; i < points.length; i++) {
      const a = points[i - 1]!;
      const b = points[i]!;
      const key = JSON.stringify([curve.id, i]);
      const segmentBounds = {
        minX: Math.min(a.x, b.x), minY: Math.min(a.y, b.y),
        maxX: Math.max(a.x, b.x), maxY: Math.max(a.y, b.y),
      };
      keys.push(key);
      this.segments.set(key, { id: curve.id, a, b });
      this.index.insert({ id: key, ...segmentBounds });
      if (bounds && intersects(segmentBounds, bounds)) visible = true;
    }
    const entry = { id: curve.id, view, points, length: points[points.length - 1]!.distance, keys };
    this.entries.set(curve.id, entry);
    this.container.addChild(view);
    view.visible = visible;
    if (visible) this.visibleIds.add(curve.id);
    this.draw(entry, curve.id === this.selected);
    if (this.progress.has(curve.id)) this.schedule();
    this.invalidate();
  }

  /** `animate` retracts the connection back to its source before removing it (see setAnimation). */
  remove(id: string, options: { animate?: boolean } = {}): void {
    if (this.destroyed || !this.entries.has(id)) return;
    if (options.animate && id !== PREVIEW_ID && this.canAnimate("retract")) {
      this.progress.set(id, { start: performance.now(), mode: "out" });
      this.schedule();
      return;
    }
    this.disposeEntry(id);
    this.invalidate();
  }

  private canAnimate(direction: "reveal" | "retract"): boolean {
    return (this.animation[direction] ?? 0) > 0 && typeof requestAnimationFrame === "function" && !this.reducedMotion();
  }

  private schedule(): void {
    if (!this.frame && !this.destroyed) this.frame = requestAnimationFrame((now) => this.tick(now));
  }

  private tick(now: number): void {
    this.frame = 0;
    const drawn = new Set<string>();
    for (const [id, item] of [...this.progress]) {
      const entry = this.entries.get(id);
      const duration = item.mode === "in" ? this.animation.reveal ?? 0 : this.animation.retract ?? 0;
      if (!entry || duration <= 0 || now - item.start >= duration) {
        this.progress.delete(id);
        if (item.mode === "out") this.disposeEntry(id);
        else if (entry) { this.draw(entry, id === this.selected, now); drawn.add(id); }
        continue;
      }
      this.draw(entry, id === this.selected, now);
      drawn.add(id);
    }
    const animateRunning = !this.reducedMotion();
    if (animateRunning && this.visible) {
      for (const id of this.runningIds) {
        if (drawn.has(id) || !this.visibleIds.has(id)) continue;
        const entry = this.entries.get(id);
        if (entry) this.draw(entry, id === this.selected, now);
      }
    }
    this.invalidate();
    if (this.progress.size > 0 || (animateRunning && this.hasVisibleRunning())) this.schedule();
  }

  /** Length drawn right now: the whole path unless it is revealing or retracting. */
  private shownLength(entry: ConnectionEntry): number {
    const item = this.progress.get(entry.id);
    if (!item) return entry.length;
    const duration = item.mode === "in" ? this.animation.reveal ?? 0 : this.animation.retract ?? 0;
    const t = duration > 0 ? Math.min(1, Math.max(0, (performance.now() - item.start) / duration)) : 1;
    return entry.length * (item.mode === "in" ? easeOut(t) : 1 - easeIn(t));
  }

  hitTest(point: Point, tolerance: number): string | undefined {
    if (this.destroyed || !this.visible || !Number.isFinite(tolerance) || tolerance < 0) return;
    let nearest: string | undefined;
    let nearestDistance = tolerance;
    const bounds = {
      minX: point.x - tolerance, minY: point.y - tolerance,
      maxX: point.x + tolerance, maxY: point.y + tolerance,
    };
    for (const key of this.index.query(bounds)) {
      const segment = this.segments.get(key);
      if (!segment || segment.id === PREVIEW_ID || !this.visibleIds.has(segment.id) || this.progress.get(segment.id)?.mode === "out") continue;
      const { a, b } = segment;
      const dx = b.x - a.x;
      const dy = b.y - a.y;
      const t = Math.max(0, Math.min(1,
        ((point.x - a.x) * dx + (point.y - a.y) * dy) / (dx * dx + dy * dy || 1),
      ));
      const distance = Math.hypot(point.x - a.x - t * dx, point.y - a.y - t * dy);
      if (distance <= nearestDistance) {
        nearest = segment.id;
        nearestDistance = distance;
      }
    }
    return nearest;
  }

  destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    if (this.frame) globalThis.cancelAnimationFrame?.(this.frame);
    this.progress.clear();
    this.edgeVisuals.clear();
    this.runningIds.clear();
    for (const id of this.entries.keys()) this.disposeEntry(id);
    this.detach();
    this.container.destroy({ children: true });
    this.invalidate();
  }

  private disposeEntry(id: string, clearProgress = true): void {
    if (clearProgress) this.progress.delete(id);
    const entry = this.entries.get(id);
    if (!entry) return;
    for (const key of entry.keys) {
      this.index.remove(key);
      this.segments.delete(key);
    }
    this.visibleIds.delete(id);
    this.entries.delete(id);
    entry.view.destroy();
  }

  private paddedBounds(bounds: WorldBounds): WorldBounds {
    const padding = this.style.width / 2 + SELECTION_PADDING;
    return {
      minX: bounds.minX - padding, minY: bounds.minY - padding,
      maxX: bounds.maxX + padding, maxY: bounds.maxY + padding,
    };
  }

  private effectiveStyleFor(id: string): { style: ConnectionStyle; state: ConnectionVisualState } {
    const visual = this.edgeVisuals.get(id);
    const state: ConnectionVisualState = visual?.state ?? "idle";
    let base: ConnectionStyle = this.style;
    if (state === "pending") {
      base = { ...base, lineType: "dashed", startOpacity: base.startOpacity * 0.55, endOpacity: base.endOpacity * 0.55 };
    } else if (state === "cached") {
      base = { ...base, startOpacity: base.startOpacity * 0.72, endOpacity: base.endOpacity * 0.72 };
    } else if (state === "error") {
      base = { ...base, startColor: "#ef4444", endColor: "#ef4444", width: Math.max(base.width, 2.2) };
    }
    return {
      state,
      style: visual?.style ? normalizeConnectionStyle({ ...base, ...visual.style }) : base,
    };
  }

  private draw(entry: ConnectionEntry, selected: boolean, now = performance.now()): void {
    const { view, length } = entry;
    const shown = this.shownLength(entry);
    const points = shown < length ? truncatePath(entry.points, shown) : entry.points;
    const { style, state } = this.effectiveStyleFor(entry.id);
    view.clear();
    if (length === 0) return;
    const startColor = parseInt(style.startColor.slice(1), 16);
    const endColor = parseInt(style.endColor.slice(1), 16);
    const colorAt = (distance: number) => {
      const t = distance / length;
      const channel = (shift: number) => Math.round(
        ((startColor >> shift) & 255) * (1 - t) + ((endColor >> shift) & 255) * t,
      );
      return (channel(16) << 16) | (channel(8) << 8) | channel(0);
    };
    const alphaAt = (distance: number) => {
      const t = distance / length;
      return style.startOpacity * (1 - t) + style.endOpacity * t;
    };

    // Draw the entire highlight first so subsequent gradient pieces cannot cover it.
    for (const highlight of selected ? [true, false] : [false]) {
      const width = style.width + (highlight ? SELECTION_PADDING * 2 : 0);
      const color = (distance: number) => highlight ? 0xffffff : colorAt(distance);
      const alpha = (distance: number) => highlight ? 0.85 : alphaAt(distance);
      if (style.lineType === "dotted") {
        // Dots have fixed arc-length centers, independent of Bezier sampling density.
        const spacing = Math.max(8, style.width * 2);
        let cursor = 1;
        for (let distance = 0; distance <= shown; distance += spacing) {
          while (cursor < points.length - 1 && points[cursor]!.distance < distance) cursor++;
          const point = pointAtDistance(points[cursor - 1]!, points[cursor]!, distance);
          view.circle(point.x, point.y, width / 2).fill({ color: color(distance), alpha: alpha(distance) });
        }
        continue;
      }

      // Split at both pattern boundaries and gradient intervals, never skip samples.
      for (let i = 1; i < points.length; i++) {
        const a = points[i - 1]!;
        const b = points[i]!;
        let distance = a.distance;
        while (distance < b.distance) {
          const period = Math.floor(distance / 24);
          const dashEnd = period * 24 + 15;
          const painted = style.lineType === "solid" || distance < dashEnd;
          const patternEnd = style.lineType === "solid" ? b.distance
            : painted ? dashEnd : (period + 1) * 24;
          const end = Math.min(b.distance, patternEnd, distance + GRADIENT_STEP);
          if (painted) {
            const p = pointAtDistance(a, b, distance);
            const q = pointAtDistance(a, b, end);
            const middle = (distance + end) / 2;
            view.moveTo(p.x, p.y).lineTo(q.x, q.y).stroke({
              width, color: color(middle), alpha: alpha(middle), cap: "butt",
            });
          }
          distance = end;
        }
      }
    }

    // Running flow pulses: two lightweight dots gliding along the cached samples.
    if (state === "running" && shown > 0 && !this.reducedMotion()) {
      const speedPxPerMs = 0.14;
      const offset = (now * speedPxPerMs) % shown;
      const pulseRadius = Math.max(2.6, style.width * 1.45);
      for (const shift of [0, shown * 0.5]) {
        const d = (offset + shift) % shown;
        const p = samplePointAt(points, d);
        view.circle(p.x, p.y, pulseRadius).fill({ color: endColor, alpha: 0.95 });
        view.circle(p.x, p.y, pulseRadius * 0.45).fill({ color: 0xffffff, alpha: 0.9 });
      }
    }
  }
}

function samplePointAt(points: readonly PathSample[], distance: number): Point {
  let lo = 0;
  let hi = points.length - 1;
  while (lo + 1 < hi) {
    const mid = (lo + hi) >> 1;
    if (points[mid]!.distance < distance) lo = mid;
    else hi = mid;
  }
  return pointAtDistance(points[lo]!, points[hi]!, distance);
}

function sampleCurve(curve: ConnectionCurve): PathSample[] {
  const distance = Math.max(48, Math.min(400, Math.abs(curve.end.x - curve.start.x) * 0.5));
  const a = curve.start;
  const d = curve.end;
  const b = {
    x: a.x + (curve.startDirection?.x ?? 1) * distance,
    y: a.y + (curve.startDirection?.y ?? 0) * distance,
  };
  const c = {
    x: d.x - (curve.endDirection?.x ?? 1) * distance,
    y: d.y - (curve.endDirection?.y ?? 0) * distance,
  };
  const estimate = Math.hypot(b.x - a.x, b.y - a.y)
    + Math.hypot(c.x - b.x, c.y - b.y) + Math.hypot(d.x - c.x, d.y - c.y);
  const count = Math.max(24, Math.min(192, Math.ceil(estimate / 12)));
  const points: PathSample[] = [];
  let length = 0;
  for (let i = 0; i <= count; i++) {
    const t = i / count;
    const u = 1 - t;
    const point = {
      x: u * u * u * a.x + 3 * u * u * t * b.x + 3 * u * t * t * c.x + t * t * t * d.x,
      y: u * u * u * a.y + 3 * u * u * t * b.y + 3 * u * t * t * c.y + t * t * t * d.y,
    };
    const previous = points[points.length - 1];
    if (previous) length += Math.hypot(point.x - previous.x, point.y - previous.y);
    points.push({ ...point, distance: length });
  }
  return points;
}

function pointAtDistance(a: PathSample, b: PathSample, distance: number): Point {
  const t = b.distance === a.distance ? 0 : (distance - a.distance) / (b.distance - a.distance);
  return { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t };
}

function intersects(a: WorldBounds, b: WorldBounds): boolean {
  return a.minX <= b.maxX && a.maxX >= b.minX && a.minY <= b.maxY && a.maxY >= b.minY;
}

export function normalizeConnectionStyle(value: ConnectionStyle): ConnectionStyle {
  const color = (v: string, fallback: string) => /^#[\da-f]{6}$/i.test(v) ? v : fallback;
  const finite = (v: number, fallback: number) => Number.isFinite(v) ? v : fallback;
  return {
    startColor: color(value.startColor, defaultConnectionStyle.startColor),
    endColor: color(value.endColor, defaultConnectionStyle.endColor),
    startOpacity: Math.min(1, Math.max(0, finite(value.startOpacity, 1))),
    endOpacity: Math.min(1, Math.max(0, finite(value.endOpacity, 1))),
    width: Math.min(32, Math.max(0.5, finite(value.width, 2))),
    lineType: ["solid", "dashed", "dotted"].includes(value.lineType) ? value.lineType : "solid",
  };
}

/** The part of a sampled path up to `distance`; sample distances are kept so colours still follow the full path. */
function truncatePath(points: PathSample[], distance: number): PathSample[] {
  const out: PathSample[] = [points[0]!];
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1]!;
    const b = points[i]!;
    if (b.distance <= distance) { out.push(b); continue; }
    out.push({ ...pointAtDistance(a, b, Math.max(a.distance, distance)), distance: Math.max(a.distance, distance) });
    break;
  }
  if (out.length < 2) out.push({ ...out[0]! });
  return out;
}
