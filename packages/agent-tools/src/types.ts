import type { AssetImportSource, BoardCapabilities, JsonValue, RequestOptions } from "@pixi-board/capabilities";
import type { AssetRef, ContentFit, LayoutSide } from "@pixi-board/core";
export type CanvasReadInput =
  | { type: "overview" }
  | { type: "nodes"; ids?: string[]; types?: string[]; limit?: number; cursor?: string; fields?: string[] }
  | { type: "assets"; ids?: string[]; kinds?: string[]; limit?: number; cursor?: string; fields?: string[] }
  | { type: "preview"; id: string; maxWidth?: number; maxHeight?: number; frameNumber?: number; fps?: number };
/** A connection between two nodes, by id or batch ref. */
export type AgentConnectionInput = { from: string; to: string };
export type CanvasWriteInput =
  | { type: "create"; nodes?: Array<AgentNodeCreate>; connections?: AgentConnectionInput[] }
  | { type: "update"; nodes?: Array<AgentNodeUpdate>; connections?: AgentConnectionInput[] }
  | { type: "delete"; nodeIds?: string[]; connectionIds?: string[] };
/** Place a node beside another node (ADR 0018). */
export type AgentNear = { node: string; side?: LayoutSide; gap?: number };
export type AgentNodeCreate = {
  id?: string;
  /** Name for this node within the call, usable by near.node and connections. */
  ref?: string;
  near?: AgentNear;
  type: string;
  name?: string;
  content?: string;
  path?: string;
  source?: AssetImportSource;
  fileName?: string;
  mimeType?: string;
  relativePath?: string;
  rootPath?: string;
  baseUrl?: string;
  x?: number;
  y?: number;
  width?: number;
  height?: number;
  rotation?: number;
  zIndex?: number;
  locked?: boolean;
  visible?: boolean;
  fit?: ContentFit;
  props?: JsonValue;
};
export type AgentNodeUpdate = Omit<AgentNodeCreate, "type"> & { id: string };
export type AgentToolError = { code: string; name: string; message: string; retryable: boolean; requestId?: string; details?: Record<string, unknown> };
export type AgentToolResponse<T> = { ok: true; data: T } | { ok: false; error: AgentToolError };
export type AgentCallOptions = RequestOptions & { origin?: string };
export type AgentToolsOptions = {
  /** Registered node types, used for the schema enum and error hints. */
  nodeTypes?: readonly string[];
  /** Auto-place created nodes given without x and y. Default true (ADR 0018). */
  autoPlace?: boolean;
};
export type AgentTools = { schemas: Record<"canvas.read" | "canvas.write", Record<string, unknown>>; call(name: "canvas.read" | "canvas.write", input: unknown, options?: AgentCallOptions): Promise<AgentToolResponse<unknown>> };
export type CompactNode = { id: string; ref?: string; type: string; name?: string; position?: { x: number; y: number }; size?: { width: number; height: number }; rotation?: number; zIndex?: number; fit?: ContentFit; assetRefs?: Record<string, AssetRef>; props?: JsonValue };
export type CompactConnection = { id: string; from: string; to: string };
export type CompactAsset = { id: string; kind: string; [key: string]: JsonValue | undefined };
export type CanvasOverview = {
  type: "overview";
  revision: number;
  nodeCount: number;
  byType: Record<string, number>;
  bounds?: { x: number; y: number; width: number; height: number };
  /** Where a new group of content would go: right of existing content, not overlapping. */
  nextFreeSpot: { x: number; y: number };
  nodes: Array<{ id: string; type: string; name?: string; x: number; y: number; width: number; height: number }>;
  connections: CompactConnection[];
  truncated?: string;
  requestId?: string;
};
export type CanvasOutput = {
  type: string;
  revision: number;
  requestId?: string;
  nodes?: CompactNode[];
  assets?: CompactAsset[];
  connections?: CompactConnection[];
  deletedNodeIds?: string[];
  deletedConnectionIds?: string[];
  /** Problems worth a look, e.g. a node placed on top of another. */
  warnings?: string[];
  page?: { hasMore: boolean; nextCursor?: string };
  preview?: { nodeId: string; dataUrl: string; mimeType: string; width?: number; height?: number; revision: number; requestId?: string };
  content?: Array<{ type: "image"; dataUrl: string; mimeType: string }>;
};
export type { BoardCapabilities };
