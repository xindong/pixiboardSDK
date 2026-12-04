import { describe, expect, it } from "vitest";
import {
  createTextNodeDefinition,
  layoutTextNode,
  NodeTypeRegistry,
  resolveResize,
  resolveTextVariant,
  TEXT_NOTE_DEFAULTS,
  wrapTextLines,
  type BoardNode,
  type TextNodeProps,
} from "../src";

const makeNode = (overrides: Partial<BoardNode<TextNodeProps>> = {}): BoardNode<TextNodeProps> => ({
  id: "note-1",
  type: "text",
  typeVersion: 1,
  x: 0,
  y: 0,
  width: 260,
  height: 220,
  rotation: 0,
  zIndex: 0,
  props: { text: "短结论", variant: "note", tone: "yellow", align: "left", autoFit: true },
  ...overrides,
});

describe("text-node layout and auto-fit (ADR 0022)", () => {
  it("wraps CJK by character while keeping English words intact", () => {
    const font = { fontSize: 20, fontFamily: "sans-serif", fontWeight: "normal", fontStyle: "normal" };
    const result = wrapTextLines("Hello world 你好世界测试换行", 130, font);
    expect(result.hardBroken).toBe(false);
    expect(result.lines.join("")).not.toContain("worl\nd");
    expect(result.lines[0]).toContain("Hello");
    expect(result.lines.length).toBeGreaterThan(1);
  });

  it("hard-breaks a single overlong word without overflowing maxWidth", () => {
    const font = { fontSize: 20, fontFamily: "sans-serif", fontWeight: "normal", fontStyle: "normal" };
    const result = wrapTextLines("supercalifragilisticexpialidocious", 120, font);
    expect(result.hardBroken).toBe(true);
    expect(result.lines.length).toBeGreaterThan(1);
    expect(result.maxLineWidth).toBeLessThanOrEqual(120);
  });

  it("auto-fits short sticky notes to large font size and shrinks gracefully as text grows", () => {
    const shortLayout = layoutTextNode({ text: "核心结论", variant: "note", autoFit: true }, { width: 260, height: 220 });
    const mediumLayout = layoutTextNode(
      { text: "这是一段中等长度的便签内容，用来验证自动字号会随着文字增多平滑降档。", variant: "note", autoFit: true },
      { width: 260, height: 220 },
    );
    const longLayout = layoutTextNode(
      { text: "这是一段很长的便签文字，".repeat(16), variant: "note", autoFit: true },
      { width: 260, height: 220 },
    );

    expect(shortLayout.fontSize).toBe(TEXT_NOTE_DEFAULTS.autoFitSizes[0]);
    expect(shortLayout.textY).toBeGreaterThan(shortLayout.padding); // vertically centred when short
    expect(mediumLayout.fontSize).toBeLessThan(shortLayout.fontSize);
    expect(longLayout.fontSize).toBe(TEXT_NOTE_DEFAULTS.autoFitSizes[TEXT_NOTE_DEFAULTS.autoFitSizes.length - 1]);
    expect(longLayout.requiredHeight).toBeGreaterThan(220); // expands height instead of shrinking below readable floor
  });

  it("keeps legacy plain text nodes without variant/tone compatible", () => {
    expect(resolveTextVariant({ text: "legacy", style: { fontSize: 16 } })).toBe("plain");
    expect(resolveTextVariant({ text: "note", tone: "blue" })).toBe("note");
    const layout = layoutTextNode({ text: "legacy", style: { fontSize: 16 } }, { width: 180, height: 48 });
    expect(layout.variant).toBe("plain");
    expect(layout.fontSize).toBe(16);
    expect(layout.padding).toBe(0);
    expect(layout.textY).toBe(0);
  });

  it("registers createTextNodeDefinition with ADR 0021 textContent and autoSize", () => {
    const registry = new NodeTypeRegistry();
    const def = createTextNodeDefinition();
    registry.register(def);

    expect(def.textContent).toEqual({ source: "prop", key: "text" });
    const validated = def.validate({ text: "想法" });
    expect(validated).toMatchObject({ text: "想法", variant: "note", tone: "yellow", align: "left", autoFit: true });

    const shortSize = def.autoSize!(validated, {});
    expect(shortSize).toEqual({ width: TEXT_NOTE_DEFAULTS.width, height: TEXT_NOTE_DEFAULTS.height });

    const longSize = def.autoSize!({ ...validated, text: "很长的想法内容。".repeat(25) }, {});
    expect(longSize!.height).toBeGreaterThan(TEXT_NOTE_DEFAULTS.height);
  });

  it("distinguishes corner vs side resize handles", () => {
    const def = createTextNodeDefinition();

    // Side drag on sticky note reflows width without locking fontSize.
    const note = makeNode();
    const widened = resolveResize(note, def.resize, { handle: "e", deltaWorld: { x: 100, y: 0 } });
    expect(widened.width).toBe(360);
    expect(widened.props).toBeUndefined();

    // Corner drag on plain text scales fontSize proportionally instead of stretching glyphs.
    const plain = makeNode({
      width: 200,
      height: 40,
      props: { text: "大标题", variant: "plain", autoFit: false, style: { fontSize: 28 } },
    });
    const scaled = resolveResize(plain, def.resize, { handle: "se", deltaWorld: { x: 200, y: 40 } });
    expect(scaled.width).toBe(400);
    expect(scaled.props?.style?.fontSize).toBe(56);

    // Side drag on plain text changes wrapping width while keeping fontSize intact.
    const reflowed = resolveResize(plain, def.resize, { handle: "e", deltaWorld: { x: 100, y: 0 } });
    expect(reflowed.width).toBe(300);
    expect(reflowed.props).toBeUndefined();
  });
});
