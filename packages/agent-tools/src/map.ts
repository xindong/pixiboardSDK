import { placeGroup, rectsBounds, rectsOverlap, resolveTextContent, type BoardNode, type JsonValue, type NodeTextContent } from "@pixi-board/core";

/**
 * Plain-text views of a board for Agents (ADR 0021): a canvas map (one line
 * per node, groups, connections) and a full context block for messages.
 * Pure functions over a document snapshot — no renderer, no host. Host facts
 * (local paths, attachment notes, rules, preferences) come in through
 * callbacks and sections, never from here.
 */

export type CanvasTextLocale = "en" | "zh-CN";
export type MapRect = { x: number; y: number; width: number; height: number };
export type MapConnection = { source: string; target: string };
export type MapScope = "all" | "focus" | "area";
type TextContentOf = (type: string) => NodeTextContent | undefined;

const LABELS = {
  en: {
    sep: " | ",
    canvas: (revision: number) => `Canvas · revision ${revision}`,
    empty: "empty",
    count: (n: number, byType: string) => `${n} node${n === 1 ? "" : "s"} (${byType})`,
    list: ", ",
    bounds: (x: number, y: number, w: number, h: number) => `bounds ${x},${y} → ${w}×${h}`,
    freeSpot: (x: number, y: number) => `Next free spot for new content: x ${x}, y ${y}`,
    nodes: "Nodes (id | type | name | x,y width×height)",
    otherNodes: "Other nodes (id | type | name | x,y width×height)",
    listedAll: "all nodes are listed",
    listedSome: (shown: number, total: number, scope: MapScope) =>
      `${shown} of ${total} nodes are listed (${scope === "area" ? "inside the area" : scope === "focus" ? "around the focus" : "in view first"})`,
    groups: "Groups (nodes linked by connections)",
    group: (i: number) => `group ${i}: `,
    connections: "Connections (from → to)",
    hidden: "hidden",
    more: 'Not everything is listed. Read more with {type:"map", focus:[ids]} or {type:"map", area:{x,y,width,height}}, or {type:"nodes", ids:[...]}.',
    selected: (n: number) => `Selected nodes (${n})`,
    textHead: (n: number) => `text (${n} characters):`,
    textCut: (n: number) => `[truncated — ${n} characters in total; read the node's file for the rest]`,
    snapshot: "This is a snapshot from when the message was sent; writes always apply to the latest board.",
  },
  "zh-CN": {
    sep: "｜",
    canvas: (revision: number) => `画布 · 第 ${revision} 版`,
    empty: "空画布",
    count: (n: number, byType: string) => `共 ${n} 个节点（${byType}）`,
    list: "、",
    bounds: (x: number, y: number, w: number, h: number) => `范围 ${x},${y} → ${w}×${h}`,
    freeSpot: (x: number, y: number) => `新内容的建议落点：x ${x}, y ${y}`,
    nodes: "节点（id｜类型｜名称｜x,y 宽×高）",
    otherNodes: "其他节点（id｜类型｜名称｜x,y 宽×高）",
    listedAll: "已列出全部节点",
    listedSome: (shown: number, total: number, scope: MapScope) =>
      `列出了 ${total} 个节点中的 ${shown} 个（${scope === "area" ? "区域内" : scope === "focus" ? "关注节点周边" : "视野内优先"}）`,
    groups: "组（由连线连在一起的节点）",
    group: (i: number) => `组 ${i}：`,
    connections: "连线（from → to）",
    hidden: "隐藏",
    more: '没有全部列出。需要更多时读取 {type:"map", focus:[节点 id]}、{type:"map", area:{x,y,width,height}} 或 {type:"nodes", ids:[...]}。',
    selected: (n: number) => `选中的节点（${n}）`,
    textHead: (n: number) => `全文（${n} 字）：`,
    textCut: (n: number) => `[已截断，共 ${n} 字；完整内容请读取节点原文件]`,
    snapshot: "以上是发送时的画布快照；写入总是基于画布的最新状态。",
  },
} as const;

