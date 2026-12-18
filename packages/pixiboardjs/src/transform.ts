import {
  nodeGeometry,
  RESIZE_HANDLES,
  resizeHandleAxes,
  resizeHandleCursor,
  resolveResizeSize,
  snapBounds,
  snapBoundsToGrid,
  type BoardNode,
  type BoardNodePatch,
  type JsonValue,
  type NodeGeometry,
  type NodeResizeRequest,
  type Point,
  type ResizeHandle,
  type ResizePolicy,
  type SnapEdges,
  type SnapGuide,
  type SnapResult,
  type SnapTargets,
  type WorldBounds,
} from "@pixi-board/core";
import type {
  MoveSession,
  SnapMode,
  TransformBounds,
  TransformHandlePlacement,
  TransformSession,
} from "./types";

/**
 * The board surface a transform session needs. Narrowed to the few members it
 * uses so the controller can be tested without a full facade and cannot reach
 * past the public API.
 */
export type TransformHost = {
  selection(): string[];
  getNode(nodeId: string): Readonly<BoardNode<JsonValue>> | undefined;
  resizePolicy(type: string): ResizePolicy<JsonValue> | undefined;
  resize(nodeId: string, request: NodeResizeRequest): void;
  update(nodeId: string, patch: BoardNodePatch<JsonValue>): void;
  transaction(label: string, operation: () => void, options: { origin: "ui"; coalesceKey: string }): void;
  nextId(): string;
  /** Snapping resolved for the current zoom: threshold and grid size in world units (ADR 0019). */
  snapping?(): { mode: SnapMode; threshold: number; gridSize: number };
  /** Target lines of nodes around `around`, excluding the moving ones. */
  snapTargets?(exclude: ReadonlySet<string>, around: WorldBounds): SnapTargets;
  /** World bounds of a node (rotation applied). */
  nodeBounds?(nodeId: string): WorldBounds | undefined;
  /** Publishes the live gesture's guides; an empty list clears them. */
  emitGuides?(guides: SnapGuide[]): void;
  /** All descendant ids of a container node (for moving containers together with children). */
  descendantsOf?(nodeId: string): readonly string[];
  /** Ancestor container ids of a node (excluded from snap targets and auto-expanded during child moves). */
  ancestorsOf?(nodeId: string): readonly string[];
  /** Expands a container (and any enclosing ancestors) to fit its children inside the active transaction. */
  expandContainerToFit?(containerId: string): boolean;
};

export type TransformControllerOptions = {
  minWidth?: number;
  minHeight?: number;
  handles?: readonly ResizeHandle[];
};

/** Nothing smaller than this can still be grabbed by its own handles. */
const DEFAULT_MIN_SIZE = 8;

export class TransformController {
  private session?: { commit(): void };

  constructor(
    private readonly host: TransformHost,
    private readonly options: TransformControllerOptions = {},
  ) {}

  bounds(): TransformBounds | undefined {
    const nodes = this.selectedNodes();
    if (nodes.length === 0) return undefined;
    if (nodes.length === 1) {
      const [node] = nodes;
      return {
        x: node.x,
        y: node.y,
        width: node.width,
        height: node.height,
        rotation: node.rotation,
        nodeIds: [node.id],
      };
    }

    // A multi-node selection has no shared rotation, so the group box is the
    // axis-aligned hull of every node's rotated corners.
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (const node of nodes) {
      for (const corner of rotatedCorners(node)) {
        minX = Math.min(minX, corner.x);
        minY = Math.min(minY, corner.y);
        maxX = Math.max(maxX, corner.x);
        maxY = Math.max(maxY, corner.y);
      }
    }
    return {
      x: minX,
      y: minY,
      width: maxX - minX,
      height: maxY - minY,
      rotation: 0,
      nodeIds: nodes.map((node) => node.id),
    };
  }

  handles(): TransformHandlePlacement[] {
    const bounds = this.bounds();
    if (!bounds) return [];
    const cos = Math.cos(bounds.rotation);
    const sin = Math.sin(bounds.rotation);
    const allowed = new Set(this.options.handles ?? RESIZE_HANDLES);
    return RESIZE_HANDLES.filter((handle) => allowed.has(handle)).map((handle) => {
      const local = handleLocalPoint(handle, bounds.width, bounds.height);
      return {
        handle,
        world: {
          x: bounds.x + local.x * cos - local.y * sin,
          y: bounds.y + local.x * sin + local.y * cos,
        },
        cursor: resizeHandleCursor(handle, bounds.rotation),
      };
    });
  }

