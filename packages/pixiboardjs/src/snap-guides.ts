import type { SnapGuide } from "@pixi-board/core";
import type { PixiBoard } from "./types";

/**
 * Snap guides (ADR 0019): draws the live gesture's `snap:guides` as 1px DOM
 * lines over the canvas. Elements are pooled and only repositioned; the
 * guides follow the viewport if it moves mid-gesture.
 *
 * Elements get `<prefix>-snap-guide` and `data-axis="x" | "y"`; the colour is
 * `--pixiboard-snap-guide-color` (default `#f43f5e`), so hosts can theme it.
 */
export type SnapGuidesOptions = {
  /** Positioned element over the canvas, measured like the canvas surface (`viewport.toScreen`). */
  container: HTMLElement;
  /** Extra length on both ends, in CSS pixels, so a guide shows past the boxes it joins. */
  extend?: number;
  classPrefix?: string;
};

export type SnapGuides = {
  /** Guides currently shown, in world units. */
  guides(): readonly SnapGuide[];
  destroy(): void;
};

export function attachSnapGuides(board: PixiBoard, options: SnapGuidesOptions): SnapGuides {
  const extend = options.extend ?? 6;
  const prefix = options.classPrefix ?? "pixiboard";
  const pool: HTMLElement[] = [];
  let current: SnapGuide[] = [];

  const element = (index: number): HTMLElement => {
    const existing = pool[index];
    if (existing) return existing;
    const created = document.createElement("div");
    created.className = `${prefix}-snap-guide`;
    created.setAttribute("aria-hidden", "true");
    Object.assign(created.style, {
      position: "absolute",
      pointerEvents: "none",
      background: "var(--pixiboard-snap-guide-color, #f43f5e)",
    });
    options.container.appendChild(created);
    pool[index] = created;
    return created;
  };

  const draw = () => {
    current.forEach((guide, index) => {
      const el = element(index);
      const vertical = guide.axis === "x";
      const a = board.viewport.toScreen(vertical ? { x: guide.at, y: guide.from } : { x: guide.from, y: guide.at });
      const b = board.viewport.toScreen(vertical ? { x: guide.at, y: guide.to } : { x: guide.to, y: guide.at });
      el.dataset.axis = guide.axis;
      el.style.display = "block";
      Object.assign(el.style, vertical
        ? { left: `${Math.round(a.x) - 0.5}px`, top: `${a.y - extend}px`, width: "1px", height: `${b.y - a.y + extend * 2}px` }
        : { left: `${a.x - extend}px`, top: `${Math.round(a.y) - 0.5}px`, width: `${b.x - a.x + extend * 2}px`, height: "1px" });
    });
    for (let i = current.length; i < pool.length; i++) pool[i]!.style.display = "none";
  };

  const offGuides = board.on("snap:guides", (event) => {
    current = event.guides;
    draw();
  });
  const offViewport = board.on("viewport:change", () => {
    if (current.length) draw();
  });
  return {
    guides: () => current,
    destroy: () => {
      offGuides();
      offViewport();
      for (const el of pool) el.remove();
      pool.length = 0;
      current = [];
    },
  };
}
