import {
  arrangeGroup,
  createMediaAssetRefs,
  estimateTextSize,
  NodeNotFoundError,
  placeGroup,
  placeNear,
  preferredMediaNodeSize,
  readConnections,
  rectsBounds,
  resolveTextContent,
  type BoardConnection,
  type LayoutRect,
  type LayoutSpacing,
  type AssetRecord,
  type BoardChangeSet,
  type BoardCore,
  type BoardNode,
  type BoardNodeCreateInput,
  type JsonValue,
} from "@pixi-board/core";
import { aborted, AssetUnavailableError, CapabilityError, CapabilityUnavailableError, mapCoreError } from "./errors.ts";
import type { AssetImportRequest, AssetImportService, BoardCapabilities, CaptureService, ConnectionInput, CreateNodeInput, NodePlacement, ImportedAsset, PreviewService, ReadNodesInput, ReadTextService, ReplacedContent, UpdateNodeInput, WriteOptions } from "./types.ts";

export * from "./types.ts";
export * from "./errors.ts";

export type BoardCapabilityServices = { preview?: PreviewService; capture?: CaptureService; import?: AssetImportService; readText?: ReadTextService };

export function createBoardCapabilities(core: BoardCore, services: BoardCapabilityServices = {}): BoardCapabilities {
  const transact = <T>(label: string, options: WriteOptions, operation: () => T) => {
    aborted(options.signal);
    let changeSet: BoardChangeSet | undefined;
    const off = core.on("change", (event) => { changeSet = event.changeSet; });
    try {
      const result = core.transaction(label, operation, {
        origin: options.origin ?? "api",
        recordHistory: options.recordHistory,
      });
      return { result, changed: changeSet !== undefined, changeSet };
    } catch (error) {
      throw mapCoreError(error);
    } finally { off(); }
  };
  const page = <T>(items: readonly T[], requested = 50, cursor?: string) => {
    const limit = Math.min(Math.max(requested, 1), 200);
    const start = cursor ? Math.max(0, Number.parseInt(cursor, 10) || 0) : 0;
    const out = items.slice(start, start + limit);
    const hasMore = start + out.length < items.length;
    return { out, page: { hasMore, ...(hasMore ? { nextCursor: String(start + out.length) } : {}) } };
  };
  const writeResult = (value: { changed: boolean; changeSet?: BoardChangeSet; requestId?: string; nodes?: readonly BoardNode[]; assets?: readonly AssetRecord[]; deletedNodeIds?: readonly string[]; deletedAssetIds?: readonly string[]; connections?: readonly BoardConnection[]; deletedConnectionIds?: readonly string[]; replaced?: readonly ReplacedContent[] }) => ({
    changed: value.changed,
    nodes: value.nodes ?? [],
    ...(value.assets ? { assets: value.assets } : {}),
    ...(value.deletedNodeIds ? { deletedNodeIds: value.deletedNodeIds } : {}),
    ...(value.deletedAssetIds ? { deletedAssetIds: value.deletedAssetIds } : {}),
    ...(value.connections?.length ? { connections: value.connections } : {}),
    ...(value.deletedConnectionIds?.length ? { deletedConnectionIds: value.deletedConnectionIds } : {}),
    ...(value.replaced?.length ? { replaced: value.replaced } : {}),
    revision: core.document.snapshot().revision,
    ...(value.changeSet ? { changeSet: value.changeSet } : {}),
    requestId: value.requestId,
  });

  const capabilities: BoardCapabilities = {
    availability: { preview: Boolean(services.preview), capture: Boolean(services.capture), import: Boolean(services.import), readText: Boolean(services.readText) },
    createId: (context) => core.nextId(context),
    nodeTypes: {
      list: () => core.nodeTypes.list().map((definition) => definition.type),
      describe: (type) => {
        const definition = core.nodeTypes.get(type);
        const textContent = resolveTextContent(type, definition);
        if (!definition && !textContent) return undefined;
        return { type, ...(textContent ? { textContent } : {}), ...(definition?.assetKinds ? { assetKinds: definition.assetKinds } : {}) };
      },
    },
    document: {
      snapshot: async (options = {}) => { aborted(options.signal); return core.document.snapshot(); },
      validate: async (input, options = {}) => { try { aborted(options.signal); return core.document.validate(input); } catch (error) { throw mapCoreError(error); } },
      load: async (input, options = {}) => { try { aborted(options.signal); const changeSet = core.document.load(input, options); aborted(options.signal); return { changed: true, revision: changeSet.revision, changeSet, requestId: options.requestId }; } catch (error) { throw mapCoreError(error); } },
    },
    nodes: {
      read: async (input: ReadNodesInput = {}, options = {}) => { try { aborted(options.signal); const result = page(core.nodes.list(input.filter ?? {}), input.limit, input.cursor); return { nodes: result.out, page: result.page, revision: core.document.snapshot().revision, requestId: options.requestId }; } catch (error) { throw mapCoreError(error); } },
      create: async (input, options = {}) => {
        try {
          if (!input.nodes.length) throw new CapabilityError("INVALID_INPUT", "nodes must not be empty");
          const prepared = input.nodes.some((item) => item.source)
            ? await Promise.all(input.nodes.map((item) => prepareWrite(core, services, item, options)))
            : input.nodes.map(prepareDirectCreate);
          aborted(options.signal);
          // Nodes without a size take their natural size (ADR 0018): the type's autoSize, or measured text.
          input.nodes.forEach((raw, index) => {
            if (raw.source || raw.asset || (raw.width !== undefined && raw.height !== undefined)) return;
            const size = autoSizeFor(core, raw);
            if (size) Object.assign(prepared[index], { width: raw.width ?? size.width, height: raw.height ?? size.height });
          });
          const connections = input.connections ?? [];
          const placementOf = (raw: CreateNodeInput) => raw.placement;
          const tx = transact(options.label ?? "Create nodes", options, () => {
            const nodes: BoardNode[] = [];
            const near: Array<{ id: string; placement: NodePlacement }> = [];
            const auto: string[] = [];
            prepared.forEach((item, index) => {
              aborted(options.signal);
              if (item.sourceToken !== undefined) assertLatestSourceRequest(core, item.sourceNodeId!, item.sourceToken);
              if (item.asset) {
                assertAssetKind(core, item.type, item.asset);
                core.assets.upsert(item.asset);
              }
              const { asset: _asset, sourceToken: _token, sourceNodeId: _nodeId, placement: _placement, ...nodeInput } = item as typeof item & { placement?: NodePlacement };
              const node = core.nodes.create(nodeInput) as BoardNode;
              nodes.push(node);
              const raw = input.nodes[index];
              const placement = placementOf(raw);
              if (placement) near.push({ id: node.id, placement });
              else if (input.autoPlace && raw.x === undefined && raw.y === undefined) auto.push(node.id);
            });
            const created = near.length || auto.length || connections.length ? finalizeBatch(core, { near, auto, connections, spacing: input.spacing }) : [];
            return { nodes: nodes.map((node) => core.nodes.get(node.id) as BoardNode), connections: created };
          });
          return writeResult({ ...tx, nodes: tx.result.nodes, connections: tx.result.connections, requestId: options.requestId });
        } catch (error) { throw mapCoreError(error); }
      },
      update: async (input, options = {}) => {
        let stopWatching: (() => void) | undefined;
        try {
          if (!input.nodes.length) throw new CapabilityError("INVALID_INPUT", "nodes must not be empty");
          aborted(options.signal);
          const sourceIds = new Set(input.nodes.filter((item) => item.source).map((item) => item.id));
          const sourceIdentity = new Map<string, SourceIdentity | undefined>();
          const invalidated = new Set<string>();
          for (const id of sourceIds) sourceIdentity.set(id, readSourceIdentity(core, id));
          if (sourceIds.size) {
            stopWatching = core.on("change", ({ changeSet }) => {
              // Structural changes are reported from before/after snapshots, so a
              // same-transaction remove/recreate of an id is not observable here.
              for (const id of sourceIds) {
                if (changeSet.origin === "load" || changeSet.removedNodeIds.includes(id) || changeSet.addedNodeIds.includes(id)) {
                  invalidated.add(id);
                } else if ((changeSet.updatedNodeIds.includes(id) || changeSet.assetChangedNodeIds.includes(id)) &&
                  !jsonEqual(sourceIdentity.get(id), readSourceIdentity(core, id))) {
                  invalidated.add(id);
                }
              }
            });
          }
          const commit = (prepared: PreparedNodeUpdate[]) => {
            const tx = transact(options.label ?? "Update nodes", options, () => {
              const nodes: BoardNode[] = [];
              const replaced: ReplacedContent[] = [];
              const noteReplaced = (nodeId: string, before: Readonly<BoardNode>, after: BoardNode) => {
                const from = before.assetRefs?.primary?.assetId;
                const to = after.assetRefs?.primary?.assetId;
                if (to && to !== from) replaced.push({ nodeId, ...(from ? { from } : {}), to });
              };
              for (const item of prepared) {
                aborted(options.signal);
                if (item.kind === "source") {
                  assertLatestSourceRequest(core, item.id, item.token);
                  const latest = core.nodes.get(item.id);
                  if (!latest || invalidated.has(item.id) || !jsonEqual(sourceIdentity.get(item.id), readSourceIdentity(core, item.id))) {
                    throw new CapabilityError("TRANSACTION_CONFLICT", "Node or source changed while source import was pending", { nodeId: item.id });
                  }
                  assertAssetKind(core, latest.type, item.imported.asset);
                  core.assets.upsert(item.imported.asset);
                  const updated = core.nodes.update(item.id, importedUpdatePatch(item.raw, item.initial, latest, item.imported)) as BoardNode;
                  noteReplaced(item.id, latest, updated);
                  nodes.push(updated);
                } else {
                  const patch = { ...item.patch };
                  const latest = core.nodes.get(item.id);
                  if (item.asset) {
                    if (!latest) throw new CapabilityError("NODE_NOT_FOUND", `Node not found: ${item.id}`, { nodeId: item.id });
                    assertAssetKind(core, latest.type, item.asset);
                    patch.assetRefs ??= { ...(latest.assetRefs ?? {}), primary: { assetId: item.asset.id, variant: "original" } };
                    core.assets.upsert(item.asset);
                  }
                  const updated = core.nodes.update(item.id, patch) as BoardNode;
                  if (latest && item.asset) noteReplaced(item.id, latest, updated);
                  nodes.push(updated);
                }
              }
              // Placement only for nodes whose patch does not set coordinates.
              const near = input.nodes
                .filter((item) => item.placement && item.patch?.x === undefined && item.patch?.y === undefined)
                .map((item) => ({ id: item.id, placement: item.placement! }));
              const connections = input.connections ?? [];
              const created = near.length || connections.length ? finalizeBatch(core, { near, auto: [], connections, spacing: input.spacing }) : [];
              return { nodes: nodes.map((node) => core.nodes.get(node.id) as BoardNode), connections: created, replaced };
            });
            return writeResult({ ...tx, nodes: tx.result.nodes, connections: tx.result.connections, replaced: tx.result.replaced, requestId: options.requestId });
          };
          if (!sourceIds.size) return commit(input.nodes.map(prepareDirectUpdate));
          const prepared = await Promise.all(input.nodes.map((item) => prepareWrite(core, services, item, options)));
          aborted(options.signal);
          return commit(prepared);
        } catch (error) { throw mapCoreError(error); }
        finally { stopWatching?.(); }
      },
      delete: async (input, options = {}) => { try { if (!input.nodeIds.length) throw new CapabilityError("INVALID_INPUT", "nodeIds must not be empty"); const tx = transact(options.label ?? "Delete nodes", options, () => { const ids: string[] = []; for (const id of [...new Set(input.nodeIds)]) { aborted(options.signal); core.nodes.remove(id); ids.push(id); } return ids; }); return writeResult({ ...tx, deletedNodeIds: tx.result, requestId: options.requestId }); } catch (error) { throw mapCoreError(error); } },
    },
    connections: {
      read: async (input = {}, options = {}) => {
        try {
          aborted(options.signal);
          const ids = input.nodeIds ? new Set(input.nodeIds) : undefined;
          const all = core.connections.list();
          return { connections: ids ? all.filter((edge) => ids.has(edge.source) || ids.has(edge.target)) : all, revision: core.document.snapshot().revision, requestId: options.requestId };
        } catch (error) { throw mapCoreError(error); }
      },
      create: async (input, options = {}) => {
        try {
          if (!input.connections.length) throw new CapabilityError("INVALID_INPUT", "connections must not be empty");
          const tx = transact(options.label ?? "Create connections", options, () => input.connections.map((connection) => core.connections.create(connection)));
          return writeResult({ ...tx, connections: tx.result, requestId: options.requestId });
        } catch (error) { throw mapCoreError(error); }
      },
      delete: async (input, options = {}) => {
        try {
          if (!input.ids.length) throw new CapabilityError("INVALID_INPUT", "ids must not be empty");
          const tx = transact(options.label ?? "Delete connections", options, () => [...new Set(input.ids)].map((id) => core.connections.remove(id).id));
          return writeResult({ ...tx, deletedConnectionIds: tx.result, requestId: options.requestId });
        } catch (error) { throw mapCoreError(error); }
      },
    },
    assets: {
      read: async (input = {}, options = {}) => { try { aborted(options.signal); const assets = core.assets.list().filter((asset) => (!input.ids || input.ids.includes(asset.id)) && (!input.kinds || input.kinds.includes(asset.kind))); const result = page(assets, input.limit, input.cursor); return { assets: result.out, page: result.page, revision: core.document.snapshot().revision, requestId: options.requestId }; } catch (error) { throw mapCoreError(error); } },
      upsert: async (input, options = {}) => { try { if (!input.assets.length) throw new CapabilityError("INVALID_INPUT", "assets must not be empty"); const tx = transact(options.label ?? "Upsert assets", options, () => input.assets.map((asset) => { aborted(options.signal); return core.assets.upsert(asset) as AssetRecord; })); return writeResult({ ...tx, assets: tx.result, requestId: options.requestId }); } catch (error) { throw mapCoreError(error); } },
      remove: async (input, options = {}) => { try { if (!input.assetIds.length) throw new CapabilityError("INVALID_INPUT", "assetIds must not be empty"); const tx = transact(options.label ?? "Remove assets", options, () => [...new Set(input.assetIds)].map((id) => { aborted(options.signal); core.assets.remove(id); return id; })); return writeResult({ ...tx, deletedAssetIds: tx.result, requestId: options.requestId }); } catch (error) { throw mapCoreError(error); } },
      readText: async (input, options = {}) => {
        try {
          aborted(options.signal);
          if (!services.readText) throw new CapabilityUnavailableError("readText");
          if (!core.assets.get(input.assetId)) throw new AssetUnavailableError(input.assetId);
          const text = await services.readText({ assetId: input.assetId }, options);
          aborted(options.signal);
          if (typeof text !== "string") throw new CapabilityError("INTERNAL_ERROR", `readText returned no text for asset ${input.assetId}`, { assetId: input.assetId });
          return { assetId: input.assetId, text, revision: core.document.snapshot().revision, requestId: options.requestId };
        } catch (error) { throw mapCoreError(error); }
      },
    },
    selection: {
      get: async (options = {}) => { aborted(options.signal); return core.selection.get(); },
      set: async (nodeIds, options = {}) => { try { aborted(options.signal); core.selection.set(nodeIds); return { nodeIds: core.selection.get(), requestId: options.requestId }; } catch (error) { throw mapCoreError(error); } },
    },
    viewport: {
      get: async (options = {}) => { aborted(options.signal); return core.viewport.get(); },
      set: async (viewport, options = {}) => { try { aborted(options.signal); core.viewport.set(viewport); return { viewport: core.viewport.get(), requestId: options.requestId }; } catch (error) { throw mapCoreError(error); } },
    },
    history: {
      canUndo: () => core.history.canUndo(), canRedo: () => core.history.canRedo(), clear: () => core.history.clear(),
      undo: (options = {}) => { try { aborted(options.signal); return core.history.undo(); } catch (error) { throw mapCoreError(error); } },
      redo: (options = {}) => { try { aborted(options.signal); return core.history.redo(); } catch (error) { throw mapCoreError(error); } },
    },
    preview: { get: async (input, options = {}) => { try { aborted(options.signal); if (!core.nodes.get(input.nodeId)) throw new CapabilityError("NODE_NOT_FOUND", `Node not found: ${input.nodeId}`, { nodeId: input.nodeId }); if (!services.preview) throw new CapabilityUnavailableError("preview"); const value = await services.preview(input, options); aborted(options.signal); return { ...value, revision: core.document.snapshot().revision, requestId: options.requestId }; } catch (error) { throw mapCoreError(error); } } },
    capture: { available: Boolean(services.capture), capture: async (input: JsonValue, options = {}) => { try { aborted(options.signal); if (!services.capture) throw new CapabilityUnavailableError("capture"); const value = await services.capture(input, options); aborted(options.signal); return { ...value, revision: core.document.snapshot().revision, requestId: options.requestId }; } catch (error) { throw mapCoreError(error); } } },
  };
  return capabilities;
}

