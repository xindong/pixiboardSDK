import { CapabilityError, isCapabilityError, type BoardCapabilities } from "@pixi-board/capabilities";
import { placeGroup, rectsBounds, rectsOverlap, type LayoutSide } from "@pixi-board/core";
import { createCanvasSchemas } from "./schemas.ts";
import type { AgentCallOptions, AgentNear, AgentTools, AgentToolsOptions, CanvasOutput, CanvasOverview, CanvasReadInput, CanvasWriteInput, CompactAsset, CompactConnection, CompactNode } from "./types.ts";
import type { AssetImportSource, AssetRecord, BoardConnection, BoardNode, CreateNodeInput, JsonValue, NodePlacement, UpdateNodeInput } from "@pixi-board/capabilities";
export * from "./types.ts";
export * from "./schemas.ts";

/**
 * Agent tools over BoardCapabilities (ADR 0012, ADR 0018): one call can
 * create nodes, place them and connect them; the result reports final
 * geometry and warnings so the agent rarely needs to read back. A call is
 * all-or-nothing, and errors name the offending path.
 */
export function createPixiBoardAgentTools(capabilities: BoardCapabilities, options: AgentToolsOptions = {}): AgentTools {
  const settings = { autoPlace: options.autoPlace !== false, nodeTypes: options.nodeTypes };
  return { schemas: createCanvasSchemas({ nodeTypes: options.nodeTypes }), async call(name, raw, callOptions = {}) {
    const requestId = callOptions.requestId;
    try {
      if (name === "canvas.read") return { ok: true, data: await read(capabilities, validateRead(raw), callOptions) };
      if (name === "canvas.write") return { ok: true, data: await write(capabilities, validateWrite(raw), callOptions, settings) };
      throw new CapabilityError("INVALID_INPUT", `Unknown tool: ${name}`);
    } catch (error) { const e = isCapabilityError(error) ? error : new CapabilityError("INTERNAL_ERROR", error instanceof Error ? error.message : String(error)); return { ok: false, error: { code: e.code, name: e.name, message: e.message, retryable: e.code === "ABORTED" || e.code === "TRANSACTION_CONFLICT", requestId, details: e.details ? { ...e.details } : undefined } }; }
  } };
}

const invalid = (path: string, message: string) => new CapabilityError("INVALID_INPUT", `${path}: ${message}`, { path });
const SIDES: readonly LayoutSide[] = ["right", "left", "below", "above"];
const isRecord = (value: unknown): value is Record<string, JsonValue> => !!value && typeof value === "object" && !Array.isArray(value);
const compactConnection = (edge: BoardConnection): CompactConnection => ({ id: edge.id, from: edge.source, to: edge.target });
function nodeLabel(node: BoardNode): string | undefined {
  if (node.name) return node.name;
  const props = isRecord(node.props) ? node.props : {};
  if (typeof props.name === "string" && props.name) return props.name;
  if (typeof props.text === "string" && props.text) return props.text.slice(0, 24);
  return undefined;
}

async function read(c: BoardCapabilities, input: CanvasReadInput, options: AgentCallOptions): Promise<CanvasOutput | CanvasOverview> {
  if (input.type === "overview") return overview(c, options);
  if (input.type === "nodes") {
    const r = await c.nodes.read({ filter: { ids: input.ids, types: input.types }, limit: input.limit, cursor: input.cursor }, options);
    const related = await c.connections.read({ nodeIds: r.nodes.map((node) => node.id) }, options);
    return { type: "nodes", nodes: r.nodes.map((n) => compact(n, input.fields)), connections: related.connections.map(compactConnection), page: r.page, revision: r.revision, requestId: options.requestId };
  }
  if (input.type === "assets") { const r = await c.assets.read({ ids: input.ids, kinds: input.kinds, limit: input.limit, cursor: input.cursor }, options); return { type: "assets", assets: r.assets.map((a) => project(a, input.fields)), page: r.page, revision: r.revision, requestId: options.requestId }; }
  const r = await c.preview.get({ nodeId: input.id, maxWidth: input.maxWidth, maxHeight: input.maxHeight, frameNumber: input.frameNumber, fps: input.fps }, options); return { type: "preview", preview: r, content: [{ type: "image", dataUrl: r.dataUrl, mimeType: r.mimeType }], revision: r.revision, requestId: options.requestId };
}

