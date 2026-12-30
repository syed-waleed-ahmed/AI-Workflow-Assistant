import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const css = readFileSync(join(import.meta.dirname, "globals.css"), "utf8");

/** The colour tokens of the first block that `selector` opens. */
function tokens(selector: string): Record<string, string> {
  const start = css.indexOf(`${selector} {`);
  const block = css.slice(start, css.indexOf("}", start));
  return Object.fromEntries(
    [...block.matchAll(/--([\w-]+): (#[0-9a-f]{6});/g)].map(([, name, value]) => [name, value]),
  );
}

function luminance(hex: string): number {
  const [red = 0, green = 0, blue = 0] = [1, 3, 5].map((start) => {
    const channel = parseInt(hex.slice(start, start + 2), 16) / 255;
    return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * red + 0.7152 * green + 0.0722 * blue;
}

/** The WCAG contrast ratio of two colours. */
function contrast(first: string, second: string): number {
  const [light = 0, dark = 0] = [luminance(first), luminance(second)].sort((a, b) => b - a);
  return (light + 0.05) / (dark + 0.05);
}

const SURFACES = ["background", "surface", "card", "popover", "muted"];
const STATES = ["accent", "success", "warning", "destructive"];
const SERIES = Array.from({ length: 8 }, (_, index) => `chart-${index + 1}`);

type Pair = [foreground: string, background: string];

function pairs(foregrounds: string[], backgrounds: string[]): Pair[] {
  return foregrounds.flatMap((front) => backgrounds.map((back): Pair => [front, back]));
}

const TEXT: Pair[] = [
  ...pairs(["foreground", "muted-foreground", ...STATES.map((state) => `${state}-text`)], SURFACES),
  ...pairs(
    ["foreground"],
    STATES.map((state) => `${state}-soft`),
  ),
  ...STATES.map((state): Pair => [`${state}-text`, `${state}-soft`]),
  ...pairs(["primary-foreground"], ["primary", "primary-hover"]),
  ...pairs(["destructive-foreground"], ["destructive", "destructive-hover"]),
  ...pairs(["chart-axis"], ["card"]),
];
const SHAPES: Pair[] = [
  ...pairs(["input", "ring", "primary"], SURFACES),
  ...pairs(["primary"], ["accent-soft"]),
  ...pairs(SERIES, ["card"]),
];

describe.each([
  ["light", tokens(":root")],
  ["dark", tokens(".dark")],
])("%s theme colours", (_, theme) => {
  const below = (list: Pair[], minimum: number) =>
    list
      .map(([front, back]) => ({
        pair: `${front} on ${back}`,
        ratio: contrast(theme[front] ?? "missing", theme[back] ?? "missing"),
      }))
      .filter(({ ratio }) => !(ratio >= minimum));

  it("keeps text readable on every surface it appears on", () => {
    expect(below(TEXT, 4.5)).toEqual([]);
  });

  it("keeps control borders, the focus ring and chart series visible", () => {
    expect(below(SHAPES, 3)).toEqual([]);
  });
});
