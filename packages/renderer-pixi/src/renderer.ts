import { ConnectionRenderLayer } from "./connections";
import { rotatedRectBounds, type BoardNode, type BoardDocument, type BoardDocumentUpdate, type BoardChangeSet, type WorldBounds, type Point, type AssetRef, type NodeTypeRegistry, type TextThemeResolver } from "@pixi-board/core";
import { NodeRendererRegistry } from "./registry";
import { registerBuiltinRenderers } from "./builtins";
import { GridSpatialIndex } from "./spatial";
import type { CaptureAdapter, CaptureRequest, CullingQuery, PixiApplication, PixiApplicationFactory, PixiDisplayObject, PixiNodeRendererContext, PixiNodeView, PixiViewFactory, RendererApplyResult, RendererCaptureResult, RendererDiagnostics, RendererResourceScope, SpatialIndex, TextureLease } from "./types";
import { createPixiApplicationFactory, createPixiViewFactory, loadPixiRuntime } from "./pixi-adapter";

type NodeRenderer = NonNullable<ReturnType<NodeRendererRegistry["get"]>>;
type Entry = { node: Readonly<BoardNode>; view: PixiNodeView; renderer: NodeRenderer; lifetime: AbortController; scope: ResourceScope };
type NodeOperation = { version: number; controller: AbortController; promise?: Promise<void> };

export type PixiBoardRendererOptions = {
  applicationFactory?: PixiApplicationFactory;
  viewFactory?: PixiViewFactory;
  cullingQuery?: CullingQuery;
  spatialIndex?: SpatialIndex;
  capture?: CaptureAdapter;
  acquireTexture?: (ref: AssetRef, options?: Record<string, unknown>) => Promise<TextureLease>;
  onInvalidate?: () => void;
  registry?: NodeRendererRegistry;
  nodeTypes?: NodeTypeRegistry;
  lod?: { thresholds?: readonly number[] };
  textTheme?: TextThemeResolver;
};

/**
 * Zoom thresholds separating level-of-detail tiers, ascending. A scale below
 * the first entry is level 0 (most zoomed out, coarsest); at or above the last
 * is the highest level. Higher tiers (2, 4) let built-in text views upgrade
 * their Pixi texture resolution when zoomed in without re-rasterizing every frame.
 */
const DEFAULT_LOD_THRESHOLDS: readonly number[] = [0.25, 0.5, 1];
/** Independent zoom tiers used only to refresh built-in text views (skeleton & HiDPI resolution) without churning media LOD. */
const TEXT_SCALE_THRESHOLDS: readonly number[] = [0.2, 0.5, 1, 2, 4];

function lodLevelFor(scale: number | undefined, thresholds: readonly number[]): number | undefined {
  if (scale === undefined) return undefined;
  let level = 0;
  for (const threshold of thresholds) {
    if (scale >= threshold) level++;
  }
  return level;
}

export class PixiBoardRenderer {
  readonly registry: NodeRendererRegistry;
  readonly diagnostics: RendererDiagnostics = { creates: 0, updates: 0, destroys: 0, lateUpdates: 0, activeViews: 0, pendingOperations: 0, textureLeases: 0, listeners: 0, tickers: 0 };
  readonly activeViews = new Map<string, PixiNodeView>();
  readonly spatialIndex: SpatialIndex;
  private readonly options: PixiBoardRendererOptions;
  private readonly instanceAbort = new AbortController();
  private readonly entries = new Map<string, Entry>();
  private readonly operations = new Map<string, NodeOperation>();
  private app?: PixiApplication;
  private world?: PixiDisplayObject;
  private connectionLayers = new Set<ConnectionRenderLayer>();
  private revision?: number;
  private readonly nodeOrder = new Map<string, number>();
  private nextNodeOrder = 0;
  private displayOrderDirty = false;
  private readonly nodesById = new Map<string, Readonly<BoardNode>>();
  private desiredIds = new Set<string>();
  private visibleBounds?: WorldBounds;
  private viewportEpoch = 0;
  private destroyed = false;
  private desynchronized = false;
  private viewFactory?: PixiViewFactory;
  private frameScheduled = false;
  private readonly lodThresholds: readonly number[];
  private currentScale?: number;
  private currentLodLevel?: number;
  private currentTextScaleTier?: number;
  private textTheme?: TextThemeResolver;
  private editingTextNodeId?: string;

