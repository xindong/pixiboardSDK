import { describe, expect, it } from "vitest";
import { arrangeGroup, estimateTextSize, placeGroup, placeNear, rectsOverlap, TEXT_DEFAULTS, type LayoutRect } from "../src";

describe("estimateTextSize", () => {
  it("fits short text on one line and grows with content", () => {
    const short = estimateTextSize("短"), longer = estimateTextSize("变体一");
    expect(short.height).toBe(longer.height);
    expect(longer.width).toBeGreaterThan(short.width);
  });
  it("wraps at the maximum width", () => {
    const many = estimateTextSize("word ".repeat(80));
    expect(many.width).toBeLessThanOrEqual(TEXT_DEFAULTS.maxWidth);
    expect(many.height).toBeGreaterThan(estimateTextSize("a").height * 2);
  });
  it("counts explicit line breaks and honours a fixed width", () => {
    expect(estimateTextSize("一\n二\n三").height).toBe(estimateTextSize("一").height * 3);
    expect(estimateTextSize("x", { width: 200 }).width).toBe(200);
  });
});

describe("placeNear", () => {
  const anchor: LayoutRect = { x: 0, y: 0, width: 100, height: 100 };
  it("places beside the anchor, top aligned", () => {
    expect(placeNear({ width: 50, height: 50 }, anchor, "right", [])).toMatchObject({ x: 140, y: 0 });
  });
  it("keeps moving along the side when the spot is taken", () => {
    const blocker: LayoutRect = { x: 140, y: 0, width: 50, height: 50 };
    const r = placeNear({ width: 50, height: 50 }, anchor, "right", [anchor, blocker]);
    expect(rectsOverlap(r, blocker)).toBe(false);
    expect(r.x).toBe(140);
  });
});

describe("arrangeGroup", () => {
  const items = ["a", "b", "c"].map((id) => ({ id, width: 100, height: 40 }));
  it("layers connected items with sources on the left", () => {
    const out = arrangeGroup(items, [{ source: "a", target: "b" }, { source: "a", target: "c" }]);
    expect(out.get("a")!.x).toBeLessThan(out.get("b")!.x);
    expect(out.get("b")!.x).toBe(out.get("c")!.x);
  });
  it("puts a few unconnected items in one row, or one column when stacked", () => {
    expect(new Set([...arrangeGroup(items, []).values()].map((p) => p.y)).size).toBe(1);
    expect(new Set([...arrangeGroup(items, [], { stack: true }).values()].map((p) => p.x)).size).toBe(1);
  });
  it("survives cycles", () => {
    const out = arrangeGroup(items, [{ source: "a", target: "b" }, { source: "b", target: "a" }]);
    expect(out.size).toBe(3);
  });
});

describe("placeGroup", () => {
  it("uses the origin on an empty board", () => {
    expect(placeGroup({ width: 100, height: 100 }, undefined, [])).toEqual({ x: 0, y: 0 });
  });
  it("goes right of existing content without overlapping", () => {
    const existing: LayoutRect[] = [{ x: 0, y: 0, width: 200, height: 200 }];
    const p = placeGroup({ width: 100, height: 100 }, undefined, existing);
    expect(p.x).toBeGreaterThan(200);
    expect(rectsOverlap({ ...p, width: 100, height: 100 }, existing[0])).toBe(false);
  });
  it("centres beside an anchor", () => {
    const anchor: LayoutRect = { x: 0, y: 0, width: 100, height: 200 };
    expect(placeGroup({ width: 50, height: 100 }, anchor, [anchor]).y).toBe(50);
  });
});

describe("layout inputs", () => {
  it("ignores x/y carried on a size object", () => {
    const anchor: LayoutRect = { x: 0, y: 0, width: 100, height: 50 };
    const sizeWithPosition = { x: 0, y: 0, width: 100, height: 50 };
    expect(placeNear(sizeWithPosition, anchor, "below", [anchor])).toMatchObject({ x: 0, y: 118 });
    expect(placeGroup(sizeWithPosition, anchor, [anchor])).toMatchObject({ x: 220 });
  });
});
