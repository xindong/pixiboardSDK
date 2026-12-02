import { describe, expect, it } from "vitest";
import { BoardCore, NodeTypeRegistry, type BoardNode, type NodeTypeDefinition } from "@pixi-board/core";
import { createBoardCapabilities, type AssetImportService, type BoardCapabilityServices } from "@pixi-board/capabilities";
import { applyEdits, buildCanvasContext, createCanvasSchemas, createPixiBoardAgentTools, formatCanvasMap, selectMapNodes, type CanvasMapOutput, type CanvasOutput } from "./index.ts";

// ADR 0021: text map, canvas context, text edits and host-declared schema options.
const def = (type: string, extra: Partial<NodeTypeDefinition> = {}): NodeTypeDefinition => ({
  type, version: 1, defaults: {}, validate: (value) => (value ?? {}) as Record<string, never>,
  getBounds: (n) => ({ minX: n.x, minY: n.y, maxX: n.x + n.width, maxY: n.y + n.height }), ...extra,
});
const node = (id: string, x: number, y: number, extra: Partial<BoardNode> = {}): BoardNode => ({
  id, type: "text", typeVersion: 1, x, y, width: 100, height: 50, rotation: 0, zIndex: 0, props: {}, ...extra,
});

function setup(services: BoardCapabilityServices = {}, options: Parameters<typeof createPixiBoardAgentTools>[1] = {}) {
  const registry = new NodeTypeRegistry();
  registry.register(def("text"));
  registry.register(def("image", { assetKinds: ["image"] }));
  registry.register(def("markdown", { textContent: { source: "asset" }, assetKinds: ["markdown"] }));
  let n = 0;
  const core = new BoardCore({ nodeTypes: registry, idFactory: () => `id-${++n}`, now: () => 1 });
  const tools = createPixiBoardAgentTools(createBoardCapabilities(core, services), options);
  const call = async <T = CanvasOutput>(name: "canvas.read" | "canvas.write", input: unknown) => {
    const result = await tools.call(name, input);
    if (!result.ok) throw Object.assign(new Error(result.error.message), result.error);
    return result.data as T;
  };
  const fail = async (name: "canvas.read" | "canvas.write", input: unknown) => {
    const result = await tools.call(name, input);
    expect(result.ok).toBe(false);
    return (result as { error: { code: string; message: string; details?: Record<string, unknown> } }).error;
  };
  return { core, tools, call, fail };
}