  begin(handle: ResizeHandle): TransformSession | undefined {
    // A gesture starting while another is live would interleave two sets of
    // origins into one coalesced history entry; end the stale one first.
    this.session?.commit();
    const nodes = this.selectedNodes();
    const bounds = this.bounds();
    if (nodes.length === 0 || !bounds) return undefined;

    const session = new ActiveSession(
      this.host,
      handle,
      nodes,
      bounds,
      `resize:${this.host.nextId()}`,
      new GestureSnap(this.host, new Set(nodes.map((node) => node.id)), {
        minX: bounds.x, minY: bounds.y, maxX: bounds.x + bounds.width, maxY: bounds.y + bounds.height,
      }),
      {
        minWidth: this.options.minWidth ?? DEFAULT_MIN_SIZE,
        minHeight: this.options.minHeight ?? DEFAULT_MIN_SIZE,
      },
      () => {
        if (this.session === session) this.session = undefined;
      },
    );
    this.session = session;
    return session;
  }

  beginMove(nodeIds?: Iterable<string>): MoveSession | undefined {
    this.session?.commit();
    const rawIds = nodeIds ? [...new Set(nodeIds)] : this.host.selection();
    const rawSet = new Set(rawIds);
    // Deduplicate: if both a container and any of its descendants are selected,
    // keep only the topmost roots so descendants are never moved twice.
    const rootNodes = rawIds
      .filter((id) => !(this.host.ancestorsOf?.(id) ?? []).some((ancId) => rawSet.has(ancId)))
      .map((id) => this.host.getNode(id))
      .filter((node): node is Readonly<BoardNode<JsonValue>> => node !== undefined && !node.locked);
    if (rootNodes.length === 0) return undefined;

    // Collect all moving nodes: selected roots + unlocked descendants of any moving container.
    const movingMap = new Map<string, Readonly<BoardNode<JsonValue>>>();
    for (const root of rootNodes) {
      movingMap.set(root.id, root);
      for (const descId of this.host.descendantsOf?.(root.id) ?? []) {
        if (movingMap.has(descId)) continue;
        const desc = this.host.getNode(descId);
        if (desc && !desc.locked) movingMap.set(desc.id, desc);
      }
    }
    const movingNodes = [...movingMap.values()];

    // Enclosing ancestor containers of moving roots: exclude from snap targets
    // (avoid self-snapping jitter) and capture their original geometry so
    // auto-expansion during child drags rolls back cleanly on cancel().
    const ancestorIds = new Set<string>();
    const directParentIds = new Set<string>();
    for (const root of rootNodes) {
      if (root.parentId && !movingMap.has(root.parentId)) directParentIds.add(root.parentId);
      for (const ancId of this.host.ancestorsOf?.(root.id) ?? []) {
        if (!movingMap.has(ancId)) ancestorIds.add(ancId);
      }
    }
    const ancestorOrigins: Array<{ id: string; x: number; y: number; width: number; height: number }> = [];
    for (const ancId of ancestorIds) {
      const anc = this.host.getNode(ancId);
      if (anc) ancestorOrigins.push({ id: anc.id, x: anc.x, y: anc.y, width: anc.width, height: anc.height });
    }

    const start = unionBounds(rootNodes.map((node) => this.host.nodeBounds?.(node.id) ?? rectOf(node)));
    const snapExclude = new Set<string>([...movingMap.keys(), ...ancestorIds]);
    const session = new ActiveMove(
      this.host,
      movingNodes,
      [...directParentIds],
      ancestorOrigins,
      start,
      `move:${this.host.nextId()}`,
      new GestureSnap(this.host, snapExclude, start),
      () => {
        if (this.session === session) this.session = undefined;
      },
    );
    this.session = session;
    return session;
  }

  active(): boolean {
    return this.session !== undefined;
  }

  /** Ends any live gesture; called when the board is destroyed. */
  dispose(): void {
    this.session?.commit();
  }

  private selectedNodes(): Array<Readonly<BoardNode<JsonValue>>> {
    return this.host
      .selection()
      .map((id) => this.host.getNode(id))
      .filter((node): node is Readonly<BoardNode<JsonValue>> => node !== undefined);
  }
}