const isRecord = (value: unknown): value is Record<string, JsonValue> => !!value && typeof value === "object" && !Array.isArray(value);
const round = (value: number) => Math.round(value);
const readingOrder = (a: BoardNode, b: BoardNode) => a.y - b.y || a.x - b.x;
const oneLine = (value: string) => value.replace(/[\r\n\t]+/g, " ").replace(/[|｜]/g, "/").trim();

/** Text a node carries per its type's textContent, when it lives in a prop. */
export function nodeTextProp(node: BoardNode, textContent: TextContentOf = (type) => resolveTextContent(type, undefined)): string | undefined {
  const declared = textContent(node.type);
  if (declared?.source !== "prop" || !isRecord(node.props)) return undefined;
  const value = node.props[declared.key];
  return typeof value === "string" ? value : undefined;
}

/** Short human label: name, then props.name, then the first 24 characters of its text. */
export function nodeMapLabel(node: BoardNode, textContent?: TextContentOf): string | undefined {
  if (node.name) return oneLine(node.name);
  const props = isRecord(node.props) ? node.props : {};
  if (typeof props.name === "string" && props.name) return oneLine(props.name);
  const text = nodeTextProp(node, textContent);
  return text ? oneLine(text).slice(0, 24) || undefined : undefined;
}

export type SelectMapNodesInput = {
  nodes: readonly BoardNode[];
  connections: readonly MapConnection[];
  /** Nodes to centre on: they come first, then connected nodes, the viewport, then the nearest others. */
  focus?: readonly string[];
  /** Only nodes overlapping this rectangle. Takes precedence over focus. */
  area?: MapRect;
  /** What the user is looking at; listed early. */
  viewport?: MapRect;
  /** How many nearest nodes to add around a focus. Default 20. */
  nearest?: number;
};

/** Which nodes a map should list, most relevant first (ADR 0021). */
export function selectMapNodes(input: SelectMapNodesInput): { scope: MapScope; nodes: BoardNode[] } {
  const nodes = [...input.nodes];
  if (input.area) {
    const area = input.area;
    return { scope: "area", nodes: nodes.filter((node) => rectsOverlap(node, area)).sort(readingOrder) };
  }
  const byId = new Map(nodes.map((node) => [node.id, node]));
  const inView = (node: BoardNode) => !!input.viewport && rectsOverlap(node, input.viewport);
  const focus = (input.focus ?? []).map((id) => byId.get(id)).filter((node): node is BoardNode => !!node);
  if (!focus.length) {
    const sorted = nodes.sort(readingOrder);
    return { scope: "all", nodes: [...sorted.filter(inView), ...sorted.filter((node) => !inView(node))] };
  }
  const out: BoardNode[] = [];
  const seen = new Set<string>();
  const take = (list: BoardNode[]) => { for (const node of list) if (!seen.has(node.id)) { seen.add(node.id); out.push(node); } };
  take(focus);
  const focusIds = new Set(focus.map((node) => node.id));
  const linked: BoardNode[] = [];
  for (const edge of input.connections) {
    if (focusIds.has(edge.source)) linked.push(byId.get(edge.target)!);
    if (focusIds.has(edge.target)) linked.push(byId.get(edge.source)!);
  }
  take(linked.filter(Boolean).sort(readingOrder));
  take(nodes.filter(inView).sort(readingOrder));
  const box = rectsBounds(focus)!;
  const cx = box.x + box.width / 2;
  const cy = box.y + box.height / 2;
  const distance = (node: BoardNode) => Math.hypot(node.x + node.width / 2 - cx, node.y + node.height / 2 - cy);
  take(nodes.filter((node) => !seen.has(node.id)).sort((a, b) => distance(a) - distance(b)).slice(0, Math.max(0, input.nearest ?? 20)));
  return { scope: "focus", nodes: out };
}

