/**
 * Pure placement geometry shared by agent writes, capabilities and host UI
 * ("tidy"). Nothing here touches a document (ADR 0018).
 *
 * Conventions: connections flow left to right (source on the left, target on
 * the right), matching how connections are drawn from a node's right edge to
 * the next node's left edge.
 */

export type LayoutRect = { x: number; y: number; width: number; height: number };
export type LayoutSize = { width: number; height: number };
export type LayoutEdge = { source: string; target: string };
export type LayoutSide = "right" | "left" | "below" | "above";
export type LayoutItem = LayoutSize & { id: string };

export type LayoutSpacing = {
  /** Gap between neighbours on the same row. */
  gap: number;
  /** Gap between rows; hosts with labels above nodes should include the label height. */
  rowGap: number;
  /** Gap between connected columns, wide enough to read the connection curve. */
  columnGap: number;
  /** Gap between a newly placed group and existing content. */
  groupGap: number;
};

export const DEFAULT_LAYOUT_SPACING: Readonly<LayoutSpacing> = { gap: 40, rowGap: 68, columnGap: 120, groupGap: 120 };

/**
 * Default style of the built-in text node. The renderer applies the same
 * values, so estimated sizes match what is drawn.
 */
export const TEXT_DEFAULTS = { fontSize: 26, lineHeight: 1.3, maxWidth: 480, minWidth: 48 } as const;

export type TextSizeOptions = { fontSize?: number; lineHeight?: number; width?: number; maxWidth?: number };

const WIDE = /[ᄀ-ᅟ⺀-꓏가-힣豈-﫿︰-﹏＀-｠￠-￦]/;

/**
 * Estimated size of plain text. Wide (CJK) characters count as 1.1em and
 * others as 0.6em — deliberately generous so text does not wrap unexpectedly.
 * With `width`, only the height is computed for that width.
 */
export function estimateTextSize(text: string, options: TextSizeOptions = {}): LayoutSize {
  const fontSize = options.fontSize ?? TEXT_DEFAULTS.fontSize;
  const lineHeight = fontSize * (options.lineHeight ?? TEXT_DEFAULTS.lineHeight);
  const advance = (ch: string) => fontSize * (WIDE.test(ch) ? 1.1 : 0.6);
  const lines = (text || " ").split(/\r?\n/).map((line) => Array.from(line).reduce((sum, ch) => sum + advance(ch), 0));
  const width = Math.round(options.width ?? Math.max(TEXT_DEFAULTS.minWidth, Math.min(options.maxWidth ?? TEXT_DEFAULTS.maxWidth, Math.ceil(Math.max(...lines)) + 12)));
  const rows = lines.reduce((count, used) => count + Math.max(1, Math.ceil(used / Math.max(1, width))), 0);
  return { width, height: Math.ceil(rows * lineHeight) };
}

export function rectsOverlap(a: LayoutRect, b: LayoutRect, padding = 0): boolean {
  return a.x < b.x + b.width + padding && b.x < a.x + a.width + padding && a.y < b.y + b.height + padding && b.y < a.y + a.height + padding;
}

export function rectsBounds(rects: readonly LayoutRect[]): LayoutRect | undefined {
  if (!rects.length) return undefined;
  const minX = Math.min(...rects.map((r) => r.x));
  const minY = Math.min(...rects.map((r) => r.y));
  const maxX = Math.max(...rects.map((r) => r.x + r.width));
  const maxY = Math.max(...rects.map((r) => r.y + r.height));
  return { x: minX, y: minY, width: maxX - minX, height: maxY - minY };
}

/** Moves `box` by `step` until it clears every obstacle (bounded). */
function slide(box: LayoutRect, obstacles: readonly LayoutRect[], step: { x: number; y: number }, padding: number): LayoutRect {
  let current = box;
  for (let i = 0; i < 500 && obstacles.some((o) => rectsOverlap(current, o, padding)); i++) {
    current = { ...current, x: current.x + step.x, y: current.y + step.y };
  }
  return current;
}

/**
 * Places `size` on one side of `anchor` (top-aligned beside, left-aligned
 * above/below). If that spot is taken it keeps moving along the same side.
 */