class ActiveSession implements TransformSession {
  private done = false;
  private readonly origins: Array<{ id: string; type: string; geometry: NodeGeometry }>;

  constructor(
    private readonly host: TransformHost,
    readonly handle: ResizeHandle,
    nodes: Array<Readonly<BoardNode<JsonValue>>>,
    private readonly groupOrigin: TransformBounds,
    private readonly coalesceKey: string,
    private readonly snapper: GestureSnap,
    private readonly limits: { minWidth: number; minHeight: number },
    private readonly onEnd: () => void,
  ) {
    this.origins = nodes.map((node) => ({ id: node.id, type: node.type, geometry: nodeGeometry(node) }));
  }

  update(rawDelta: Point, options: { preserveAspectRatio?: boolean; snap?: boolean } = {}): void {
    if (this.done) return;
    if (!Number.isFinite(rawDelta.x) || !Number.isFinite(rawDelta.y)) return;
    const deltaWorld = this.snapDelta(rawDelta, options.preserveAspectRatio === true, options.snap !== false);

    this.host.transaction(
      "Resize selection",
      () => {
        if (this.origins.length === 1) {
          const [only] = this.origins;
          // A lone node resizes in its own rotated frame, which is exactly
          // what nodes.resize() already does.
          const policy = this.host.resizePolicy(only.type);
          const adjustedDelta = options.preserveAspectRatio
            ? preserveAspectDelta(deltaWorld, this.handle, only.geometry)
            : deltaWorld;
          const limits = options.preserveAspectRatio && (!policy || policy.mode === "free")
            ? proportionalMinimums(only.geometry, this.limits)
            : this.limits;
          this.host.resize(only.id, {
            handle: this.handle,
            deltaWorld: adjustedDelta,
            origin: only.geometry,
            minWidth: limits.minWidth,
            minHeight: limits.minHeight,
          });
          return;
        }
        this.scaleGroup(deltaWorld, options.preserveAspectRatio === true);
      },
      { origin: "ui", coalesceKey: this.coalesceKey },
    );
  }

  commit(): void {
    if (this.done) return;
    this.done = true;
    this.snapper.clear();
    this.onEnd();
  }

  /**
   * Snaps only the edges the handle drags (ADR 0019). With the aspect ratio
   * kept on a corner handle the axis needing the smaller correction wins and
   * the other follows from the ratio; the result is an exact-ratio delta, so
   * preserveAspectDelta() leaves it unchanged. A rotated box never snaps.
   */
  private snapDelta(rawDelta: Point, preserveAspectRatio: boolean, enabled: boolean): Point {
    const box = this.groupOrigin;
    if (box.rotation !== 0) return rawDelta;
    const axes = resizeHandleAxes(this.handle);
    const delta = preserveAspectRatio
      ? preserveAspectDelta(rawDelta, this.handle, { x: box.x, y: box.y, width: box.width, height: box.height, rotation: 0 })
      : rawDelta;
    const rect: WorldBounds = {
      minX: box.x + (axes.horizontal === -1 ? delta.x : 0),
      maxX: box.x + box.width + (axes.horizontal === 1 ? delta.x : 0),
      minY: box.y + (axes.vertical === -1 ? delta.y : 0),
      maxY: box.y + box.height + (axes.vertical === 1 ? delta.y : 0),
    };
    const edgeFor = (axis: -1 | 0 | 1) => (axis === -1 ? (["min"] as const) : axis === 1 ? (["max"] as const) : []);
    const xEdges = edgeFor(axes.horizontal);
    const yEdges = edgeFor(axes.vertical);
    const corner = preserveAspectRatio && xEdges.length > 0 && yEdges.length > 0 && box.width > 0 && box.height > 0;
    if (!corner) {
      const result = this.snapper.snap(rect, { x: xEdges, y: yEdges }, enabled);
      this.snapper.show(result.guides);
      return { x: delta.x + result.dx, y: delta.y + result.dy };
    }
    const onX = this.snapper.snap(rect, { x: xEdges, y: [] }, enabled);
    const onY = this.snapper.snap(rect, { x: [], y: yEdges }, enabled);
    const hitX = onX.guides.length > 0;
    const hitY = onY.guides.length > 0;
    if (!hitX && !hitY) {
      this.snapper.show([]);
      return delta;
    }
    const ratio = box.width / box.height;
    if (hitX && (!hitY || Math.abs(onX.dx) <= Math.abs(onY.dy))) {
      const x = delta.x + onX.dx;
      this.snapper.show(onX.guides);
      return { x, y: axes.vertical * ((axes.horizontal * x) / ratio) };
    }
    const y = delta.y + onY.dy;
    this.snapper.show(onY.guides);
    return { x: axes.horizontal * (axes.vertical * y) * ratio, y };
  }