type MapParts = {
  revision: number;
  nodes: readonly BoardNode[];
  locale: CanvasTextLocale;
};

/** Header lines: revision, counts by type, bounds, and where new content would go. */
function headerLines({ revision, nodes, locale }: MapParts): string[] {
  const t = LABELS[locale];
  if (!nodes.length) return [`${t.canvas(revision)} · ${t.empty}`, t.freeSpot(0, 0)];
  const byType = new Map<string, number>();
  for (const node of nodes) byType.set(node.type, (byType.get(node.type) ?? 0) + 1);
  const counts = [...byType].sort((a, b) => b[1] - a[1]).map(([type, n]) => `${type} ${n}`).join(t.list);
  const rects = nodes.filter((node) => node.visible !== false).map((node) => ({ x: node.x, y: node.y, width: node.width, height: node.height }));
  const box = rectsBounds(rects);
  const spot = placeGroup({ width: 320, height: 240 }, undefined, rects);
  return [
    [t.canvas(revision), t.count(nodes.length, counts), ...(box ? [t.bounds(round(box.x), round(box.y), round(box.width), round(box.height))] : [])].join(" · "),
    t.freeSpot(round(spot.x), round(spot.y)),
  ];
}

function nodeLine(node: BoardNode, locale: CanvasTextLocale, textContent?: TextContentOf): string {
  const t = LABELS[locale];
  const label = nodeMapLabel(node, textContent) ?? "-";
  const fields = [node.id, node.type, label, `${round(node.x)},${round(node.y)} ${round(node.width)}×${round(node.height)}`];
  if (node.visible === false) fields.push(t.hidden);
  return fields.join(t.sep);
}

type BodyInput = {
  locale: CanvasTextLocale;
  title: string;
  /** Candidates in priority order. */
  listed: readonly BoardNode[];
  /** Already shown elsewhere (e.g. selected nodes): counted for groups and connections, not listed again. */
  known?: readonly BoardNode[];
  connections: readonly MapConnection[];
  total: number;
  scope: MapScope;
  budget: number;
  textContent?: TextContentOf;
};

/** Node lines, groups and connections within a character budget; shrinks the list until it fits. */
function renderBody(input: BodyInput): { text: string; complete: boolean; listedIds: string[] } {
  const t = LABELS[input.locale];
  const lines = input.listed.map((node) => nodeLine(node, input.locale, input.textContent));
  const knownIds = new Set((input.known ?? []).map((node) => node.id));
  const render = (count: number) => {
    const shown = new Set(input.listed.slice(0, count).map((node) => node.id));
    const all = new Set([...shown, ...knownIds]);
    const edges = input.connections.filter((edge) => all.has(edge.source) && all.has(edge.target));
    const complete = shown.size + knownIds.size >= input.total;
    const parts = [
      `## ${input.title}`,
      complete ? t.listedAll : t.listedSome(shown.size + knownIds.size, input.total, input.scope),
      ...lines.slice(0, count),
    ];
    const groups = connectedGroups([...all], edges);
    if (groups.length) parts.push("", `## ${t.groups}`, ...groups.map((group, i) => t.group(i + 1) + group.join(t.list)));
    if (edges.length) parts.push("", `## ${t.connections}`, ...wrapEdges(edges));
    if (!complete) parts.push("", t.more);
    return { text: parts.join("\n"), complete };
  };
  // Grow while it fits (cheap estimate), then shrink until the exact text fits.
  let count = 0;
  let size = 200;
  for (const line of lines) { if (size + line.length + 1 > input.budget * 0.8) break; size += line.length + 1; count++; }
  let out = render(count);
  while (out.text.length > input.budget && count > 0) { count = Math.max(0, count - Math.max(1, Math.ceil(count * 0.1))); out = render(count); }
  while (count < lines.length) { const next = render(count + 1); if (next.text.length > input.budget) break; count++; out = next; }
  return { ...out, listedIds: input.listed.slice(0, count).map((node) => node.id) };
}