const OVERVIEW_LIMIT = 200;
async function overview(c: BoardCapabilities, options: AgentCallOptions): Promise<CanvasOverview> {
  const doc = await c.document.snapshot(options);
  const { connections } = await c.connections.read({}, options);
  const byType: Record<string, number> = {};
  for (const node of doc.nodes) byType[node.type] = (byType[node.type] ?? 0) + 1;
  const rects = doc.nodes.filter((node) => node.visible !== false).map((node) => ({ x: node.x, y: node.y, width: node.width, height: node.height }));
  const box = rectsBounds(rects);
  const round = (value: number) => Math.round(value);
  return {
    type: "overview",
    revision: doc.revision,
    nodeCount: doc.nodes.length,
    byType,
    ...(box ? { bounds: { x: round(box.x), y: round(box.y), width: round(box.width), height: round(box.height) } } : {}),
    nextFreeSpot: placeGroup({ width: 320, height: 240 }, undefined, rects),
    nodes: doc.nodes.slice(0, OVERVIEW_LIMIT).map((node) => {
      const name = nodeLabel(node);
      return { id: node.id, type: node.type, ...(name ? { name } : {}), x: round(node.x), y: round(node.y), width: round(node.width), height: round(node.height) };
    }),
    connections: connections.map(compactConnection),
    ...(doc.nodes.length > OVERVIEW_LIMIT ? { truncated: `Only the first ${OVERVIEW_LIMIT} nodes are listed; page through the rest with type "nodes".` } : {}),
    requestId: options.requestId,
  };
}

type Settings = { autoPlace: boolean; nodeTypes?: readonly string[] };

