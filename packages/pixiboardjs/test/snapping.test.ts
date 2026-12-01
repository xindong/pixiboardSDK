import { afterEach, describe, expect, it } from "vitest";
import { NodeTypeRegistry, rotatedRectBounds, type NodeTypeDefinition } from "@pixi-board/core";
import { createPixiBoard, gridSizeAt, type PixiBoard, type SnappingOptions } from "../src/index";

type BoxProps = { label: string };
const box: NodeTypeDefinition<BoxProps> = {
  type: "box",
  version: 1,
  defaults: { label: "" },
  validate: (value) => ({ label: typeof (value as BoxProps)?.label === "string" ? (value as BoxProps).label : "" }),
  getBounds: rotatedRectBounds,
};

const boards: PixiBoard[] = [];
afterEach(async () => { await Promise.all(boards.splice(0).map((b) => b.destroy())); });

async function board(options: { snapping?: SnappingOptions; motion?: "system" | "full" | "reduce" } = {}): Promise<PixiBoard> {
  const nodeTypes = new NodeTypeRegistry();
  nodeTypes.register(box);
  let id = 0;
  const instance = await createPixiBoard({ headless: true, ...options, core: { nodeTypes, idFactory: () => `id-${++id}`, now: () => 1 } });
  await instance.ready;
  boards.push(instance);
  return instance;
}

const add = (b: PixiBoard, id: string, x: number, y: number, width = 100, height = 50, extra: Record<string, unknown> = {}) =>
  b.nodes.create<BoxProps>({ id, type: "box", x, y, width, height, props: { label: id }, ...extra } as never);
const at = (b: PixiBoard, id: string) => { const n = b.nodes.get(id)!; return { x: n.x, y: n.y, width: n.width, height: n.height }; };

describe("transform.beginMove", () => {
  it("moves the selection by the total delta and undoes as one step", async () => {
    const b = await board();
    await add(b, "a", 0, 0);
    await add(b, "b", 200, 0);
    b.selection.set(["a", "b"]);
    const move = b.transform.beginMove()!;
    expect(move.nodeIds).toEqual(["a", "b"]);
    move.update({ x: 10, y: 5 });
    move.update({ x: 30, y: 20 });
    move.commit();
    expect(at(b, "a")).toMatchObject({ x: 30, y: 20 });
    expect(at(b, "b")).toMatchObject({ x: 230, y: 20 });
    b.history.undo();
    expect(at(b, "a")).toMatchObject({ x: 0, y: 0 });
    expect(at(b, "b")).toMatchObject({ x: 200, y: 0 });
  });

  it("cancel restores the start positions", async () => {
    const b = await board();
    await add(b, "a", 0, 0);
    const move = b.transform.beginMove(["a"])!;
    move.update({ x: 40, y: 40 });
    move.cancel();
    expect(at(b, "a")).toMatchObject({ x: 0, y: 0 });
    expect(move.update({ x: 99, y: 99 }).delta).toEqual({ x: 0, y: 0 });
    expect(b.transform.active()).toBe(false);
  });

  it("skips locked nodes and returns undefined when nothing can move", async () => {
    const b = await board();
    await add(b, "a", 0, 0, 100, 50, { locked: true });
    expect(b.transform.beginMove(["a"])).toBeUndefined();
    expect(b.transform.beginMove([])).toBeUndefined();
  });

  it("does not snap by default", async () => {
    const b = await board();
    await add(b, "a", 0, 0);
    await add(b, "b", 300, 200);
    const result = b.transform.beginMove(["b"])!.update({ x: -297, y: 0 });
    expect(result).toEqual({ delta: { x: -297, y: 0 }, guides: [] });
  });
});

