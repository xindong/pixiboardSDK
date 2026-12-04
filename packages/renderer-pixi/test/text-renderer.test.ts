import { describe, expect, it, vi } from "vitest";
import type { BoardDocument, BoardNode } from "@pixi-board/core";
import { PixiBoardRenderer } from "../src/index";

function makeGraphics() {
  const ops: Array<{ op: string; args: unknown[] }> = [];
  const g: any = {
    visible: true,
    ops,
    clear() { ops.length = 0; return g; },
    rect(...args: unknown[]) { ops.push({ op: "rect", args }); return g; },
    roundRect(...args: unknown[]) { ops.push({ op: "roundRect", args }); return g; },
    fill(...args: unknown[]) { ops.push({ op: "fill", args }); return g; },
    stroke(...args: unknown[]) { ops.push({ op: "stroke", args }); return g; },
    destroy: vi.fn(),
  };
  return g;
}

function makeFake() {
  const stage: any = {
    children: [],
    addChild(child: any) { this.children.push(child); },
    removeChild(child: any) { this.children = this.children.filter((x: any) => x !== child); },
  };
  const app: any = {
    stage,
    init: vi.fn(async () => {}),
    destroy: vi.fn(),
    render: vi.fn(),
    ticker: { add: vi.fn(), remove: vi.fn(), start: vi.fn(), stop: vi.fn() },
  };
  const factory: any = {
    createContainer: () => ({
      children: [],
      addChild(child: any) { this.children.push(child); },
      removeChild(child: any) { this.children = this.children.filter((x: any) => x !== child); },
      destroy: vi.fn(),
    }),
    createGraphics: () => makeGraphics(),
    createRect: () => ({ destroy: vi.fn() }),
    createText: (text: string, style?: Record<string, unknown>) => ({
      text,
      style,
      visible: true,
      x: 0,
      y: 0,
      resolution: 1,
      destroy: vi.fn(),
    }),
  };
  return { app, factory };
}

const doc = (nodes: BoardNode[], revision = 1): BoardDocument => ({ schemaVersion: 1, revision, nodes, assets: [] });

describe("built-in Pixi native sticky note & text renderer (ADR 0022)", () => {
  it("draws rounded sticky-note backdrop, auto-fits font size, and upgrades resolution on zoom", async () => {
    const { app, factory } = makeFake();
    const renderer = new PixiBoardRenderer({ applicationFactory: () => app, viewFactory: factory });
    await renderer.init();
    const note: BoardNode = {
      id: "sticky-1",
      type: "text",
      typeVersion: 1,
      x: 10,
      y: 20,
      width: 260,
      height: 220,
      rotation: 0,
      zIndex: 1,
      props: { text: "核心结论", variant: "note", tone: "yellow", autoFit: true },
    };

    await renderer.rebuild(doc([note]));
    const view = renderer.activeViews.get("sticky-1") as any;
    expect(view.state.bg.ops.some((entry: any) => entry.op === "roundRect")).toBe(true);
    expect(view.state.text.style.fontSize).toBe(44);
    expect(view.state.text.y).toBeGreaterThan(20);
    expect(view.state.text.resolution).toBe(1);
    expect(view.state.skeleton.visible).toBe(false);

    // Zooming in past the 2x and 4x LOD tiers upgrades Pixi.Text resolution cleanly.
    await renderer.setVisibleBounds({ minX: 0, minY: 0, maxX: 500, maxY: 500 }, 2.5);
    expect(view.state.text.resolution).toBe(3);

    await renderer.setVisibleBounds({ minX: 0, minY: 0, maxX: 500, maxY: 500 }, 4.5);
    expect(view.state.text.resolution).toBe(4);

    // Zooming far out swaps text glyphs for semantic skeleton bars to avoid noisy sub-pixel text.
    await renderer.setVisibleBounds({ minX: 0, minY: 0, maxX: 5000, maxY: 5000 }, 0.08);
    expect(view.state.text.visible).toBe(false);
    expect(view.state.skeleton.visible).toBe(true);
    expect(view.state.skeleton.ops.length).toBeGreaterThan(0);

    await renderer.destroy();
  });

  it("hides only the text layer while editing so the sticky backdrop stays intact", async () => {
    const { app, factory } = makeFake();
    const renderer = new PixiBoardRenderer({ applicationFactory: () => app, viewFactory: factory });
    await renderer.init();
    await renderer.rebuild(doc([{
      id: "sticky-edit",
      type: "text",
      typeVersion: 1,
      x: 0,
      y: 0,
      width: 260,
      height: 220,
      rotation: 0,
      zIndex: 0,
      props: { text: "编辑中", variant: "note", tone: "blue", autoFit: true },
    }]));

    const view = renderer.activeViews.get("sticky-edit") as any;
    expect(view.state.text.visible).toBe(true);
    expect(view.state.bg.visible).toBe(true);

    renderer.setEditingTextNode("sticky-edit");
    expect(view.state.text.visible).toBe(false);
    expect(view.state.bg.visible).toBe(true);

    renderer.setEditingTextNode(undefined);
    expect(view.state.text.visible).toBe(true);

    await renderer.destroy();
  });

  it("re-themes visible sticky notes on setTextTheme without mutating document props", async () => {
    const { app, factory } = makeFake();
    const renderer = new PixiBoardRenderer({ applicationFactory: () => app, viewFactory: factory });
    await renderer.init();
    await renderer.rebuild(doc([{
      id: "sticky-theme",
      type: "text",
      typeVersion: 1,
      x: 0,
      y: 0,
      width: 260,
      height: 220,
      rotation: 0,
      zIndex: 0,
      props: { text: "主题适配", variant: "note", tone: "yellow" },
    }]));

    const view = renderer.activeViews.get("sticky-theme") as any;
    expect(view.state.text.style.fill).toBe("#1F2937");

    renderer.setTextTheme(() => ({
      background: "#2B2616",
      border: "#F59E0B66",
      text: "#FDE68A",
      skeleton: "#F59E0B55",
    }));
    expect(view.state.text.style.fill).toBe("#FDE68A");

    await renderer.destroy();
  });
});