async function write(c: BoardCapabilities, input: CanvasWriteInput, options: AgentCallOptions, settings: Settings): Promise<CanvasOutput> {
  const writeOptions = { ...options, origin: options.origin ?? "agent:canvas" };
  const doc = await c.document.snapshot(options);
  const existing = new Map(doc.nodes.map((node) => [node.id, node]));

  if (input.type === "delete") {
    const nodeIds = input.nodeIds ?? [];
    const connectionIds = input.connectionIds ?? [];
    // Validate everything first so the call stays all-or-nothing.
    nodeIds.forEach((id, i) => { if (!existing.has(id)) throw new CapabilityError("NODE_NOT_FOUND", `nodeIds[${i}]: node not found: ${id}`, { path: `nodeIds[${i}]`, nodeId: id }); });
    const known = new Set((await c.connections.read({}, options)).connections.map((edge) => edge.id));
    connectionIds.forEach((id, i) => { if (!known.has(id)) throw new CapabilityError("CONNECTION_NOT_FOUND", `connectionIds[${i}]: connection not found: ${id}`, { path: `connectionIds[${i}]`, connectionId: id }); });
    let revision = doc.revision;
    const deletedConnectionIds: string[] = [];
    if (connectionIds.length) { const r = await c.connections.delete({ ids: connectionIds }, writeOptions); revision = r.revision; deletedConnectionIds.push(...(r.deletedConnectionIds ?? [])); }
    let deletedNodeIds: string[] = [];
    if (nodeIds.length) { const r = await c.nodes.delete({ nodeIds }, writeOptions); revision = r.revision; deletedNodeIds = [...(r.deletedNodeIds ?? [])]; }
    return { type: "delete", deletedNodeIds, deletedConnectionIds, revision, requestId: options.requestId };
  }

  const refs = new Map<string, string>();
  const resolve = (value: unknown, path: string): string => {
    if (typeof value !== "string" || !value) throw invalid(path, "must be a node id or the ref of an earlier node in this call");
    const id = refs.get(value) ?? (existing.has(value) ? value : undefined);
    if (!id) throw new CapabilityError("NODE_NOT_FOUND", `${path}: no node or earlier ref named "${value}"`, { path, value });
    return id;
  };
  const toPlacement = (near: AgentNear, path: string): NodePlacement => {
    if (!isRecord(near)) throw invalid(path, "must be {node, side?, gap?}");
    if (near.side !== undefined && !SIDES.includes(near.side)) throw invalid(`${path}.side`, `must be one of ${SIDES.join(", ")}`);
    if (near.gap !== undefined && typeof near.gap !== "number") throw invalid(`${path}.gap`, "must be a number");
    return { near: resolve(near.node, `${path}.node`), ...(near.side ? { side: near.side } : {}), ...(near.gap !== undefined ? { gap: near.gap } : {}) };
  };
  const registerRef = (ref: unknown, id: string, path: string) => {
    if (ref === undefined) return;
    if (typeof ref !== "string" || !ref || refs.has(ref)) throw invalid(`${path}.ref`, "must be a non-empty string, unique within the call");
    refs.set(ref, id);
  };

  let nodes: Array<CreateNodeInput | UpdateNodeInput>;
  if (input.type === "create") {
    nodes = (input.nodes ?? []).map((node, i): CreateNodeInput => {
      const path = `nodes[${i}]`;
      rejectUnknown(node as Record<string, unknown>, CREATE_KEYS, path);
      const { ref, near, content, path: filePath, source, fileName, mimeType, relativePath, rootPath, baseUrl, id: givenId, ...rest } = node;
      if (settings.nodeTypes && !settings.nodeTypes.includes(node.type)) {
        throw new CapabilityError("NODE_TYPE_NOT_REGISTERED", `${path}.type: "${node.type}" is not registered (registered: ${settings.nodeTypes.join(", ")})`, { path: `${path}.type`, available: [...settings.nodeTypes] });
      }
      if (givenId !== undefined && existing.has(givenId)) throw invalid(`${path}.id`, `node ${givenId} already exists; omit id for new nodes`);
      const id = givenId ?? (ref !== undefined ? crypto.randomUUID() : undefined);
      if (id !== undefined) registerRef(ref, id, path);
      const placement = near === undefined ? undefined : toPlacement(near, `${path}.near`);
      if (placement && (rest.x !== undefined || rest.y !== undefined)) throw invalid(path, "give near or x / y, not both");
      const base = { ...rest, ...(id !== undefined ? { id } : {}), ...(placement ? { placement } : {}) };
      // Text: content is the text itself, not a file to import.
      if (node.type === "text" && content !== undefined && source === undefined && filePath === undefined) {
        return { ...base, props: { ...(isRecord(rest.props) ? rest.props : {}), text: content } } as CreateNodeInput;
      }
      if (source === undefined && content === undefined && filePath === undefined) return base as CreateNodeInput;
      return { ...base, source: agentSource(source, content, filePath, { fileName, mimeType, relativePath, rootPath, baseUrl }) } as CreateNodeInput;
    });
  } else {
    nodes = (input.nodes ?? []).map((node, i): UpdateNodeInput => {
      const path = `nodes[${i}]`;
      rejectUnknown(node as Record<string, unknown>, UPDATE_KEYS, path);
      const current = existing.get(node.id);
      if (!current) throw new CapabilityError("NODE_NOT_FOUND", `${path}.id: node not found: ${String(node.id)}`, { path: `${path}.id`, nodeId: node.id });
      const { id, ref, near, content, path: filePath, source, fileName, mimeType, relativePath, rootPath, baseUrl, ...patch } = node;
      registerRef(ref, id, path);
      const placement = near === undefined ? undefined : toPlacement(near, `${path}.near`);
      if (placement && (patch.x !== undefined || patch.y !== undefined)) throw invalid(path, "give near or x / y, not both");
      const extra = placement ? { placement } : {};
      if (current.type === "text" && content !== undefined && source === undefined && filePath === undefined) {
        const props = { ...(isRecord(current.props) ? current.props : {}), ...(isRecord(patch.props) ? patch.props : {}), text: content };
        return { id, patch: { ...patch, props }, ...extra } as UpdateNodeInput;
      }
      if (content === undefined && filePath === undefined && source === undefined) return { id, patch, ...extra } as UpdateNodeInput;
      return { id, patch, source: agentSource(source, content, filePath, { fileName, mimeType, relativePath, rootPath, baseUrl }), ...extra } as UpdateNodeInput;
    });
  }
  const connections = (input.connections ?? []).map((link, i) => {
    const path = `connections[${i}]`;
    if (!isRecord(link)) throw invalid(path, "must be {from, to}");
    const source = resolve(link.from, `${path}.from`);
    const target = resolve(link.to, `${path}.to`);
    if (source === target) throw invalid(path, "from and to are the same node");
    return { source, target };
  });

  const result = nodes.length
    ? input.type === "create"
      ? await c.nodes.create({ nodes: nodes as CreateNodeInput[], connections, autoPlace: settings.autoPlace }, writeOptions)
      : await c.nodes.update({ nodes: nodes as UpdateNodeInput[], connections }, writeOptions)
    : await c.connections.create({ connections }, writeOptions);

  const refOf = new Map([...refs].map(([ref, id]) => [id, ref]));
  const written = result.nodes.map((node) => ({ ...compact(node, ["position", "size"]), ...(refOf.has(node.id) ? { ref: refOf.get(node.id) } : {}) }));
  const warnings = await overlapWarnings(c, result.nodes, options);
  return {
    type: input.type,
    nodes: written,
    ...(result.connections?.length ? { connections: result.connections.map(compactConnection) } : {}),
    ...(warnings.length ? { warnings } : {}),
    revision: result.revision,
    requestId: options.requestId,
  };
}