type PreparedNodeInput = BoardNodeCreateInput & { asset?: AssetRecord; sourceToken?: number; sourceNodeId?: string };
type PreparedNodeUpdate =
  | { kind: "update"; id: string; patch: NonNullable<UpdateNodeInput["patch"]>; asset?: AssetRecord }
  | { kind: "source"; id: string; initial: Readonly<BoardNode>; raw: UpdateNodeInput; imported: ImportedAsset; token: number };

// Include source records: a host can replace the source under the same asset
// id without changing the node's refs. Preview-only roles are not identity.
type SourceIdentity = {
  type: string;
  typeVersion: number;
  assetRefs: BoardNode["assetRefs"];
  assets: Array<Readonly<AssetRecord> | undefined>;
};
function readSourceIdentity(core: BoardCore, nodeId: string): SourceIdentity | undefined {
  const node = core.nodes.get(nodeId);
  if (!node) return undefined;
  const refs = Object.fromEntries(Object.entries(node.assetRefs ?? {})
    .filter(([role]) => !isPreviewRefRole(role))
    .sort(([left], [right]) => left.localeCompare(right)));
  const ids = [...new Set(Object.values(refs).map((ref) => ref.assetId))].sort();
  return { type: node.type, typeVersion: node.typeVersion, assetRefs: refs, assets: ids.map((id) => sourceAssetIdentity(core.assets.get(id))) };
}

