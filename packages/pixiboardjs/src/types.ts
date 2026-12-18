import type { ViewportAnimation, ViewportAnimationOptions } from "./viewport-animation";
import type {
  AssetRef,
  BoardConnection,
  BoardConnectionCreateInput,
  ConnectionCurve,
  ConnectionEdgeVisual,
  ConnectionStyle,
  ConnectionVisualState,
  ContainerPadding,
  BoardChangeEvent,
  BoardCoreOptions,
  BoardDocument,
  BoardDocumentUpdate,
  BoardNode,
  BoardNodeCreateInput,
  BoardNodeConvertInput,
  BoardNodePatch,
  ChangeOrigin,
  DocumentLoadOptions,
  JsonValue,
  NodeBoundsQueryOptions,
  NodeGeometry,
  NodeHitTestOptions,
  NodeListFilter,
  NodeRemoveOptions,
  NodeResizeRequest,
  Point,
  ResizeHandle,
  SnapGuide,
  SubgraphCloneOptions,
  SubgraphCloneResult,
  TextThemeResolver,
  TransactionOptions,
  ViewportSnapshot,
  WorldBounds,
} from "@pixi-board/core";
import type {
  AssetImportService,
  AssetImportSource,
  BoardCapabilities,
  CaptureResult,
  CaptureService,
  PreviewService,
  RequestOptions,
} from "@pixi-board/capabilities";

export type {
  BoardCapabilities,
  BoardChangeEvent,
  BoardDocument,
  BoardDocumentUpdate,
  BoardNode,
  BoardNodeCreateInput,
  BoardNodeConvertInput,
  BoardNodePatch,
  CaptureResult,
  ChangeOrigin,
  ConnectionEdgeVisual,
  ConnectionVisualState,
  ContainerPadding,
  DocumentLoadOptions,
  JsonValue,
  NodeBoundsQueryOptions,
  NodeGeometry,
  NodeHitTestOptions,
  NodeListFilter,
  NodeRemoveOptions,
  NodeResizeRequest,
  Point,
  ResizeHandle,
  SubgraphCloneOptions,
  SubgraphCloneResult,
  TransactionOptions,
  ViewportSnapshot,
  WorldBounds,
};

export type BoardLifecycleState =
  | "created"
  | "mounting"
  | "ready"
  | "destroying"
  | "destroyed";

export type DocumentPersistence = {
  load?(options?: { signal?: AbortSignal }): Promise<BoardDocument | null>;
  save?(document: BoardDocument, options?: { signal?: AbortSignal }): Promise<void>;
  destroy?(): void | Promise<void>;
};

/** Renderer-independent connection layer contract for custom renderer hosts. */
export type ConnectionLayer = {
  setEnabled(enabled: boolean): void;
  setSelected(id?: string): void;
  setStyle(style: Partial<ConnectionStyle>): void;
  setVisibleBounds(bounds?: WorldBounds): void;
  /** `animate` reveals the connection along its path (see setAnimation). */
  upsert(curve: ConnectionCurve, options?: { animate?: boolean }): void;
  /** `animate` retracts the connection before removing it (see setAnimation). */
  remove(id: string, options?: { animate?: boolean }): void;
  hitTest(point: Point, tolerance: number): string | undefined;
  /** Reveal / retract durations in milliseconds. Optional for custom renderers. */
  setAnimation?(animation?: { reveal?: number; retract?: number }): void;
  /** Decides whether animations are skipped; `attachConnections` passes `board.motion.reduced` (ADR 0020). */
  setReducedMotion?(reduced: () => boolean): void;
  /** Ephemeral per-edge visual state/style (never touches document revision). */
  setEdgeVisual?(id: string, visual?: ConnectionEdgeVisual): void;
  setEdgeVisuals?(visuals: ReadonlyMap<string, ConnectionEdgeVisual> | Record<string, ConnectionEdgeVisual | undefined>): void;
  clearEdgeVisuals?(): void;
  destroy(): void;
};