  constructor(options: PixiBoardRendererOptions) {
    this.options = options;
    this.registry = options.registry ?? new NodeRendererRegistry();
    this.spatialIndex = options.spatialIndex ?? new GridSpatialIndex();
    this.lodThresholds = options.lod?.thresholds ?? DEFAULT_LOD_THRESHOLDS;
    this.textTheme = options.textTheme;
    registerBuiltinRenderers(this.registry, {
      getTextTheme: () => this.textTheme,
      isEditingTextNode: (nodeId) => this.editingTextNodeId === nodeId,
    });
  }

  /**
   * Hides the Pixi text glyph layer of a node while an inline DOM editor is
   * active, keeping the sticky-note backdrop visible with zero ghosting.
   */
  setEditingTextNode(nodeId: string | undefined): void {
    if (this.destroyed || this.editingTextNodeId === nodeId) return;
    const affected = [this.editingTextNodeId, nodeId].filter((id): id is string => typeof id === "string");
    this.editingTextNodeId = nodeId;
    for (const id of affected) this.refreshActiveTextView(id);
    this.requestFrame();
  }

  /** Updates the semantic colour resolver for built-in text/sticky nodes and redraws visible ones. */
  setTextTheme(theme: TextThemeResolver | undefined): void {
    if (this.destroyed) return;
    this.textTheme = theme;
    for (const [id, entry] of this.entries) {
      if (entry.node.type === "text") this.refreshActiveTextView(id);
    }
    this.requestFrame();
  }

  private refreshActiveTextView(id: string): void {
    const entry = this.entries.get(id);
    if (!entry || !this.viewFactory) return;
    void Promise.resolve(entry.renderer.update(entry.view, entry.node, this.context(entry.lifetime.signal, entry.scope)));
  }

  async init(): Promise<void> {
    if (this.destroyed) throw new Error("Renderer has been destroyed");
    const applicationFactory = this.options.applicationFactory ?? createPixiApplicationFactory();
    this.app = await applicationFactory();
    // autoStart: false is the on-demand-rendering default (see requestFrame);
    // a custom applicationFactory that bypasses pixi-adapter.ts still gets it
    // unless its own initOptions explicitly overrides it.
    await this.app.init?.({ preference: "webgl", antialias: false, powerPreference: "high-performance", autoStart: false, sharedTicker: false, ...this.app.initOptions });
    const pixi = this.options.viewFactory ? undefined : await loadPixiRuntime();
    this.viewFactory = this.options.viewFactory ?? createPixiViewFactory(pixi!);
    this.world = this.viewFactory.createContainer();
    this.app.stage.addChild?.(this.world);
  }

  async createConnectionLayer(): Promise<ConnectionRenderLayer> {
    this.assertAlive();
    if (!this.world) throw new Error("Renderer has not initialized");
    let layer: ConnectionRenderLayer;
    layer = new ConnectionRenderLayer(() => this.requestFrame(), () => this.connectionLayers.delete(layer));
    this.world.addChild?.(layer.container as unknown as PixiDisplayObject);
    // Custom factories may not create sortable containers.
    (this.world as unknown as { sortableChildren: boolean }).sortableChildren = true;
    this.connectionLayers.add(layer);
    layer.setVisibleBounds(this.visibleBounds);
    return layer;
  }

  async rebuild(snapshot: Readonly<BoardDocument>): Promise<void> {
    this.assertAlive();
    try {
      this.revision = snapshot.revision;
      this.nodesById.clear();
      this.nodeOrder.clear();
      this.nextNodeOrder = 0;
      for (const node of snapshot.nodes) {
        this.nodesById.set(node.id, node);
        this.nodeOrder.set(node.id, this.nextNodeOrder++);
      }
      this.rebuildSpatialIndex(snapshot);
      this.refreshDesiredIds();
      for (const id of new Set([...this.entries.keys(), ...this.operations.keys()])) await this.destroyView(id);
      await this.reconcileActiveSet(++this.viewportEpoch);
      this.desynchronized = false;
      this.requestFrame();
    } catch (error) {
      this.desynchronized = true;
      throw error;
    }
  }

