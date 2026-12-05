import { CapabilityError, isCapabilityError, type BoardCapabilities } from "@pixi-board/capabilities";
import { placeGroup, rectsBounds, rectsOverlap, type LayoutSide, type NodeTextContent } from "@pixi-board/core";
import { CANVAS_READ_TYPES, createCanvasSchemas, type CanvasReadType, type CanvasSourceOptions } from "./schemas.ts";
import { formatCanvasMap, nodeMapLabel, selectMapNodes, type CanvasTextLocale } from "./map.ts";
import type { AgentCallOptions, AgentNear, AgentTextEdit, AgentTools, AgentToolsOptions, CanvasMapOutput, CanvasOutput, CanvasOverview, CanvasReadInput, CanvasWriteInput, CompactAsset, CompactConnection, CompactNode } from "./types.ts";
import type { AssetImportSource, AssetRecord, BoardConnection, BoardNode, CreateNodeInput, JsonValue, NodePlacement, UpdateNodeInput } from "@pixi-board/capabilities";
export * from "./types.ts";
export * from "./schemas.ts";
export * from "./map.ts";

/**
 * Agent tools over BoardCapabilities (ADR 0012, ADR 0018, ADR 0021): one call
 * can create nodes, place them and connect them; the result reports final
 * geometry and warnings so the agent rarely needs to read back. A call is
 * all-or-nothing, and errors name the offending path.
 */
export function createPixiBoardAgentTools(capabilities: BoardCapabilities, options: AgentToolsOptions = {}): AgentTools {
  const settings: Settings = {
    autoPlace: options.autoPlace !== false,
    nodeTypes: options.nodeTypes,
    reads: options.reads ?? CANVAS_READ_TYPES,
    sources: options.sources ?? {},
    locale: options.locale ?? "en",
  };
  return { schemas: createCanvasSchemas({ nodeTypes: options.nodeTypes, reads: options.reads, sources: options.sources }), async call(name, raw, callOptions = {}) {
    const requestId = callOptions.requestId;
    try {
      if (name === "canvas.read") return { ok: true, data: await read(capabilities, validateRead(raw, settings.reads), callOptions, settings) };
      if (name === "canvas.write") return { ok: true, data: await write(capabilities, validateWrite(raw), callOptions, settings) };
      throw new CapabilityError("INVALID_INPUT", `Unknown tool: ${name}`);
    } catch (error) { const e = isCapabilityError(error) ? error : new CapabilityError("INTERNAL_ERROR", error instanceof Error ? error.message : String(error)); return { ok: false, error: { code: e.code, name: e.name, message: e.message, retryable: e.code === "ABORTED" || e.code === "TRANSACTION_CONFLICT", requestId, details: e.details ? { ...e.details } : undefined } }; }
  } };
}

type Settings = {
  autoPlace: boolean;
  nodeTypes?: readonly string[];
  reads: readonly CanvasReadType[];
  sources: CanvasSourceOptions;
  locale: CanvasTextLocale;
};

const invalid = (path: string, message: string, details: Record<string, unknown> = {}) => new CapabilityError("INVALID_INPUT", `${path}: ${message}`, { path, ...details });
const SIDES: readonly LayoutSide[] = ["right", "left", "below", "above"];
const isRecord = (value: unknown): value is Record<string, JsonValue> => !!value && typeof value === "object" && !Array.isArray(value);
const compactConnection = (edge: BoardConnection): CompactConnection => ({ id: edge.id, from: edge.source, to: edge.target });
const textContentOf = (c: BoardCapabilities) => (type: string): NodeTextContent | undefined => c.nodeTypes.describe(type)?.textContent;

async function read(c: BoardCapabilities, input: CanvasReadInput, options: AgentCallOptions, settings: Settings): Promise<CanvasOutput | CanvasOverview | CanvasMapOutput> {
  if (input.type === "overview") return overview(c, options);
  if (input.type === "map") return map(c, input, options, settings);
  if (input.type === "nodes") {
    const r = await c.nodes.read({ filter: { ids: input.ids, types: input.types }, limit: input.limit, cursor: input.cursor }, options);
    const related = await c.connections.read({ nodeIds: r.nodes.map((node) => node.id) }, options);
    return { type: "nodes", nodes: r.nodes.map((n) => compact(n, input.fields)), connections: related.connections.map(compactConnection), page: r.page, revision: r.revision, requestId: options.requestId };
  }
  if (input.type === "assets") { const r = await c.assets.read({ ids: input.ids, kinds: input.kinds, limit: input.limit, cursor: input.cursor }, options); return { type: "assets", assets: r.assets.map((a) => project(a, input.fields)), page: r.page, revision: r.revision, requestId: options.requestId }; }
  const r = await c.preview.get({ nodeId: input.id, maxWidth: input.maxWidth, maxHeight: input.maxHeight, frameNumber: input.frameNumber, fps: input.fps }, options); return { type: "preview", preview: r, content: [{ type: "image", dataUrl: r.dataUrl, mimeType: r.mimeType }], revision: r.revision, requestId: options.requestId };
}