export type RuntimeRenderer = {
  createConnectionLayer?(): Promise<ConnectionLayer>;
  init(): Promise<void>;
  rebuild(snapshot: Readonly<BoardDocument>): Promise<void>;
  apply(update: BoardDocumentUpdate, changeSet: BoardChangeEvent["changeSet"]): Promise<RendererApplyResult>;
  /**
   * Narrows the renderer to the world rectangle currently on screen, so the
   * number of live render objects tracks visible content rather than document
   * size. `undefined` means "no viewport information — treat every node as
   * visible". Optional: a renderer that retains everything stays valid.
   */
  setVisibleBounds?(bounds: WorldBounds | undefined, scale?: number): Promise<void>;
  /**
   * The ids culling currently keeps. `undefined` means the renderer has no
   * culling information, which callers must read as "everything is visible"
   * rather than "nothing is".
   */
  visibleNodeIds?(): ReadonlySet<string> | undefined;
  /** Refreshes a single live node view without mutating the board document. */
  invalidateNode?(nodeId: string): void;
  refreshRegisteredTypes?(): Promise<void>;
  setEditingTextNode?(nodeId: string | undefined): void;
  setTextTheme?(theme: TextThemeResolver | undefined): void;
  destroy(): Promise<void>;
};

export type RendererApplyResult = "applied" | "rebuild-required";

export type CustomDisplayObject = {
  visible?: boolean;
  x?: number;
  y?: number;
  rotation?: number;
  zIndex?: number;
  addChild?(child: CustomDisplayObject): void;
  removeChild?(child: CustomDisplayObject): void;
  destroy?(options?: unknown): void;
  [key: string]: unknown;
};

export type CustomDisplayFactory = {
  createContainer(): CustomDisplayObject;
  createGraphics?(): CustomDisplayObject;
  createRect?(width: number, height: number, fill: number | string): CustomDisplayObject;
  createText?(text: string, style?: Record<string, unknown>): CustomDisplayObject;
};

/** Optional intrinsic size lets a host provide layout metadata with its texture. */
export type CustomTextureLease = { texture?: unknown; width?: number; height?: number; release?: () => void };

/** Resources are released when the view is culled, converted or destroyed. */
export type CustomRendererResources = {
  onCleanup(cleanup: () => void): () => void;
  listen(target: Pick<EventTarget, "addEventListener" | "removeEventListener">, type: string,
    listener: EventListenerOrEventListenerObject, options?: boolean | AddEventListenerOptions): () => void;
  addTicker(listener: (...args: unknown[]) => void): () => void;
};

export type CustomNodeRendererContext = {
  assets: {
    acquireTexture(ref: AssetRef, options?: Record<string, unknown>): Promise<CustomTextureLease>;
  };
  invalidate(): void;
  resources: CustomRendererResources;
  signal: AbortSignal;
  lod: { level?: number; scale?: number };
  diagnostics: { creates: number; updates: number; destroys: number; lateUpdates: number };
  display: CustomDisplayFactory;
};

export type CustomNodeView<State = unknown> = {
  displayObject: CustomDisplayObject;
  state: State;
};

export type CustomNodeRenderer<Props extends JsonValue = JsonValue, State = unknown> = {
  create(node: Readonly<BoardNode<Props>>, context: CustomNodeRendererContext): CustomNodeView<State> | Promise<CustomNodeView<State>>;
  update(view: CustomNodeView<State>, node: Readonly<BoardNode<Props>>, context: CustomNodeRendererContext): void | Promise<void>;
  destroy(view: CustomNodeView<State>, context: CustomNodeRendererContext): void;
  hitTest?(node: Readonly<BoardNode<Props>>, worldPoint: Point): boolean;
};

export type CustomResizePolicy<Props extends JsonValue> =
  | { mode: "free" }
  | { mode: "aspect-ratio"; ratio?: number }
  | { mode: "fixed" }
  | { mode: "custom"; resize(input: { node: Readonly<BoardNode<Props>>; width: number; height: number; handle?: ResizeHandle }): BoardNodePatch<Props> };

export type CustomNodeDefinition<Props extends JsonValue = JsonValue, State = unknown> = {
  type: string;
  version: number;
  defaults?: Partial<Props>;
  validate(value: unknown): Props;
  getBounds(node: BoardNode<Props>): WorldBounds;
  resize?: CustomResizePolicy<Props>;
  isContainer?: boolean;
  containerPadding?: ContainerPadding;
  renderer?: CustomNodeRenderer<Props, State>;
};