  async apply(update: BoardDocumentUpdate, changeSet: BoardChangeSet): Promise<RendererApplyResult> {
    this.assertAlive();
    if (this.desynchronized || this.revision === undefined || changeSet.revision !== this.revision + 1 || changeSet.revision !== update.revision) {
      return "rebuild-required";
    }

    try {
      const touchedIds = new Set([...changeSet.addedNodeIds, ...changeSet.updatedNodeIds, ...changeSet.assetChangedNodeIds]);
      const nextNodes = new Map<string, Readonly<BoardNode>>();
      for (const node of update.changedNodes) if (touchedIds.has(node.id)) nextNodes.set(node.id, node);
      for (const id of touchedIds) {
        if (!nextNodes.has(id)) throw new Error(`Renderer update is missing changed node: ${id}`);
      }
      const addedIds = new Set(changeSet.addedNodeIds);
      const updatedIds = new Set(changeSet.updatedNodeIds);
      const assetChangedIds = new Set(changeSet.assetChangedNodeIds);

      for (const id of changeSet.removedNodeIds) {
        this.nodesById.delete(id);
        this.nodeOrder.delete(id);
        this.desiredIds.delete(id);
        this.spatialIndex.remove(id);
        await this.destroyView(id);
      }
      for (const id of touchedIds) {
        const node = nextNodes.get(id);
        if (!node) continue;
        this.nodesById.set(id, node);
        if (!this.nodeOrder.has(id)) this.nodeOrder.set(id, this.nextNodeOrder++);
        const item = { ...this.getBounds(node), id };
        if (addedIds.has(id)) this.spatialIndex.insert(item);
        else if (updatedIds.has(id)) this.spatialIndex.update(item);
      }

      const customVisibleCandidates = this.visibleBounds && this.options.cullingQuery && touchedIds.size > 0
        ? this.visibleCandidatesFor(touchedIds)
        : undefined;
      for (const id of touchedIds) {
        const node = this.nodesById.get(id);
        const desired = Boolean(node && this.isNodeDesired(node, customVisibleCandidates));
        if (desired) this.desiredIds.add(id);
        else this.desiredIds.delete(id);
        if (!node || !desired) {
          await this.destroyView(id);
          continue;
        }
        await this.ensureView(node, assetChangedIds.has(id));
      }
      this.revision = update.revision;
      this.requestFrame();
      return "applied";
    } catch (error) {
      this.desynchronized = true;
      throw error;
    }
  }

  async setVisibleBounds(bounds: WorldBounds | undefined, scale?: number): Promise<void> {
    this.assertAlive();
    if (scale !== undefined && (!Number.isFinite(scale) || scale <= 0)) {
      throw new RangeError("Viewport scale must be finite and greater than zero");
    }
    this.visibleBounds = bounds;
    for (const layer of this.connectionLayers) layer.setVisibleBounds(bounds);
    this.currentScale = scale;
    const nextLevel = lodLevelFor(scale, this.lodThresholds);
    const levelChanged = nextLevel !== this.currentLodLevel;
    this.currentLodLevel = nextLevel;
    const nextTextTier = lodLevelFor(scale, TEXT_SCALE_THRESHOLDS);
    const textTierChanged = nextTextTier !== this.currentTextScaleTier;
    this.currentTextScaleTier = nextTextTier;
    // Views created during the reconcile below already see the new level; only
    // the ones carried over from the previous level need to be redrawn.
    const retained = levelChanged ? new Set(this.entries.keys()) : undefined;
    const retainedText = !levelChanged && textTierChanged
      ? new Set([...this.entries.entries()].filter(([, entry]) => entry.node.type === "text").map(([id]) => id))
      : undefined;
    this.refreshDesiredIds();
    const epoch = ++this.viewportEpoch;
    await this.reconcileActiveSet(epoch);
    if (retained) await this.refreshLodForRetainedViews(retained, epoch);
    else if (retainedText && retainedText.size > 0) await this.refreshLodForRetainedViews(retainedText, epoch);
    this.requestFrame();
  }

  setCullingQuery(query: CullingQuery | undefined): void { this.options.cullingQuery = query; }