async function map(c: BoardCapabilities, input: Extract<CanvasReadInput, { type: "map" }>, options: AgentCallOptions, settings: Settings): Promise<CanvasMapOutput> {
  const doc = await c.document.snapshot(options);
  const { connections } = await c.connections.read({}, options);
  const known = new Set(doc.nodes.map((node) => node.id));
  (input.focus ?? []).forEach((id, i) => { if (!known.has(id)) throw new CapabilityError("NODE_NOT_FOUND", `focus[${i}]: node not found: ${id}`, { path: `focus[${i}]`, nodeId: id }); });
  const picked = selectMapNodes({ nodes: doc.nodes, connections, focus: input.focus, area: input.area });
  const result = formatCanvasMap({
    revision: doc.revision, nodes: doc.nodes, connections, listed: picked.nodes, scope: picked.scope,
    budget: input.budget, locale: settings.locale, textContent: textContentOf(c),
  });
  return { type: "map", revision: doc.revision, map: result.text, complete: result.complete, requestId: options.requestId };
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
  const textContent = textContentOf(c);
  return {
    type: "overview",
    revision: doc.revision,
    nodeCount: doc.nodes.length,
    byType,
    ...(box ? { bounds: { x: round(box.x), y: round(box.y), width: round(box.width), height: round(box.height) } } : {}),
    nextFreeSpot: placeGroup({ width: 320, height: 240 }, undefined, rects),
    nodes: doc.nodes.slice(0, OVERVIEW_LIMIT).map((node) => {
      const name = nodeMapLabel(node, textContent);
      return { id: node.id, type: node.type, ...(name ? { name } : {}), x: round(node.x), y: round(node.y), width: round(node.width), height: round(node.height) };
    }),
    connections: connections.map(compactConnection),
    ...(doc.nodes.length > OVERVIEW_LIMIT ? { truncated: `Only the first ${OVERVIEW_LIMIT} nodes are listed; page through the rest with type "nodes".` } : {}),
    requestId: options.requestId,
  };
}

async function write(c: BoardCapabilities, input: CanvasWriteInput, options: AgentCallOptions, settings: Settings): Promise<CanvasOutput> {
  const writeOptions = { ...options, origin: options.origin ?? "agent:canvas" };
  const doc = await c.document.snapshot(options);
  const existing = new Map(doc.nodes.map((node) => [node.id, node]));
  const textContent = textContentOf(c);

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
  const sourceFor = (path: string, explicit: AssetImportSource | undefined, content: string | undefined, filePath: string | undefined, fields: SourceFields) =>
    checkSource(agentSource(explicit, content, filePath, fields), settings.sources, path);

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
      const id = givenId ?? (ref !== undefined ? (c.createId?.({ kind: "node", nodeType: node.type }) ?? crypto.randomUUID()) : undefined);
      if (id !== undefined) registerRef(ref, id, path);
      const placement = near === undefined ? undefined : toPlacement(near, `${path}.near`);
      if (placement && (rest.x !== undefined || rest.y !== undefined)) throw invalid(path, "give near or x / y, not both");
      const base = { ...rest, ...(id !== undefined ? { id } : {}), ...(placement ? { placement } : {}) };
      // Types whose text is a prop: content is the text itself, not a file to import.
      const declared = textContent(node.type);
      if (declared?.source === "prop" && content !== undefined && source === undefined && filePath === undefined) {
        return { ...base, props: { ...(isRecord(rest.props) ? rest.props : {}), [declared.key]: content } } as CreateNodeInput;
      }
      if (source === undefined && content === undefined && filePath === undefined) return base as CreateNodeInput;
      return { ...base, source: sourceFor(path, source, content, filePath, { fileName, mimeType, relativePath, rootPath, baseUrl }) } as CreateNodeInput;
    });
  } else {
    nodes = [];
    for (const [i, node] of (input.nodes ?? []).entries()) {
      const path = `nodes[${i}]`;
      rejectUnknown(node as Record<string, unknown>, UPDATE_KEYS, path);
      const current = existing.get(node.id);
      if (!current) throw new CapabilityError("NODE_NOT_FOUND", `${path}.id: node not found: ${String(node.id)}`, { path: `${path}.id`, nodeId: node.id });
      const { id, ref, near, content, path: filePath, source, fileName, mimeType, relativePath, rootPath, baseUrl, edits, ...patch } = node;
      registerRef(ref, id, path);
      const placement = near === undefined ? undefined : toPlacement(near, `${path}.near`);
      if (placement && (patch.x !== undefined || patch.y !== undefined)) throw invalid(path, "give near or x / y, not both");
      const extra = placement ? { placement } : {};
      const declared = textContent(current.type);
      if (edits !== undefined) {
        if (content !== undefined || source !== undefined || filePath !== undefined) throw invalid(`${path}.edits`, "edits cannot be combined with content, source or path");
        nodes.push(await editedUpdate(c, current, declared, edits, patch, extra, path, options));
        continue;
      }
      if (declared?.source === "prop" && content !== undefined && source === undefined && filePath === undefined) {
        const props = { ...(isRecord(current.props) ? current.props : {}), ...(isRecord(patch.props) ? patch.props : {}), [declared.key]: content };
        nodes.push({ id, patch: { ...patch, props }, ...extra } as UpdateNodeInput);
        continue;
      }
      if (content === undefined && filePath === undefined && source === undefined) { nodes.push({ id, patch, ...extra } as UpdateNodeInput); continue; }
      nodes.push({ id, patch, source: sourceFor(path, source, content, filePath, { fileName, mimeType, relativePath, rootPath, baseUrl }), ...extra } as UpdateNodeInput);
    }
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
  const warnings = await overlapWarnings(c, result.nodes, options, textContent);
  return {
    type: input.type,
    nodes: written,
    ...(result.connections?.length ? { connections: result.connections.map(compactConnection) } : {}),
    ...(result.replaced?.length ? { replaced: result.replaced.map((item) => ({ id: item.nodeId, ...(item.from ? { from: item.from } : {}), to: item.to })) } : {}),
    ...(warnings.length ? { warnings } : {}),
    revision: result.revision,
    requestId: options.requestId,
  };
}