export type PublicNodeTypeDefinition<Props extends JsonValue = JsonValue, State = unknown> = CustomNodeDefinition<Props, State>;
export type CustomNodeDataDefinition<Props extends JsonValue = JsonValue> = Omit<CustomNodeDefinition<Props>, "renderer">;
export type NodeTypeDefinition<Props extends JsonValue = JsonValue> = CustomNodeDataDefinition<Props>;

export type CustomNodeRendererRegistry = {
  register(type: string, renderer: CustomNodeRenderer, options?: NodeTypeRegistrationOptions): () => void;
  get(type: string): CustomNodeRenderer | undefined;
  has(type: string): boolean;
  list(): string[];
};

export type PublicRendererOptions = {
  registry?: CustomNodeRendererRegistry;
  textTheme?: TextThemeResolver;
  [key: string]: unknown;
};

export type PixiBoardRendererOptions = PublicRendererOptions;

export type BrowserEventPort = {
  addEventListener(type: string, listener: EventListenerOrEventListenerObject): void;
  removeEventListener(type: string, listener: EventListenerOrEventListenerObject): void;
};

export type ResizeObserverPort = {
  observe(target: Element): void;
  disconnect(): void;
};

export type TickerPort = {
  add(listener: () => void): void;
  remove(listener: () => void): void;
};

export type BoardRuntimePorts = {
  events?: BrowserEventPort;
  createResizeObserver?: (callback: ResizeObserverCallback) => ResizeObserverPort;
  ticker?: TickerPort;
  onKeyboardEvent?: (event: Event) => void;
  onClipboardEvent?: (event: Event) => void;
};

export type PixiBoardOptions = {
  container?: Element | null;
  document?: unknown;
  headless?: boolean;
  persistence?: DocumentPersistence;
  interactions?: { pointer?: boolean; keyboard?: boolean; clipboard?: boolean };
  /** Floor sizes a resize gesture may shrink a node to, in world units. */
  transform?: { minWidth?: number; minHeight?: number; handles?: readonly ResizeHandle[] };
  /** Snapping for move and resize gestures; off by default (`mode: "none"`, `threshold: 6`), hosts opt in (ADR 0019). */
  snapping?: SnappingOptions;
  /** Animation preference for every SDK animation; defaults to `"system"` (ADR 0020). */
  motion?: MotionPreference;
  ports?: BoardRuntimePorts;
  /**
   * Viewport virtualization. On by default: the renderer only keeps views for
   * nodes inside the visible world rectangle plus `padding` world units of
   * margin. Requires the host to report a screen size — via
   * `ports.createResizeObserver` or `core.viewportSize` — because the renderer
   * cannot cull against a viewport it has never been told the size of.
   */
  virtualization?: { enabled?: boolean; padding?: number };
  core?: Omit<BoardCoreOptions, "document">;
  renderer?: PublicRendererOptions;
  rendererFactory?: (options: PublicRendererOptions) => RuntimeRenderer;
  preview?: PreviewService;
  capture?: CaptureService;
  import?: AssetImportService;
};

export type CaptureInput =
  | { target: "viewport"; format?: "png" | "jpeg"; scale?: number }
  | { target: "node"; nodeId: string; format?: "png" | "jpeg"; scale?: number }
  | { target: "bounds"; bounds: WorldBounds; format?: "png" | "jpeg"; scale?: number };

export type SelectionChangeEvent = { nodeIds: string[]; previousNodeIds: string[] };
export type ViewportChangeEvent = {
  viewport: ViewportSnapshot;
  previousViewport: ViewportSnapshot;
};
export type HistoryChangeEvent = { canUndo: boolean; canRedo: boolean };
export type RenderCompleteEvent = { revision: number; frameId: number };

export type NodeTypeRegistrationOptions = {
  replace?: boolean;
};

/**
 * The selection's axis-aligned world rectangle. A single selected node also
 * reports its `rotation` so a host can draw the outline in the node's own
 * frame; a multi-node selection has no shared rotation and reports `0`.
 */
export type TransformBounds = {
  x: number;
  y: number;
  width: number;
  height: number;
  rotation: number;
  nodeIds: string[];
};

/** Where one control point sits, in world units, plus its CSS cursor. */
export type TransformHandlePlacement = {
  handle: ResizeHandle;
  /** World position of the handle's centre. */
  world: Point;
  cursor: string;
};