function isPreviewRefRole(role: string): boolean {
  return role === "preview" || role === "poster" || role === "waveform" ||
    role.startsWith("_documentPreview") || /^preview-[a-f0-9]{64}$/.test(role);
}

function sourceAssetIdentity(asset: Readonly<AssetRecord> | undefined): AssetRecord | undefined {
  if (!asset) return undefined;
  const identity = { ...asset };
  for (const key of Object.keys(identity)) {
    if (isPreviewAssetField(key)) delete identity[key];
  }
  for (const key of ["metadata", "variants", "binaries"] as const) {
    const value = jsonObject(identity[key]);
    if (!value) continue;
    const filtered = { ...value };
    for (const entry of Object.keys(filtered)) {
      if (isPreviewAssetField(entry)) delete filtered[entry];
    }
    if (key === "metadata") {
      for (const nestedKey of ["variants", "binaries"]) {
        const nested = jsonObject(filtered[nestedKey]);
        if (!nested) continue;
        const remaining = { ...nested };
        for (const entry of Object.keys(remaining)) {
          if (isPreviewAssetField(entry)) delete remaining[entry];
        }
        if (Object.keys(remaining).length) filtered[nestedKey] = remaining;
        else delete filtered[nestedKey];
      }
    }
    if (Object.keys(filtered).length) identity[key] = filtered;
    else delete identity[key];
  }
  return identity;
}