  /**
   * The ids culling currently keeps, or undefined when nothing has narrowed
   * the renderer yet. The distinction matters to callers that mirror this set
   * in the DOM: undefined has to read as "no culling information", not as
   * "nothing is visible", or an overlay would blank out on a renderer that
   * retains everything.
   *
   * Returns a copy — the internal set is mutated during reconcile, and handing
   * it out directly would let a caller observe a half-applied frame.
   */
  visibleNodeIds(): ReadonlySet<string> | undefined {
    return this.visibleBounds ? new Set(this.desiredIds) : undefined;
  }

  async refreshRegisteredTypes(): Promise<void> {
    this.assertAlive();
    this.rebuildSpatialIndexFromCache();
    this.refreshDesiredIds();
    for (const id of new Set([...this.entries.keys(), ...this.operations.keys()])) await this.destroyView(id);
    await this.reconcileActiveSet(++this.viewportEpoch);
    this.requestFrame();
  }

  getBounds(node: Readonly<BoardNode>): WorldBounds {
    const definition = this.options.nodeTypes?.get(node.type);
    return definition ? definition.getBounds(node as BoardNode<any>) : rotatedRectBounds(node);
  }

  hitTest(worldPoint: Point): string | undefined {
    const ids = this.spatialIndex.queryPoint?.(worldPoint) ?? this.entries.keys();
    const order = [...ids]
      .map((id) => ({ node: this.entries.get(id)?.node, index: this.nodeOrder.get(id) ?? -1 }))
      .filter(({ node }) => node)
      .sort((a, b) => b.node!.zIndex - a.node!.zIndex || b.index - a.index);
    for (const { node } of order) {
      const entry = this.entries.get(node!.id)!;
      if (entry.renderer.hitTest?.(node!, worldPoint) ?? contains(this.getBounds(node!), worldPoint)) return node!.id;
    }
    return undefined;
  }

  async capture(request: CaptureRequest, options: { signal?: AbortSignal; requestId?: string } = {}): Promise<RendererCaptureResult> {
    this.assertAlive();
    const signal = combineSignals(this.instanceAbort.signal, options.signal);
    if (signal.aborted) throw abortError();
    const scale = request.scale ?? 1;
    if (!Number.isFinite(scale) || scale <= 0) throw new RangeError("Capture scale must be positive");
    let target = this.world!;
    let frame: WorldBounds | undefined;
    if (request.target === "node") {
      const node = this.nodesById.get(request.nodeId);
      if (!node) throw new Error(`Node ${request.nodeId} does not exist`);
      const temporary = !this.entries.has(node.id);
      if (temporary) await this.ensureView(node);
      const entry = this.entries.get(node.id);
      if (!entry) throw new Error(`Node ${request.nodeId} is not available for capture`);
      target = entry.view.displayObject;
      frame = { minX: 0, minY: 0, maxX: node.width, maxY: node.height };
      try { return await this.captureFrame(target, frame, scale, request, signal, options.requestId); }
      finally { if (temporary) await this.destroyView(node.id); }
    }
    if (request.target === "bounds") frame = request.bounds;
    if (request.target === "viewport" && this.app?.screen) frame = { minX: 0, minY: 0, maxX: this.app.screen.width, maxY: this.app.screen.height };
    // Export bounds can extend outside the current camera's culled edges.
    // Node-only captures above intentionally exclude external connections.
    for (const layer of this.connectionLayers) layer.setVisibleBounds(undefined);
    try { return await this.captureFrame(target, frame, scale, request, signal, options.requestId); }
    finally { for (const layer of this.connectionLayers) layer.setVisibleBounds(this.visibleBounds); }
  }

  async destroy(): Promise<void> {
    if (this.destroyed) return;
    this.destroyed = true;
    this.instanceAbort.abort();
    for (const operation of this.operations.values()) operation.controller.abort();
    await Promise.allSettled([...this.operations.values()].map((operation) => operation.promise).filter(Boolean) as Promise<void>[]);
    for (const id of [...this.entries.keys()]) await this.destroyView(id);
    for (const layer of [...this.connectionLayers]) layer.destroy();
    this.world?.destroy?.({ children: true });
    this.app?.destroy?.(true);
    this.entries.clear();
    this.operations.clear();
    this.activeViews.clear();
    this.desiredIds.clear();
    this.updateDiagnosticCounts();
  }

