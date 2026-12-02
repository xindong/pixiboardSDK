import { describe, expect, it } from "vitest";
import { BoardCore, NodeTypeRegistry, type NodeTypeDefinition } from "@pixi-board/core";
import { createBoardCapabilities, type AssetImportService, type ImportedAsset } from "./index.ts";

// ADR 0021: replacing a node's content keeps the node shell; size follows the new
// asset's ratio, asset kinds are checked against the type, and the result says what changed.
const bounds: NodeTypeDefinition["getBounds"] = (node) => ({ minX: node.x, minY: node.y, maxX: node.x + node.width, maxY: node.y + node.height });
const image: NodeTypeDefinition = { type: "image", version: 1, defaults: {}, validate: (value) => value ?? {}, getBounds: bounds, assetKinds: ["image"] };
const loose: NodeTypeDefinition = { type: "file", version: 1, defaults: {}, validate: (value) => value ?? {}, getBounds: bounds };

function setup(services: Parameters<typeof createBoardCapabilities>[1] = {}) {
  const registry = new NodeTypeRegistry();
  registry.register(image);
  registry.register(loose);
  let n = 0;
  const board = new BoardCore({ nodeTypes: registry, idFactory: () => `id-${++n}`, now: () => 1 });
  board.assets.upsert({ id: "old", kind: "image" });
  board.nodes.create({ id: "pic", type: "image", x: 40, y: 60, width: 400, height: 300, assetRefs: { primary: { assetId: "old", variant: "original" } } });
  board.nodes.create({ id: "doc", type: "file", x: 0, y: 0, width: 200, height: 200 });
  return { board, caps: createBoardCapabilities(board, services) };
}

const importer = (asset: ImportedAsset): AssetImportService => () => asset;

describe("replacing node content (ADR 0021)", () => {
  it("keeps the corner and width, lets the height follow the new ratio, and reports the swap", async () => {
    const { board, caps } = setup({ import: importer({ asset: { id: "tall", kind: "image" }, width: 600, height: 900 }) });
    const result = await caps.nodes.update({ nodes: [{ id: "pic", source: { type: "url", url: "https://example.test/tall.png" }, patch: {} }] });
    expect(board.nodes.get("pic")).toMatchObject({ x: 40, y: 60, width: 400, height: 600, assetRefs: { primary: { assetId: "tall" } } });
    expect(result.replaced).toEqual([{ nodeId: "pic", from: "old", to: "tall" }]);
  });

  it("derives the other side from one requested side, and keeps both when both are given", async () => {
    const one = setup({ import: importer({ asset: { id: "wide", kind: "image" }, width: 1600, height: 900 }) });
    await one.caps.nodes.update({ nodes: [{ id: "pic", source: { type: "url", url: "https://example.test/w.png" }, patch: { height: 180 } }] });
    expect(one.board.nodes.get("pic")).toMatchObject({ width: 320, height: 180 });

    const both = setup({ import: importer({ asset: { id: "wide", kind: "image" }, width: 1600, height: 900 }) });
    await both.caps.nodes.update({ nodes: [{ id: "pic", source: { type: "url", url: "https://example.test/w.png" }, patch: { width: 100, height: 100 } }] });
    expect(both.board.nodes.get("pic")).toMatchObject({ width: 100, height: 100 });
  });

  it("leaves the size alone when the asset has no known size", async () => {
    const { board, caps } = setup({ import: importer({ asset: { id: "svg", kind: "image" } }) });
    await caps.nodes.update({ nodes: [{ id: "pic", source: { type: "url", url: "https://example.test/a.svg" }, patch: {} }] });
    expect(board.nodes.get("pic")).toMatchObject({ width: 400, height: 300 });
  });

  it("rejects an asset kind the node type does not accept, leaving the canvas untouched", async () => {
    const { board, caps } = setup({ import: importer({ asset: { id: "clip", kind: "video" }, width: 640, height: 360 }) });
    const before = board.document.toJSON();
    await expect(caps.nodes.update({ nodes: [{ id: "pic", source: { type: "url", url: "https://example.test/clip.mp4" }, patch: {} }] }))
      .rejects.toMatchObject({ code: "INVALID_INPUT", details: { nodeType: "image", assetKind: "video", accepted: ["image"] } });
    await expect(caps.nodes.create({ nodes: [{ type: "image", x: 0, y: 0, width: 10, height: 10, asset: { id: "clip2", kind: "video" } }] }))
      .rejects.toMatchObject({ code: "INVALID_INPUT" });
    expect(board.document.toJSON()).toEqual(before);
  });

  it("accepts any kind for types that do not declare assetKinds", async () => {
    const { board, caps } = setup({ import: importer({ asset: { id: "zip", kind: "archive" } }) });
    const result = await caps.nodes.update({ nodes: [{ id: "doc", source: { type: "url", url: "https://example.test/a.zip" }, patch: {} }] });
    expect(board.nodes.get("doc")?.assetRefs?.primary?.assetId).toBe("zip");
    expect(result.replaced).toEqual([{ nodeId: "doc", to: "zip" }]);
  });

  it("does not report plain updates as replacements", async () => {
    const { caps } = setup();
    const result = await caps.nodes.update({ nodes: [{ id: "pic", patch: { x: 0 } }] });
    expect(result.replaced).toBeUndefined();
  });
});

describe("assets.readText (ADR 0021)", () => {
  it("is unavailable without a host service", async () => {
    const { caps } = setup();
    expect(caps.availability.readText).toBe(false);
    await expect(caps.assets.readText({ assetId: "old" })).rejects.toMatchObject({ code: "CAPABILITY_UNAVAILABLE" });
  });

  it("reads through the host service and checks the asset exists", async () => {
    const { caps } = setup({ readText: ({ assetId }) => `body of ${assetId}` });
    expect(caps.availability.readText).toBe(true);
    await expect(caps.assets.readText({ assetId: "old" }, { requestId: "r1" })).resolves.toMatchObject({ assetId: "old", text: "body of old", requestId: "r1" });
    await expect(caps.assets.readText({ assetId: "missing" })).rejects.toMatchObject({ code: "ASSET_UNAVAILABLE" });
  });
});