function isPreviewAssetField(key: string): boolean {
  return /^(?:preview|poster|waveform)(?:$|[A-Z_-])/.test(key) || key.startsWith("_documentPreview");
}

type SourceRequestState = {
  nextToken: number;
  latestByNode: Map<string, number>;
};
const sourceRequestStates = new WeakMap<BoardCore, SourceRequestState>();

function sourceRequests(core: BoardCore): SourceRequestState {
  let state = sourceRequestStates.get(core);
  if (!state) {
    state = { nextToken: 0, latestByNode: new Map() };
    sourceRequestStates.set(core, state);
  }
  return state;
}

function beginSourceRequest(core: BoardCore, nodeId: string): number {
  const state = sourceRequests(core);
  const token = ++state.nextToken;
  state.latestByNode.set(nodeId, token);
  return token;
}

function assertLatestSourceRequest(core: BoardCore, nodeId: string, token: number): void {
  const state = sourceRequests(core);
  if (state.latestByNode.get(nodeId) !== token) {
    throw new CapabilityError("TRANSACTION_CONFLICT", "Source import was superseded by a newer request", { nodeId });
  }
}

async function prepareWrite(
  core: BoardCore,
  services: BoardCapabilityServices,
  raw: CreateNodeInput,
  options: WriteOptions,
): Promise<PreparedNodeInput>;
async function prepareWrite(
  core: BoardCore,
  services: BoardCapabilityServices,
  raw: UpdateNodeInput,
  options: WriteOptions,
): Promise<PreparedNodeUpdate>;
async function prepareWrite(
  core: BoardCore,
  services: BoardCapabilityServices,
  raw: CreateNodeInput | UpdateNodeInput,
  options: WriteOptions,
): Promise<PreparedNodeInput | PreparedNodeUpdate> {
  const nodeId = "id" in raw ? raw.id : undefined;
  const current = nodeId ? core.nodes.get(nodeId) : undefined;
  const nodeType = "type" in raw ? raw.type : current?.type;
  if (!nodeType && raw.source) throw new CapabilityError("INVALID_INPUT", "source update requires an existing node type");

  if (raw.source) {
    if (!services.import) throw new CapabilityUnavailableError("import");
    if (raw.asset) throw new CapabilityError("INVALID_INPUT", "source and asset are mutually exclusive");
    aborted(options.signal);
    const request: AssetImportRequest = {
      source: raw.source,
      nodeType: nodeType!,
      ...("name" in raw && raw.name ? { name: raw.name } : {}),
      ...(raw.source.mimeType ? { mimeType: raw.source.mimeType } : {}),
    };
    const sourceId = "id" in raw ? raw.id : undefined;
    const token = sourceId === undefined ? undefined : beginSourceRequest(core, sourceId);
    const imported = await services.import(request, options);
    aborted(options.signal);
    if ("type" in raw) {
      const prepared = importedCreateInput(raw, imported);
      return token === undefined ? prepared : { ...prepared, sourceToken: token, sourceNodeId: sourceId };
    }
    if (!current || token === undefined) throw new CapabilityError("INVALID_INPUT", "source update requires an existing node type");
    return { kind: "source", id: raw.id, initial: current, raw, imported, token };
  }

  if ("type" in raw) {
    return prepareDirectCreate(raw);
  }

  return prepareDirectUpdate(raw);
}

