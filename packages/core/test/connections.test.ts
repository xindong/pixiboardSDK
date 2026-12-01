import { describe, expect, it } from "vitest";
import {
  BoardCore,
  ConnectionNotFoundError,
  ConnectionValidationError,
  NodeNotFoundError,
  NodeTypeNotRegisteredError,
  NodeTypeRegistry,
  rotatedRectBounds,
} from "../src";

function createCore(): BoardCore {
  const nodeTypes = new NodeTypeRegistry();
  nodeTypes.register({ type: "box", version: 1, defaults: {}, validate: (value) => (value ?? {}) as Record<string, never>, getBounds: rotatedRectBounds });
  let seq = 0;
  return new BoardCore({ nodeTypes, idFactory: () => `id-${++seq}` });
}
const box = (core: BoardCore, id: string) => core.nodes.create({ id, type: "box", x: 0, y: 0, width: 10, height: 10 });

describe("BoardCore.connections (ADR 0017)", () => {
  it("creates, lists and queries connections stored in metadata.connections", () => {
    const core = createCore();
    box(core, "a"); box(core, "b"); box(core, "c");
    const ab = core.connections.create({ source: "a", target: "b" });
    core.connections.create({ source: "a", target: "c" });
    expect(core.connections.list()).toHaveLength(2);
    expect(core.connections.get(ab.id)).toEqual(ab);
    expect(core.connections.outgoing("a").map((e) => e.target)).toEqual(["b", "c"]);
    expect(core.connections.incoming("b").map((e) => e.source)).toEqual(["a"]);
    expect(core.document.getMetadata()?.connections).toEqual(core.connections.list());
  });

  it("returns the existing connection instead of creating a same-direction duplicate", () => {
    const core = createCore();
    box(core, "a"); box(core, "b");
    const first = core.connections.create({ source: "a", target: "b" });
    const second = core.connections.create({ source: "a", target: "b" });
    expect(second.id).toBe(first.id);
    expect(core.connections.list()).toHaveLength(1);
    expect(core.connections.create({ source: "b", target: "a" }).id).not.toBe(first.id);
  });

  it("rejects missing endpoints, self links and unknown ids", () => {
    const core = createCore();
    box(core, "a");
    expect(() => core.connections.create({ source: "a", target: "nope" })).toThrow(NodeNotFoundError);
    expect(() => core.connections.create({ source: "a", target: "a" })).toThrow(ConnectionValidationError);
    expect(() => core.connections.remove("nope")).toThrow(ConnectionNotFoundError);
  });

  it("joins transactions and undo history", () => {
    const core = createCore();
    box(core, "a"); box(core, "b");
    core.transaction("Link", () => { core.connections.create({ source: "a", target: "b" }); }, { origin: "ui" });
    expect(core.connections.list()).toHaveLength(1);
    core.history.undo();
    expect(core.connections.list()).toHaveLength(0);
    core.history.redo();
    expect(core.connections.list()).toHaveLength(1);
  });

  it("removes a node's connections with the node", () => {
    const core = createCore();
    box(core, "a"); box(core, "b"); box(core, "c");
    core.connections.create({ source: "a", target: "b" });
    const bc = core.connections.create({ source: "b", target: "c" });
    core.nodes.remove("a");
    expect(core.connections.list()).toEqual([bc]);
    core.connections.remove(bc.id);
    expect(core.connections.list()).toEqual([]);
  });

  it("skips malformed or dangling entries when reading", () => {
    const core = createCore();
    box(core, "a"); box(core, "b");
    core.document.patchMetadata({ connections: [{ id: "x", source: "a", target: "b" }, { id: "y", source: "a" }, "bad", { id: "z", source: "a", target: "gone" }] });
    expect(core.connections.list().map((e) => e.id)).toEqual(["x"]);
  });

  it("lists registered node types when a type is unknown", () => {
    const core = createCore();
    try {
      core.nodes.create({ type: "sticky", x: 0, y: 0, width: 1, height: 1 });
      throw new Error("expected failure");
    } catch (error) {
      expect(error).toBeInstanceOf(NodeTypeNotRegisteredError);
      expect((error as NodeTypeNotRegisteredError).available).toEqual(["box"]);
      expect((error as Error).message).toContain("registered: box");
    }
  });
});
