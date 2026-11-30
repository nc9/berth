import type { LogoFiles } from "./types.ts";

export type LogoMode = "light" | "dark";
export type LogoKind = "icon" | "logo";

/**
 * Pick the logo file to show for a colour mode. Pure; returns a repo-relative
 * path from `meta.logo.files`, or null when nothing fits.
 *
 * Order, for the requested kind then the other kind: SVG in the requested
 * mode, PNG in the requested mode, opaque SVG, opaque PNG.
 */
export function logoFor(
  meta: { logo?: { files?: LogoFiles } },
  mode: LogoMode,
  kind: LogoKind = "icon",
): string | null {
  const files = meta.logo?.files;
  if (!files) return null;
  const other: LogoKind = kind === "icon" ? "logo" : "icon";
  for (const k of [kind, other]) {
    const m = files[k];
    if (!m) continue;
    const ordered: [string | undefined, string][] = [
      [m[mode], ".svg"],
      [m[mode], ".png"],
      [m.opaque, ".svg"],
      [m.opaque, ".png"],
    ];
    for (const [f, ext] of ordered) if (f?.endsWith(ext)) return f;
  }
  return null;
}