function prepareDirectCreate(raw: CreateNodeInput): PreparedNodeInput {
  const asset = raw.asset;
  return {
    ...raw,
    x: raw.x ?? 0,
    y: raw.y ?? 0,
    width: raw.width ?? 100,
    height: raw.height ?? 100,
    ...(asset ? {
      asset,
      assetRefs: raw.assetRefs ?? createMediaAssetRefs(raw.type, asset.id),
      fit: raw.fit ?? "contain",
    } : {}),
  } as PreparedNodeInput;
}

function prepareDirectUpdate(raw: UpdateNodeInput): PreparedNodeUpdate {
  return { kind: "update", id: raw.id, patch: raw.patch, ...(raw.asset ? { asset: raw.asset } : {}) };
}

function importedMetadata(imported: ImportedAsset): Record<string, JsonValue> {
  return {
    ...imported.props,
    ...(imported.width ? { intrinsicWidth: imported.width } : {}),
    ...(imported.height ? { intrinsicHeight: imported.height } : {}),
    ...(imported.duration ? { duration: imported.duration } : {}),
    ...(imported.previewStatus ? { previewStatus: imported.previewStatus } : {}),
  } as Record<string, JsonValue>;
}

function importedCreateInput(raw: CreateNodeInput, imported: ImportedAsset): PreparedNodeInput {
  const nodeType = "type" in raw ? raw.type : undefined;
  if (!nodeType) throw new CapabilityError("INVALID_INPUT", "Imported source has no target node type");
  const assetRefs = imported.assetRefs ?? createMediaAssetRefs(nodeType, imported.asset.id);
  const size = preferredMediaNodeSize(
    imported.width && imported.height ? { width: imported.width, height: imported.height } : undefined,
  );
  return {
    ...raw,
    asset: imported.asset,
    assetRefs,
    fit: raw.fit ?? imported.fit ?? "contain",
    x: raw.x ?? 0,
    y: raw.y ?? 0,
    // One side given: the other follows the asset's aspect ratio (ADR 0018).
    width: raw.width ?? (raw.height !== undefined && imported.width && imported.height ? Math.round((raw.height * imported.width) / imported.height) : size.width),
    height: raw.height ?? (raw.width !== undefined && imported.width && imported.height ? Math.round((raw.width * imported.height) / imported.width) : size.height),
    props: { ...importedMetadata(imported), ...(raw.props && typeof raw.props === "object" && !Array.isArray(raw.props) ? raw.props : {}) } as never,
  } as PreparedNodeInput;
}