describe("canvas map", () => {
  const nodes = [
    node("a", 0, 0, { name: "Question" }),
    node("b", 200, 0, { props: { text: "First answer\nwith two lines" } }),
    node("c", 200, 100, { props: { text: "Second | answer" } }),
    node("d", 1000, 1000, { type: "image", name: "far.png", visible: false }),
  ];
  const connections = [{ source: "a", target: "b" }, { source: "a", target: "c" }];

  it("lists every node on one line, with groups and connections", () => {
    const map = formatCanvasMap({ revision: 7, nodes, connections });
    expect(map.complete).toBe(true);
    expect(map.text).toContain("Canvas · revision 7 · 4 nodes (text 3, image 1)");
    expect(map.text).toContain("a | text | Question | 0,0 100×50");
    expect(map.text).toContain("b | text | First answer with two li | 200,0 100×50");
    expect(map.text).toContain("c | text | Second / answer | 200,100 100×50");
    expect(map.text).toContain("d | image | far.png | 1000,1000 100×50 | hidden");
    expect(map.text).toContain("group 1: a, b, c");
    expect(map.text).toContain("a→b  a→c");
    expect(map.text).not.toContain("Not everything is listed");
  });

  it("speaks Chinese when asked", () => {
    const map = formatCanvasMap({ revision: 7, nodes, connections, locale: "zh-CN" });
    expect(map.text).toContain("画布 · 第 7 版 · 共 4 个节点（text 3、image 1）");
    expect(map.text).toContain("a｜text｜Question｜0,0 100×50");
    expect(map.text).toContain("组 1：a、b、c");
  });

  it("stays within the budget, keeps only connections between listed nodes, and says how to read more", () => {
    const many = Array.from({ length: 400 }, (_, i) => node(`n${i}`, (i % 20) * 120, Math.floor(i / 20) * 80, { name: `node number ${i}` }));
    const edges = many.slice(1).map((item, i) => ({ source: many[i]!.id, target: item.id }));
    const map = formatCanvasMap({ revision: 1, nodes: many, connections: edges, budget: 3000 });
    expect(map.text.length).toBeLessThanOrEqual(3000);
    expect(map.complete).toBe(false);
    expect(map.listedIds.length).toBeGreaterThan(10);
    expect(map.listedIds.length).toBeLessThan(400);
    expect(map.text).toContain('Read more with {type:"map", focus:[ids]}');
    const listed = new Set(map.listedIds);
    for (const [, from, to] of map.text.matchAll(/(n\d+)→(n\d+)/g)) expect(listed.has(from!) && listed.has(to!)).toBe(true);
  });

  it("selects around a focus: the focus, connected nodes, the viewport, then the nearest", () => {
    const board = [node("f", 0, 0), node("linked", 5000, 5000), node("seen", 3000, 0), node("near", 150, 0), node("far", 9000, 9000)];
    const picked = selectMapNodes({ nodes: board, connections: [{ source: "linked", target: "f" }], focus: ["f"], viewport: { x: 2900, y: -10, width: 300, height: 100 }, nearest: 1 });
    expect(picked.scope).toBe("focus");
    expect(picked.nodes.map((item) => item.id)).toEqual(["f", "linked", "seen", "near"]);
    const area = selectMapNodes({ nodes: board, connections: [], area: { x: -10, y: -10, width: 300, height: 100 } });
    expect(area.nodes.map((item) => item.id)).toEqual(["f", "near"]);
  });
});

describe("canvas context", () => {
  it("puts host sections, selected nodes with annotations and full text, then the rest", () => {
    const board = [node("s", 0, 0, { props: { text: "The full selected text" } }), node("m", 300, 0, { type: "markdown", name: "notes.md" }), node("o", 0, 300, { name: "other" })];
    const context = buildCanvasContext({
      revision: 3, nodes: board, connections: [{ source: "s", target: "o" }], selection: ["s", "m"],
      textContent: (type) => (type === "markdown" ? { source: "asset" } : type === "text" ? { source: "prop", key: "text" } : undefined),
      readText: (item) => (item.id === "m" ? "# Notes\nbody" : undefined),
      annotate: (item) => (item.id === "m" ? ["file: /tmp/notes.md"] : []),
      sections: [{ title: "Rules", text: "Write once." }, { title: "Preferences", text: "Be brief.", placement: "end" }],
    });
    const text = context.text;
    expect(context.complete).toBe(true);
    const order = ["Canvas · revision 3", "## Rules", "## Selected nodes (2)", "## Other nodes", "## Preferences"].map((part) => text.indexOf(part));
    expect(order.every((index) => index >= 0)).toBe(true);
    expect([...order].sort((x, y) => x - y)).toEqual(order);
    expect(text).toContain("The full selected text");
    expect(text).toContain("  file: /tmp/notes.md");
    expect(text).toContain("    # Notes\n    body");
    expect(text).toContain("o | text | other | 0,300 100×50");
    expect(text).toContain("s→o");
    expect(context.listedIds).toEqual(["s", "m", "o"]);
  });

  it("shares the text budget and marks what was cut", () => {
    const long = "x".repeat(5000);
    const board = [node("short", 0, 0, { props: { text: "short text" } }), node("long", 200, 0, { props: { text: long } })];
    const context = buildCanvasContext({ revision: 1, nodes: board, connections: [], selection: ["short", "long"], textBudget: 1000 });
    expect(context.truncated).toEqual(["long"]);
    expect(context.complete).toBe(false);
    expect(context.text).toContain("short text");
    expect(context.text).toContain("[truncated — 5000 characters in total");
  });

  it("lists a large board around the selection and stays within the budget", () => {
    const many = Array.from({ length: 300 }, (_, i) => node(`n${i}`, (i % 20) * 120, Math.floor(i / 20) * 80, { name: `node ${i}` }));
    const context = buildCanvasContext({ revision: 1, nodes: many, connections: [{ source: "n150", target: "n299" }], selection: ["n150"], budget: 4000 });
    expect(context.text.length).toBeLessThanOrEqual(4000);
    expect(context.listedIds[0]).toBe("n150");
    expect(context.listedIds[1]).toBe("n299");
    expect(context.complete).toBe(false);
  });
});

