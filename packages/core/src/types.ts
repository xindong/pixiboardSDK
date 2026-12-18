export type JsonPrimitive = null | boolean | number | string;

export type JsonValue =
  | JsonPrimitive
  | JsonValue[]
  | { [key: string]: JsonValue };

export type Point = {
  x: number;
  y: number;
};

export type Size = {
  width: number;
  height: number;
};

export type WorldBounds = {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
};

export type ViewportSnapshot = {
  scale: number;
  offset: Point;
};

export type AssetVariant = "original" | "preview" | "waveform" | `preview-${string}`;

/** Named slots used by the built-in media renderers and import adapters. */
export type AssetRefRole =
  | "primary"
  | "original"
  | "preview"
  | "poster"
  | "waveform"
  | "source"
  | "image"
  | "video"
  | "audio"
  | "model"
  | "html"
  | "markdown"
  | "text-file"
  | "file";

export type AssetRef = {
  assetId: string;
  variant?: AssetVariant;
};

export type AssetRecord = {
  id: string;
  kind: string;
  metadata?: Record<string, JsonValue>;
} & Record<string, JsonValue | undefined>;

/**
 * Optional media facts shared by importers, probes and renderers. Keeping
 * these values optional lets each source omit facts it cannot determine while
 * giving new imports one canonical shape.
 */
export type MediaMetadata = {
  version?: 1;
  contentHash?: string;
  mimeType?: string;
  width?: number;
  height?: number;
  duration?: number;
  orientation?: number;
  relativePath?: string;
  rootId?: string;
  baseUrl?: string;
};

/** How intrinsic content is fitted inside its persisted node rectangle. */
export type ContentFit = "contain" | "cover" | "stretch";

export type ContainerPadding = {
  top?: number;
  right?: number;
  bottom?: number;
  left?: number;
};

export type NodeRemoveOptions = {
  /** When true, also removes all descendant nodes whose ancestor chain includes this node. */
  cascade?: boolean;
};

export type NodeHitTestOptions = {
  filter?: (node: Readonly<BoardNode>) => boolean;
  /** Prefer non-container/child nodes over container backdrops at the same point. Defaults to true. */
  preferChildren?: boolean;
  includeHidden?: boolean;
};

export type NodeBoundsQueryOptions = {
  filter?: (node: Readonly<BoardNode>) => boolean;
  /** Exclude container nodes (`isContainer: true`), e.g. during marquee selection. */
  excludeContainers?: boolean;
  includeHidden?: boolean;
};

export type SubgraphCloneOptions = {
  offset?: Point;
  /**
   * Parent assigned to top-level cloned nodes:
   * - `undefined`: keep each top-level node's original `parentId`
   * - `null`: detach to root canvas (outside any container)
   * - `string`: attach into the target container node
   */
  targetParentId?: string | null;
  /** Automatically include descendants of any container in `nodeIds`. Defaults to true. */
  includeDescendants?: boolean;
  /** Copy connections whose both endpoints are inside the cloned set. Defaults to true. */
  copyConnections?: boolean;
};

export type BoardNode<Props extends JsonValue = JsonValue> = {
  id: string;
  type: string;
  typeVersion: number;
  name?: string;
  /** Optional logical parent container node id (flat storage, ADR 0023). */
  parentId?: string;
  x: number;
  y: number;
  width: number;
  height: number;
  rotation: number;
  zIndex: number;
  locked?: boolean;
  visible?: boolean;
  assetRefs?: Record<string, AssetRef>;
  /** Defaults to `contain`; `stretch` is an explicit opt-in. */
  fit?: ContentFit;
  props: Props;
};

export type BoardDocument = {
  schemaVersion: number;
  revision: number;
  nodes: BoardNode[];
  assets: AssetRecord[];
  viewport?: ViewportSnapshot;
  metadata?: Record<string, JsonValue>;
};

export type BoardNodeCreateInput<Props extends JsonValue = JsonValue> = Omit<
  BoardNode<Props>,
  "id" | "typeVersion" | "rotation" | "zIndex" | "props"
> & {
  id?: string;
  typeVersion?: number;
  rotation?: number;
  zIndex?: number;
  props?: Props;
};

export type BoardNodePatch<Props extends JsonValue = JsonValue> = Partial<
  Pick<
    BoardNode<Props>,
    | "name"
    | "x"
    | "y"
    | "width"
    | "height"
    | "rotation"
    | "zIndex"
    | "locked"
    | "visible"
    | "assetRefs"
    | "fit"
    | "props"
  >
> & {
  /** Pass `null` to detach the node from its parent container. */
  parentId?: string | null;
};

/** Change content type in place; omitted geometry stays, old props/assets do not. */
export type BoardNodeConvertInput<Props extends JsonValue = JsonValue> = BoardNodePatch<Props> & {
  type: string;
  typeVersion?: number;
};