// These fields describe the source or its background preparation, not the
// user's node edits. Keep this aligned with core's media background fields.
const SOURCE_OWNED_PROP_KEYS = new Set([
  "previewRequestId", "previewStatus", "previewError", "previewSpec", "previewKey",
  "pageCount", "previewWarnings", "previewQuality", "fileExtension", "previewJobId",
  "intrinsicWidth", "intrinsicHeight", "duration", "mediaContentHash",
  "mediaPreparationStatus", "mediaPreparationError", "mediaAutoSize", "mediaAutoSizeBaseline",
]);

function importedUpdatePatch(
  raw: UpdateNodeInput,
  initial: Readonly<BoardNode>,
  latest: Readonly<BoardNode>,
  imported: ImportedAsset,
): NonNullable<UpdateNodeInput["patch"]> {
  const nodeType = latest.type;
  const assetRefs = imported.assetRefs ?? createMediaAssetRefs(nodeType, imported.asset.id);
  const initialProps = jsonObject(initial.props);
  const latestProps = jsonObject(latest.props);
  const requestedProps = jsonObject(raw.patch.props);
  const patch = { ...raw.patch } as NonNullable<UpdateNodeInput["patch"]> & Record<string, unknown>;
  const importedProps = importedMetadata(imported);
  const userChangedProps = latestProps ? changedKeys(initialProps, latestProps).filter((key) => !SOURCE_OWNED_PROP_KEYS.has(key)) : [];
  const sourceOwnedKeys = [...SOURCE_OWNED_PROP_KEYS];

  for (const key of Object.keys(patch)) {
    if (key === "props" || key === "assetRefs" || key === "fit") continue;
    if (nodeFieldChanged(initial, latest, key)) delete patch[key];
  }

  if (latestProps) {
    const props: Record<string, JsonValue> = {
      ...withoutKeys(latestProps, sourceOwnedKeys),
      ...withoutKeys(importedProps, userChangedProps),
      ...withoutKeys(requestedProps ?? {}, sourceOwnedKeys),
    };
    for (const key of userChangedProps) {
      if (Object.hasOwn(latestProps, key)) props[key] = latestProps[key];
      else delete props[key];
    }
    patch.props = props;
  } else if (nodeFieldChanged(initial, latest, "props")) {
    delete patch.props;
  } else {
    patch.props = { ...importedProps, ...withoutKeys(requestedProps ?? {}, sourceOwnedKeys) };
  }

  if (nodeFieldChanged(initial, latest, "fit")) delete patch.fit;
  else patch.fit = raw.patch.fit ?? imported.fit ?? "contain";
  Object.assign(patch, replacedContentSize(raw, initial, latest, imported));
  // Preview refs produced for the previous source must not follow the new one.
  patch.assetRefs = assetRefs;
  return patch;
}