export function placeNear(
  size: LayoutSize,
  anchor: LayoutRect,
  side: LayoutSide,
  obstacles: readonly LayoutRect[],
  options: { gap?: number; spacing?: Partial<LayoutSpacing> } = {},
): LayoutRect {
  const spacing = { ...DEFAULT_LAYOUT_SPACING, ...options.spacing };
  const gap = options.gap ?? spacing.gap;
  const vertical = Math.max(gap, spacing.rowGap);
  const start = {
    right: { x: anchor.x + anchor.width + gap, y: anchor.y },
    left: { x: anchor.x - gap - size.width, y: anchor.y },
    below: { x: anchor.x, y: anchor.y + anchor.height + vertical },
    above: { x: anchor.x, y: anchor.y - vertical - size.height },
  }[side];
  const step = side === "right" || side === "left" ? { x: 0, y: size.height + spacing.rowGap } : { x: size.width + spacing.gap, y: 0 };
  return slide({ ...start, width: size.width, height: size.height }, obstacles, step, spacing.gap / 2);
}

/** Groups items into connected components; each keeps the input order. */
export function connectedComponents<T extends { id: string }>(items: readonly T[], edges: readonly LayoutEdge[]): T[][] {
  const ids = new Set(items.map((item) => item.id));
  const links = new Map<string, string[]>();
  const link = (a: string, b: string) => { const list = links.get(a) ?? []; list.push(b); links.set(a, list); };
  for (const e of edges) {
    if (e.source === e.target || !ids.has(e.source) || !ids.has(e.target)) continue;
    link(e.source, e.target);
    link(e.target, e.source);
  }
  const seen = new Set<string>();
  const groups: T[][] = [];
  for (const item of items) {
    if (seen.has(item.id) || !links.has(item.id)) continue;
    const members = new Set<string>();
    const stack = [item.id];
    seen.add(item.id);
    while (stack.length) {
      const id = stack.pop()!;
      members.add(id);
      for (const next of links.get(id) ?? []) if (!seen.has(next)) { seen.add(next); stack.push(next); }
    }
    groups.push(items.filter((candidate) => members.has(candidate.id)));
  }
  return groups;
}

export type LayeredBlock = { ids: string[]; offsets: Map<string, { x: number; y: number }>; width: number; height: number };

/**
 * Layered layout of one connected component: longest-path layers from left to
 * right (back edges of cycles are ignored), a few barycenter sweeps to reduce
 * crossings, each column centred vertically.
 */
export function layoutLayered(
  items: readonly (LayoutItem & { order?: number })[],
  edges: readonly LayoutEdge[],
  spacing: Partial<LayoutSpacing> = {},
): LayeredBlock {
  const { rowGap, columnGap } = { ...DEFAULT_LAYOUT_SPACING, ...spacing };
  const ids = new Set(items.map((n) => n.id));
  const out = new Map<string, string[]>();
  for (const e of edges) {
    if (e.source === e.target || !ids.has(e.source) || !ids.has(e.target)) continue;
    out.set(e.source, [...(out.get(e.source) ?? []), e.target]);
  }
  const state = new Map<string, 1 | 2>();
  const forward: LayoutEdge[] = [];
  const visit = (id: string) => {
    state.set(id, 1);
    for (const next of out.get(id) ?? []) {
      if (state.get(next) === 1) continue;
      forward.push({ source: id, target: next });
      if (!state.has(next)) visit(next);
    }
    state.set(id, 2);
  };
  for (const n of items) if (!state.has(n.id)) visit(n.id);

  const preds = new Map<string, string[]>();
  const succs = new Map<string, string[]>();
  for (const e of forward) {
    preds.set(e.target, [...(preds.get(e.target) ?? []), e.source]);
    succs.set(e.source, [...(succs.get(e.source) ?? []), e.target]);
  }
  const layerOf = new Map<string, number>();
  const level = (id: string): number => {
    const known = layerOf.get(id);
    if (known !== undefined) return known;
    const value = Math.max(-1, ...(preds.get(id) ?? []).map(level)) + 1;
    layerOf.set(id, value);
    return value;
  };
  for (const n of items) level(n.id);
  const layers: (LayoutItem & { order?: number })[][] = [];
  const ordered = [...items].sort((a, b) => (a.order ?? 0) - (b.order ?? 0));
  for (const n of ordered) (layers[layerOf.get(n.id)!] ??= []).push(n);

  const index = new Map<string, number>();
  layers.forEach((layer) => layer.forEach((n, i) => index.set(n.id, i)));
  const sweep = (neighbors: Map<string, string[]>, layer: LayoutItem[]) => {
    const key = (n: LayoutItem) => {
      const list = neighbors.get(n.id) ?? [];
      return list.length ? list.reduce((sum, id) => sum + (index.get(id) ?? 0), 0) / list.length : index.get(n.id)!;
    };
    layer.sort((a, b) => key(a) - key(b));
    layer.forEach((n, i) => index.set(n.id, i));
  };
  for (let pass = 0; pass < 4; pass++) {
    for (let i = 1; i < layers.length; i++) sweep(preds, layers[i]);
    for (let i = layers.length - 2; i >= 0; i--) sweep(succs, layers[i]);
  }

  const heights = layers.map((layer) => layer.reduce((sum, n, i) => sum + n.height + (i ? rowGap : 0), 0));
  const total = Math.max(0, ...heights);
  const offsets = new Map<string, { x: number; y: number }>();
  let x = 0;
  layers.forEach((layer, i) => {
    let y = (total - heights[i]) / 2;
    for (const n of layer) { offsets.set(n.id, { x, y }); y += n.height + rowGap; }
    x += Math.max(...layer.map((n) => n.width)) + columnGap;
  });
  return { ids: items.map((n) => n.id), offsets, width: Math.max(0, x - columnGap), height: total };
}

