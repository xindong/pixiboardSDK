import { describe, expect, it } from "vitest";
import { BoardCore, NodeTypeRegistry, rectsOverlap, type NodeTypeDefinition } from "@pixi-board/core";
import { createBoardCapabilities } from "./index.ts";

const bounds = (node: { x: number; y: number; width: number; height: number }) => ({ minX: node.x, minY: node.y, maxX: node.x + node.width, maxY: node.y + node.height });
const text: NodeTypeDefinition = { type: "text", version: 1, defaults: {}, validate: (value) => value ?? {}, getBounds: bounds };
const image: NodeTypeDefinition = { type: "image", version: 1, defaults: {}, validate: (value) => value ?? {}, getBounds: bounds };
function setup(services: Parameters<typeof createBoardCapabilities>[1] = {}) {
  const registry = new NodeTypeRegistry();
  registry.register(text);
  registry.register(image);
  let n = 0;
  const board = new BoardCore({ nodeTypes: registry, idFactory: () => `id-${++n}` });
  return { board, caps: createBoardCapabilities(board, services) };
}
const rect = (node: { x: number; y: number; width: number; height: number }) => ({ x: node.x, y: node.y, width: node.width, height: node.height });

describe("placement and connections in one transaction (ADR 0017 / 0018)", () => {
  it("auto-places a connected batch left to right without overlapping existing content", async () => {
    const { board, caps } = setup();
    await caps.nodes.create({ nodes: [{ id: "old", type: "text", x: 0, y: 0, width: 300, height: 200 }] });
    const result = await caps.nodes.create({
      autoPlace: true,
      nodes: [{ id: "q", type: "text", props: { text: "问题" } }, { id: "a1", type: "text", props: { text: "答案一" } }, { id: "a2", type: "text", props: { text: "答案二" } }],
      connections: [{ source: "q", target: "a1" }, { source: "q", target: "a2" }],
    });
    const byId = new Map(result.nodes.map((node) => [node.id, node]));
    expect(byId.get("q")!.x).toBeLessThan(byId.get("a1")!.x);
    expect(byId.get("a1")!.x).toBe(byId.get("a2")!.x);
    for (const node of result.nodes) expect(rectsOverlap(rect(node), rect(board.nodes.get("old")!))).toBe(false);
    expect(result.connections).toHaveLength(2);
    expect(board.connections.list()).toHaveLength(2);
    expect(result.revision).toBe(2); // one transaction for nodes + placement + connections
  });

  it("stacks new nodes to the right of an existing node they connect from", async () => {
    const { caps } = setup();
    await caps.nodes.create({ nodes: [{ id: "src", type: "text", x: 0, y: 0, width: 200, height: 100 }] });
    const result = await caps.nodes.create({ autoPlace: true, nodes: [{ id: "v1", type: "text", props: { text: "v1" } }, { id: "v2", type: "text", props: { text: "v2" } }], connections: [{ source: "src", target: "v1" }, { source: "src", target: "v2" }] });
    const [v1, v2] = result.nodes;
    expect(v1.x).toBeGreaterThan(200);
    expect(v1.x).toBe(v2.x);
    expect(v2.y).toBeGreaterThan(v1.y);
  });

  it("places beside a node with near, on create and on update", async () => {
    const { caps } = setup();
    await caps.nodes.create({ nodes: [{ id: "a", type: "text", x: 0, y: 0, width: 100, height: 50 }, { id: "b", type: "text", x: 900, y: 900, width: 100, height: 50 }] });
    const created = await caps.nodes.create({ nodes: [{ id: "c", type: "text", width: 100, height: 50, placement: { near: "a", side: "below" } }] });
    expect(created.nodes[0]).toMatchObject({ x: 0 });
    expect(created.nodes[0].y).toBeGreaterThan(50);
    const updated = await caps.nodes.update({ nodes: [{ id: "b", patch: {}, placement: { near: "a", side: "right" } }] });
    expect(updated.nodes[0]).toMatchObject({ x: 140, y: 0 });
  });

  it("sizes text from its content when no size is given", async () => {
    const { caps } = setup();
    const result = await caps.nodes.create({ nodes: [{ id: "t", type: "text", x: 0, y: 0, props: { text: "一段比较长的文字" } }] });
    expect(result.nodes[0].width).toBeGreaterThan(100);
    expect(result.nodes[0].height).toBeLessThan(100);
  });

  it("keeps the asset aspect ratio when only the width is given", async () => {
    const { caps } = setup({ import: () => ({ asset: { id: "asset-1", kind: "image", mimeType: "image/png" } as never, width: 200, height: 100 }) });
    const result = await caps.nodes.create({ nodes: [{ id: "img", type: "image", width: 320, source: { type: "url", url: "https://example.com/wide.png" } }] });
    expect(result.nodes[0]).toMatchObject({ width: 320, height: 160 });
  });

  it("rolls back nodes when a connection is invalid", async () => {
    const { board, caps } = setup();
    const before = board.document.toJSON();
    await expect(caps.nodes.create({ autoPlace: true, nodes: [{ id: "x", type: "text", props: { text: "x" } }], connections: [{ source: "x", target: "missing" }] }))
      .rejects.toMatchObject({ code: "NODE_NOT_FOUND" });
    expect(board.document.toJSON()).toEqual(before);
  });

  it("reads, creates and deletes connections", async () => {
    const { caps } = setup();
    await caps.nodes.create({ nodes: [{ id: "a", type: "text", x: 0, y: 0, width: 1, height: 1 }, { id: "b", type: "text", x: 9, y: 0, width: 1, height: 1 }, { id: "c", type: "text", x: 19, y: 0, width: 1, height: 1 }] });
    const created = await caps.connections.create({ connections: [{ source: "a", target: "b" }, { source: "b", target: "c" }] });
    expect(created.connections).toHaveLength(2);
    expect((await caps.connections.read({ nodeIds: ["a"] })).connections).toHaveLength(1);
    const deleted = await caps.connections.delete({ ids: [created.connections![0].id] });
    expect(deleted.deletedConnectionIds).toEqual([created.connections![0].id]);
    expect((await caps.connections.read()).connections).toHaveLength(1);
    await expect(caps.connections.delete({ ids: ["nope"] })).rejects.toMatchObject({ code: "CONNECTION_NOT_FOUND" });
  });

  it("lists registered types when a node type is unknown", async () => {
    const { caps } = setup();
    await expect(caps.nodes.create({ nodes: [{ type: "sticky", x: 0, y: 0, width: 1, height: 1 }] }))
      .rejects.toMatchObject({ code: "NODE_TYPE_NOT_REGISTERED", details: { available: ["text", "image"] } });
  });
});