/**
 * Size after replacing a node's content (ADR 0021): keep the top-left corner
 * and the width, let the height follow the new asset's aspect ratio. A single
 * requested side keeps the ratio too; both sides, or a size the user changed
 * while the import was pending, are left alone.
 */
function replacedContentSize(
  raw: UpdateNodeInput,
  initial: Readonly<BoardNode>,
  latest: Readonly<BoardNode>,
  imported: ImportedAsset,
): { width?: number; height?: number } {
  const { width: iw, height: ih } = imported;
  if (!iw || !ih || iw <= 0 || ih <= 0) return {};
  if (nodeFieldChanged(initial, latest, "width") || nodeFieldChanged(initial, latest, "height")) return {};
  const width = raw.patch.width;
  const height = raw.patch.height;
  if (width !== undefined && height !== undefined) return {};
  if (height !== undefined) return { width: Math.max(1, Math.round((height * iw) / ih)) };
  const base = width ?? latest.width;
  return { height: Math.max(1, Math.round((base * ih) / iw)) };
}

/** Rejects content whose asset kind the node type does not accept (ADR 0021). */
function assertAssetKind(core: BoardCore, nodeType: string, asset: Readonly<AssetRecord>): void {
  const accepted = core.nodeTypes.get(nodeType)?.assetKinds;
  if (!accepted || accepted.includes(asset.kind)) return;
  throw new CapabilityError(
    "INVALID_INPUT",
    `A ${nodeType} node takes ${accepted.join(" or ")} content, not ${asset.kind}; create a new node for this file instead`,
    { nodeType, assetKind: asset.kind, accepted: [...accepted] },
  );
}

function withoutKeys(
  value: Record<string, JsonValue>,
  keys: readonly string[],
): Record<string, JsonValue> {
  const result = { ...value };
  for (const key of keys) delete result[key];
  return result;
}

function jsonObject(value: JsonValue | undefined): Record<string, JsonValue> | undefined {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, JsonValue>
    : undefined;
}