describe("map read tool", () => {
  it("reads a text map, centred on a focus when asked", async () => {
    const { call, fail } = setup();
    await call("canvas.write", { type: "create", nodes: [{ ref: "q", type: "text", content: "Question" }, { ref: "a", type: "text", content: "Answer" }], connections: [{ from: "q", to: "a" }] });
    const map = await call<CanvasMapOutput>("canvas.read", { type: "map" });
    expect(map).toMatchObject({ type: "map", complete: true });
    expect(map.map).toContain("| text | Question |");
    expect(map.map).toMatch(/group 1: /);
    const error = await fail("canvas.read", { type: "map", focus: ["missing"] });
    expect(error).toMatchObject({ code: "NODE_NOT_FOUND", details: { path: "focus[0]" } });
    expect((await fail("canvas.read", { type: "map", budget: 10 })).details).toMatchObject({ path: "budget" });
  });

  it("serves only the reads a host declares", async () => {
    const { tools, fail } = setup({}, { reads: ["map", "nodes"] });
    const branches = (tools.schemas["canvas.read"] as { oneOf: Array<{ properties: { type: { const: string } } }> }).oneOf.map((branch) => branch.properties.type.const);
    expect(branches).toEqual(["map", "nodes"]);
    expect(await fail("canvas.read", { type: "overview" })).toMatchObject({ code: "INVALID_INPUT", details: { available: ["map", "nodes"] } });
  });
});

