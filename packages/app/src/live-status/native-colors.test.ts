import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { darkTheme, lightTheme, type Theme } from "@/styles/theme";
import { contrastRatio } from "@/utils/color";
import { getStatusDotColor } from "@/utils/status-dot-color";

// The overlay, notification and widget draw in Kotlin/XML and cannot read theme.ts. This keeps
// their one palette equal to the app's, so a chat never has two colors for the same state.

const RES_DIR = join(__dirname, "../../modules/paseo-live-status/android/src/main/res");

function readNativeColors(folder: "values" | "values-night"): Map<string, string> {
  const xml = readFileSync(join(RES_DIR, folder, "livestatus_colors.xml"), "utf8");
  return new Map(
    [...xml.matchAll(/<color name="livestatus_(\w+)">#([0-9A-Fa-f]{8})<\/color>/g)].map((match) => [
      match[1],
      match[2].toLowerCase(),
    ]),
  );
}

function opaque(color: string | null): string {
  return `ff${(color ?? "").slice(1).toLowerCase()}`;
}

describe.each([
  // The light dots miss 4.5:1 as small text, so labels there use the app's text-weight status family.
  {
    folder: "values",
    theme: lightTheme,
    text: ["statusWarning", "statusDanger", "statusSuccess"],
  },
  {
    folder: "values-night",
    theme: darkTheme,
    text: ["statusDotWarning", "statusDotDanger", "statusDotSuccess"],
  },
] as const)("native live status palette in $folder", ({ folder, theme, text }) => {
  const native = readNativeColors(folder);
  const { colors }: { colors: Theme["colors"] } = theme;

  it("uses the sidebar's color for each chat state", () => {
    expect({
      decide: native.get("decide"),
      error: native.get("error"),
      review: native.get("review"),
      running: native.get("running"),
    }).toEqual({
      decide: opaque(getStatusDotColor({ theme, bucket: "needs_input" })),
      error: opaque(getStatusDotColor({ theme, bucket: "failed" })),
      review: opaque(getStatusDotColor({ theme, bucket: "attention" })),
      running: opaque(getStatusDotColor({ theme, bucket: "running" })),
    });
  });

  it("keeps status labels readable on the panel", () => {
    const labels = [native.get("decide_text"), native.get("error_text"), native.get("review_text")];
    expect(labels).toEqual(text.map((token) => opaque(colors[token])));
    for (const token of text) {
      expect(contrastRatio(colors[token], colors.surface1)).toBeGreaterThanOrEqual(4.5);
    }
  });

  it("uses the theme's text and surface colors", () => {
    expect({
      ink: native.get("ink"),
      muted: native.get("muted"),
      dim: native.get("dim"),
      on_mark: native.get("on_mark"),
      panel_solid: native.get("panel_solid"),
      panel2: native.get("panel2"),
      line: native.get("line"),
    }).toEqual({
      ink: opaque(colors.foreground),
      muted: opaque(colors.foregroundMuted),
      dim: opaque(colors.foregroundExtraMuted),
      on_mark: opaque(colors.surface0),
      panel_solid: opaque(colors.surface1),
      panel2: opaque(colors.surface2),
      line: opaque(colors.surface3),
    });
  });
});

it("defines the same names in light and dark", () => {
  expect([...readNativeColors("values").keys()]).toEqual([
    ...readNativeColors("values-night").keys(),
  ]);
});