/** Overlaps between written nodes and any other visible node, so the agent does not need to read back. */
async function overlapWarnings(c: BoardCapabilities, written: readonly BoardNode[], options: AgentCallOptions): Promise<string[]> {
  if (!written.length) return [];
  const doc = await c.document.snapshot(options);
  const visible = doc.nodes.filter((node) => node.visible !== false);
  const seen = new Set<string>();
  const warnings: string[] = [];
  for (const node of written) {
    for (const other of visible) {
      if (other.id === node.id || warnings.length >= 8) continue;
      const key = [node.id, other.id].sort().join("|");
      if (seen.has(key) || !rectsOverlap(node, other)) continue;
      seen.add(key);
      const name = (n: BoardNode) => { const label = nodeLabel(n); return label ? `${n.id} (${label})` : n.id; };
      warnings.push(`Node ${name(node)} overlaps ${name(other)}. Omit x and y to auto-place, or use near.`);
    }
  }
  return warnings;
}

function agentSource(
  explicit: AssetImportSource | undefined,
  content: string | undefined,
  path: string | undefined,
  fields: {
    fileName?: string;
    mimeType?: string;
    relativePath?: string;
    rootPath?: string;
    baseUrl?: string;
  },
): AssetImportSource {
  if (explicit) return explicit;
  const shared = {
    ...(fields.fileName ? { fileName: fields.fileName } : {}),
    ...(fields.mimeType ? { mimeType: fields.mimeType } : {}),
    ...(fields.relativePath ? { relativePath: fields.relativePath } : {}),
    ...(fields.baseUrl ? { baseUrl: fields.baseUrl } : {}),
  };
  if (content !== undefined) return { type: "content", content, ...shared };
  if (path !== undefined) return { type: "file", path, ...shared, ...(fields.rootPath ? { rootPath: fields.rootPath } : {}) };
  throw new CapabilityError("INVALID_INPUT", "source must be content, file, or url");
}
function compact(node: BoardNode, fields?: string[]): CompactNode {
  const out: CompactNode = { id: node.id, type: node.type, ...(node.name === undefined ? {} : { name: node.name }) };
  if (!fields?.length || fields.includes("position")) out.position = { x: node.x, y: node.y };
  if (!fields?.length || fields.includes("size")) out.size = { width: node.width, height: node.height };
  if (!fields?.length || fields.includes("rotation")) out.rotation = node.rotation;
  if (!fields?.length || fields.includes("zIndex")) out.zIndex = node.zIndex;
  if (!fields?.length || fields.includes("fit")) out.fit = node.fit ?? "contain";
  if (!fields?.length || fields.includes("assetRefs")) out.assetRefs = node.assetRefs;
  if (!fields?.length || fields.includes("props")) out.props = node.props;
  return out;
}
function project(value: AssetRecord, fields?: string[]): CompactAsset { if (!fields?.length) return { ...value }; const out: CompactAsset = { id: value.id, kind: value.kind }; for (const field of fields) if (field in value) out[field] = value[field] as JsonValue | undefined; return out; }