/**
 * Text edits (ADR 0021): applied to the text where the node type keeps it.
 * A prop is patched in place; an asset body is read through the host and
 * written back as new content, so the node keeps its id, place and links.
 */
async function editedUpdate(
  c: BoardCapabilities,
  current: BoardNode,
  declared: NodeTextContent | undefined,
  edits: unknown,
  patch: Record<string, unknown>,
  extra: { placement?: NodePlacement },
  path: string,
  options: AgentCallOptions,
): Promise<UpdateNodeInput> {
  if (!declared) throw invalid(`${path}.edits`, `a ${current.type} node has no editable text`, { nodeType: current.type });
  if (declared.source === "prop") {
    const props = isRecord(current.props) ? current.props : {};
    const before = typeof props[declared.key] === "string" ? (props[declared.key] as string) : "";
    const text = applyEdits(before, edits, `${path}.edits`);
    return { id: current.id, patch: { ...patch, props: { ...props, ...(isRecord(patch.props) ? patch.props : {}), [declared.key]: text } }, ...extra } as UpdateNodeInput;
  }
  const assetId = current.assetRefs?.primary?.assetId;
  if (!assetId) throw invalid(`${path}.edits`, `node ${current.id} has no file to edit`, { nodeId: current.id });
  if (!c.availability.readText) throw new CapabilityError("CAPABILITY_UNAVAILABLE", `${path}.edits: this host cannot read file text; replace the whole text with content instead`, { path: `${path}.edits`, capability: "readText" });
  const { text: before } = await c.assets.readText({ assetId }, options);
  const text = applyEdits(before, edits, `${path}.edits`);
  const asset = (await c.assets.read({ ids: [assetId] }, options)).assets[0];
  const meta = isRecord(asset?.metadata) ? asset.metadata : {};
  const mimeType = stringField(asset?.mimeType) ?? stringField(meta.mimeType);
  const fileName = stringField(asset?.name) ?? stringField(asset?.fileName) ?? stringField(meta.fileName);
  return {
    id: current.id,
    patch,
    source: { type: "content", content: text, ...(fileName ? { fileName } : {}), ...(mimeType ? { mimeType } : {}) },
    ...extra,
  } as UpdateNodeInput;
}

const stringField = (value: unknown) => (typeof value === "string" && value ? value : undefined);

/** Applies edits in order; each old must appear exactly once unless replaceAll. */
export function applyEdits(text: string, edits: unknown, path = "edits"): string {
  if (!Array.isArray(edits) || !edits.length) throw invalid(path, "must be a non-empty array of {old, new, replaceAll?}");
  let out = text;
  edits.forEach((edit: unknown, i) => {
    const at = `${path}[${i}]`;
    if (!isRecord(edit)) throw invalid(at, "must be {old, new, replaceAll?}");
    rejectUnknown(edit, ["old", "new", "replaceAll"], at);
    const { old, new: next, replaceAll } = edit as unknown as AgentTextEdit;
    if (typeof old !== "string" || !old) throw invalid(`${at}.old`, "must be a non-empty string");
    if (typeof next !== "string") throw invalid(`${at}.new`, "must be a string");
    if (replaceAll !== undefined && typeof replaceAll !== "boolean") throw invalid(`${at}.replaceAll`, "must be a boolean");
    const count = out.split(old).length - 1;
    if (count === 0) throw invalid(`${at}.old`, "text not found", { occurrences: 0, ...nearestSnippet(out, old) });
    if (count > 1 && !replaceAll) throw invalid(`${at}.old`, `found ${count} times; include more surrounding text to make it unique, or set replaceAll`, { occurrences: count });
    out = replaceAll ? out.split(old).join(next) : out.replace(old, () => next);
  });
  return out;
}