describe("text edits", () => {
  it("edits a text node in place", async () => {
    const { core, call } = setup();
    await call("canvas.write", { type: "create", nodes: [{ id: "t", type: "text", content: "The quick brown fox" }] });
    await call("canvas.write", { type: "update", nodes: [{ id: "t", edits: [{ old: "quick", new: "slow" }, { old: "fox", new: "dog" }] }] });
    expect(core.nodes.get("t")?.props).toMatchObject({ text: "The slow brown dog" });
  });

  it("explains a missing or ambiguous edit and changes nothing", async () => {
    const { core, call, fail } = setup();
    await call("canvas.write", { type: "create", nodes: [{ id: "t", type: "text", content: "alpha beta alpha gamma" }] });
    const before = core.document.toJSON();
    const missing = await fail("canvas.write", { type: "update", nodes: [{ id: "t", edits: [{ old: "alpha betx", new: "z" }] }] });
    expect(missing).toMatchObject({ code: "INVALID_INPUT", details: { path: "nodes[0].edits[0].old", occurrences: 0 } });
    expect(String(missing.details?.nearest)).toContain("alpha");
    const twice = await fail("canvas.write", { type: "update", nodes: [{ id: "t", edits: [{ old: "alpha", new: "z" }] }] });
    expect(twice).toMatchObject({ details: { occurrences: 2 } });
    expect(core.document.toJSON()).toEqual(before);
    await call("canvas.write", { type: "update", nodes: [{ id: "t", edits: [{ old: "alpha", new: "z", replaceAll: true }] }] });
    expect(core.nodes.get("t")?.props).toMatchObject({ text: "z beta z gamma" });
  });

  it("edits a file-backed text through the host and reports the replaced file", async () => {
    let version = 0;
    const bodies = new Map([["md-0", "# Title\nOld line\n"]]);
    const importAsset: AssetImportService = ({ source }) => {
      const id = `md-${++version}`;
      bodies.set(id, source.type === "content" ? source.content : "");
      return { asset: { id, kind: "markdown", mimeType: source.mimeType ?? "text/markdown", name: source.fileName ?? "doc.md" } };
    };
    const { core, call } = setup({ import: importAsset, readText: ({ assetId }) => bodies.get(assetId)! });
    core.assets.upsert({ id: "md-0", kind: "markdown", mimeType: "text/markdown", name: "doc.md" });
    core.nodes.create({ id: "doc", type: "markdown", x: 10, y: 20, width: 300, height: 400, assetRefs: { primary: { assetId: "md-0", variant: "original" } } });
    const result = await call("canvas.write", { type: "update", nodes: [{ id: "doc", edits: [{ old: "Old line", new: "New line" }] }] });
    expect(result.replaced).toEqual([{ id: "doc", from: "md-0", to: "md-1" }]);
    expect(bodies.get("md-1")).toBe("# Title\nNew line\n");
    expect(core.nodes.get("doc")).toMatchObject({ x: 10, y: 20, width: 300 });
  });

  it("says what to do when a host cannot read file text, or a node has no text", async () => {
    const { core, call, fail } = setup();
    core.assets.upsert({ id: "md-0", kind: "markdown" });
    core.nodes.create({ id: "doc", type: "markdown", x: 0, y: 0, width: 10, height: 10, assetRefs: { primary: { assetId: "md-0", variant: "original" } } });
    core.nodes.create({ id: "pic", type: "image", x: 0, y: 0, width: 10, height: 10 });
    expect(await fail("canvas.write", { type: "update", nodes: [{ id: "doc", edits: [{ old: "a", new: "b" }] }] })).toMatchObject({ code: "CAPABILITY_UNAVAILABLE" });
    expect(await fail("canvas.write", { type: "update", nodes: [{ id: "pic", edits: [{ old: "a", new: "b" }] }] })).toMatchObject({ code: "INVALID_INPUT", details: { path: "nodes[0].edits" } });
    await call("canvas.write", { type: "create", nodes: [{ id: "t", type: "text", content: "x" }] });
    expect(await fail("canvas.write", { type: "update", nodes: [{ id: "t", content: "y", edits: [{ old: "x", new: "z" }] }] })).toMatchObject({ details: { path: "nodes[0].edits" } });
  });

  it("applyEdits is usable on its own", () => {
    expect(applyEdits("a-b-c", [{ old: "-", new: "+", replaceAll: true }])).toBe("a+b+c");
    expect(() => applyEdits("abc", [])).toThrow();
  });
});

describe("host-declared sources", () => {
  it("drops undeclared sources from the schema and rejects them at runtime", async () => {
    const schema = createCanvasSchemas({ sources: { file: false } });
    const json = JSON.stringify(schema["canvas.write"]);
    expect(json).not.toContain('"const":"file"');
    expect(json).not.toContain('"path"');
    expect(json).not.toContain('"rootPath"');
    const { fail } = setup({}, { sources: { file: false } });
    const error = await fail("canvas.write", { type: "create", nodes: [{ type: "image", source: { type: "file", path: "/tmp/a.png" } }] });
    expect(error).toMatchObject({ code: "INVALID_INPUT", details: { path: "nodes[0].source.type", available: ["content", "url"] } });
  });

  it("lets a host say what a file path means", () => {
    const json = JSON.stringify(createCanvasSchemas({ sources: { file: { description: "Path relative to the task working directory" } } })["canvas.write"]);
    expect(json).toContain("Path relative to the task working directory");
  });

  it("keeps the default schema's sources and adds map and edits", () => {
    const read = JSON.stringify(createCanvasSchemas()["canvas.read"]);
    const write = JSON.stringify(createCanvasSchemas()["canvas.write"]);
    for (const type of ["overview", "map", "nodes", "assets", "preview"]) expect(read).toContain(`"const":"${type}"`);
    for (const type of ["content", "file", "url"]) expect(write).toContain(`"const":"${type}"`);
    expect(write).toContain('"edits"');
  });
});
