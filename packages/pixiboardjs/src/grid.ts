import { GRID_DEFAULTS, gridSizeAt, type GridLevels } from "@pixi-board/core";
import type { PixiBoard } from "./types";

/**
 * Background grid (ADR 0019): dots or lines painted as the CSS background of
 * the element behind a transparent canvas. Nothing enters the Pixi scene; a
 * viewport change only rewrites the background size and position, so the
 * cost does not depend on the number of nodes.
 *
 * Lines sit on multiples of the grid size in world units and switch level by
 * a factor of two as the zoom changes (`gridSizeAt`), the same levels grid
 * snapping uses by default — what you see is what you snap to.
 *
 * Colours come from CSS so hosts theme them:
 *   --pixiboard-grid-dot-color   (default rgb(0 0 0 / 0.18))
 *   --pixiboard-grid-line-color  (default rgb(0 0 0 / 0.065))
 */
export type GridMode = "dots" | "lines" | "none";

export type GridOptions = {
  /** Element painted with the grid; normally the canvas container (the canvas must be transparent). */
  container: HTMLElement;
  mode?: GridMode;
  /** Grid levels; defaults to `GRID_DEFAULTS`, matching the default `snapping.gridSize`. */
  levels?: Partial<GridLevels>;
  /** Dot radius in CSS pixels. */
  dotRadius?: number;
};

export type Grid = {
  mode(): GridMode;
  setMode(mode: GridMode): void;
  /** Re-reads the viewport; called automatically on viewport changes. */
  refresh(): void;
  /** Removes the grid and restores the container's background styles. */
  destroy(): void;
};

const PROPERTIES = ["backgroundImage", "backgroundSize", "backgroundPosition"] as const;
const MODES = new Set<GridMode>(["dots", "lines", "none"]);

export function attachGrid(board: PixiBoard, options: GridOptions): Grid {
  const { container } = options;
  const levels = { ...GRID_DEFAULTS, ...options.levels };
  const radius = options.dotRadius ?? 1;
  const saved = Object.fromEntries(PROPERTIES.map((key) => [key, container.style[key]])) as Record<(typeof PROPERTIES)[number], string>;
  const dot = "var(--pixiboard-grid-dot-color, rgb(0 0 0 / 0.18))";
  const line = "var(--pixiboard-grid-line-color, rgb(0 0 0 / 0.065))";
  const images: Record<Exclude<GridMode, "none">, string> = {
    dots: `radial-gradient(circle, ${dot} 0 ${radius}px, transparent ${radius + 0.35}px)`,
    lines: `linear-gradient(to right, ${line} 0 1px, transparent 1px), linear-gradient(to bottom, ${line} 0 1px, transparent 1px)`,
  };
  let mode: GridMode = "none";
  let destroyed = false;
  const wrap = (value: number, step: number) => ((value % step) + step) % step;

  const refresh = () => {
    if (destroyed || mode === "none" || board.signal.aborted) return;
    const { scale, offset } = board.viewport.get();
    const step = gridSizeAt(scale, levels) * scale;
    // A dot is drawn in the middle of its tile, so dots shift by half a tile
    // to land on grid intersections.
    const shift = mode === "dots" ? step / 2 : 0;
    const position = `${wrap(offset.x - shift, step)}px ${wrap(offset.y - shift, step)}px`;
    const size = `${step}px ${step}px`;
    container.style.backgroundSize = mode === "dots" ? size : `${size}, ${size}`;
    container.style.backgroundPosition = mode === "dots" ? position : `${position}, ${position}`;
  };

  const setMode = (next: GridMode) => {
    if (!MODES.has(next)) throw new RangeError(`grid mode must be "dots", "lines" or "none"; got ${String(next)}`);
    if (destroyed) return;
    mode = next;
    container.dataset.pixiboardGrid = mode;
    if (mode === "none") {
      for (const key of PROPERTIES) container.style[key] = saved[key];
      return;
    }
    container.style.backgroundImage = images[mode];
    refresh();
  };

  setMode(options.mode ?? "dots");
  const off = board.on("viewport:change", refresh);
  return {
    mode: () => mode,
    setMode,
    refresh,
    destroy: () => {
      if (destroyed) return;
      destroyed = true;
      off();
      for (const key of PROPERTIES) container.style[key] = saved[key];
      delete container.dataset.pixiboardGrid;
    },
  };
}