/** Where the text most likely is: the longest leading part of old that occurs, with some context. */
function nearestSnippet(text: string, old: string): { nearest?: string } {
  const head = old.split("\n")[0]!.trim();
  const min = Math.min(4, head.length);
  let length = head.length;
  while (length >= min && length > 0) {
    const index = text.indexOf(head.slice(0, length));
    if (index >= 0) return { nearest: text.slice(Math.max(0, index - 40), index + length + 80) };
    length = length === min ? 0 : Math.max(min, Math.floor(length * 0.7));
  }
  return {};
}

/** Overlaps between written nodes and any other visible node, so the agent does not need to read back. */
async function overlapWarnings(c: BoardCapabilities, written: readonly BoardNode[], options: AgentCallOptions, textContent: (type: string) => NodeTextContent | undefined): Promise<string[]> {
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
      const name = (n: BoardNode) => { const label = nodeMapLabel(n, textContent); return label ? `${n.id} (${label})` : n.id; };
      warnings.push(`Node ${name(node)} overlaps ${name(other)}. Omit x and y to auto-place, or use near.`);
    }
  }
  return warnings;
}

type SourceFields = { fileName?: string; mimeType?: string; relativePath?: string; rootPath?: string; baseUrl?: string };
function agentSource(explicit: AssetImportSource | undefined, content: string | undefined, path: string | undefined, fields: SourceFields): AssetImportSource {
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

/** Rejects a source kind the host did not declare (ADR 0021). */
function checkSource(source: AssetImportSource, sources: CanvasSourceOptions, path: string): AssetImportSource {
  const allowed = { content: sources.content !== false, url: sources.url !== false, file: sources.file !== false };
  if (!isRecord(source) || !(source.type in allowed)) throw invalid(`${path}.source.type`, 'must be "content", "url" or "file"');
  if (!allowed[source.type]) {
    const available = (Object.keys(allowed) as Array<keyof typeof allowed>).filter((key) => allowed[key]);
    throw invalid(`${path}.source.type`, `"${source.type}" is not supported here (supported: ${available.join(", ") || "none"})`, { available });
  }
  return source;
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
const UPDATE_KEYS = ["id", ...NODE_KEYS, "edits"];
const READ_KEYS: Record<CanvasReadType, string[]> = {
  overview: ["type"],
  map: ["type", "focus", "area", "budget"],
  nodes: ["type", "ids", "types", "limit", "cursor", "fields"],
  assets: ["type", "ids", "kinds", "limit", "cursor", "fields"],
  preview: ["type", "id", "maxWidth", "maxHeight", "frameNumber", "fps"],
};
function validateRead(value: unknown, reads: readonly CanvasReadType[]): CanvasReadInput {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new CapabilityError("INVALID_INPUT", "canvas.read input must be an object");
  const v = value as Record<string, unknown>;
  if (!reads.includes(v.type as CanvasReadType)) throw invalid("type", `must be one of ${reads.map((type) => `"${type}"`).join(", ")}`, { available: [...reads] });
  rejectUnknown(v, READ_KEYS[v.type as CanvasReadType]);
  if (v.type === "preview" && typeof v.id !== "string") throw invalid("id", "preview requires a node id");
  if (v.limit !== undefined && (!Number.isInteger(v.limit) || Number(v.limit) < 1 || Number(v.limit) > 200)) throw invalid("limit", "must be between 1 and 200");
  if (v.type === "map") {
    if (v.focus !== undefined && (!Array.isArray(v.focus) || v.focus.some((id) => typeof id !== "string"))) throw invalid("focus", "must be an array of node ids");
    if (v.area !== undefined && (!isRecord(v.area) || ["x", "y", "width", "height"].some((key) => typeof (v.area as Record<string, unknown>)[key] !== "number"))) throw invalid("area", "must be {x, y, width, height}");
    if (v.budget !== undefined && (!Number.isInteger(v.budget) || Number(v.budget) < 500 || Number(v.budget) > 32000)) throw invalid("budget", "must be an integer between 500 and 32000");
  }
  return v as unknown as CanvasReadInput;
}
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