export type ResizeInput<Props extends JsonValue> = {
  node: Readonly<BoardNode<Props>>;
  width: number;
  height: number;
  /** The selection handle being dragged, when the resize came from a handle gesture. */
  handle?: ResizeHandle;
};

/** The eight selection control points, named after compass directions. */
export type ResizeHandle = "nw" | "n" | "ne" | "e" | "se" | "s" | "sw" | "w";

/** The geometry a resize gesture started from, captured at pointer-down. */
export type NodeGeometry = {
  x: number;
  y: number;
  width: number;
  height: number;
  rotation: number;
};

export type NodeResizeRequest = {
  handle: ResizeHandle;
  /** Pointer movement since the gesture started, in world units. */
  deltaWorld: Point;
  /**
   * Geometry at pointer-down. Accumulating against it keeps a long drag exact;
   * omitting it resolves against the node's current geometry instead.
   */
  origin?: NodeGeometry;
  minWidth?: number;
  minHeight?: number;
};

export type ResizePolicy<Props extends JsonValue> =
  | { mode: "free" }
  | { mode: "aspect-ratio"; ratio?: number }
  | { mode: "fixed" }
  | {
      mode: "custom";
      resize(input: ResizeInput<Props>): BoardNodePatch<Props>;
    };

export type NodeTypeDefinition<Props extends JsonValue = JsonValue> = {
  type: string;
  version: number;
  defaults?: Partial<Props>;
  validate(value: unknown): Props;
  getBounds(node: BoardNode<Props>): WorldBounds;
  resize?: ResizePolicy<Props>;
  /**
   * Natural size for a node created without explicit width/height (ADR 0018),
   * e.g. text measured from its content. `width` is set when only the height
   * should follow. Return undefined to keep the caller's defaults.
   */
  autoSize?(props: Props, input: { width?: number }): { width: number; height: number } | undefined;
  /**
   * Where this type's editable text lives (ADR 0021): a string prop, or the
   * text body of the node's primary asset. Generic tools (canvas map
   * summaries, Agent context, text `edits`) rely on it instead of type names.
   */
  textContent?: NodeTextContent;
  /**
   * Asset kinds this type accepts as its primary content (ADR 0021). When set,
   * replacing the node's content with an asset of another kind is rejected.
   */
  assetKinds?: readonly string[];
  /** Marks this node type as a logical container backdrop (renders below children, expands on child move). */
  isContainer?: boolean;
  /** Default inner padding applied when auto-expanding this container around children. */
  containerPadding?: ContainerPadding;
};

/** Where a node type keeps its editable text (ADR 0021). */
export type NodeTextContent =
  | { source: "prop"; key: string }
  | { source: "asset"; role?: "primary" };

export type ChangeOrigin =
  | "api"
  | "ui"
  | "plugin"
  | "agent"
  | "history"
  | "load"
  | (string & {});

export type BoardChangeSet = {
  metadataChanged?: boolean;
  transactionId: string;
  revision: number;
  label?: string;
  origin: ChangeOrigin;
  addedNodeIds: string[];
  updatedNodeIds: string[];
  removedNodeIds: string[];
  assetChangedNodeIds: string[];
  selectionChanged: boolean;
  viewportChanged: boolean;
  timestamp: number;
};

export type BoardDocumentUpdate = {
  revision: number;
  changedNodes: ReadonlyArray<Readonly<BoardNode>>;
};

export type NodeListFilter = {
  ids?: string[];
  types?: string[];
  type?: string;
  /** Filter by logical parent id; `null` matches top-level nodes without a parent. */
  parentId?: string | null;
  bounds?: WorldBounds;
  visible?: boolean;
  selected?: boolean;
  limit?: number;
};

export type TransactionOptions = {
  origin?: ChangeOrigin;
  /** Host-owned background updates can emit a normal change without entering undo. */
  recordHistory?: boolean;
  /**
   * Merges this transaction into the previous history entry when that entry
   * carries the same key. A pointer gesture that commits once per frame passes
   * one key for the whole gesture so it undoes as a single step; each new
   * gesture must pass a fresh key. Every frame still gets its own revision and
   * ChangeSet — only the history entry is coalesced.
   */
  coalesceKey?: string;
};

export type DocumentLoadOptions = {
  replaceHistory?: boolean;
};

export type ConnectionStyle = {
  startColor: string;
  endColor: string;
  startOpacity: number;
  endOpacity: number;
  width: number;
  lineType: "solid" | "dashed" | "dotted";
};

/** Ephemeral visual execution state for a single connection edge (never persisted in document). */
export type ConnectionVisualState = "idle" | "pending" | "running" | "cached" | "error";

export type ConnectionEdgeVisual = {
  state?: ConnectionVisualState;
  style?: Partial<ConnectionStyle>;
};

export type ConnectionCurve = {
  id: string;
  start: Point;
  end: Point;
  startDirection?: Point;
  endDirection?: Point;
};