  cancel(): void {
    if (this.done) return;
    this.done = true;
    this.snapper.clear();
    // The gesture already committed real transactions, so restoring means
    // writing the captured geometry back — under the same coalesce key, so
    // the whole aborted gesture still collapses into one undo step that the
    // user can then undo away entirely.
    this.host.transaction(
      "Resize selection",
      () => {
        for (const { id, geometry } of this.origins) {
          this.host.update(id, {
            x: geometry.x,
            y: geometry.y,
            width: geometry.width,
            height: geometry.height,
          });
        }
      },
      { origin: "ui", coalesceKey: this.coalesceKey },
    );
    this.onEnd();
  }

  /**
   * Scales the shared group box by the handle drag, then maps every node into
   * the new box: its offset from the anchored corner and its size both scale
   * by the same factor, so the selection resizes as one rigid unit.
   *
   * Each node's size still goes through its own ResizePolicy, so a fixed node
   * inside a multi-selection keeps its size (and its scaled position) while
   * its neighbours grow. Placement is computed here rather than by
   * nodes.resize(), which would re-anchor each node against its own origin
   * and tear the group apart.
   */
  private scaleGroup(deltaWorld: Point, preserveAspectRatio: boolean): void {
    const box = this.groupOrigin;
    const axes = resizeHandleAxes(this.handle);
    const gestureDelta = preserveAspectRatio
      ? preserveAspectDelta(deltaWorld, this.handle, { x: box.x, y: box.y, width: box.width, height: box.height, rotation: 0 })
      : deltaWorld;
    const width = Math.max(box.width + axes.horizontal * gestureDelta.x, this.limits.minWidth);
    const height = Math.max(box.height + axes.vertical * gestureDelta.y, this.limits.minHeight);
    // A group with no extent on an axis (every node stacked on one line) has
    // no meaningful scale factor there; leave that axis alone instead of
    // dividing by zero.
    let scaleX = box.width > 0 ? width / box.width : 1;
    let scaleY = box.height > 0 ? height / box.height : 1;
    if (preserveAspectRatio && axes.horizontal !== 0 && axes.vertical !== 0) {
      // A group shares one scale, so constrain that scale before both node
      // dimensions and placements are calculated; clamping nodes individually
      // after placement would make adjacent nodes overlap.
      let minimumScale = Math.max(
        box.width > 0 ? this.limits.minWidth / box.width : 1,
        box.height > 0 ? this.limits.minHeight / box.height : 1,
      );
      for (const { type, geometry } of this.origins) {
        const policy = this.host.resizePolicy(type);
        if (policy && policy.mode !== "free") continue;
        if (geometry.width <= 0 || geometry.height <= 0) {
          // A degenerate node has no aspect ratio, but its nonzero axis must
          // still contribute to the shared scale floor.
          minimumScale = Math.max(
            minimumScale,
            geometry.width > 0 ? this.limits.minWidth / geometry.width : 0,
            geometry.height > 0 ? this.limits.minHeight / geometry.height : 0,
          );
          continue;
        }
        const minimums = proportionalMinimums(geometry, this.limits);
        minimumScale = Math.max(
          minimumScale,
          minimums.minWidth / geometry.width,
          minimums.minHeight / geometry.height,
        );
      }
      const scale = Math.max(scaleX, scaleY, minimumScale);
      scaleX = scale;
      scaleY = scale;
    }
    // The handle drags one side; the opposite side is what everything is
    // measured from. A mid-edge handle leaves its cross axis anchored at the
    // box origin, which is the same as not scaling that axis at all.
    const anchorX = axes.horizontal === -1 ? box.x + box.width : box.x;
    const anchorY = axes.vertical === -1 ? box.y + box.height : box.y;

    for (const { id, type, geometry } of this.origins) {
      const node = this.host.getNode(id);
      if (!node) continue;
      const policy = this.host.resizePolicy(type);
      const limits = preserveAspectRatio && (!policy || policy.mode === "free")
        ? geometry.width <= 0 || geometry.height <= 0
          // Degenerate nodes have no aspect ratio; preserve their zero axis
          // rather than expanding them to a minimum and breaking group layout.
          ? {
            minWidth: geometry.width > 0 ? this.limits.minWidth : 0,
            minHeight: geometry.height > 0 ? this.limits.minHeight : 0,
          }
          : proportionalMinimums(geometry, this.limits)
        : this.limits;
      const resolved = resolveResizeSize(node, policy, {
        handle: this.handle,
        width: geometry.width * scaleX,
        height: geometry.height * scaleY,
        origin: geometry,
        minWidth: limits.minWidth,
        minHeight: limits.minHeight,
      });
      // The policy refused this node; it keeps both its size and its original
      // place so a fixed node does not drift under the group gesture.
      if (!resolved) continue;
      this.host.update(id, {
        ...resolved.patch,
        x: anchorX + (geometry.x - anchorX) * scaleX,
        y: anchorY + (geometry.y - anchorY) * scaleY,
        width: resolved.width,
        height: resolved.height,
      });
    }
  }
}

