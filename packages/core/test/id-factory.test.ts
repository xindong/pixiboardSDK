import { describe, expect, it } from "vitest";
import { BoardCore, NodeTypeRegistry, type BoardIdContext, type NodeTypeDefinition } from "../src/index";

const makeDef = (type: string): NodeTypeDefinition => ({
  type,
  version: 1,
  defaults: {},
  validate: (v) => v ?? {},
  getBounds: (n) => ({ minX: n.x, minY: n.y, maxX: n.x + n.width, maxY: n.y + n.height }),
});

describe("BoardCore contextual idFactory", () => {
  it("passes nodeType and connection endpoints to idFactory", () => {
    const seen: Array<BoardIdContext | undefined> = [];
    let n = 0;
    const registry = new NodeTypeRegistry();
    registry.register(makeDef("image"));
    registry.register(makeDef("model"));

    const core = new BoardCore({
      nodeTypes: registry,
      idFactory: (ctx) => {
        seen.push(ctx);
        if (ctx?.kind === "node") {
          const prefix = ctx.nodeType === "image" ? "IMG" : "MDL";
          return `${prefix}${++n}`;
        }
        if (ctx?.kind === "connection") {
          return `LINE_${ctx.source}_${ctx.target}`;
        }
        return `tx-${++n}`;
      },
    });

    const a = core.nodes.create({ type: "image", x: 0, y: 0, width: 100, height: 100 });
    const b = core.nodes.create({ type: "model", x: 200, y: 0, width: 100, height: 100 });
    const edge = core.connections.create({ source: a.id, target: b.id });

    expect(a.id).toMatch(/^IMG\d+$/);
    expect(b.id).toMatch(/^MDL\d+$/);
    expect(edge.id).toBe(`LINE_${a.id}_${b.id}`);
    expect(seen).toContainEqual({ kind: "node", nodeType: "image" });
    expect(seen).toContainEqual({ kind: "node", nodeType: "model" });
    expect(seen).toContainEqual({ kind: "connection", source: a.id, target: b.id });
    expect(seen).toContainEqual({ kind: "transaction" });
  });
});
