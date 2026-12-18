import { describe, expect, it, vi } from "vitest";
import { NodeTypeRegistry, rotatedRectBounds } from "@pixi-board/core";
import { ConnectionRenderLayer, PixiBoardRenderer } from "@pixi-board/renderer-pixi";
import { createPixiBoard, type ConnectionEdgeVisual, type ConnectionLayer } from "../src/index";
import { attachConnections } from "../src/connections";

function createWorkflowRegistry() {
  const registry = new NodeTypeRegistry();
  registry.register({
    type: "frame",
    version: 1,
    isContainer: true,
    containerPadding: { top: 36, right: 28, bottom: 28, left: 28 },
    defaults: {},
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

describe("workflow primitives in pixiboardjs", () => {
  it("prevents double-move when both container and child are selected, and moves descendants together", async () => {
    const board = await createPixiBoard({ headless: true, core: { nodeTypes: createWorkflowRegistry() } });
    await board.nodes.create({ id: "f1", type: "frame", x: 0, y: 0, width: 300, height: 220, props: {} });
    await board.nodes.create({ id: "c1", type: "card", parentId: "f1", x: 40, y: 50, width: 80, height: 60, props: {} });

    const move = board.transform.beginMove(["f1", "c1"])!;
    expect(move.nodeIds).toEqual(["f1", "c1"]);
    move.update({ x: 50, y: 30 });
    expect(board.nodes.get("f1")?.x).toBe(50);
    expect(board.nodes.get("f1")?.y).toBe(30);
    expect(board.nodes.get("c1")?.x).toBe(90);
    expect(board.nodes.get("c1")?.y).toBe(80);
    move.cancel();
    expect(board.nodes.get("f1")?.x).toBe(0);
    expect(board.nodes.get("c1")?.x).toBe(40);
    await board.destroy();
  });

  it("auto-expands parent container on child move, excludes parent from snap targets, and rolls back atomically", async () => {
    const board = await createPixiBoard({
      headless: true,
      snapping: { mode: "bounds", threshold: 10 },
      core: { nodeTypes: createWorkflowRegistry() },
    });
    await board.nodes.create({ id: "f1", type: "frame", x: 0, y: 0, width: 200, height: 200, props: {} });
    await board.nodes.create({ id: "c1", type: "card", parentId: "f1", x: 30, y: 40, width: 80, height: 60, props: {} });

    // Moving c1 near f1's right edge (200) must NOT snap to f1 itself.
    const move = board.transform.beginMove(["c1"])!;
    // c1 right edge = 30+80 + 86 = 196, within 10px of f1.maxX = 200.
    const res1 = move.update({ x: 86, y: 0 });
    expect(res1.guides).toHaveLength(0);
    expect(res1.delta.x).toBe(86);

    // Drag past container boundary: container expands in same coalesced transaction.
    move.update({ x: 250, y: 0 });
    const expanded = board.nodes.get("f1")!;
    expect(expanded.x + expanded.width).toBeGreaterThanOrEqual(30 + 250 + 80 + 28);
    move.commit();

    // Single undo restores both child position and container size.
    board.history.undo();
    expect(board.nodes.get("c1")?.x).toBe(30);
    expect(board.nodes.get("f1")?.width).toBe(200);

    // Cancel also restores container size atomically.
    const move2 = board.transform.beginMove(["c1"])!;
    move2.update({ x: 260, y: 0 });
    expect(board.nodes.get("f1")!.width).toBeGreaterThan(200);
    move2.cancel();
    expect(board.nodes.get("c1")?.x).toBe(30);
    expect(board.nodes.get("f1")?.width).toBe(200);
    await board.destroy();
  });

  it("keeps flat Pixi rendering with two-tier container zIndex ordering and supports zero-revision invalidateNode", async () => {
    const children: Array<{ zIndex?: number; id?: string }> = [];
    const world = {
      children,
      sortDirty: false,
      addChild(obj: { zIndex?: number }) { children.push(obj); },
      removeChild(obj: { zIndex?: number }) {
        const idx = children.indexOf(obj);
        if (idx >= 0) children.splice(idx, 1);
      },
      destroy() { children.length = 0; },
    };
    const app = { stage: { addChild() {}, removeChild() {} }, render: vi.fn(), destroy() {} };
    const updates = new Map<string, number>();

    const renderer = new PixiBoardRenderer({
      nodeTypes: createWorkflowRegistry(),
      applicationFactory: () => app as never,
      viewFactory: {
        createContainer: () => world as never,
        createRect: () => ({ zIndex: 0, destroy() {} }) as never,
      },
    });
    const customRenderer = {
      create(node: { id: string }) { return { displayObject: { zIndex: 0, id: node.id, destroy() {} }, state: {} }; },
      update(view: { displayObject: { zIndex?: number } }, node: { id: string }) {
        updates.set(node.id, (updates.get(node.id) ?? 0) + 1);
      },
      destroy() {},
    };
    renderer.registry.register("frame", customRenderer as never);
    renderer.registry.register("card", customRenderer as never);

    const board = await createPixiBoard({
      container: {} as Element,
      core: { nodeTypes: createWorkflowRegistry() },
      rendererFactory: () => renderer as never,
    });
    await board.ready;

    await board.nodes.create({ id: "f1", type: "frame", x: 0, y: 0, width: 300, height: 220, zIndex: 50, props: {} });
    await board.nodes.create({ id: "c1", type: "card", parentId: "f1", x: 30, y: 40, width: 80, height: 60, zIndex: 0, props: {} });
    // Flush async render queue
    await new Promise((r) => setTimeout(r, 10));

    // Flat world contains both container and child independently, with container below connection layer (-1_000_000) < child.
    expect(children).toHaveLength(2);
    const frameView = children.find((o) => o.id === "f1")!;
    const childView = children.find((o) => o.id === "c1")!;
    expect(frameView.zIndex!).toBeLessThan(-1_000_000);
    expect(childView.zIndex!).toBe(0);
    expect(children[0]).toBe(frameView);
    expect(children[1]).toBe(childView);

    // invalidateNode triggers renderer.update without touching document revision or history.
    const revBefore = board.document.getRevision();
    const updatesBefore = updates.get("c1") ?? 0;
    board.invalidateNode("c1");
    await new Promise((r) => setTimeout(r, 10));
    expect(updates.get("c1")).toBe(updatesBefore + 1);
    expect(board.document.getRevision()).toBe(revBefore);

    await board.destroy();
  });

  it("supports ephemeral per-edge visuals without touching document revision and respects reduced motion", () => {
    const invalidate = vi.fn();
    const origRaf = globalThis.requestAnimationFrame;
    const rafMock = vi.fn(() => 1);
    (globalThis as unknown as { requestAnimationFrame: typeof requestAnimationFrame }).requestAnimationFrame = rafMock as unknown as typeof requestAnimationFrame;

    try {
      const layer = new ConnectionRenderLayer(invalidate, () => {});
      layer.setReducedMotion(() => true);
      layer.upsert({ id: "e1", start: { x: 0, y: 0 }, end: { x: 200, y: 0 } });
      layer.setVisibleBounds({ minX: -100, minY: -100, maxX: 400, maxY: 400 });
      invalidate.mockClear();

      // Running edge under reducedMotion must not schedule animation frames.
      layer.setEdgeVisual("e1", { state: "running" });
      expect(invalidate).toHaveBeenCalledTimes(1);
      expect(rafMock).not.toHaveBeenCalled();

      // Enabling motion schedules rAF for visible running edge.
      layer.setReducedMotion(() => false);
      layer.setEdgeVisuals({ e1: { state: "running" } });
      expect(rafMock).toHaveBeenCalledTimes(1);

      // Clearing visuals resets and does not throw.
      layer.clearEdgeVisuals();
      layer.destroy();
    } finally {
      (globalThis as unknown as { requestAnimationFrame: typeof requestAnimationFrame }).requestAnimationFrame = origRaf;
    }
  });

  it("enforces canStartConnection, canConnect, defaultKind, and ephemeral edge visuals in attachConnections", async () => {
    const visuals = new Map<string, ConnectionEdgeVisual | undefined>();
    const fakeLayer: ConnectionLayer = {
      setEnabled() {},
      setSelected() {},
      setStyle() {},
      setVisibleBounds() {},
      upsert() {},
      remove() {},
      hitTest: () => undefined,
      setAnimation() {},
      setReducedMotion() {},
      setEdgeVisual: (id, visual) => { visuals.set(id, visual); },
      setEdgeVisuals: (map) => {
        const entries = map instanceof Map ? map.entries() : Object.entries(map);
        for (const [k, v] of entries) visuals.set(k, v);
      },
      clearEdgeVisuals: () => { visuals.clear(); },
      destroy() {},
    };

    const board = await createPixiBoard({
      container: {} as Element,
      core: { nodeTypes: createWorkflowRegistry() },
      rendererFactory: () => ({
        init: async () => {},
        rebuild: async () => {},
        apply: async () => "applied",
        createConnectionLayer: async () => fakeLayer,
        destroy: async () => {},
      }),
    });
    await board.ready;
    await board.nodes.create({ id: "f1", type: "frame", x: 0, y: 0, width: 400, height: 240, props: {} });
    await board.nodes.create({ id: "a", type: "card", parentId: "f1", x: 20, y: 40, width: 80, height: 60, props: {} });
    await board.nodes.create({ id: "b", type: "card", parentId: "f1", x: 160, y: 40, width: 80, height: 60, props: {} });
    await board.nodes.create({ id: "ext", type: "card", x: 500, y: 40, width: 80, height: 60, props: {} });

    // Minimal DOM stub for Node test environment.
    const listeners = new Map<string, Array<(e: unknown) => void>>();
    const makeEl = () => ({
      style: {} as Record<string, string>,
      scrollLeft: 0,
      scrollTop: 0,
      setAttribute() {},
      appendChild() {},
      remove() {},
      contains: () => true,
      closest: () => null,
      getBoundingClientRect: () => ({ left: 0, top: 0, right: 1000, bottom: 800 }),
      addEventListener(name: string, fn: (e: unknown) => void) {
        const list = listeners.get(name) ?? [];
        list.push(fn);
        listeners.set(name, list);
      },
      removeEventListener() {},
    });
    const origDocument = globalThis.document;
    const origWindow = globalThis.window;
    const origRaf = globalThis.requestAnimationFrame;
    const origCaf = globalThis.cancelAnimationFrame;
    const surface = makeEl();
    (globalThis as unknown as { document: unknown }).document = { createElement: () => makeEl() };
    (globalThis as unknown as { window: unknown }).window = { addEventListener() {}, removeEventListener() {} };
    (globalThis as unknown as { requestAnimationFrame: unknown }).requestAnimationFrame = () => 1;
    (globalThis as unknown as { cancelAnimationFrame: unknown }).cancelAnimationFrame = () => {};

    try {
      const controller = await attachConnections(board, {
        surface: surface as unknown as HTMLElement,
        enabled: true,
        persistSettings: false,
        canStartConnection: (id) => !board.nodes.isContainer(id),
        canConnect: (src, dst) => {
          const s = board.nodes.get(src);
          const d = board.nodes.get(dst);
          if (!s || !d || board.nodes.isContainer(d)) return { ok: false, reason: "container" };
          return s.parentId === d.parentId ? { ok: true } : { ok: false, reason: "cross-container" };
        },
        defaultKind: (src) => (board.nodes.get(src)?.parentId ? "data" : "reference"),
      });

      // Cross-container creation is rejected; same-container creation succeeds with kind="data".
      expect(controller.create("a", "ext")).toBeUndefined();
      expect(controller.create("a", "f1")).toBeUndefined();
      const created = controller.create("a", "b");
      expect(created?.kind).toBe("data");

      // Ephemeral edge visuals forward cleanly without changing revision.
      const revBefore = board.document.getRevision();
      controller.setEdgeVisual(created!.id, { state: "running" });
      expect(visuals.get(created!.id)?.state).toBe("running");
      expect(board.document.getRevision()).toBe(revBefore);

      // pasteWithin preserves edge kind.
      const copied = controller.copyWithin(["a", "b"]);
      await board.nodes.create({ id: "a2", type: "card", parentId: "f1", x: 20, y: 120, width: 80, height: 60, props: {} });
      await board.nodes.create({ id: "b2", type: "card", parentId: "f1", x: 160, y: 120, width: 80, height: 60, props: {} });
      controller.pasteWithin(copied, new Map([["a", "a2"], ["b", "b2"]]));
      const pasted = board.connections.list().find((e) => e.source === "a2" && e.target === "b2");
      expect(pasted?.kind).toBe("data");

      controller.destroy();
    } finally {
      (globalThis as unknown as { document: unknown }).document = origDocument;
      (globalThis as unknown as { window: unknown }).window = origWindow;
      (globalThis as unknown as { requestAnimationFrame: unknown }).requestAnimationFrame = origRaf;
      (globalThis as unknown as { cancelAnimationFrame: unknown }).cancelAnimationFrame = origCaf;
    }

    await board.destroy();
  });
});
