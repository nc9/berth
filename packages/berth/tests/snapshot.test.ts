import { describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, readdirSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { snapshot } from "../scripts/snapshot.ts";

const SHA = "a".repeat(40);
const tree = (dir: string, base = dir): Record<string, string> =>
  Object.fromEntries(
    readdirSync(dir).flatMap((n) => {
      const p = join(dir, n);
      return statSync(p).isDirectory()
        ? Object.entries(tree(p, base))
        : [[p.slice(base.length), readFileSync(p).toString("base64")]];
    }),
  );
const tmp = () => mkdtempSync(join(tmpdir(), "berth-snap-"));

describe("snapshot", () => {
  test("two runs are byte-identical, with sha, logos and index", () => {
    const a = tmp();
    const b = tmp();
    snapshot({ out: a, sha: SHA });
    snapshot({ out: b, sha: SHA });
    const ta = tree(a);
    expect(ta).toEqual(tree(b));
    expect(Object.keys(ta)).toContain("/catalog.json");
    expect(Object.keys(ta)).toContain("/logos.ts");
    expect(Object.keys(ta).some((k) => k.startsWith("/logos/modal/"))).toBe(
      true,
    );
    const json = JSON.parse(readFileSync(join(a, "catalog.json"), "utf8"));
    expect(json.berthSha).toBe(SHA);
    const files = json.providers.flatMap(
      (p: any) => p.meta.logo.files as any[],
    );
    expect(files.length).toBeGreaterThan(0);
    for (const f of files) {
      expect(f.source).toBeTruthy();
      expect(f.licence).toBeTruthy();
    }
    const idx = readFileSync(join(a, "logos.ts"), "utf8");
    expect(idx).toContain('import logo0 from "./logos/');
    expect(idx).toContain(SHA);
  });
  test("real checkout sha is stamped by default", () => {
    const a = tmp();
    const r = snapshot({ out: a });
    expect(r.sha).toMatch(/^[0-9a-f]{40}$/);
  });
  test("--providers limits output; unknown id is refused by name", () => {
    const a = tmp();
    snapshot({ out: a, sha: SHA, providers: ["modal"] });
    const json = JSON.parse(readFileSync(join(a, "catalog.json"), "utf8"));
    expect(json.providers.map((p: any) => p.meta.id)).toEqual(["modal"]);
    expect(Object.keys(tree(a)).every((k) => !k.includes("/e2b/"))).toBe(true);
    expect(() =>
      snapshot({ out: tmp(), sha: SHA, providers: ["modal", "nope"] }),
    ).toThrow(/nope/);
  });
});

describe("snapshot logo selection", () => {
  test("writes at most one logo per mode, chosen through logoFor", () => {
    const a = tmp();
    snapshot({ out: a, sha: SHA });
    const json = JSON.parse(readFileSync(join(a, "catalog.json"), "utf8"));
    let withLogos = 0;
    for (const p of json.providers) {
      const files = p.meta.logo.files as { mode: string }[];
      const modes = files.map((f) => f.mode);
      expect(new Set(modes).size).toBe(modes.length);
      if (files.length > 0) withLogos++;
    }
    expect(withLogos).toBeGreaterThan(0);
  });
  test("an opaque-only provider gets the opaque file for both modes", () => {
    const a = tmp();
    snapshot({ out: a, sha: SHA, providers: ["aws"] });
    const json = JSON.parse(readFileSync(join(a, "catalog.json"), "utf8"));
    const files = json.providers[0].meta.logo.files as any[];
    expect(files.map((f) => f.mode).sort()).toEqual(["dark", "light"]);
    expect(files.every((f) => f.kind === "icon")).toBe(true);
  });
});