describe("snapping: bounds", () => {
  it("snaps the moving box to nearby edges, reports guides and clears them on commit", async () => {
    const b = await board({ snapping: { mode: "bounds" } });
    await add(b, "a", 0, 0);
    await add(b, "b", 300, 200);
    const events: number[] = [];
    b.on("snap:guides", (event) => events.push(event.guides.length));
    const move = b.transform.beginMove(["b"])!;
    const result = move.update({ x: -296, y: 0 }); // left edge 4 → 0
    expect(result.delta).toEqual({ x: -300, y: 0 });
    expect(result.guides).toContainEqual({ axis: "x", at: 0, from: 0, to: 250 });
    expect(at(b, "b").x).toBe(0);
    // Moving past the threshold releases the guide.
    expect(move.update({ x: -280, y: 0 }).delta).toEqual({ x: -280, y: 0 });
    move.commit();
    expect(events.at(-1)).toBe(0);
    expect(events.some((count) => count > 0)).toBe(true);
  });

  it("honours snap: false and a threshold in screen pixels", async () => {
    const b = await board({ snapping: { mode: "bounds", threshold: 6 } });
    await add(b, "a", 0, 0);
    await add(b, "b", 300, 200);
    const move = b.transform.beginMove(["b"])!;
    expect(move.update({ x: -296, y: 0 }, { snap: false }).delta).toEqual({ x: -296, y: 0 });
    b.viewport.set({ scale: 2, offset: { x: 0, y: 0 } }); // 6 screen px = 3 world units
    expect(move.update({ x: -296, y: 0 }).delta).toEqual({ x: -296, y: 0 });
    expect(move.update({ x: -298, y: 0 }).delta).toEqual({ x: -300, y: 0 });
    move.commit();
  });

  it("validates configuration", async () => {
    const b = await board();
    expect(() => b.snapping.configure({ mode: "magnet" as never })).toThrow(RangeError);
    expect(() => b.snapping.configure({ threshold: -1 })).toThrow(RangeError);
    expect(() => b.snapping.configure({ gridSize: 0 })).toThrow(RangeError);
    b.snapping.configure({ mode: "grid", threshold: 4 });
    expect(b.snapping.get()).toMatchObject({ mode: "grid", threshold: 4 });
  });
});

describe("snapping: grid", () => {
  it("rounds the top-left corner to the grid level shown at the current zoom", async () => {
    const b = await board({ snapping: { mode: "grid" } });
    await add(b, "a", 0, 0);
    const move = b.transform.beginMove(["a"])!;
    const step = gridSizeAt(1);
    expect(move.update({ x: 13, y: 31 }).delta).toEqual({ x: Math.round(13 / step) * step, y: Math.round(31 / step) * step });
    move.commit();
  });

  it("accepts a fixed grid size", async () => {
    const b = await board({ snapping: { mode: "grid", gridSize: 50 } });
    await add(b, "a", 0, 0);
    expect(b.transform.beginMove(["a"])!.update({ x: 30, y: 70 }).delta).toEqual({ x: 50, y: 50 });
  });
});

describe("snapping: resize", () => {
  it("snaps the dragged edge of a free resize", async () => {
    const b = await board({ snapping: { mode: "bounds" } });
    await add(b, "a", 0, 0, 100, 50);
    await add(b, "b", 0, 200, 50, 50);
    b.selection.set(["b"]);
    const session = b.transform.begin("e")!;
    session.update({ x: 47, y: 0 }, { preserveAspectRatio: false }); // right edge 97 → 100
    session.commit();
    expect(at(b, "b")).toMatchObject({ x: 0, width: 100 });
  });

  it("keeps the aspect ratio exact when a corner snaps", async () => {
    const b = await board({ snapping: { mode: "bounds" } });
    await add(b, "a", 0, 0, 200, 50);
    await add(b, "b", 0, 200, 100, 50);
    b.selection.set(["b"]);
    const session = b.transform.begin("se")!;
    session.update({ x: 97, y: 48 }, { preserveAspectRatio: true }); // width 197 → snaps to 200
    session.commit();
    const result = at(b, "b");
    expect(result.width).toBe(200);
    expect(result.height).toBe(100);
  });

  it("does not snap a rotated node or when snap is false", async () => {
    const b = await board({ snapping: { mode: "bounds" } });
    await add(b, "a", 0, 0, 100, 50);
    await add(b, "b", 0, 200, 50, 50, { rotation: 0.3 });
    b.selection.set(["b"]);
    const rotated = b.transform.begin("e")!;
    rotated.update({ x: 47, y: 0 }, { preserveAspectRatio: false });
    rotated.cancel();
    b.nodes.update("b", { rotation: 0 });
    const bypass = b.transform.begin("e")!;
    bypass.update({ x: 47, y: 0 }, { preserveAspectRatio: false, snap: false });
    bypass.commit();
    expect(at(b, "b").width).toBe(97);
  });
});

describe("board.motion", () => {
  it("defaults to the system setting and can be overridden", async () => {
    const b = await board();
    expect(b.motion.get()).toBe("system");
    const changes: boolean[] = [];
    b.motion.onChange((event) => changes.push(event.reduced));
    b.motion.set("reduce");
    expect(b.motion.reduced()).toBe(true);
    b.motion.set("reduce");
    b.motion.set("full");
    expect(b.motion.reduced()).toBe(false);
    expect(changes).toEqual([true, false]);
    expect(() => b.motion.set("slow" as never)).toThrow(RangeError);
  });

  it("jumps the viewport immediately when motion is reduced", async () => {
    const b = await board({ motion: "reduce" });
    const animation = b.viewport.animateTo({ scale: 2, offset: { x: 10, y: 20 } }, { duration: 1000 });
    expect(await animation.finished).toBe("completed");
    expect(b.viewport.get()).toEqual({ scale: 2, offset: { x: 10, y: 20 } });
  });
});