const NODE_KEYS = ["name", "content", "path", "source", "fileName", "mimeType", "relativePath", "rootPath", "baseUrl", "x", "y", "width", "height", "rotation", "zIndex", "locked", "visible", "fit", "props", "ref", "near"];
const CREATE_KEYS = ["id", "type", ...NODE_KEYS];
const UPDATE_KEYS = ["id", ...NODE_KEYS];
function validateRead(value: unknown): CanvasReadInput { if (!value || typeof value !== "object" || Array.isArray(value)) throw new CapabilityError("INVALID_INPUT", "canvas.read input must be an object"); const v = value as Record<string, unknown>; if (!["overview", "nodes", "assets", "preview"].includes(v.type as string)) throw invalid("type", 'must be "overview", "nodes", "assets" or "preview"'); const allowed = v.type === "overview" ? ["type"] : v.type === "nodes" ? ["type","ids","types","limit","cursor","fields"] : v.type === "assets" ? ["type","ids","kinds","limit","cursor","fields"] : ["type","id","maxWidth","maxHeight","frameNumber","fps"]; rejectUnknown(v, allowed); if (v.type === "preview" && typeof v.id !== "string") throw invalid("id", "preview requires a node id"); if (v.limit !== undefined && (!Number.isInteger(v.limit) || Number(v.limit) < 1 || Number(v.limit) > 200)) throw invalid("limit", "must be between 1 and 200"); return v as unknown as CanvasReadInput; }
function validateWrite(value: unknown): CanvasWriteInput {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new CapabilityError("INVALID_INPUT", "canvas.write input must be an object");
  const v = value as Record<string, unknown>;
  if (!["create", "update", "delete"].includes(v.type as string)) throw invalid("type", 'must be "create", "update" or "delete"');
  const lists = v.type === "delete" ? ["nodeIds", "connectionIds"] : ["nodes", "connections"];
  rejectUnknown(v, ["type", ...lists]);
  for (const key of lists) if (v[key] !== undefined && !Array.isArray(v[key])) throw invalid(key, "must be an array");
  if (!lists.some((key) => Array.isArray(v[key]) && (v[key] as unknown[]).length)) throw invalid(lists[0], `${v.type} needs a non-empty ${lists.join(" or ")}`);
  return v as unknown as CanvasWriteInput;
}
function rejectUnknown(value: Record<string, unknown>, allowed: readonly string[], path?: string): void { for (const key of Object.keys(value)) if (!allowed.includes(key)) throw path ? invalid(`${path}.${key}`, `unsupported field (allowed: ${allowed.join(", ")})`) : invalid(key, "unsupported field"); }