export type TransformSession = {
  readonly handle: ResizeHandle;
  /**
   * Applies the total pointer movement since `begin()`, in world units.
   * Deltas are absolute rather than incremental so a gesture stays exact
   * under fractional zoom and dropped frames.
   *
   * With `board.snapping` enabled the dragged edges snap (ADR 0019); pass
   * `snap: false` to bypass it for this frame. A rotated single node and a
   * cross-axis aspect-ratio resize of a mid-edge handle never snap.
   */
  update(deltaWorld: Point, options?: { preserveAspectRatio?: boolean; snap?: boolean }): void;
  /** Ends the gesture. Further `update()` calls are ignored. */
  commit(): void;
  /** Ends the gesture and restores the geometry captured at `begin()`. */
  cancel(): void;
};

/**
 * A node-move gesture (ADR 0019). `update()` takes the total pointer movement
 * since `beginMove()` in world units, applies `board.snapping` to the moving
 * nodes' combined bounds and commits one coalesced transaction, so the whole
 * gesture undoes as a single step. Each frame snaps from the unsnapped
 * position, so dragging past a guide releases it naturally.
 */
export type MoveSession = {
  readonly nodeIds: readonly string[];
  /** Returns the delta actually applied (after snapping) and the guides shown. */
  update(deltaWorld: Point, options?: { snap?: boolean }): { delta: Point; guides: SnapGuide[] };
  /** Ends the gesture. Further `update()` calls are ignored. */
  commit(): void;
  /** Ends the gesture and moves the nodes back to where it started (still one undo step). */
  cancel(): void;
};

/**
 * Snapping for move and resize gestures (ADR 0019).
 * - `mode`: `"bounds"` aligns edges and centre lines with nearby nodes,
 *   `"grid"` rounds to the grid, `"none"` turns snapping off.
 * - `threshold`: snap distance in screen pixels (converted per gesture frame).
 * - `gridSize`: world spacing, fixed or per zoom scale; defaults to
 *   `gridSizeAt(scale)`, the same levels `attachGrid` draws.
 */
export type SnapMode = "bounds" | "grid" | "none";
export type SnappingOptions = {
  mode?: SnapMode;
  threshold?: number;
  gridSize?: number | ((scale: number) => number);
};
export type SnappingState = Required<SnappingOptions>;
export type SnapGuidesEvent = { guides: SnapGuide[] };

/** Animation preference (ADR 0020): follow the OS setting, always animate, or always reduce. */
export type MotionPreference = "system" | "full" | "reduce";
export type MotionChangeEvent = { preference: MotionPreference; reduced: boolean };

export type NodeTypeRegistrationDisposer = () => Promise<void>;

export type NodeQuery = NodeListFilter;

export type PublicBoardEventMap = {
  change: BoardChangeEvent;
  "selection:change": SelectionChangeEvent;
  "viewport:change": ViewportChangeEvent;
  "history:change": HistoryChangeEvent;
  "assets:change": BoardChangeEvent;
  "capability:change": { capability: string; available: boolean };
  "render:complete": RenderCompleteEvent;
  /** Snap guides of the live gesture, in world units; an empty list when it ends (ADR 0019). */
  "snap:guides": SnapGuidesEvent;
  /** Whether motion is reduced changed — by `board.motion.set()` or the OS setting under `"system"` (ADR 0020). */
  "motion:change": MotionChangeEvent;
};

export type NodeHandleEventMap = {
  change: BoardChangeEvent;
};

export interface NodeHandle<Props extends JsonValue = JsonValue> {
  readonly id: string;
  getAttrs(): Readonly<BoardNode<Props>>;
  setAttrs(patch: BoardNodePatch<Props>): this;
  x(): number;
  x(value: number): this;
  y(): number;
  y(value: number): this;
  width(): number;
  width(value: number): this;
  height(): number;
  height(value: number): this;
  rotation(): number;
  rotation(value: number): this;
  visible(): boolean;
  visible(value: boolean): this;
  remove(): void;
  on<EventName extends keyof NodeHandleEventMap>(
    eventName: EventName,
    listener: (event: NodeHandleEventMap[EventName]) => void,
  ): () => void;
}

