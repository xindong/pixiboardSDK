/**
 * JSON Schemas for the agent tools — the first-class entry point for LLMs
 * (ADR 0012). Every parameter carries a description; the node type enum comes
 * from the host's registry when available (ADR 0018). Hosts declare which
 * reads and import sources they support, and what a file path means (ADR 0021).
 */
const obj = (properties: Record<string, unknown>, required: string[] = [], description?: string) => ({
  type: "object", additionalProperties: false, properties, required, ...(description ? { description } : {}),
});
const str = (description: string) => ({ type: "string", description });
const num = (description: string) => ({ type: "number", description });
const ids = (description: string) => ({ type: "array", items: { type: "string" }, description });

export const NODE_FIELDS = ["position", "size", "rotation", "zIndex", "fit", "assetRefs", "props"] as const;
export const CANVAS_READ_TYPES = ["overview", "map", "nodes", "assets", "preview"] as const;
export type CanvasReadType = (typeof CANVAS_READ_TYPES)[number];
/** `false` hides a source; an object keeps it and may replace its path / url description. */
export type CanvasSourceOption = boolean | { description?: string };
export type CanvasSourceOptions = { content?: boolean; url?: CanvasSourceOption; file?: CanvasSourceOption };

export type CanvasSchemaOptions = {
  nodeTypes?: readonly string[];
  /** Read types the host serves. Default: all. */
  reads?: readonly CanvasReadType[];
  /** Import sources the host accepts. Default: content, url and file. */
  sources?: CanvasSourceOptions;
};

const enabled = (option: CanvasSourceOption | undefined) => option !== false;
const describe = (option: CanvasSourceOption | undefined, fallback: string) =>
  typeof option === "object" && option.description ? option.description : fallback;

