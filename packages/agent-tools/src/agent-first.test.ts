import { describe, expect, it } from "vitest";
import { BoardCore, NodeTypeRegistry, rectsOverlap, type NodeTypeDefinition } from "@pixi-board/core";
import { createBoardCapabilities } from "@pixi-board/capabilities";
import { createPixiBoardAgentTools, type CanvasOutput, type CanvasOverview } from "./index.ts";

const def = (type: string): NodeTypeDefinition => ({ type, version: 1, defaults: {}, validate: (value) => (value ?? {}) as Record<string, never>, getBounds: (n) => ({ minX: n.x, minY: n.y, maxX: n.x + n.width, maxY: n.y + n.height }) });
function setup() {
  const registry = new NodeTypeRegistry();
  registry.register(def("text"));
  registry.register(def("image"));
  const core = new BoardCore({ nodeTypes: registry });
  const tools = createPixiBoardAgentTools(createBoardCapabilities(core), { nodeTypes: ["text", "image"] });
  const call = async (name: "canvas.read" | "canvas.write", input: unknown) => {
    const result = await tools.call(name, input);
    if (!result.ok) throw Object.assign(new Error(result.error.message), result.error);
    return result.data as CanvasOutput & CanvasOverview;
  };
  const fail = async (name: "canvas.read" | "canvas.write", input: unknown) => {
    const result = await tools.call(name, input);
    expect(result.ok).toBe(false);
    return (result as { error: { code: string; message: string; details?: Record<string, unknown> } }).error;
  };
  return { core, tools, call, fail };
}
const rect = (n: { position?: { x: number; y: number }; size?: { width: number; height: number } }) => ({ ...n.position!, ...n.size! });

