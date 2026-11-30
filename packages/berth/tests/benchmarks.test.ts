import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import {
  builtInProviders,
  validateContainerType,
  validateProviders,
} from "../src/index.ts";
import { catalogSchema } from "../src/catalog/schema.ts";
import { checkSchema } from "../src/catalog/json-schema.ts";
import { jobCostUsd, median, reduce } from "../../../scripts/runnersbench.ts";

const typesWithBench = builtInProviders.flatMap((p) =>
  p.types.filter((t) => t.benchmarks).map((t) => ({ p, t })),
);
const has = (errs: string[], s: string) =>
  expect(errs.some((e) => e.includes(s))).toBe(true);

describe("catalog benchmarks", () => {
  test("built-in catalog validates, including benchmarks", () => {
    expect(validateProviders(builtInProviders)).toEqual([]);
    expect(
      checkSchema(catalogSchema as never, {
        schemaVersion: 1,
        generatedAt: "2026-11-30T00:00:00Z",
        providers: builtInProviders,
      }),
    ).toEqual([]);
  });

  test("every benchmark cites RunnersBench with a read date and run dates", () => {
    expect(typesWithBench.length).toBeGreaterThanOrEqual(9);
    for (const { t } of typesWithBench) {
      const b = t.benchmarks!;
      expect(b.source.name).toBe("runnersbench");
      expect(b.source.url).toBe("https://runnersbench.com/results.json");
      expect(b.source.retrievedAt).toBe("2026-11-30");
      expect(b.source.ranFrom <= b.source.ranTo).toBe(true);
      expect(b.reps).toBeGreaterThanOrEqual(1);
    }
  });

  test("rejects a benchmark without a source", () => {
    const { p, t } = typesWithBench[0]!;
    const bad = structuredClone(t);
    bad.benchmarks!.source.url = "http://example.com";
    bad.benchmarks!.source.retrievedAt = "yesterday";
    bad.benchmarks!.reps = 0;
    bad.benchmarks!.medianQueueSeconds = -1;
    const errs = validateContainerType(bad, p.meta);
    has(errs, "source.url");
    has(errs, "source.retrievedAt");
    has(errs, "reps");
    has(errs, "medianQueueSeconds");
    const schemaErrs = checkSchema(catalogSchema as never, {
      schemaVersion: 1,
      generatedAt: "2026-11-30T00:00:00Z",
      providers: [{ meta: p.meta, types: [bad] }],
    });
    expect(schemaErrs.length).toBeGreaterThan(0);
  });
});

describe("runnersbench reducer", () => {
  const e = (
    queue: number,
    job: number,
    redis: number,
    day = "2026-11-28T01:00:00Z",
  ) => ({
    spec: {
      provider: "acme",
      label: "acme-4",
      arch: "x64",
      price_per_minute: 0.01,
      billing: { increment_seconds: 60 },
    },
    started_at: day,
    timing: { queue_seconds: queue, job_seconds: job },
    benchmarks: { compile_redis: { seconds: redis } },
  });

  test("median", () => {
    expect(median([])).toBeUndefined();
    expect(median([3, 1, 2])).toBe(2);
    expect(median([4, 1, 2, 3])).toBe(2.5);
  });

  test("cost prices the Redis compile with increment, grace and minimum", () => {
    // Default increment is 1 s; the job duration is ignored.
    expect(jobCostUsd(e(1, 999, 60))).toBeCloseTo(0.01);
    expect(jobCostUsd(e(1, 999, 30.2))).toBeCloseTo((0.01 * 31) / 60);
    const withBilling = (billing: object) => ({
      ...e(1, 999, 30),
      spec: { ...e(1, 1, 1).spec, billing },
    });
    expect(jobCostUsd(withBilling({ increment_seconds: 60 }))).toBeCloseTo(
      0.01,
    );
    expect(jobCostUsd(withBilling({ grace_seconds: 10 }))).toBeCloseTo(
      (0.01 * 20) / 60,
    );
    expect(jobCostUsd(withBilling({ minimum_seconds: 120 }))).toBeCloseTo(0.02);
  });

  test("pricing caveat is carried as a note", () => {
    const x = e(1, 100, 20);
    const out = reduce(
      [{ ...x, spec: { ...x.spec, pricing_caveat: "Needs a plan." } }],
      "2026-11-30",
    );
    expect(out.acme!["acme-4|x64"]!.notes?.[0]).toContain("Needs a plan.");
  });

  test("groups by provider, label and arch and leaves missing metrics out", () => {
    const out = reduce(
      [e(5, 100, 20), e(1, 100, 30, "2026-11-29T01:00:00Z"), e(9, 100, 40)],
      "2026-11-30",
    );
    const b = out.acme!["acme-4|x64"]!;
    expect(b.reps).toBe(3);
    expect(b.medianQueueSeconds).toBe(5);
    expect(b.medianRedisBuildSeconds).toBe(30);
    expect(b.source.ranFrom).toBe("2026-11-28");
    expect(b.source.ranTo).toBe("2026-11-29");
    expect(b.medianCacheSaveSeconds).toBeUndefined();
  });
});

describe("survey doc", () => {
  const doc = readFileSync(
    new URL("../../../docs/runnersbench-survey.md", import.meta.url),
    "utf8",
  );
  const rows = doc
    .split("\n")
    .filter(
      (l) =>
        l.startsWith("| ") &&
        !l.startsWith("| ---") &&
        !l.startsWith("| Provider"),
    );

  test("has one row per RunnersBench provider", () => {
    const names = rows.map((r) => r.split("|")[1]!.trim());
    expect(names.sort()).toEqual(
      [
        "Avrea",
        "Blacksmith",
        "Buildkite",
        "Celesto",
        "Checklane",
        "Depot",
        "FlameWill",
        "GitHub",
        "Groundbox",
        "Homemade",
        "InstaBox",
        "Luxor",
        "Monk CI",
        "Namespace",
        "Run Cloud",
        "RunJob (puzl)",
        "Runloft",
        "StarSling",
        "Ubicloud",
        "WarpBuild",
        "boat",
      ].sort(),
    );
  });

  test("every row cites a source URL, and the doc states the verified date", () => {
    expect(doc).toContain("2026-11-30");
    for (const r of rows) expect(r).toContain("https://");
  });

  test("every catalog entry named in the table exists", () => {
    const ids = new Set(builtInProviders.map((p) => p.meta.id));
    for (const r of rows) {
      const cell = r.split("|").at(-2)!.trim();
      const m = cell.match(/^`([a-z0-9-]+)`$/);
      if (m) expect(ids.has(m[1]!)).toBe(true);
    }
  });
});