  /**
   * Refreshes one visible node view in place (e.g. for ephemeral execution
   * progress) without mutating the board document or incrementing revision.
   */
  invalidateNode(nodeId: string): void {
    if (this.destroyed) return;
    const entry = this.entries.get(nodeId);
    if (!entry) return;
    const operation = this.beginOperation(nodeId);
    const task = (async () => {
      this.diagnostics.updates++;
      await entry.renderer.update(
        entry.view,
        entry.node,
        this.context(combineSignals(entry.lifetime.signal, operation.controller.signal), entry.scope),
      );
      this.invalidate();
    })();
    void this.trackOperation(nodeId, operation, task).catch(() => undefined);
  }

  private effectiveZIndex(node: Readonly<BoardNode>): number {
    const isContainer = this.options.nodeTypes?.get(node.type)?.isContainer === true;
    if (!isContainer) return node.zIndex;
    // Containers always sit below the connection layer (-1_000_000) and non-container
    // nodes, while preserving nesting depth (ancestors below descendants) and zIndex.
    let depth = 0;
    const seen = new Set<string>([node.id]);
    let cursor = node.parentId;
    while (cursor !== undefined && !seen.has(cursor)) {
      seen.add(cursor);
      depth += 1;
      cursor = this.nodesById.get(cursor)?.parentId;
    }
    return -2_000_000 + depth * 1000 + node.zIndex;
  }

  private syncDisplayOrder(): void {
    // Texture decoding and viewport culling must not determine equal-z stacking.
    const world = this.world as any;
    if (!world?.children) return;
    const order = new Map<unknown, number>();
    for (const [id, entry] of this.entries) {
      entry.view.displayObject.zIndex = this.effectiveZIndex(entry.node);
      order.set(entry.view.displayObject, this.nodeOrder.get(id) ?? -1);
    }
    world.children.sort((a: any, b: any) =>
      (a.zIndex ?? 0) - (b.zIndex ?? 0) || (order.get(a) ?? -1) - (order.get(b) ?? -1));
    world.sortDirty = true;
  }

  private async ensureView(node: Readonly<BoardNode>, forceRecreate = false): Promise<void> {
    const renderer = this.registry.get(node.type) ?? this.registry.get("unknown-node")!;
    const current = this.entries.get(node.id);
    if (current && !forceRecreate && current.node.type === node.type && current.node.typeVersion === node.typeVersion
      && current.renderer === renderer && sameAssetRefs(current.node.assetRefs, node.assetRefs)) {
      const operation = this.beginOperation(node.id);
      const task = (async () => {
        const orderChanged = current.node.zIndex !== node.zIndex || current.node.parentId !== node.parentId;
        current.node = node;
        this.diagnostics.updates++;
        await renderer.update(current.view, node, this.context(combineSignals(current.lifetime.signal, operation.controller.signal), current.scope));
        if (orderChanged) this.displayOrderDirty = true;
        if (!this.isCurrentOperation(node.id, operation) || this.entries.get(node.id) !== current) this.diagnostics.lateUpdates++;
      })();
      await this.trackOperation(node.id, operation, task);
      return;
    }

    if (current || forceRecreate) await this.destroyView(node.id);
    const operation = this.beginOperation(node.id);
    const lifetime = new AbortController();
    const scope = new ResourceScope(this);
    const signal = combineSignals(this.instanceAbort.signal, lifetime.signal, operation.controller.signal);
    const task = (async () => {
      let view: PixiNodeView | undefined;
      try {
        view = await renderer.create(node, this.context(signal, scope));
        if (signal.aborted || !this.isCurrentOperation(node.id, operation) || this.nodesById.get(node.id) !== node || !this.desiredIds.has(node.id)) {
          this.diagnostics.lateUpdates++;
          renderer.destroy(view, this.context(signal, scope));
          scope.dispose();
          return;
        }
        await renderer.update(view, node, this.context(signal, scope));
        if (signal.aborted || !this.isCurrentOperation(node.id, operation) || this.nodesById.get(node.id) !== node || !this.desiredIds.has(node.id)) {
          this.diagnostics.lateUpdates++;
          renderer.destroy(view, this.context(signal, scope));
          scope.dispose();
          return;
        }
        const entry: Entry = { node, view, renderer, lifetime, scope };
        this.entries.set(node.id, entry);
        this.activeViews.set(node.id, view);
        this.world?.addChild?.(view.displayObject);
        this.displayOrderDirty = true;
        this.diagnostics.creates++;
        this.updateDiagnosticCounts();
      } catch (error) {
        scope.dispose();
        if (signal.aborted || isAbortError(error)) {
          this.diagnostics.lateUpdates++;
          return;
        }
        throw error;
      }
    })();
    await this.trackOperation(node.id, operation, task);
  }