export interface PixiBoard {
  readonly ready: Promise<void>;
  readonly state: BoardLifecycleState;
  readonly signal: AbortSignal;
  readonly capabilities: BoardCapabilities;
  readonly nodes: {
    create<Props extends JsonValue = JsonValue>(input: NodeInput<Props>): Promise<NodeHandle<Props>>;
    update<Props extends JsonValue>(nodeId: string, patch: BoardNodePatch<Props>): NodeHandle<Props>;
    convert<Props extends JsonValue>(nodeId: string, input: BoardNodeConvertInput<Props>): NodeHandle<Props>;
    resize<Props extends JsonValue>(nodeId: string, request: NodeResizeRequest): NodeHandle<Props>;
    remove(nodeId: string, options?: NodeRemoveOptions): void;
    get<Props extends JsonValue = JsonValue>(nodeId: string): Readonly<BoardNode<Props>> | undefined;
    list(filter?: NodeListFilter): ReadonlyArray<Readonly<BoardNode>>;
    childrenOf(parentId: string): ReadonlyArray<Readonly<BoardNode>>;
    descendantsOf(parentId: string): ReadonlyArray<Readonly<BoardNode>>;
    ancestorsOf(nodeId: string): ReadonlyArray<Readonly<BoardNode>>;
    reparent(nodeIds: readonly string[], parentId: string | null, options?: { expandContainer?: boolean }): void;
    expandContainerToFit(containerId: string, padding?: ContainerPadding): boolean;
    isContainer(nodeOrType: string | Readonly<BoardNode>): boolean;
    hitTest(worldPoint: Point, options?: NodeHitTestOptions): Readonly<BoardNode> | undefined;
    queryBounds(rect: WorldBounds, options?: NodeBoundsQueryOptions): ReadonlyArray<Readonly<BoardNode>>;
  };
  /**
   * Drives resize gestures for the current selection. `transform.begin()`
   * captures the geometry the gesture starts from; each `update()` resolves
   * the accumulated pointer delta through every selected node's ResizePolicy
   * and commits one coalesced transaction, so the whole gesture undoes as a
   * single step.
   */
  readonly transform: {
    handles(): ReadonlyArray<TransformHandlePlacement>;
    bounds(): TransformBounds | undefined;
    begin(handle: ResizeHandle): TransformSession | undefined;
    /**
     * Starts a move gesture for `nodeIds` (default: the selection), skipping
     * locked nodes. Returns undefined when nothing can move. Starting any
     * gesture commits the one still live.
     */
    beginMove(nodeIds?: Iterable<string>): MoveSession | undefined;
    active(): boolean;
  };
  /** Snapping for move and resize gestures (ADR 0019). */
  readonly snapping: {
    get(): SnappingState;
    configure(options: SnappingOptions): void;
  };
  /** Animation preference shared by every SDK animation (ADR 0020). */
  readonly motion: {
    get(): MotionPreference;
    set(preference: MotionPreference): void;
    /** True when animations should be skipped right now. */
    reduced(): boolean;
    onChange(listener: (event: MotionChangeEvent) => void): () => void;
  };
  /** Built-in sticky-note / text node theme and inline-editing coordination (ADR 0022). */
  readonly text: {
    getTheme(): TextThemeResolver | undefined;
    setTheme(resolver: TextThemeResolver | undefined): void;
    setEditingNode(nodeId: string | undefined): void;
  };
  readonly nodeTypes: {
    register<Props extends JsonValue, State = unknown>(
      definition: PublicNodeTypeDefinition<Props, State>,
      options?: NodeTypeRegistrationOptions,
    ): Promise<NodeTypeRegistrationDisposer>;
    has(type: string): boolean;
    get(type: string): CustomNodeDataDefinition | undefined;
    list(): ReadonlyArray<CustomNodeDataDefinition>;
  };
  readonly selection: {
    get(): string[];
    set(nodeIds: Iterable<string>): void;
    toggle(nodeId: string): void;
    clear(): void;
    onChange(listener: (event: SelectionChangeEvent) => void): () => void;
  };
  readonly viewport: {
    get(): ViewportSnapshot;
    set(value: ViewportSnapshot): void;
    panBy(deltaX: number, deltaY: number): void;
    zoomAt(screenPoint: Point, factor: number): void;
    fitNodes(nodeIds: string[]): void;
    fitBounds(bounds: WorldBounds): void;
    /**
     * Animates to `target`. Stops (resolving "interrupted") when anything else
     * moves the viewport, e.g. the user panning; a newer call cancels the
     * previous one. Jumps immediately when motion is reduced (`board.motion`).
     */
    animateTo(target: ViewportSnapshot, options?: ViewportAnimationOptions): ViewportAnimation;
    toWorld(point: Point): Point;
    toScreen(point: Point): Point;
  };
  readonly history: {
    canUndo(): boolean;
    canRedo(): boolean;
    undo(): BoardChangeEvent["changeSet"] | undefined;
    redo(): BoardChangeEvent["changeSet"] | undefined;
    clear(): void;
  };
  createConnectionLayer(): Promise<ConnectionLayer>;
  /** Connections between nodes, stored as first-class document data (ADR 0017). */
  readonly connections: {
    list(): BoardConnection[];
    get(id: string): BoardConnection | undefined;
    incoming(nodeId: string): BoardConnection[];
    outgoing(nodeId: string): BoardConnection[];
    create(input: BoardConnectionCreateInput): BoardConnection;
    remove(id: string): BoardConnection;
  };
  readonly document: {
    getRevision(): number;
    getMetadata(): BoardDocument["metadata"];
    patchMetadata(patch: Record<string, JsonValue | undefined>): void;
    snapshot(): Readonly<BoardDocument>;
    toJSON(): BoardDocument;
    load(input: unknown, options?: DocumentLoadOptions): Promise<void>;
    validate(input: unknown): BoardDocument;
  };
  find(filter?: NodeQuery): ReadonlyArray<Readonly<BoardNode>>;
  findOne(selector: string): Readonly<BoardNode> | undefined;
  /**
   * The node ids the renderer currently keeps live, so DOM overlays can track
   * visible content rather than document size.
   *
   * `undefined` means there is no culling information — a headless board, a
   * renderer that retains everything, or a viewport whose screen size is not
   * measured yet. Callers must treat that as "everything is visible"; treating
   * it as an empty set would blank an overlay on a perfectly valid renderer.
   */
  visibleNodeIds(): ReadonlySet<string> | undefined;
  /** Refreshes a single live node view without mutating the document or revision. */
  invalidateNode(nodeId: string): void;
  /** Atomically clones nodes (plus optional descendants and internal connections) in one transaction. */
  cloneSubgraph(nodeIds: readonly string[], options?: SubgraphCloneOptions): SubgraphCloneResult;
  node<Props extends JsonValue = JsonValue>(nodeId: string): NodeHandle<Props>;
  transaction<Result>(label: string, operation: () => Result, options?: TransactionOptions): Result;
  on<EventName extends keyof PublicBoardEventMap>(
    eventName: EventName,
    listener: (event: PublicBoardEventMap[EventName]) => void,
  ): () => void;
  focus(): void;
  capture(input: CaptureInput, options?: RequestOptions): Promise<CaptureResult>;
  destroy(): Promise<void>;
}