function proportionalMinimums(
  geometry: Pick<NodeGeometry, "width" | "height">,
  limits: { minWidth: number; minHeight: number },
): { minWidth: number; minHeight: number } {
  const ratio = geometry.width / geometry.height;
  if (!Number.isFinite(ratio) || ratio <= 0) return limits;
  return {
    minWidth: Math.max(limits.minWidth, limits.minHeight * ratio),
    minHeight: Math.max(limits.minHeight, limits.minWidth / ratio),
  };
}

class ActiveMove implements MoveSession {
  readonly nodeIds: readonly string[];
  private done = false;
  private readonly origins: Array<{ id: string; x: number; y: number }>;

  constructor(
    private readonly host: TransformHost,
    nodes: Array<Readonly<BoardNode<JsonValue>>>,
    private readonly directParentIds: readonly string[],
    private readonly ancestorOrigins: ReadonlyArray<{ id: string; x: number; y: number; width: number; height: number }>,
    private readonly start: WorldBounds,
    private readonly coalesceKey: string,
    private readonly snapper: GestureSnap,
    private readonly onEnd: () => void,
  ) {
    this.origins = nodes.map((node) => ({ id: node.id, x: node.x, y: node.y }));
    this.nodeIds = this.origins.map((origin) => origin.id);
  }

  update(deltaWorld: Point, options: { snap?: boolean } = {}): { delta: Point; guides: SnapGuide[] } {
    if (this.done || !Number.isFinite(deltaWorld.x) || !Number.isFinite(deltaWorld.y)) return { delta: { x: 0, y: 0 }, guides: [] };
    const moved: WorldBounds = {
      minX: this.start.minX + deltaWorld.x,
      minY: this.start.minY + deltaWorld.y,
      maxX: this.start.maxX + deltaWorld.x,
      maxY: this.start.maxY + deltaWorld.y,
    };
    // Snap from the unsnapped position every frame, so a guide releases as
    // soon as the pointer moves past the threshold.
    const result = this.snapper.snap(moved, {}, options.snap !== false);
    const delta = { x: deltaWorld.x + result.dx, y: deltaWorld.y + result.dy };
    this.host.transaction(
      "Move selection",
      () => {
        for (const origin of this.origins) this.host.update(origin.id, { x: origin.x + delta.x, y: origin.y + delta.y });
        for (const parentId of this.directParentIds) this.host.expandContainerToFit?.(parentId);
      },
      { origin: "ui", coalesceKey: this.coalesceKey },
    );
    this.snapper.show(result.guides);
    return { delta, guides: result.guides };
  }

  commit(): void {
    if (this.done) return;
    this.done = true;
    this.snapper.clear();
    this.onEnd();
  }

  cancel(): void {
    if (this.done) return;
    this.done = true;
    this.snapper.clear();
    this.host.transaction(
      "Move selection",
      () => {
        for (const origin of this.origins) {
          if (this.host.getNode(origin.id)) this.host.update(origin.id, { x: origin.x, y: origin.y });
        }
        for (const anc of this.ancestorOrigins) {
          if (this.host.getNode(anc.id)) {
            this.host.update(anc.id, { x: anc.x, y: anc.y, width: anc.width, height: anc.height });
          }
        }
      },
      { origin: "ui", coalesceKey: this.coalesceKey },
    );
    this.onEnd();
  }
}