  private beginOperation(id: string): NodeOperation {
    const previous = this.operations.get(id);
    previous?.controller.abort();
    const operation = { version: (previous?.version ?? 0) + 1, controller: new AbortController() };
    this.operations.set(id, operation);
    this.updateDiagnosticCounts();
    return operation;
  }

  private async trackOperation(id: string, operation: NodeOperation, task: Promise<void>): Promise<void> {
    operation.promise = task;
    try { await task; }
    finally {
      if (this.operations.get(id) === operation) this.operations.delete(id);
      operation.controller.abort();
      this.updateDiagnosticCounts();
    }
  }

  private isCurrentOperation(id: string, operation: NodeOperation): boolean { return this.operations.get(id) === operation; }

  private async destroyView(id: string): Promise<void> {
    const operation = this.operations.get(id);
    operation?.controller.abort();
    const entry = this.entries.get(id);
    if (!entry) return;
    entry.lifetime.abort();
    this.entries.delete(id);
    this.activeViews.delete(id);
    this.world?.removeChild?.(entry.view.displayObject);
    entry.renderer.destroy(entry.view, this.context(entry.lifetime.signal, entry.scope));
    entry.scope.dispose();
    this.diagnostics.destroys++;
    this.updateDiagnosticCounts();
  }

  private async reconcileActiveSet(epoch: number): Promise<void> {
    for (const id of new Set([...this.entries.keys(), ...this.operations.keys()])) {
      if (!this.desiredIds.has(id)) await this.destroyView(id);
    }
    for (const id of this.desiredIds) {
      if (epoch !== this.viewportEpoch || this.destroyed) return;
      const node = this.nodesById.get(id);
      if (node && !this.entries.has(id)) await this.ensureView(node);
    }
  }

  /**
   * Re-runs update() on views that outlived a level-of-detail change, so a
   * node renderer can redraw itself for the new tier. Goes through ensureView,
   * which already carries the operation-versioning and late-update guards that
   * keep a redraw from racing an in-flight create.
   */
  private async refreshLodForRetainedViews(retained: ReadonlySet<string>, epoch: number): Promise<void> {
    for (const id of retained) {
      if (epoch !== this.viewportEpoch || this.destroyed) return;
      const node = this.nodesById.get(id);
      if (node && this.entries.has(id)) await this.ensureView(node);
    }
  }

  private refreshDesiredIds(): void {
    const candidates = this.visibleBounds
      ? this.options.cullingQuery?.(this.visibleBounds) ?? this.spatialIndex.query(this.visibleBounds)
      : this.nodesById.keys();
    this.desiredIds = new Set([...candidates].filter((id) => this.nodesById.get(id)?.visible !== false));
  }

  private isNodeDesired(node: Readonly<BoardNode>, customVisibleCandidates?: ReadonlySet<string>): boolean {
    if (node.visible === false) return false;
    if (!this.visibleBounds) return true;
    if (customVisibleCandidates) return customVisibleCandidates.has(node.id);
    return intersects(this.getBounds(node), this.visibleBounds);
  }

  private visibleCandidatesFor(touchedIds: ReadonlySet<string>): ReadonlySet<string> {
    const candidates = this.options.cullingQuery!(this.visibleBounds!);
    const has = (candidates as Iterable<string> & { has?: (id: string) => boolean }).has;
    if (typeof has === "function") {
      const visibleIds = new Set<string>();
      for (const id of touchedIds) if (has.call(candidates, id)) visibleIds.add(id);
      return visibleIds;
    }

    const pending = new Set(touchedIds);
    const visibleIds = new Set<string>();
    for (const id of candidates) {
      if (!pending.delete(id)) continue;
      visibleIds.add(id);
      if (pending.size === 0) break;
    }
    return visibleIds;
  }

