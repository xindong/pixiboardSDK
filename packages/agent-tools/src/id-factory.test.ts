import { describe, expect, it } from "vitest";
import { BoardCore, NodeTypeRegistry, type NodeTypeDefinition } from "@pixi-board/core";
import { createBoardCapabilities } from "@pixi-board/capabilities";
import { createPixiBoardAgentTools } from "./index.ts";

const textDef: NodeTypeDefinition = {
  type: "text",
  version: 1,
  defaults: { text: "" },
  textContent: { source: "prop", key: "text" },
  validate: (value) => value ?? { text: "" },
  getBounds: (node) => ({ minX: node.x, minY: node.y, maxX: node.x + node.width, maxY: node.y + node.height }),
};

describe("agent-tools contextual idFactory", () => {
  it("uses core idFactory for ref nodes and connections in canvas.write", async () => {
    let seq = 0;
    const registry = new NodeTypeRegistry();
    registry.register(textDef);

    const core = new BoardCore({
      nodeTypes: registry,
      idFactory: (ctx) => {
        if (ctx?.kind === "node") return `TXT${++seq}`;
        if (ctx?.kind === "connection") return `LINE_${ctx.source}_${ctx.target}`;
        return `tx_${++seq}`;
      },
    });
    const capabilities = createBoardCapabilities(core);
    const tools = createPixiBoardAgentTools(capabilities, { nodeTypes: ["text"] });

    const res = await tools.call("canvas.write", {
      type: "create",
      nodes: [
        { type: "text", ref: "a", content: "first" },
        { type: "text", ref: "b", content: "second", near: { node: "a", side: "right" } },
      ],
      connections: [{ from: "a", to: "b" }],
    });

    expect(res.ok).toBe(true);
    if (res.ok) {
      const data = res.data as { nodes: Array<{ id: string }>; connections?: Array<{ id: string }> };
      expect(data.nodes.map((n) => n.id)).toEqual(["TXT1", "TXT2"]);
      expect(data.connections?.map((c) => c.id)).toEqual(["LINE_TXT1_TXT2"]);
    }
  });
});
