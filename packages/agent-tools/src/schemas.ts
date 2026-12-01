/**
 * JSON Schemas for the agent tools — the first-class entry point for LLMs
 * (ADR 0012). Every parameter carries a description; the node type enum comes
 * from the host's registry when available (ADR 0018).
 */
const obj = (properties: Record<string, unknown>, required: string[] = [], description?: string) => ({
  type: "object", additionalProperties: false, properties, required, ...(description ? { description } : {}),
});
const str = (description: string) => ({ type: "string", description });
const num = (description: string) => ({ type: "number", description });
const ids = (description: string) => ({ type: "array", items: { type: "string" }, description });

export const NODE_FIELDS = ["position", "size", "rotation", "zIndex", "fit", "assetRefs", "props"] as const;

const sourceShared = {
  fileName: str("File name, used for the node name and type detection"),
  mimeType: str("MIME type, e.g. image/png or text/markdown"),
  relativePath: str("Path relative to baseUrl / rootPath, for documents that reference sibling files"),
  baseUrl: str("Base URL for resolving relative references inside HTML or Markdown"),
};
const source = {
  description: "Where the node's file comes from. Use content for text you write yourself (Markdown, HTML, plain text), url for a web or host media address, file for a host-local path.",
  oneOf: [
    obj({ type: { const: "content" }, content: str("The file body"), ...sourceShared, rootPath: str("Directory relativePath is resolved against") }, ["type", "content"]),
    obj({ type: { const: "file" }, path: str("Absolute host-local path"), ...sourceShared, rootPath: str("Directory relativePath is resolved against") }, ["type", "path"]),
    obj({ type: { const: "url" }, url: str("https URL, or a host media URL the host has granted"), ...sourceShared }, ["type", "url"]),
  ],
};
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
  content: str("Text nodes: the text. Other types: shorthand for source {type:\"content\"}."),
  path: str("Shorthand for source {type:\"file\"}"),
  source,
  fit: { enum: ["contain", "cover", "stretch"], description: "How media fills the node, default contain" },
  ...geometry,
  locked: { type: "boolean", description: "Locked nodes cannot be moved by the user" },
  visible: { type: "boolean", description: "Whether the node is shown" },
  props: { description: "Type-specific properties; usually not needed" },
  ref: str("A name for this node within the call, usable by near.node and connections. Only valid inside this call."),
  near,
};

export type CanvasSchemaOptions = { nodeTypes?: readonly string[] };

export function createCanvasSchemas(options: CanvasSchemaOptions = {}) {
  const nodeType = options.nodeTypes?.length
    ? { enum: [...options.nodeTypes], description: "Node type" }
    : str("Node type, as registered on the board");
  const nodeCreate = obj({ id: str("Usually omitted; ids are assigned. Use ref to refer to the node in this call."), type: nodeType, ...nodeCommon }, ["type"]);
  const nodeUpdate = obj({ id: str("Id of the node to update"), ...nodeCommon }, ["id"]);
  const page = {
    limit: { type: "integer", minimum: 1, maximum: 200, description: "Page size" },
    cursor: str("Next page: page.nextCursor from the previous result"),
  };
  const read = { oneOf: [
    obj({ type: { const: "overview", description: "Whole board at once: every node's id, type, name, position and size, all connections, overall bounds, and nextFreeSpot for new content. Reading this once is usually enough before writing." } }, ["type"]),
    obj({
      type: { const: "nodes" },
      ids: ids("Only these nodes; omit for all"),
      types: { type: "array", items: options.nodeTypes?.length ? { enum: [...options.nodeTypes] } : { type: "string" }, description: "Only these node types" },
      fields: { type: "array", items: { enum: [...NODE_FIELDS] }, description: "Only these fields (id, type and name are always returned). Connections touching the returned nodes are always included." },
      ...page,
    }, ["type"]),
    obj({ type: { const: "assets" }, ids: ids("Only these assets"), kinds: ids("Only these asset kinds, e.g. image, video"), fields: ids("Only these fields"), ...page }, ["type"]),
    obj({ type: { const: "preview" }, id: str("Node id"), maxWidth: num("Maximum width in pixels"), maxHeight: num("Maximum height in pixels"), frameNumber: num("Video frame number"), fps: num("Frames per second used with frameNumber") }, ["type", "id"]),
  ] };
  const write = { oneOf: [
    obj({ type: { const: "create" }, nodes: { type: "array", maxItems: 200, items: nodeCreate, description: "Nodes to create" }, connections }, ["type"]),
    obj({ type: { const: "update" }, nodes: { type: "array", maxItems: 200, items: nodeUpdate, description: "Nodes to update; only the fields you pass change" }, connections }, ["type"]),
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