const NO_SNAP: SnapResult = { dx: 0, dy: 0, guides: [] };

/**
 * Snapping for one gesture (ADR 0019): reads the board's snapping settings on
 * every frame (so changing them mid-gesture takes effect), collects target
 * lines once on first use, and publishes guides only when they change.
 */
class GestureSnap {
  private targets?: SnapTargets;
  private shown = false;

  constructor(
    private readonly host: TransformHost,
    private readonly exclude: ReadonlySet<string>,
    private readonly around: WorldBounds,
  ) {}

  snap(bounds: WorldBounds, edges: SnapEdges, enabled: boolean): SnapResult {
    const settings = this.host.snapping?.();
    if (!enabled || !settings || settings.mode === "none") return NO_SNAP;
    if (settings.mode === "grid") {
      // A move rounds the top-left corner; a resize rounds the edges it drags.
      const gridEdges = edges.x || edges.y ? edges : { x: ["min"] as const, y: ["min"] as const };
      return snapBoundsToGrid(bounds, settings.gridSize, gridEdges);
    }
    this.targets ??= this.host.snapTargets?.(this.exclude, this.around) ?? { x: [], y: [] };
    return snapBounds(bounds, this.targets, settings.threshold, edges);
  }

  show(guides: SnapGuide[]): void {
    if (guides.length === 0 && !this.shown) return;
    this.shown = guides.length > 0;
    this.host.emitGuides?.(guides);
  }

  clear(): void {
    this.show([]);
  }
}

function rectOf(node: Readonly<BoardNode<JsonValue>>): WorldBounds {
  return { minX: node.x, minY: node.y, maxX: node.x + node.width, maxY: node.y + node.height };
}

function unionBounds(bounds: WorldBounds[]): WorldBounds {
  return {
    minX: Math.min(...bounds.map((b) => b.minX)),
    minY: Math.min(...bounds.map((b) => b.minY)),
    maxX: Math.max(...bounds.map((b) => b.maxX)),
    maxY: Math.max(...bounds.map((b) => b.maxY)),
  };
}

function preserveAspectDelta(deltaWorld: Point, handle: ResizeHandle, origin: NodeGeometry): Point {
  const axes = resizeHandleAxes(handle);
  if (axes.horizontal === 0 || axes.vertical === 0 || origin.width <= 0 || origin.height <= 0) return deltaWorld;
  const ratio = origin.width / origin.height;
  const cos = Math.cos(origin.rotation);
  const sin = Math.sin(origin.rotation);
  const localDelta = { x: deltaWorld.x * cos + deltaWorld.y * sin, y: -deltaWorld.x * sin + deltaWorld.y * cos };
  const widthDelta = axes.horizontal * localDelta.x;
  const heightDelta = axes.vertical * localDelta.y;
  let localResult: Point;
  if (Math.abs(widthDelta) >= Math.abs(heightDelta) * ratio) {
    localResult = { x: localDelta.x, y: axes.vertical * (widthDelta / ratio) };
  } else {
    localResult = { x: axes.horizontal * (heightDelta * ratio), y: localDelta.y };
  }
  return { x: localResult.x * cos - localResult.y * sin, y: localResult.x * sin + localResult.y * cos };
}

function handleLocalPoint(handle: ResizeHandle, width: number, height: number): Point {
  const axes = resizeHandleAxes(handle);
  return {
    x: axes.horizontal === -1 ? 0 : axes.horizontal === 1 ? width : width / 2,
    y: axes.vertical === -1 ? 0 : axes.vertical === 1 ? height : height / 2,
  };
}

function rotatedCorners(node: Readonly<BoardNode<JsonValue>>): Point[] {
  const cos = Math.cos(node.rotation);
  const sin = Math.sin(node.rotation);
  return [
    { x: 0, y: 0 },
    { x: node.width, y: 0 },
    { x: node.width, y: node.height },
    { x: 0, y: node.height },
  ].map((point) => ({
    x: node.x + point.x * cos - point.y * sin,
    y: node.y + point.x * sin + point.y * cos,
  }));
}