describe("agent-first canvas contract (ADR 0018)", () => {
  it("creates, places and connects a batch in one call", async () => {
    const { core, call } = setup();
    await call("canvas.write", { type: "create", nodes: [{ type: "text", content: "已有内容", x: 0, y: 0, width: 300, height: 200 }] });
    const out = await call("canvas.write", {
      type: "create",
      nodes: [{ ref: "q", type: "text", content: "问题" }, { ref: "a1", type: "text", content: "答案一" }, { ref: "a2", type: "text", content: "答案二" }],
      connections: [{ from: "q", to: "a1" }, { from: "q", to: "a2" }],
    });
    const [q, a1, a2] = out.nodes!;
    expect([q.ref, a1.ref, a2.ref]).toEqual(["q", "a1", "a2"]);
    expect(q.position!.x).toBeLessThan(a1.position!.x);
    expect(a1.position!.x).toBe(a2.position!.x);
    expect(out.connections).toEqual([{ id: expect.any(String), from: q.id, to: a1.id }, { id: expect.any(String), from: q.id, to: a2.id }]);
    expect(out.warnings).toBeUndefined();
    expect(out).not.toHaveProperty("changeSet");
    expect(core.connections.list()).toHaveLength(2);
    const existing = core.nodes.list()[0];
    for (const node of out.nodes!) expect(rectsOverlap(rect(node), existing)).toBe(false);
  });

  it("treats text content as the text and sizes it", async () => {
    const { core, call } = setup();
    const out = await call("canvas.write", { type: "create", nodes: [{ type: "text", content: "hello" }] });
    const node = core.nodes.get(out.nodes![0].id)!;
    expect(node.props).toEqual({ text: "hello" });
    expect(core.document.toJSON().assets).toHaveLength(0);
    expect(node.width).toBeLessThan(200);
    const updated = await call("canvas.write", { type: "update", nodes: [{ id: node.id, content: "changed" }] });
    expect(core.nodes.get(updated.nodes![0].id)!.props).toEqual({ text: "changed" });
  });

  it("places beside a node with near and warns about overlaps from explicit coordinates", async () => {
    const { call } = setup();
    const base = await call("canvas.write", { type: "create", nodes: [{ ref: "a", type: "text", content: "a", x: 0, y: 0, width: 100, height: 50 }] });
    const near = await call("canvas.write", { type: "create", nodes: [{ type: "text", content: "b", near: { node: base.nodes![0].id, side: "below" } }] });
    expect(near.nodes![0].position).toMatchObject({ x: 0 });
    expect(near.nodes![0].position!.y).toBeGreaterThan(50);
    const overlapping = await call("canvas.write", { type: "create", nodes: [{ type: "text", content: "c", x: 10, y: 10, width: 50, height: 20 }] });
    expect(overlapping.warnings?.[0]).toContain("overlaps");
  });

  it("reads an overview and nodes with their connections", async () => {
    const { call } = setup();
    const out = await call("canvas.write", { type: "create", nodes: [{ ref: "a", type: "text", content: "a" }, { ref: "b", type: "image", width: 100, height: 100 }], connections: [{ from: "a", to: "b" }] });
    const overview = await call("canvas.read", { type: "overview" });
    expect(overview).toMatchObject({ type: "overview", nodeCount: 2, byType: { text: 1, image: 1 } });
    expect(overview.connections).toHaveLength(1);
    expect(overview.nextFreeSpot.x).toBeGreaterThan(overview.bounds!.x + overview.bounds!.width);
    const nodes = await call("canvas.read", { type: "nodes", ids: [out.nodes![0].id], fields: ["position"] });
    expect(nodes.connections).toEqual([{ id: expect.any(String), from: out.nodes![0].id, to: out.nodes![1].id }]);
  });

  it("adds and deletes connections on their own", async () => {
    const { core, call } = setup();
    const out = await call("canvas.write", { type: "create", nodes: [{ type: "text", content: "a" }, { type: "text", content: "b" }] });
    const [a, b] = out.nodes!.map((node) => node.id);
    const linked = await call("canvas.write", { type: "update", connections: [{ from: a, to: b }] });
    expect(linked.connections).toHaveLength(1);
    const removed = await call("canvas.write", { type: "delete", connectionIds: [linked.connections![0].id] });
    expect(removed.deletedConnectionIds).toEqual([linked.connections![0].id]);
    expect(core.connections.list()).toHaveLength(0);
  });

  it("names the failing path and leaves the board unchanged", async () => {
    const { core, call, fail } = setup();
    const out = await call("canvas.write", { type: "create", nodes: [{ type: "text", content: "a" }] });
    const before = core.document.toJSON();
    expect(await fail("canvas.write", { type: "create", nodes: [{ type: "text", content: "ok" }, { type: "sticky" }] }))
      .toMatchObject({ code: "NODE_TYPE_NOT_REGISTERED", details: { path: "nodes[1].type", available: ["text", "image"] } });
    expect(await fail("canvas.write", { type: "create", nodes: [{ type: "text", near: { node: "later" } }, { ref: "later", type: "text" }] }))
      .toMatchObject({ code: "NODE_NOT_FOUND", details: { path: "nodes[0].near.node" } });
    expect(await fail("canvas.write", { type: "update", nodes: [{ id: out.nodes![0].id, x: 99 }, { id: "missing", x: 1 }] }))
      .toMatchObject({ code: "NODE_NOT_FOUND", details: { path: "nodes[1].id" } });
    expect(await fail("canvas.write", { type: "delete", nodeIds: [out.nodes![0].id], connectionIds: ["missing"] }))
      .toMatchObject({ code: "CONNECTION_NOT_FOUND", details: { path: "connectionIds[0]" } });
    expect(await fail("canvas.write", { type: "create", nodes: [{ type: "text", colour: "red" }] }))
      .toMatchObject({ code: "INVALID_INPUT", details: { path: "nodes[0].colour" } });
    expect(core.document.toJSON()).toEqual(before);
  });

  it("documents every write parameter and enumerates node types", () => {
    const { tools } = setup();
    const write = tools.schemas["canvas.write"] as { oneOf: Array<{ properties: Record<string, any> }> };
    const node = write.oneOf[0].properties.nodes.items.properties;
    expect(node.type.enum).toEqual(["text", "image"]);
    for (const [key, value] of Object.entries(node) as Array<[string, { description?: string }]>) if (key !== "type") expect(value.description, key).toBeTruthy();
  });
});
