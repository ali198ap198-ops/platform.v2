// Run with: npm test  (node --test; Node strips the TypeScript types).
// Checks the colour pairs the app uses against WCAG contrast ratios, in
// both themes, straight from src/design/tokens.css.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";

const css = readFileSync(new URL("../src/design/tokens.css", import.meta.url), "utf8");

function block(start: string): Map<string, string> {
  const from = css.indexOf(start);
  assert.notEqual(from, -1, start);
  const open = css.indexOf("{", from);
  const close = css.indexOf("}", open);
  const tokens = new Map<string, string>();
  for (const match of css.slice(open + 1, close).matchAll(/(--[\w-]+):\s*([^;]+);/g)) {
    tokens.set(match[1] ?? "", (match[2] ?? "").trim());
  }
  return tokens;
}

const light = block(":root {");
const darkChosen = block(':root[data-theme="dark"] {');
const darkDevice = block(':root:not([data-theme="light"]) {');
const dark = new Map([...light, ...darkChosen]);

function rgb(value: string): [number, number, number] {
  const hex = /^#([0-9a-f]{6})$/i.exec(value);
  assert.ok(hex, `not a #rrggbb colour: ${value}`);
  const digits = hex[1] ?? "";
  return [0, 2, 4].map((at) => parseInt(digits.slice(at, at + 2), 16)) as [number, number, number];
}

function luminance(value: string): number {
  const [r, g, b] = rgb(value).map((channel) => {
    const c = channel / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  }) as [number, number, number];
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrast(tokens: Map<string, string>, foreground: string, background: string): number {
  const a = luminance(tokens.get(foreground) ?? "");
  const b = luminance(tokens.get(background) ?? "");
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
}

// [foreground, background, the least ratio]
const PAIRS: [string, string, number][] = [
  // Text
  ...["--color-bg", "--color-surface", "--color-surface-muted"].flatMap((background): [string, string, number][] => [
    ["--color-text", background, 7],
    ["--color-text-soft", background, 7],
    ["--color-text-muted", background, 4.5],
    ["--color-accent-text", background, 4.5],
  ]),
  ["--color-text", "--color-surface-sunken", 7],
  ["--color-text-muted", "--color-surface-sunken", 4.5],
  // Buttons and badges
  ["--color-on-accent", "--color-accent", 4.5],
  ["--color-on-accent", "--color-success", 4.5],
  ["--color-on-accent", "--color-danger", 4.5],
  ["--color-accent-soft-text", "--color-accent-soft", 7],
  ["--color-success-text", "--color-success-soft", 7],
  ["--color-warning-text", "--color-warning-soft", 7],
  ["--color-danger-text", "--color-danger-soft", 7],
  // The menu
  ["--color-nav-text", "--color-nav-bg", 7],
  ["--color-nav-text-active", "--color-nav-active", 7],
  // Controls and focus (non-text contrast)
  ["--color-border", "--color-surface", 3],
  ["--color-border", "--color-bg", 3],
  ["--color-accent", "--color-surface", 3],
  ["--color-focus", "--color-surface", 3],
];

describe("design tokens", () => {
  for (const [name, tokens] of [
    ["light", light],
    ["dark", dark],
  ] as const) {
    it(`meet the contrast ratios in the ${name} theme`, () => {
      const failures = PAIRS.filter(([fg, bg, least]) => contrast(tokens, fg, bg) < least).map(
        ([fg, bg, least]) => `${fg} on ${bg}: ${contrast(tokens, fg, bg).toFixed(2)} < ${least}`,
      );
      assert.deepEqual(failures, []);
    });
  }

  it("has the same dark theme whether chosen in the app or by the device", () => {
    assert.deepEqual([...darkDevice], [...darkChosen]);
  });

  it("gives the dark theme a value for every colour", () => {
    const colours = [...light.keys()].filter((key) => key.startsWith("--color-"));
    assert.deepEqual(colours.filter((key) => !darkChosen.has(key)), []);
  });
});