export function createCanvasSchemas(options: CanvasSchemaOptions = {}) {
  const reads = new Set<CanvasReadType>(options.reads ?? CANVAS_READ_TYPES);
  const sources = options.sources ?? {};
  const withContent = sources.content !== false;
  const withUrl = enabled(sources.url);
  const withFile = enabled(sources.file);

  const sourceShared = {
    fileName: str("File name, used for the node name and type detection"),
    mimeType: str("MIME type, e.g. image/png or text/markdown"),
    relativePath: str(withFile ? "Path relative to baseUrl / rootPath, for documents that reference sibling files" : "Path relative to baseUrl, for documents that reference sibling files"),
    baseUrl: str("Base URL for resolving relative references inside HTML or Markdown"),
  };
  const rootPath = withFile ? { rootPath: str("Directory relativePath is resolved against") } : {};
  const branches = [
    ...(withContent ? [obj({ type: { const: "content" }, content: str("The file body"), ...sourceShared, ...rootPath }, ["type", "content"])] : []),
    ...(withFile ? [obj({ type: { const: "file" }, path: str(describe(sources.file, "Absolute host-local path")), ...sourceShared, ...rootPath }, ["type", "path"])] : []),
    ...(withUrl ? [obj({ type: { const: "url" }, url: str(describe(sources.url, "https URL, or a host media URL the host has granted")), ...sourceShared }, ["type", "url"])] : []),
  ];
  const sourceUses = [
    ...(withContent ? ["content for text you write yourself (Markdown, HTML, plain text)"] : []),
    ...(withUrl ? ["url for a web or host media address"] : []),
    ...(withFile ? ["file for a file the host can read (see path)"] : []),
  ];
  const source = branches.length ? { source: { description: `Where the node's file comes from. Use ${sourceUses.join(", ")}.`, oneOf: branches } } : {};

  const near = obj({
    node: str("Anchor: an existing node id, or the ref of an earlier node in this batch"),
    side: { enum: ["right", "left", "below", "above"], description: "Side of the anchor, default right" },
    gap: num("Distance from the anchor in canvas units, default 40"),
  }, ["node"], "Place the node beside another node instead of giving x and y. If that spot is taken it keeps moving along the same side.");
  const connections = {
    type: "array",
    maxItems: 500,
    description: "Connections created in the same call, meaning \"from leads to to\" (original → variant, question → answer). Drawn from the right edge of from to the left edge of to. Same-direction duplicates are ignored.",
    items: obj({ from: str("Source: node id or batch ref"), to: str("Target: node id or batch ref") }, ["from", "to"]),
  };
  const geometry = {
    x: num("Left edge in canvas units. Omit both x and y (and near) to auto-place: beside an existing node the batch connects to, otherwise right of existing content; connected batch nodes are layered left to right. Never overlaps existing nodes."),
    y: num("Top edge in canvas units"),
    width: num("Width in canvas units. Text sizes itself from its content when omitted."),
    height: num("Height in canvas units. When omitted, text follows its content and images / videos keep the asset's aspect ratio."),
    rotation: num("Rotation in radians"),
    zIndex: num("Stacking order; larger is on top"),
  };
  const nodeCommon = {
    name: str("Display name shown above the node"),
    content: str(withContent ? "Nodes with text (text, Markdown, HTML, code…): the whole text. For file-backed types this is shorthand for source {type:\"content\"}." : "Text nodes: the whole text."),
    ...(withFile ? { path: str(`Shorthand for source {type:"file"}. ${describe(sources.file, "Absolute host-local path")}`) } : {}),
    ...source,
    fit: { enum: ["contain", "cover", "stretch"], description: "How media fills the node, default contain" },
    ...geometry,
    locked: { type: "boolean", description: "Locked nodes cannot be moved by the user" },
    visible: { type: "boolean", description: "Whether the node is shown" },
    props: { description: "Type-specific properties; usually not needed" },
    ref: str("A name for this node within the call, usable by near.node and connections. Only valid inside this call."),
    near,
  };
  const edits = {
    type: "array",
    minItems: 1,
    maxItems: 50,
    description: "Change part of a node's text in place (text, Markdown, HTML, code…): each edit replaces old with new, in order. Cannot be combined with content or source. To write another version instead, create a new node and connect from this one.",
    items: obj({
      old: str("Exact text to replace. Must appear exactly once unless replaceAll is set; include surrounding words to make it unique."),
      new: str("Replacement text"),
      replaceAll: { type: "boolean", description: "Replace every occurrence of old" },
    }, ["old", "new"]),
  };

  const nodeType = options.nodeTypes?.length
    ? { enum: [...options.nodeTypes], description: "Node type" }
    : str("Node type, as registered on the board");
  const nodeCreate = obj({ id: str("Usually omitted; ids are assigned. Use ref to refer to the node in this call."), type: nodeType, ...nodeCommon }, ["type"]);
  const nodeUpdate = obj({ id: str("Id of the node to update"), ...nodeCommon, edits }, ["id"]);
  const page = {
    limit: { type: "integer", minimum: 1, maximum: 200, description: "Page size" },
    cursor: str("Next page: page.nextCursor from the previous result"),
  };
  const rect = obj({ x: num("Left"), y: num("Top"), width: num("Width"), height: num("Height") }, ["x", "y", "width", "height"]);
  const readBranches: Record<CanvasReadType, ReturnType<typeof obj>> = {
    overview: obj({ type: { const: "overview", description: "Whole board as JSON: every node's id, type, name, position and size, all connections, bounds and nextFreeSpot. Prefer map, which says the same in far fewer tokens." } }, ["type"]),
    map: obj({
      type: { const: "map", description: "The cheapest way to understand the board: a text map with one line per node (id, type, name, position, size), groups of connected nodes, connections, counts, bounds and a free spot for new content. Reading it once is usually enough before writing." },
      focus: ids("Centre on these nodes: they, connected nodes and the nearest others are listed"),
      area: { ...rect, description: "Only nodes inside this rectangle" },
      budget: { type: "integer", minimum: 500, maximum: 32000, description: "Maximum characters, default 16000. When more would not fit, the map says how to read the rest." },
    }, ["type"]),
    nodes: obj({
      type: { const: "nodes" },
      ids: ids("Only these nodes; omit for all"),
      types: { type: "array", items: options.nodeTypes?.length ? { enum: [...options.nodeTypes] } : { type: "string" }, description: "Only these node types" },
      fields: { type: "array", items: { enum: [...NODE_FIELDS] }, description: "Only these fields (id, type and name are always returned). Connections touching the returned nodes are always included." },
      ...page,
    }, ["type"]),
    assets: obj({ type: { const: "assets" }, ids: ids("Only these assets"), kinds: ids("Only these asset kinds, e.g. image, video"), fields: ids("Only these fields"), ...page }, ["type"]),
    preview: obj({ type: { const: "preview" }, id: str("Node id"), maxWidth: num("Maximum width in pixels"), maxHeight: num("Maximum height in pixels"), frameNumber: num("Video frame number"), fps: num("Frames per second used with frameNumber") }, ["type", "id"]),
  };
  const read = { oneOf: CANVAS_READ_TYPES.filter((type) => reads.has(type)).map((type) => readBranches[type]) };
  const write = { oneOf: [
    obj({ type: { const: "create" }, nodes: { type: "array", maxItems: 200, items: nodeCreate, description: "Nodes to create" }, connections }, ["type"]),
    obj({ type: { const: "update" }, nodes: {
      type: "array", maxItems: 200, items: nodeUpdate,
      description: "Nodes to update; only the fields you pass change. content, source or edits replace the node's content while it keeps its id, position and connections (media keep their width; the height follows the new file). To change an image, video or 3D model, create a new node with the result and connect from the original instead of replacing it.",
    }, connections }, ["type"]),
    obj({
      type: { const: "delete" },
      nodeIds: { ...ids("Nodes to delete; their connections are deleted with them"), maxItems: 500 },
      connectionIds: { ...ids("Connections to delete (connections[].id from a read)"), maxItems: 500 },
    }, ["type"]),
  ] };
  return { "canvas.read": read, "canvas.write": write };
}

const defaults = createCanvasSchemas();
export const canvasReadSchema = defaults["canvas.read"];
export const canvasWriteSchema = defaults["canvas.write"];
