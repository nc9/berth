import { describe, expect, test } from "bun:test";
import { builtInProviders, logoFor } from "../src/index.ts";
import type { LogoFiles } from "../src/index.ts";

const meta = (files?: LogoFiles) => ({ logo: { files } });
const p = (n: string) => `packages/berth/assets/logos/x/${n}`;

describe("logoFor", () => {
  test("exact match: svg in the requested mode wins over png", () => {
    const m = meta({
      icon: {
        light: p("icon-light.png"),
        dark: p("icon-dark.svg"),
        opaque: p("icon-opaque.svg"),
      },
    });
    expect(logoFor(m, "dark")).toBe(p("icon-dark.svg"));
  });
  test("png fallback: png in mode beats opaque svg", () => {
    const m = meta({
      icon: { dark: p("icon-dark.png"), opaque: p("icon-opaque.svg") },
    });
    expect(logoFor(m, "dark")).toBe(p("icon-dark.png"));
  });
  test("opaque fallback: svg then png", () => {
    expect(
      logoFor(meta({ icon: { opaque: p("icon-opaque.png") } }), "light"),
    ).toBe(p("icon-opaque.png"));
    expect(
      logoFor(
        meta({
          icon: {
            light: undefined,
            opaque: p("icon-opaque.svg"),
          },
        }),
        "light",
      ),
    ).toBe(p("icon-opaque.svg"));
  });
  test("kind fallback uses the other kind, requested kind first", () => {
    const m = meta({ logo: { light: p("logo-light.svg") } });
    expect(logoFor(m, "light", "icon")).toBe(p("logo-light.svg"));
    const both = meta({
      icon: { opaque: p("icon-opaque.png") },
      logo: { light: p("logo-light.svg") },
    });
    expect(logoFor(both, "light", "icon")).toBe(p("icon-opaque.png"));
    expect(logoFor(both, "light", "logo")).toBe(p("logo-light.svg"));
  });
  test("no logo returns null", () => {
    expect(logoFor({}, "light")).toBeNull();
    expect(logoFor(meta(), "dark", "logo")).toBeNull();
    expect(logoFor(meta({ icon: {} }), "dark")).toBeNull();
  });
  test("works on built-in providers", () => {
    for (const b of builtInProviders) {
      const f = logoFor(b.meta, "light");
      if (f !== null)
        expect(f.startsWith("packages/berth/assets/logos/")).toBe(true);
    }
  });
});
