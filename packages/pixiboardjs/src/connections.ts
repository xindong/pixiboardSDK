import {
  GridSpatialIndex,
  defaultConnectionStyle,
  normalizeConnectionStyle,
  type ConnectionAnimation,
  type ConnectionCurve,
  type ConnectionStyle,
} from "@pixi-board/renderer-pixi";
import {
  readConnections,
  rotatedRectBounds,
  type BoardConnection,
  type ConnectionEdgeVisual,
  type ConnectionVisualState,
} from "@pixi-board/core";
import { leaveGhost } from "./overlay-exit";
import type { BoardDocument, BoardNode, JsonValue, PixiBoard, Point } from "./types";

export type { ConnectionCurve, ConnectionEdgeVisual, ConnectionStyle, ConnectionVisualState } from "@pixi-board/core";
export type { ConnectionAnimation } from "@pixi-board/renderer-pixi";
export type { BoardConnection } from "@pixi-board/core";
export type ConnectionRuleResult = boolean | { ok: boolean; reason?: string };
/**
 * A connection drag released over empty canvas: no node under the pointer, or only a container
 * that cannot accept this connection (its interior counts as empty space).
 */
export type ConnectionDropInfo = {
  /** Node the drag started from. */
  source: string;
  /** Release point in world coordinates, e.g. where to place new nodes. */
  point: Point;
  /** Release point in client (viewport) coordinates, e.g. where to anchor a host menu. */
  client: Point;
  /** Container whose empty interior received the drop, e.g. to place new nodes inside it. */
  containerId?: string;
};
export type ConnectionsOptions = {
  surface: HTMLElement;
  overlay?: HTMLElement;
  enabled?: boolean;
  style?: Partial<ConnectionStyle>;
  /** Set false for host-owned preferences that must never enter document history. */
  persistSettings?: boolean;
  /** The host can restrict gestures to its current selection tool. */
  canInteract?: () => boolean;
  /** Optional gate deciding whether a node may show a source port and start a connection drag. */
  canStartConnection?: (sourceId: string) => boolean;
  /** Optional validator deciding whether `sourceId -> targetId` is allowed (e.g. same container, acyclic). */
  canConnect?: (sourceId: string, targetId: string) => ConnectionRuleResult;
  /** Optional default `kind` tag assigned to newly created connections. */
  defaultKind?: string | ((sourceId: string, targetId: string) => string | undefined);
  /** Native node media surfaces rendered outside the canvas element. */
  interactionOverlays?: readonly HTMLElement[];
  /**
   * Called when a connection drag ends on empty canvas instead of a node. No edge is created;
   * the host decides what to do (for example open a menu, create nodes, then call `create`).
   * The empty interior of a container that cannot accept the connection also counts as empty
   * canvas (`containerId` is set): the preview stays normal instead of showing an error.
   * Short clicks on the port (pointer moved less than a few pixels) do not trigger it, and neither
   * does releasing over a non-container node that cannot be connected, outside the surface, or over host UI.
   */
  onDropOnEmpty?: (info: ConnectionDropInfo) => void;
  /**
   * Reveal connections created after the board loaded and retract removed ones,
   * in milliseconds. Loading a document never animates. Off by default.
   */
  animation?: ConnectionAnimation;
  /** Exit transition for the connection port, see overlay exitDuration. */
  exitDuration?: number;
};

type ConnectionSettings = { enabled?: boolean; style?: Partial<ConnectionStyle> };
type ConnectionDrag = { source: string; pointerId: number; point: Point; client: Point; invalid?: boolean };

const PREVIEW_ID = "__connection_preview__";
const PORT_OFFSET = 7;
const PORT_HOVER_RADIUS = 14;
/** Minimum pointer travel (CSS px) before a release on empty canvas counts as a drop. */
const DROP_MIN_DISTANCE = 6;