  private rebuildSpatialIndex(snapshot: Readonly<BoardDocument>): void {
    this.spatialIndex.rebuild(snapshot.nodes.map((node) => ({ ...this.getBounds(node), id: node.id })));
  }

  private rebuildSpatialIndexFromCache(): void {
    const items = [...this.nodesById.values()].map((node) => ({ ...this.getBounds(node), id: node.id }));
    this.spatialIndex.rebuild(items);
  }

  private async captureFrame(target: PixiDisplayObject, frame: WorldBounds | undefined, scale: number, request: CaptureRequest, signal: AbortSignal, requestId?: string): Promise<RendererCaptureResult> {
    if (signal.aborted) throw abortError();
    const value = this.options.capture
      ? await this.options.capture({ target, frame, scale, format: "png" }, request, signal)
      : await this.captureWithPixi(target, frame, scale);
    if (signal.aborted) throw abortError();
    return { ...value, revision: this.revision ?? 0, ...(requestId ? { requestId } : {}) };
  }

  private async captureWithPixi(target: PixiDisplayObject, frame: WorldBounds | undefined, scale: number): Promise<{ dataUrl: string; mimeType: string; width?: number; height?: number }> {
    const extract = this.app?.renderer?.extract?.base64;
    if (!extract) throw new Error("Capture is unavailable without a Pixi extract adapter");
    const rectangle = frame ? pixiRectangle(frame) : undefined;
    const dataUrl = await extract.call(this.app!.renderer!.extract, { target, frame: rectangle, format: "png", resolution: scale });
    return {
      dataUrl,
      mimeType: "image/png",
      ...(rectangle ? { width: Math.round(rectangle.width * scale), height: Math.round(rectangle.height * scale) } : {}),
    };
  }

  private context(signal: AbortSignal, scope: ResourceScope): PixiNodeRendererContext {
    if (!this.viewFactory) throw new Error("Renderer is not initialized");
    return {
      signal,
      assets: { acquireTexture: (ref, options) => this.acquireTexture(scope, signal, ref, options) },
      resources: scope.api,
      invalidate: () => {
        this.options.onInvalidate?.();
        this.requestFrame();
      },
      lod: { level: this.currentLodLevel, scale: this.currentScale },
      diagnostics: this.diagnostics,
      display: this.viewFactory,
    };
  }

  /**
   * Renders exactly once per idle scene change instead of relying on Pixi's
   * default continuous ticker (which redraws every display frame forever,
   * regardless of whether anything changed). Calls within the same
   * microtask are coalesced into a single render. Skipped while a custom
   * node renderer's own ticker subscription is active — see
   * syncTickerState — because in that case Pixi's own ticker is already
   * driving continuous frames for that animation.
   */
  private requestFrame(): void {
    if (this.displayOrderDirty) {
      this.syncDisplayOrder();
      this.displayOrderDirty = false;
    }
    if (this.destroyed || !this.app || this.diagnostics.tickers > 0 || this.frameScheduled) return;
    this.frameScheduled = true;
    void Promise.resolve().then(() => {
      this.frameScheduled = false;
      if (this.destroyed || !this.app || this.diagnostics.tickers > 0) return;
      this.app.render?.();
    });
  }

  /**
   * A custom node renderer that subscribes via context.resources.addTicker
   * wants continuous per-frame callbacks (e.g. an animated node) — that is
   * the "registered animation active" case the on-demand-rendering
   * invariant carves out, so Pixi's own ticker must run continuously for as
   * long as at least one such subscription is active, and fall back to
   * on-demand rendering once the last one is removed.
   */
  private syncTickerState(): void {
    if (this.destroyed || !this.app) return;
    if (this.diagnostics.tickers > 0) this.app.ticker?.start?.();
    else this.app.ticker?.stop?.();
  }