function connectedGroups(ids: string[], edges: readonly MapConnection[]): string[][] {
  const parent = new Map(ids.map((id) => [id, id]));
  const find = (id: string): string => { let root = id; while (parent.get(root) !== root) root = parent.get(root)!; parent.set(id, root); return root; };
  for (const edge of edges) parent.set(find(edge.source), find(edge.target));
  const groups = new Map<string, string[]>();
  for (const id of ids) { const root = find(id); groups.set(root, [...(groups.get(root) ?? []), id]); }
  return [...groups.values()].filter((group) => group.length > 1);
}

function wrapEdges(edges: readonly MapConnection[]): string[] {
  const out: string[] = [];
  let line = "";
  for (const edge of edges) {
    const item = `${edge.source}→${edge.target}`;
    if (line && line.length + item.length + 2 > 120) { out.push(line); line = ""; }
    line = line ? `${line}  ${item}` : item;
  }
  if (line) out.push(line);
  return out;
}

export type FormatCanvasMapInput = {
  revision: number;
  /** Every node on the board: used for counts, bounds and the free spot. */
  nodes: readonly BoardNode[];
  connections: readonly MapConnection[];
  /** Nodes to list in priority order, usually from selectMapNodes. Defaults to all nodes. */
  listed?: readonly BoardNode[];
  scope?: MapScope;
  /** Maximum characters. Default 16000. */
  budget?: number;
  locale?: CanvasTextLocale;
  /** Where each type keeps its text, for short labels. Defaults to the "text" convention. */
  textContent?: TextContentOf;
};
export type CanvasMap = { text: string; complete: boolean; listedIds: string[] };

/** A compact text map of the board (ADR 0021). */
export function formatCanvasMap(input: FormatCanvasMapInput): CanvasMap {
  const locale = input.locale ?? "en";
  const t = LABELS[locale];
  const header = headerLines({ revision: input.revision, nodes: input.nodes, locale }).join("\n");
  const listed = input.listed ?? [...input.nodes].sort(readingOrder);
  const body = renderBody({
    locale, title: t.nodes, listed, connections: input.connections, total: input.nodes.length,
    scope: input.scope ?? "all", budget: Math.max(200, (input.budget ?? 16000) - header.length - 2), textContent: input.textContent,
  });
  return { text: `${header}\n\n${body.text}`, complete: body.complete, listedIds: body.listedIds };
}

export type CanvasContextSection = {
  title: string;
  text: string;
  /** Before the board details (default) or after them. */
  placement?: "start" | "end";
};

export type BuildCanvasContextInput = {
  revision: number;
  nodes: readonly BoardNode[];
  connections: readonly MapConnection[];
  /** Nodes the user pointed at: listed first with full details. */
  selection?: readonly string[];
  viewport?: MapRect;
  /** Maximum characters for the whole block. Default 32000. */
  budget?: number;
  /** Characters shared by the full texts of selected nodes. Default 12000. */
  textBudget?: number;
  /** Boards with at most this many nodes are listed whole. Default 80. */
  mapThreshold?: number;
  locale?: CanvasTextLocale;
  textContent?: TextContentOf;
  /** Text of nodes whose text lives in an asset; the host reads it beforehand. */
  readText?(node: BoardNode): string | undefined;
  /** Extra lines for a selected node: local paths, attachment notes… */
  annotate?(node: BoardNode): readonly string[];
  /** Host sections such as working rules or user preferences. */
  sections?: readonly CanvasContextSection[];
};
export type CanvasContext = {
  text: string;
  /** False when some nodes or texts did not fit. */
  complete: boolean;
  /** Selected nodes whose text was cut. */
  truncated: string[];
  listedIds: string[];
};

/**
 * Everything an Agent needs to act on a board without reading it first
 * (ADR 0021): header, host sections, selected nodes with position, size,
 * host annotations and full text, then a map of the rest — within a budget.
 */