/** Native Pixi connections, with one reusable DOM source port. */
export async function attachConnections(board: PixiBoard, options: ConnectionsOptions) {
  const layer = await board.createConnectionLayer();
  layer.setAnimation?.(options.animation);
  layer.setReducedMotion?.(() => board.motion.reduced());
  const surface = options.surface;
  const overlay = options.overlay ?? surface;
  const persistSettings = options.persistSettings !== false;
  const edges = new Map<string, BoardConnection>();
  const adjacent = new Map<string, Set<string>>();
  const incomingIndex = new Map<string, Set<string>>();
  const outgoingIndex = new Map<string, Set<string>>();
  const nodes = new Map<string, Readonly<BoardNode>>();
  const nodeOrder = new Map<string, number>();
  let nextNodeOrder = 0;
  let indexedRevision = -1;
  const nodeIndex = new GridSpatialIndex();
  const dirty = new Set<string>();
  const cleanup: Array<() => void> = [];
  // Explicit host preferences remain authoritative across document loads.
  let enabledOverride = options.enabled;
  let styleOverride = { ...options.style };
  let enabled = options.enabled ?? false;
  let style = normalizeConnectionStyle({ ...defaultConnectionStyle, ...options.style });
  let selected: string | undefined;
  let hover: string | undefined;
  let drag: ConnectionDrag | undefined;
  let destroyed = false;
  let initialized = false;
  let frame = 0;
  let spacePressed = false;
  let ownsKeyboard = false;

  const port = document.createElement("button");
  port.type = "button";
  port.className = "pixiboard-connection-port";
  port.title = "拖动连接节点";
  port.setAttribute("aria-label", port.title);
  port.tabIndex = -1;
  port.style.cssText = [
    "position:absolute", "width:9px", "height:9px", "border-radius:50%",
    "border:1.5px solid white", "background:#6366f1", "box-shadow:0 1px 5px #0003",
    "transform:translate(-50%,-50%)", "padding:0", "cursor:crosshair",
    "pointer-events:auto", "touch-action:none", "display:none", "z-index:15",
  ].join(";");
  overlay.appendChild(port);

  const canInteract = () => !destroyed && enabled && !spacePressed && (options.canInteract?.() ?? true);
  const canConnectNode = (node: Readonly<BoardNode> | undefined): node is Readonly<BoardNode> =>
    !!node && node.visible !== false && node.locked !== true;
  const canStartFrom = (node: Readonly<BoardNode> | undefined): node is Readonly<BoardNode> =>
    canConnectNode(node) && (options.canStartConnection ? options.canStartConnection(node.id) : true);
  const allowsEdge = (sourceId: string, targetId: string): boolean => {
    if (sourceId === targetId) return false;
    if (!options.canConnect) return true;
    const verdict = options.canConnect(sourceId, targetId);
    return typeof verdict === "boolean" ? verdict : verdict.ok;
  };
  const resolveKind = (sourceId: string, targetId: string, explicitKind?: string): string | undefined => {
    if (explicitKind !== undefined) return explicitKind;
    if (typeof options.defaultKind === "function") return options.defaultKind(sourceId, targetId);
    return options.defaultKind;
  };
  const anchor = (node: Readonly<BoardNode>, right: boolean): Point => {
    const x = right ? node.width : 0;
    const y = node.height / 2;
    const c = Math.cos(node.rotation);
    const s = Math.sin(node.rotation);
    return { x: node.x + x * c - y * s, y: node.y + x * s + y * c };
  };
  const curve = (edge: BoardConnection): ConnectionCurve | undefined => {
    const source = nodes.get(edge.source);
    const target = nodes.get(edge.target);
    if (!source || !target || source.visible === false || target.visible === false) return;
    return {
      id: edge.id,
      start: anchor(source, true),
      end: anchor(target, false),
      startDirection: { x: Math.cos(source.rotation), y: Math.sin(source.rotation) },
      endDirection: { x: Math.cos(target.rotation), y: Math.sin(target.rotation) },
    };
  };
  const portPosition = (node: Readonly<BoardNode>): Point => {
    const point = board.viewport.toScreen(anchor(node, true));
    const rect = surface.getBoundingClientRect();
    return { x: point.x + rect.left + PORT_OFFSET, y: point.y + rect.top };
  };
  const projectPort = () => {
    const node = hover ? nodes.get(hover) : undefined;
    const display = canInteract() && canStartFrom(node) && !drag ? "block" : "none";
    if (display === "none" && port.style.display === "block") leaveGhost(port, options.exitDuration, board.motion.reduced(), overlay);
    port.style.display = display;
    if (!node) return;
    const point = portPosition(node);
    const rect = overlay.getBoundingClientRect();
    port.style.left = `${point.x - rect.left + overlay.scrollLeft}px`;
    port.style.top = `${point.y - rect.top + overlay.scrollTop}px`;
  };
  const flush = () => {
    frame = 0;
    if (destroyed) return;
    if (drag && (!canInteract() || !canStartFrom(nodes.get(drag.source)))) drag = undefined;
    for (const id of dirty) {
      const edge = edges.get(id);
      // Deleted edges were already handed to the layer by synchronize (which may retract them).
      if (!edge) continue;
      const value = curve(edge);
      if (value) layer.upsert(value, { animate: reveal.delete(id) });
      else layer.remove(id);
    }
    dirty.clear();
    const source = drag && nodes.get(drag.source);
    if (drag && source) {
      layer.setEdgeVisual?.(PREVIEW_ID, drag.invalid ? { state: "error" } : undefined);
      layer.upsert({ id: PREVIEW_ID, start: anchor(source, true), end: drag.point });
    } else {
      layer.setEdgeVisual?.(PREVIEW_ID, undefined);
      layer.remove(PREVIEW_ID);
    }
    layer.setSelected(selected);
    projectPort();
  };
  const schedule = () => {
    if (!destroyed && !frame) frame = requestAnimationFrame(flush);
  };
  const cancelInteraction = () => {
    drag = undefined;
    hover = undefined;
    selected = undefined;
    schedule();
  };
  const rebuildNodes = () => {
    nodes.clear();
    nodeOrder.clear();
    nextNodeOrder = 0;
    nodeIndex.rebuild([]);
    for (const node of board.find()) {
      nodes.set(node.id, node);
      if (!nodeOrder.has(node.id)) nodeOrder.set(node.id, nextNodeOrder++);
      if (node.visible !== false) nodeIndex.insert({ id: node.id, ...rotatedRectBounds(node) });
    }
  };
  const readEdges = (): Map<string, BoardConnection> =>
    new Map(readConnections(board.document.getMetadata()).map(edge => [edge.id, edge]));
  const addToIndex = (index: Map<string, Set<string>>, nodeId: string, edgeId: string) => {
    let ids = index.get(nodeId);
    if (!ids) index.set(nodeId, ids = new Set());
    ids.add(edgeId);
  };
  /** Edges created after load, waiting for their first draw to be revealed. */
  const reveal = new Set<string>();
  const synchronize = (animate = false) => {
    const settings = persistSettings
      ? board.document.getMetadata()?.connectionSettings as ConnectionSettings | undefined
      : undefined;
    const nextEnabled = enabledOverride ?? settings?.enabled ?? false;
    const nextStyle = normalizeConnectionStyle({
      ...defaultConnectionStyle,
      ...settings?.style,
      ...styleOverride,
    });
    if (!initialized || JSON.stringify(style) !== JSON.stringify(nextStyle)) layer.setStyle(nextStyle);
    if (!initialized || enabled !== nextEnabled) layer.setEnabled(nextEnabled);
    enabled = nextEnabled;
    style = nextStyle;
    initialized = true;

    const next = readEdges();
    indexedRevision = board.document.getRevision();
    for (const id of edges.keys()) {
      if (next.has(id)) continue;
      reveal.delete(id);
      layer.remove(id, { animate });
      if (selected === id) selected = undefined;
    }
    adjacent.clear();
    incomingIndex.clear();
    outgoingIndex.clear();
    for (const [id, edge] of next) {
      const previous = edges.get(id);
      if (!previous || previous.source !== edge.source || previous.target !== edge.target) dirty.add(id);
      if (animate && !previous) reveal.add(id);
      addToIndex(adjacent, edge.source, id);
      addToIndex(adjacent, edge.target, id);
      addToIndex(outgoingIndex, edge.source, id);
      addToIndex(incomingIndex, edge.target, id);
    }
    edges.clear();
    for (const [id, edge] of next) edges.set(id, edge);
    if (!enabled) cancelInteraction();
    schedule();
  };
  const afterWrite = () => {
    // Transactions settle synchronously; read only after their caller has either
    // committed or rolled back. Never publish a draft into the live render cache.
    queueMicrotask(() => { if (!destroyed) synchronize(true); });
  };
  const create = (source: string, target: string, kind?: string): BoardConnection | undefined => {
    if (destroyed || source === target || !canConnectNode(board.nodes.get(source)) || !canConnectNode(board.nodes.get(target))) return;
    if (!allowsEdge(source, target)) return;
    const resolvedKind = resolveKind(source, target, kind);
    // Endpoint checks, de-duplication and history live in core (ADR 0017).
    const edge = board.connections.create({
      source,
      target,
      ...(resolvedKind === undefined ? {} : { kind: resolvedKind }),
    });
    afterWrite();
    return edge;
  };
  const remove = (id: string) => {
    if (destroyed) return;
    if (!board.connections.get(id)) return;
    board.connections.remove(id);
    afterWrite();
  };
  const indexedEdges = (index: Map<string, Set<string>>, nodeId: string): BoardConnection[] => {
    if (board.document.getRevision() !== indexedRevision) {
      // Rendering/persistence can delay change delivery. Read the live document
      // without publishing potentially uncommitted state into the cached indices.
      const endpoint = index === incomingIndex ? 'target' : 'source';
      return [...readEdges().values()].filter(edge => edge[endpoint] === nodeId);
    }
    const result: BoardConnection[] = [];
    for (const id of index.get(nodeId) ?? []) {
      const edge = edges.get(id);
      if (edge) result.push({ ...edge });
    }
    return result;
  };

  const screen = (event: PointerEvent): Point => {
    const rect = surface.getBoundingClientRect();
    return { x: event.clientX - rect.left, y: event.clientY - rect.top };
  };
  const withinSurface = (event: PointerEvent) => {
    const rect = surface.getBoundingClientRect();
    return event.clientX >= rect.left && event.clientX <= rect.right &&
      event.clientY >= rect.top && event.clientY <= rect.bottom;
  };
  const isCanvasTarget = (target: EventTarget | null) =>
    target === port || (target instanceof Element &&
      (surface.contains(target) || options.interactionOverlays?.some(overlay => overlay.contains(target))) &&
      !target.closest("button,input,textarea,select,[contenteditable]:not([contenteditable=false])"));
  const hasModifiers = (event: PointerEvent) => event.altKey || event.shiftKey || event.ctrlKey || event.metaKey;
  const hitNode = (point: Point): Readonly<BoardNode> | undefined => {
    let found: Readonly<BoardNode> | undefined;
    let foundNonContainer = false;
    for (const id of nodeIndex.queryPoint(point)) {
      const node = nodes.get(id);
      if (!node || node.visible === false) continue;
      const c = Math.cos(node.rotation);
      const s = Math.sin(node.rotation);
      const dx = point.x - node.x;
      const dy = point.y - node.y;
      const x = dx * c + dy * s;
      const y = -dx * s + dy * c;
      if (x < 0 || x > node.width || y < 0 || y > node.height) continue;
      const nonContainer = !board.nodes.isContainer?.(node);
      if (
        !found ||
        (nonContainer && !foundNonContainer) ||
        (nonContainer === foundNonContainer && (
          node.zIndex > found.zIndex ||
          (node.zIndex === found.zIndex && (nodeOrder.get(node.id) ?? -1) > (nodeOrder.get(found.id) ?? -1))
        ))
      ) {
        found = node;
        foundNonContainer = nonContainer;
      }
    }
    return found;
  };
  /**
   * What a connection drag from `source` points at. A container that cannot accept the edge is not a
   * target: its interior is empty space, so the preview stays normal and a release counts as a drop.
   */
  const dragTarget = (source: string, point: Point) => {
    const node = hitNode(point);
    if (node && board.nodes.isContainer?.(node) && !(canConnectNode(node) && allowsEdge(source, node.id))) {
      return { node: undefined, containerId: node.id };
    }
    return { node, containerId: undefined };
  };
  const listen = <E extends Event>(target: EventTarget, name: string, handler: (event: E) => void, capture = false) => {
    const listener = handler as EventListener;
    target.addEventListener(name, listener, capture);
    cleanup.push(() => target.removeEventListener(name, listener, capture));
  };

  listen<PointerEvent>(port, "pointerdown", event => {
    if (event.defaultPrevented || !canInteract() || !withinSurface(event) || !hover || event.button !== 0 || hasModifiers(event)) return;
    if (!canStartFrom(nodes.get(hover))) return;
    event.preventDefault();
    // Only the dedicated port owns this gesture. Never block other SDK listeners
    // with stopImmediatePropagation on the canvas or window.
    event.stopPropagation();
    board.focus();
    ownsKeyboard = true;
    drag = { source: hover, pointerId: event.pointerId, point: board.viewport.toWorld(screen(event)), client: { x: event.clientX, y: event.clientY } };
    selected = undefined;
    schedule();
  });
  listen<PointerEvent>(window, "pointermove", event => {
    if (drag && drag.pointerId !== event.pointerId) return;
    if (!canInteract() || !withinSurface(event)) {
      drag = undefined;
      hover = undefined;
      schedule();
      return;
    }
    if (drag) {
      if (!canStartFrom(nodes.get(drag.source))) {
        drag = undefined;
      } else {
        const point = board.viewport.toWorld(screen(event));
        drag.point = point;
        const target = dragTarget(drag.source, point).node;
        drag.invalid = !!target && (!canConnectNode(target) || !allowsEdge(drag.source, target.id));
      }
      schedule();
      return;
    }
    if (event.buttons || hasModifiers(event) || !isCanvasTarget(event.target)) {
      hover = undefined;
      schedule();
      return;
    }
    const hovered = hover ? nodes.get(hover) : undefined;
    // Bridge the 7px gap between the node edge and the source port in screen pixels.
    const point = hovered && canStartFrom(hovered) ? portPosition(hovered) : undefined;
    const nearPort = point && Math.hypot(event.clientX - point.x, event.clientY - point.y) <= PORT_HOVER_RADIUS;
    if (!nearPort) {
      const node = hitNode(board.viewport.toWorld(screen(event)));
      hover = canStartFrom(node) ? node.id : undefined;
    }
    schedule();
  });
  const finish = (event: PointerEvent) => {
    if (!drag || event.pointerId !== drag.pointerId) return;
    const { source, client } = drag;
    drag = undefined;
    let dropped: ConnectionDropInfo | undefined;
    if (event.type === "pointerup" && canInteract() && withinSurface(event) && isCanvasTarget(event.target) && !hasModifiers(event)) {
      const point = board.viewport.toWorld(screen(event));
      const { node: target, containerId } = dragTarget(source, point);
      if (canConnectNode(target)) {
        if (allowsEdge(source, target.id)) create(source, target.id);
      } else if (!target && Math.hypot(event.clientX - client.x, event.clientY - client.y) >= DROP_MIN_DISTANCE) {
        dropped = { source, point, client: { x: event.clientX, y: event.clientY }, ...(containerId ? { containerId } : {}) };
      }
    }
    schedule();
    // After internal state is settled, so the host may open UI or create edges synchronously.
    if (dropped) options.onDropOnEmpty?.(dropped);
  };
  listen<PointerEvent>(window, "pointerup", finish);
  listen<PointerEvent>(window, "pointercancel", finish);
  listen<PointerEvent>(window, "pointerdown", event => {
    const inside = withinSurface(event) && isCanvasTarget(event.target);
    ownsKeyboard = inside;
    if (!inside) cancelInteraction();
  }, true);
  // A hit edge owns the gesture before the host starts a blank-canvas marquee.
  // Node and empty-space events continue to the host's selection/pan handlers.
  listen<PointerEvent>(surface, "pointerdown", event => {
    if (event.target === port) return;
    if (event.defaultPrevented || !canInteract() || !withinSurface(event) || !isCanvasTarget(event.target) || event.button !== 0 || hasModifiers(event)) {
      cancelInteraction();
      return;
    }
    const point = board.viewport.toWorld(screen(event));
    selected = hitNode(point) ? undefined : layer.hitTest(point, 7 / board.viewport.get().scale);
    if (selected) {
      board.focus();
      board.selection.clear();
      event.preventDefault();
      event.stopPropagation();
    }
    schedule();
  }, true);
  listen<KeyboardEvent>(window, "keydown", event => {
    const element = event.target instanceof Element ? event.target : undefined;
    if (element?.closest("input,textarea,select,[contenteditable]:not([contenteditable=false])")) return;
    if (event.code === "Space") {
      spacePressed = true;
      cancelInteraction();
      return;
    }
    if (!ownsKeyboard) return;
    if (event.key === "Escape") cancelInteraction();
    if (canInteract() && selected && (event.key === "Delete" || event.key === "Backspace")) {
      event.preventDefault();
      event.stopImmediatePropagation();
      remove(selected);
      selected = undefined;
      schedule();
    }
  }, true);
  listen<KeyboardEvent>(window, "keyup", event => {
    if (event.code === "Space") {
      spacePressed = false;
      schedule();
    }
  });
  listen<FocusEvent>(window, "focusin", event => {
    const target = event.target;
    if (target instanceof Node && !surface.contains(target) && target !== port) {
      ownsKeyboard = false;
      cancelInteraction();
    }
  });
  listen(window, "blur", () => {
    spacePressed = false;
    ownsKeyboard = false;
    cancelInteraction();
  });

  rebuildNodes();
  synchronize();
  cleanup.push(board.on("change", event => {
    if (event.changeSet.origin === "load") {
      cancelInteraction();
      rebuildNodes();
      synchronize();
      for (const id of edges.keys()) dirty.add(id);
      schedule();
      return;
    }
    for (const id of event.changeSet.removedNodeIds) {
      nodes.delete(id);
      nodeOrder.delete(id);
      nodeIndex.remove(id);
      for (const edgeId of adjacent.get(id) ?? []) dirty.add(edgeId);
    }
    for (const node of event.documentUpdate.changedNodes) {
      nodes.set(node.id, node);
      if (!nodeOrder.has(node.id)) nodeOrder.set(node.id, nextNodeOrder++);
      if (node.visible === false) nodeIndex.remove(node.id);
      else nodeIndex.update({ id: node.id, ...rotatedRectBounds(node) });
      for (const id of adjacent.get(node.id) ?? []) dirty.add(id);
    }
    if (event.changeSet.metadataChanged) synchronize(true);
    else if (indexedRevision === event.changeSet.revision - 1 && board.document.getRevision() === event.changeSet.revision) {
      indexedRevision = event.changeSet.revision;
    }
    schedule();
  }));
  cleanup.push(board.on("viewport:change", projectPort));
  cleanup.push(board.selection.onChange(() => {
    if (board.selection.get().length) {
      selected = undefined;
      schedule();
    }
  }));

  const saveSettings = () => {
    if (persistSettings) {
      board.document.patchMetadata({ connectionSettings: { enabled, style } as unknown as JsonValue });
    }
  };
  const destroy = () => {
    if (destroyed) return;
    destroyed = true;
    cancelAnimationFrame(frame);
    for (const dispose of cleanup) dispose();
    port.remove();
    layer.destroy();
  };
  board.signal.addEventListener("abort", destroy, { once: true });
  cleanup.push(() => board.signal.removeEventListener("abort", destroy));
  if (board.signal.aborted) destroy();

  return {
    setEnabled(value: boolean) {
      if (destroyed) return;
      enabledOverride = value;
      enabled = value;
      layer.setEnabled(enabled);
      if (!enabled) cancelInteraction();
      saveSettings();
      schedule();
    },
    setStyle(value: Partial<ConnectionStyle>) {
      if (destroyed) return;
      style = normalizeConnectionStyle({ ...style, ...value });
      styleOverride = { ...styleOverride, ...value };
      layer.setStyle(style);
      saveSettings();
    },
    getStyle: () => ({ ...style }),
    isEnabled: () => enabled,
    list: () => [...readEdges().values()].map(edge => ({ ...edge })),
    /** Ephemeral per-edge visual state/style (never touches document revision). */
    setEdgeVisual(id: string, visual?: ConnectionEdgeVisual): void {
      if (destroyed) return;
      layer.setEdgeVisual?.(id, visual);
    },
    setEdgeVisuals(
      visuals: ReadonlyMap<string, ConnectionEdgeVisual> | Record<string, ConnectionEdgeVisual | undefined>,
    ): void {
      if (destroyed) return;
      layer.setEdgeVisuals?.(visuals);
    },
    clearEdgeVisuals(): void {
      if (destroyed) return;
      layer.clearEdgeVisuals?.();
    },
    /** Copies only internal edges, independently of the rendering preference. */
    copyWithin(nodeIds: Iterable<string>): BoardConnection[] {
      const included = new Set(nodeIds);
      return [...readEdges().values()]
        .filter(edge => included.has(edge.source) && included.has(edge.target))
        .map(edge => ({ ...edge }));
    },
    /** Call inside the node-paste transaction to undo nodes and edges together. */
    pasteWithin(connections: readonly BoardConnection[], idMap: ReadonlyMap<string, string>): void {
      if (destroyed) return;
      let pasted = false;
      for (const connection of connections) {
        const source = idMap.get(connection.source);
        const target = idMap.get(connection.target);
        if (source === undefined || target === undefined || source === target) continue;
        if (!board.nodes.get(source) || !board.nodes.get(target)) continue;
        board.connections.create({
          source,
          target,
          ...(connection.kind === undefined ? {} : { kind: connection.kind }),
        }); // core skips same-direction duplicates
        pasted = true;
      }
      if (pasted) afterWrite();
    },
    /** Stored relationships remain queryable even when rendering is disabled. */
    incoming: (nodeId: string) => indexedEdges(incomingIndex, nodeId),
    outgoing: (nodeId: string) => indexedEdges(outgoingIndex, nodeId),
    /** Agent context follows the host's preference and requested edge direction. */
    getNeighborIds(nodeId: string, direction: "incoming" | "outgoing"): string[] {
      if (!enabled) return [];
      const index = direction === "incoming" ? incomingIndex : outgoingIndex;
      const neighbors = new Set<string>();
      for (const edge of indexedEdges(index, nodeId)) {
        neighbors.add(direction === "incoming" ? edge.source : edge.target);
      }
      return [...neighbors];
    },
    create,
    remove,
    destroy,
  };
}

export type ConnectionsController = Awaited<ReturnType<typeof attachConnections>>;