export type NodePatch<Props extends JsonValue = JsonValue> = BoardNodePatch<Props>;
type DirectNodeCreateInput<Props extends JsonValue> = Omit<
  BoardNodeCreateInput<Props>,
  "props"
> & {
  props?: Props;
  /** Atomically persist an already-imported record and its explicit refs. */
  asset?: import("@pixi-board/capabilities").AssetRecord;
  source?: undefined;
};
type SourceNodeCreateInput = Omit<
  BoardNodeCreateInput,
  "x" | "y" | "width" | "height" | "props"
> & {
  x?: number;
  y?: number;
  width?: number;
  height?: number;
  /** The import result supplies props at runtime; callers may still override them. */
  props?: JsonValue;
  asset?: undefined;
  /** Host-owned source import; uses the configured import service. */
  source: AssetImportSource;
};
/**
 * Direct creation keeps geometry required; source imports may omit it and use
 * the dimensions resolved by the configured import service.
 */
export type NodeInput<Props extends JsonValue = JsonValue> =
  | DirectNodeCreateInput<Props>
  | SourceNodeCreateInput;
export type TransactionOrigin = ChangeOrigin;

export type {
  AssetRef,
  AssetVariant,
  ContentFit,
  MediaMetadata,
  PreviewStatus,
  PreviewQuality,
  PreviewSpec,
  PreviewState,
  PreviewNode,
  PreviewSpecOptions,
  PreviewRenderer,
  PreviewRenderInput,
  PreviewRenderResult,
  PreviewSource,
  PreviewBlobLike,
  PreviewRendererRegistryOptions,
  RegisterPreviewRendererOptions,
} from "@pixi-board/core";