export function buildCanvasContext(input: BuildCanvasContextInput): CanvasContext {
  const locale = input.locale ?? "en";
  const t = LABELS[locale];
  const budget = input.budget ?? 32000;
  const byId = new Map(input.nodes.map((node) => [node.id, node]));
  const selected = [...new Set(input.selection ?? [])].map((id) => byId.get(id)).filter((node): node is BoardNode => !!node);
  const section = (s: CanvasContextSection) => `## ${s.title}\n${s.text.trim()}`;
  const start = (input.sections ?? []).filter((s) => s.placement !== "end").map(section);
  const end = (input.sections ?? []).filter((s) => s.placement === "end").map(section);
  const header = headerLines({ revision: input.revision, nodes: input.nodes, locale });
  header.push(t.snapshot);

  // Full texts of selected nodes share textBudget; short texts give their unused share to long ones.
  const texts = selected.map((node) => {
    const declared = (input.textContent ?? ((type: string) => resolveTextContent(type, undefined)))(node.type);
    if (!declared) return undefined;
    return declared.source === "prop" ? nodeTextProp(node, input.textContent) : input.readText?.(node);
  });
  const fixed = [header.join("\n"), ...start, ...end].join("\n\n").length;
  const textBudget = Math.max(0, Math.min(input.textBudget ?? 12000, Math.floor((budget - fixed) * 0.6)));
  const shares = shareBudget(texts.map((text) => text?.length ?? 0), textBudget);
  const truncated: string[] = [];
  const selectedBlock = selected.length ? [`## ${t.selected(selected.length)}`, ...selected.flatMap((node, i) => {
    const lines = [nodeLine(node, locale, input.textContent), ...(input.annotate?.(node) ?? []).map((line) => `  ${line}`)];
    const text = texts[i];
    if (text) {
      const cut = text.length > shares[i];
      if (cut) truncated.push(node.id);
      lines.push(`  ${t.textHead(text.length)}`, indent(cut ? text.slice(0, shares[i]) : text), ...(cut ? [`  ${t.textCut(text.length)}`] : []));
    }
    return lines;
  })].join("\n") : "";

  const used = [header.join("\n"), ...start, selectedBlock, ...end].filter(Boolean).join("\n\n").length;
  const selectedIds = new Set(selected.map((node) => node.id));
  const whole = input.nodes.length <= (input.mapThreshold ?? 80);
  const pick = whole
    ? { scope: "all" as MapScope, nodes: [...input.nodes].sort(readingOrder) }
    : selectMapNodes({ nodes: input.nodes, connections: input.connections, focus: selected.map((node) => node.id), viewport: input.viewport });
  const body = renderBody({
    locale, title: selected.length ? t.otherNodes : t.nodes,
    listed: pick.nodes.filter((node) => !selectedIds.has(node.id)), known: selected,
    connections: input.connections, total: input.nodes.length, scope: pick.scope,
    budget: Math.max(200, budget - used - 4), textContent: input.textContent,
  });
  const text = [header.join("\n"), ...start, selectedBlock, body.text, ...end].filter(Boolean).join("\n\n");
  return {
    text: text.length > budget ? text.slice(0, budget) : text,
    complete: body.complete && !truncated.length && text.length <= budget,
    truncated,
    listedIds: [...selectedIds, ...body.listedIds],
  };
}

function indent(text: string): string {
  return text.split("\n").map((line) => `    ${line}`).join("\n");
}

/** Splits a budget across lengths: small items get what they need, the rest share evenly. */
function shareBudget(lengths: readonly number[], budget: number): number[] {
  const shares = lengths.map(() => 0);
  let remaining = budget;
  const order = lengths.map((length, i) => ({ length, i })).filter((item) => item.length > 0).sort((a, b) => a.length - b.length);
  order.forEach((item, k) => {
    const fair = Math.floor(remaining / (order.length - k));
    shares[item.i] = Math.min(item.length, fair);
    remaining -= shares[item.i];
  });
  return shares;
}