/**
 * Relative layout of a batch (origin at its top-left). Connected items are
 * layered left to right; the rest form one row (up to four), a near-square
 * grid, or — with `stack`, for items hanging off an existing node — one column.
 */
export function arrangeGroup(
  items: readonly LayoutItem[],
  edges: readonly LayoutEdge[],
  options: { stack?: boolean; spacing?: Partial<LayoutSpacing> } = {},
): Map<string, { x: number; y: number }> {
  const spacing = { ...DEFAULT_LAYOUT_SPACING, ...options.spacing };
  const result = new Map<string, { x: number; y: number }>();
  const ordered = items.map((item, order) => ({ ...item, order }));
  const blocks = connectedComponents(ordered, edges).map((group) => layoutLayered(group, edges, spacing));
  const grouped = new Set(blocks.flatMap((block) => block.ids));
  let y = 0;
  for (const block of blocks) {
    for (const id of block.ids) { const o = block.offsets.get(id)!; result.set(id, { x: o.x, y: y + o.y }); }
    y += block.height + spacing.rowGap;
  }
  const loose = items.filter((item) => !grouped.has(item.id));
  const columns = options.stack ? 1 : loose.length <= 4 ? loose.length : Math.ceil(Math.sqrt(loose.length));
  let x = 0;
  let rowHeight = 0;
  loose.forEach((item, i) => {
    if (i > 0 && i % columns === 0) { y += rowHeight + spacing.rowGap; x = 0; rowHeight = 0; }
    result.set(item.id, { x, y });
    x += item.width + spacing.gap;
    rowHeight = Math.max(rowHeight, item.height);
  });
  return result;
}

/**
 * Where to put a new group: right of `anchor` and vertically centred on it;
 * otherwise right of existing content, top-aligned; at the origin on an empty
 * board. Moves down until it clears existing content.
 */
export function placeGroup(
  size: LayoutSize,
  anchor: LayoutRect | undefined,
  existing: readonly LayoutRect[],
  spacing: Partial<LayoutSpacing> = {},
): { x: number; y: number } {
  const { gap, groupGap } = { ...DEFAULT_LAYOUT_SPACING, ...spacing };
  const content = rectsBounds(existing);
  const start = anchor
    ? { x: anchor.x + anchor.width + groupGap, y: Math.round(anchor.y + anchor.height / 2 - size.height / 2) }
    : content ? { x: content.x + content.width + groupGap, y: content.y } : { x: 0, y: 0 };
  const placed = slide({ ...start, width: size.width, height: size.height }, existing, { x: 0, y: groupGap }, gap / 2);
  return { x: placed.x, y: placed.y };
}