  private async acquireTexture(scope: ResourceScope, signal: AbortSignal, ref: AssetRef, options?: Record<string, unknown>): Promise<TextureLease> {
    // lodLevel/lodScale travel with the request so a host can resolve a
    // cheaper asset variant when zoomed out. Spread first: an explicit value
    // from the node renderer wins.
    const lease = await (this.options.acquireTexture ?? (async () => ({})))(ref, {
      lodLevel: this.currentLodLevel,
      lodScale: this.currentScale,
      ...options,
      signal,
    });
    if (signal.aborted) {
      lease.release?.();
      throw abortError();
    }
    let active = true;
    this.diagnostics.textureLeases++;
    const release = () => {
      if (!active) return;
      active = false;
      lease.release?.();
      this.diagnostics.textureLeases--;
    };
    scope.add(release);
    return { ...lease, release };
  }

  private updateDiagnosticCounts(): void {
    this.diagnostics.activeViews = this.activeViews.size;
    this.diagnostics.pendingOperations = this.operations.size;
  }

  private assertAlive(): void {
    if (this.destroyed) throw new Error("Renderer has been destroyed");
    if (!this.app) throw new Error("Renderer is not initialized");
  }
}

class ResourceScope {
  private readonly cleanups = new Set<() => void>();
  private disposed = false;
  readonly api: RendererResourceScope;

  constructor(private readonly owner: PixiBoardRenderer) {
    this.api = {
      onCleanup: (cleanup) => this.add(cleanup),
      listen: (target, type, listener, options) => {
        target.addEventListener(type, listener, options);
        this.owner.diagnostics.listeners++;
        return this.add(() => {
          target.removeEventListener(type, listener, options);
          this.owner.diagnostics.listeners--;
        });
      },
      addTicker: (listener) => {
        const ticker = (this.owner as any).app?.ticker;
        ticker?.add?.(listener);
        this.owner.diagnostics.tickers++;
        (this.owner as any).syncTickerState();
        return this.add(() => {
          ticker?.remove?.(listener);
          this.owner.diagnostics.tickers--;
          (this.owner as any).syncTickerState();
        });
      },
    };
  }

  add(cleanup: () => void): () => void {
    if (this.disposed) { cleanup(); return () => {}; }
    let active = true;
    const wrapped = () => {
      if (!active) return;
      active = false;
      this.cleanups.delete(wrapped);
      cleanup();
    };
    this.cleanups.add(wrapped);
    return wrapped;
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    for (const cleanup of [...this.cleanups].reverse()) cleanup();
    this.cleanups.clear();
  }
}

function contains(bounds: WorldBounds, point: Point): boolean { return point.x >= bounds.minX && point.x <= bounds.maxX && point.y >= bounds.minY && point.y <= bounds.maxY; }
function intersects(left: WorldBounds, right: WorldBounds): boolean { return left.minX <= right.maxX && left.maxX >= right.minX && left.minY <= right.maxY && left.maxY >= right.minY; }
function sameAssetRefs(a: BoardNode["assetRefs"], b: BoardNode["assetRefs"]): boolean { return JSON.stringify(a ?? {}) === JSON.stringify(b ?? {}); }
function abortError(): DOMException { return new DOMException("Aborted", "AbortError"); }
function isAbortError(error: unknown): boolean { return error instanceof DOMException && error.name === "AbortError"; }
function pixiRectangle(frame: WorldBounds): { x: number; y: number; width: number; height: number; copyTo<T extends { x: number; y: number; width: number; height: number }>(target: T): T } {
  const rectangle = {
    x: frame.minX,
    y: frame.minY,
    width: frame.maxX - frame.minX,
    height: frame.maxY - frame.minY,
    copyTo<T extends { x: number; y: number; width: number; height: number }>(target: T): T {
      target.x = rectangle.x;
      target.y = rectangle.y;
      target.width = rectangle.width;
      target.height = rectangle.height;
      return target;
    },
  };
  return rectangle;
}
function combineSignals(...values: Array<AbortSignal | undefined>): AbortSignal {
  const signals = values.filter(Boolean) as AbortSignal[];
  const any = (AbortSignal as typeof AbortSignal & { any?: (signals: AbortSignal[]) => AbortSignal }).any;
  if (any) return any(signals);
  const controller = new AbortController();
  const abort = () => controller.abort();
  for (const signal of signals) {
    if (signal.aborted) controller.abort();
    else signal.addEventListener("abort", abort, { once: true });
  }
  return controller.signal;
}