function changedKeys(
  before: Record<string, JsonValue> | undefined,
  after: Record<string, JsonValue>,
): string[] {
  const keys = new Set([...Object.keys(before ?? {}), ...Object.keys(after)]);
  return [...keys].filter((key) => {
    const hadBefore = before !== undefined && Object.hasOwn(before, key);
    const hasAfter = Object.hasOwn(after, key);
    return hadBefore !== hasAfter || !jsonEqual(before?.[key], after[key]);
  });
}

function nodeFieldChanged(before: Readonly<BoardNode>, after: Readonly<BoardNode>, key: string): boolean {
  const previous = before as unknown as Record<string, unknown>;
  const current = after as unknown as Record<string, unknown>;
  if (Object.hasOwn(previous, key) !== Object.hasOwn(current, key)) return true;
  return !jsonEqual(previous[key], current[key]);
}

function jsonEqual(left: unknown, right: unknown): boolean {
  return JSON.stringify(left) === JSON.stringify(right);
}

type BatchPlan = {
  near: Array<{ id: string; placement: NodePlacement }>;
  auto: string[];
  connections: readonly ConnectionInput[];
  spacing?: Partial<LayoutSpacing>;
};

const rectOf = (node: { x: number; y: number; width: number; height: number }): LayoutRect => ({ x: node.x, y: node.y, width: node.width, height: node.height });

/**
 * Runs inside the write transaction, after nodes are written (ADR 0018):
 * `near` placements in input order, then one group for nodes without
 * coordinates (beside an existing node they connect to, otherwise right of
 * existing content), then connections. Nothing here leaves the transaction,
 * so a failure rolls back the whole batch.
 */
function finalizeBatch(core: BoardCore, plan: BatchPlan): BoardConnection[] {
  const moving = new Set([...plan.near.map((item) => item.id), ...plan.auto]);
  const require = (id: string) => {
    const node = core.nodes.get(id);
    if (!node) throw new NodeNotFoundError(id);
    return node;
  };
  const obstacles = core.nodes.list().filter((node) => !moving.has(node.id) && node.visible !== false).map(rectOf);
  for (const { id, placement } of plan.near) {
    const node = require(id);
    const placed = placeNear(rectOf(node), rectOf(require(placement.near)), placement.side ?? "right", obstacles, { gap: placement.gap, spacing: plan.spacing });
    core.nodes.update(id, { x: Math.round(placed.x), y: Math.round(placed.y) });
    obstacles.push(placed);
  }
  if (plan.auto.length) {
    const auto = new Set(plan.auto);
    const items = plan.auto.map((id) => { const node = require(id); return { id, width: node.width, height: node.height }; });
    const inner = plan.connections.filter((c) => auto.has(c.source) && auto.has(c.target));
    // Anchor: an existing node the batch connects to, preferring one that feeds into it.
    const link = plan.connections.find((c) => auto.has(c.target) && !auto.has(c.source)) ?? plan.connections.find((c) => auto.has(c.source) && !auto.has(c.target));
    const anchorId = link ? (auto.has(link.target) ? link.source : link.target) : undefined;
    const offsets = arrangeGroup(items, inner, { stack: anchorId !== undefined, spacing: plan.spacing });
    const box = rectsBounds(items.map((item) => ({ ...offsets.get(item.id)!, width: item.width, height: item.height })))!;
    const origin = placeGroup({ width: box.width, height: box.height }, anchorId ? rectOf(require(anchorId)) : undefined, obstacles, plan.spacing);
    for (const item of items) {
      const offset = offsets.get(item.id)!;
      core.nodes.update(item.id, { x: Math.round(origin.x + offset.x - box.x), y: Math.round(origin.y + offset.y - box.y) });
    }
  }
  return plan.connections.map((connection) => core.connections.create(connection));
}

/** Natural size of a node created without width/height: the type's autoSize, or text measured from props.text. */
function autoSizeFor(core: BoardCore, raw: { type?: string; props?: unknown; width?: number }): { width: number; height: number } | undefined {
  if (!raw.type) return undefined;
  const definition = core.nodeTypes.get(raw.type);
  const props = (raw.props ?? {}) as Record<string, JsonValue>;
  if (definition?.autoSize) return definition.autoSize(definition.validate({ ...((definition.defaults ?? {}) as Record<string, JsonValue>), ...props }), { width: raw.width });
  if (raw.type === "text" && typeof props.text === "string") return estimateTextSize(props.text, { width: raw.width });
  return undefined;
}
