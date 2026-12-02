import { describe, expect, it } from "vitest";
import { NodeTypeRegistry, NodeValidationError, resolveTextContent, rotatedRectBounds, type NodeTypeDefinition } from "../src";

const base = (extra: Partial<NodeTypeDefinition> = {}): NodeTypeDefinition => ({
  type: "demo.doc",
  version: 1,
  validate: (value) => (value ?? {}) as never,
  getBounds: rotatedRectBounds,
  ...extra,
});

describe("node content declarations (ADR 0021)", () => {
  it("keeps textContent and assetKinds on the registered definition, frozen", () => {
    const registry = new NodeTypeRegistry();
    registry.register(base({ textContent: { source: "asset" }, assetKinds: ["markdown"] }));
    const definition = registry.require("demo.doc");
    expect(definition.textContent).toEqual({ source: "asset" });
    expect(definition.assetKinds).toEqual(["markdown"]);
    expect(Object.isFrozen(definition.textContent)).toBe(true);
    expect(Object.isFrozen(definition.assetKinds)).toBe(true);
  });

  it("rejects malformed declarations", () => {
    const registry = new NodeTypeRegistry();
    expect(() => registry.register(base({ textContent: { source: "prop", key: " " } }))).toThrow(NodeValidationError);
    expect(() => registry.register(base({ textContent: { source: "asset", role: "preview" as never } }))).toThrow(NodeValidationError);
    expect(() => registry.register(base({ textContent: { source: "file" } as never }))).toThrow(NodeValidationError);
    expect(() => registry.register(base({ assetKinds: ["image", ""] }))).toThrow(NodeValidationError);
  });

  it("resolves text content: declared first, then the text-type convention", () => {
    expect(resolveTextContent("demo.doc", base({ textContent: { source: "prop", key: "body" } }))).toEqual({ source: "prop", key: "body" });
    expect(resolveTextContent("text", undefined)).toEqual({ source: "prop", key: "text" });
    expect(resolveTextContent("text", base({ type: "text", textContent: { source: "asset" } }))).toEqual({ source: "asset" });
    expect(resolveTextContent("image", undefined)).toBeUndefined();
  });
});
