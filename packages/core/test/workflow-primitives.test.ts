import { describe, expect, it } from "vitest";
import {
  createBoardCore,
  NodeTypeRegistry,
  NodeValidationError,
  readConnections,
  rotatedRectBounds,
} from "../src/index";

function createTestRegistry() {
  const registry = new NodeTypeRegistry();
  registry.register({
    type: "frame",
    version: 1,
    isContainer: true,
    containerPadding: { top: 36, right: 28, bottom: 28, left: 28 },
    defaults: { color: "#262626" },
    validate: (v) => (v && typeof v === "object" ? (v as Record<string, string>) : {}),
    getBounds: (n) => rotatedRectBounds(n),
  });
  registry.register({
    type: "card",
    version: 1,
    defaults: {},
    validate: (v) => (v && typeof v === "object" ? (v as Record<string, string>) : {}),
    getBounds: (n) => rotatedRectBounds(n),
  });
  return registry;
}

describe("workflow primitives in @pixi-board/core", () => {
  it("supports logical parentId hierarchy, rejects cycles and expands containers on reparent", () => {
    const core = createBoardCore({ nodeTypes: createTestRegistry() });
    const frame = core.nodes.create({ id: "f1", type: "frame", x: 100, y: 100, width: 200, height: 180, props: {} });
    const child = core.nodes.create({ id: "c1", type: "card", parentId: frame.id, x: 120, y: 140, width: 80, height: 60, props: {} });
    const outside = core.nodes.create({ id: "o1", type: "card", x: 420, y: 200, width: 100, height: 80, props: {} });

    expect(core.nodes.childrenOf(frame.id).map((n) => n.id)).toEqual(["c1"]);
    expect(core.nodes.ancestorsOf(child.id).map((n) => n.id)).toEqual(["f1"]);
    expect(core.nodes.list({ parentId: frame.id }).map((n) => n.id)).toEqual(["c1"]);
    expect(core.nodes.list({ parentId: null }).map((n) => n.id)).toEqual(["f1", "o1"]);

    // Self-parent and cycle must throw NodeValidationError.
    expect(() => core.nodes.update("f1", { parentId: "f1" })).toThrow(NodeValidationError);
    expect(() => core.nodes.update("f1", { parentId: "c1" })).toThrow(NodeValidationError);
    expect(() => core.nodes.update("c1", { parentId: "missing" })).toThrow(NodeValidationError);

    // Reparenting an outside node into frame expands frame to cover it and undoes cleanly.
    const beforeW = core.nodes.get("f1")!.width;
    core.nodes.reparent(["o1"], "f1");
    expect(core.nodes.get("o1")?.parentId).toBe("f1");
    expect(core.nodes.childrenOf("f1").map((n) => n.id)).toEqual(["c1", "o1"]);
    const expanded = core.nodes.get("f1")!;
    expect(expanded.x + expanded.width).toBeGreaterThanOrEqual(outside.x + outside.width + 28);
    expect(expanded.width).toBeGreaterThan(beforeW);

    core.history.undo();
    expect(core.nodes.get("o1")?.parentId).toBeUndefined();
    expect(core.nodes.get("f1")?.width).toBe(beforeW);
  });

  it("rejects dangling or cyclic parentId when validating loaded documents", () => {
    const core = createBoardCore({ nodeTypes: createTestRegistry() });
    const base = core.document.toJSON();
    expect(() => core.document.validate({
      ...base,
      nodes: [
        { id: "a", type: "frame", typeVersion: 1, parentId: "b", x: 0, y: 0, width: 100, height: 100, rotation: 0, zIndex: 0, props: {} },
        { id: "b", type: "frame", typeVersion: 1, parentId: "a", x: 0, y: 0, width: 100, height: 100, rotation: 0, zIndex: 0, props: {} },
      ],
    })).toThrow(NodeValidationError);

    expect(() => core.document.validate({
      ...base,
      nodes: [
        { id: "a", type: "card", typeVersion: 1, parentId: "ghost", x: 0, y: 0, width: 100, height: 100, rotation: 0, zIndex: 0, props: {} },
      ],
    })).toThrow(NodeValidationError);
  });

  it("distinguishes ungroup remove (default) vs cascade remove and restores cleanly on undo", () => {
    const core = createBoardCore({ nodeTypes: createTestRegistry() });
    core.nodes.create({ id: "f1", type: "frame", x: 0, y: 0, width: 400, height: 300, props: {} });
    core.nodes.create({ id: "a", type: "card", parentId: "f1", x: 20, y: 40, width: 80, height: 60, props: {} });
    core.nodes.create({ id: "b", type: "card", parentId: "f1", x: 160, y: 40, width: 80, height: 60, props: {} });
    core.connections.create({ source: "a", target: "b", kind: "data" });

    // Default remove ungroups children without losing nodes or internal edges.
    core.nodes.remove("f1");
    expect(core.nodes.get("f1")).toBeUndefined();
    expect(core.nodes.get("a")?.parentId).toBeUndefined();
    expect(core.nodes.get("b")?.parentId).toBeUndefined();
    expect(core.connections.list()).toHaveLength(1);

    core.history.undo();
    expect(core.nodes.get("f1")).toBeDefined();
    expect(core.nodes.get("a")?.parentId).toBe("f1");
    expect(core.nodes.get("b")?.parentId).toBe("f1");

    // Cascade remove deletes container, descendants and their edges in one step.
    core.nodes.remove("f1", { cascade: true });
    expect(core.nodes.list()).toHaveLength(0);
    expect(core.connections.list()).toHaveLength(0);

    core.history.undo();
    expect(core.nodes.list().map((n) => n.id).sort()).toEqual(["a", "b", "f1"]);
    expect(core.nodes.get("a")?.parentId).toBe("f1");
    expect(core.connections.list()).toHaveLength(1);
    expect(core.connections.list()[0]?.kind).toBe("data");
  });

  it("persists optional connection kind while keeping legacy untyped connections valid", () => {
    const core = createBoardCore({ nodeTypes: createTestRegistry() });
    core.nodes.create({ id: "a", type: "card", x: 0, y: 0, width: 50, height: 50, props: {} });
    core.nodes.create({ id: "b", type: "card", x: 100, y: 0, width: 50, height: 50, props: {} });
    core.nodes.create({ id: "c", type: "card", x: 200, y: 0, width: 50, height: 50, props: {} });

    const dataEdge = core.connections.create({ source: "a", target: "b", kind: "data" });
    const plainEdge = core.connections.create({ source: "b", target: "c" });
    expect(dataEdge.kind).toBe("data");
    expect("kind" in plainEdge).toBe(false);

    const parsed = readConnections(core.document.getMetadata());
    expect(parsed.find((e) => e.id === dataEdge.id)?.kind).toBe("data");
    expect(parsed.find((e) => e.id === plainEdge.id)?.kind).toBeUndefined();
  });

  it("matches linear scan for spatial hitTest and queryBounds across 500+ nodes and prefers children over containers", () => {
    const core = createBoardCore({ nodeTypes: createTestRegistry() });
    core.nodes.create({ id: "f1", type: "frame", x: 0, y: 0, width: 600, height: 400, zIndex: 100, props: {} });
    core.nodes.create({ id: "child", type: "card", parentId: "f1", x: 50, y: 50, width: 100, height: 80, zIndex: 0, props: {} });
    core.nodes.create({ id: "rot", type: "card", x: 300, y: 100, width: 100, height: 40, rotation: Math.PI / 2, props: {} });

    // Even with container zIndex=100 > child zIndex=0, child wins at overlap point.
    expect(core.nodes.hitTest({ x: 80, y: 80 })?.id).toBe("child");
    // Blank area inside container hits container.
    expect(core.nodes.hitTest({ x: 500, y: 350 })?.id).toBe("f1");
    // Rotated 90deg around top-left (300,100): occupies x in [260,300], y in [100,200].
    expect(core.nodes.hitTest({ x: 280, y: 150 })?.id).toBe("rot");
    expect(core.nodes.hitTest({ x: 350, y: 110 })?.id).toBe("f1");

    // Marquee queryBounds with excludeContainers skips the backdrop container.
    const marquee = core.nodes.queryBounds({ minX: 0, minY: 0, maxX: 200, maxY: 200 }, { excludeContainers: true });
    expect(marquee.map((n) => n.id)).toEqual(["child"]);

    // 500+ nodes stress & incremental update consistency.
    core.transaction("Seed 500 nodes", () => {
      for (let i = 0; i < 520; i++) {
        const col = i % 26;
        const row = Math.floor(i / 26);
        core.nodes.create({ id: `n-${i}`, type: "card", x: 1000 + col * 120, y: row * 120, width: 80, height: 80, props: {} });
      }
    });
    expect(core.nodes.hitTest({ x: 1000 + 5 * 120 + 40, y: 3 * 120 + 40 })?.id).toBe("n-83");
    core.nodes.update("n-83", { x: 5000, y: 5000 });
    expect(core.nodes.hitTest({ x: 1000 + 5 * 120 + 40, y: 3 * 120 + 40 })).toBeUndefined();
    expect(core.nodes.hitTest({ x: 5040, y: 5040 })?.id).toBe("n-83");
    core.nodes.remove("n-83");
    expect(core.nodes.hitTest({ x: 5040, y: 5040 })).toBeUndefined();
  });

  it("clones subgraphs inside container, detached outside container, and whole containers with remapped edges", () => {
    const core = createBoardCore({ nodeTypes: createTestRegistry() });
    core.nodes.create({ id: "f1", type: "frame", x: 0, y: 0, width: 400, height: 240, props: {} });
    core.nodes.create({ id: "a", type: "card", parentId: "f1", x: 30, y: 40, width: 80, height: 60, props: {} });
    core.nodes.create({ id: "b", type: "card", parentId: "f1", x: 180, y: 40, width: 80, height: 60, props: {} });
    core.nodes.create({ id: "ext", type: "card", x: 600, y: 40, width: 80, height: 60, props: {} });
    core.connections.create({ source: "a", target: "b", kind: "data" });
    core.connections.create({ source: "b", target: "ext", kind: "reference" });

    // 1. Copy node outside container ("复制到创作流外").
    const detached = core.cloneSubgraph(["b"], { offset: { x: 260, y: 0 }, targetParentId: null });
    expect(detached.nodes).toHaveLength(1);
    expect(detached.nodes[0]?.parentId).toBeUndefined();
    expect(detached.connections).toHaveLength(0);
    core.history.undo();

    // 2. Duplicate node inside original container ("复制节点") expands container.
    const inFrame = core.cloneSubgraph(["b"], { offset: { x: 280, y: 0 } });
    expect(inFrame.nodes[0]?.parentId).toBe("f1");
    const fAfter = core.nodes.get("f1")!;
    expect(fAfter.x + fAfter.width).toBeGreaterThanOrEqual(180 + 280 + 80 + 28);
    core.history.undo();

    // 3. Clone entire container with descendants and internal edges only.
    const cloned = core.cloneSubgraph(["f1"], { offset: { x: 0, y: 360 } });
    expect(cloned.nodes).toHaveLength(3);
    const newFrameId = cloned.idMap.get("f1")!;
    const newAId = cloned.idMap.get("a")!;
    const newBId = cloned.idMap.get("b")!;
    expect(core.nodes.get(newFrameId)?.parentId).toBeUndefined();
    expect(core.nodes.get(newAId)?.parentId).toBe(newFrameId);
    expect(core.nodes.get(newBId)?.parentId).toBe(newFrameId);
    // Only internal edge a->b is cloned (with kind="data"), external edge b->ext is excluded.
    expect(cloned.connections).toHaveLength(1);
    expect(cloned.connections[0]?.source).toBe(newAId);
    expect(cloned.connections[0]?.target).toBe(newBId);
    expect(cloned.connections[0]?.kind).toBe("data");

    core.history.undo();
    expect(core.nodes.list().map((n) => n.id).sort()).toEqual(["a", "b", "ext", "f1"]);
  });
});
