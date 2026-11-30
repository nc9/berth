// Reduces RunnersBench's published results.json to one `Benchmarks` record per
// (provider, runner label, arch). Usage:
//   bun scripts/runnersbench.ts <results.json> <retrievedAt YYYY-MM-DD>
// and prints JSON to stdout. Nothing is invented: a metric a run did not
// report is left out, and a median is taken only over the runs that have it.
import { readFileSync } from "node:fs";
import type { Benchmarks } from "../packages/berth/src/catalog/types.ts";

export const RUNNERSBENCH_RESULTS_URL = "https://runnersbench.com/results.json";

interface Entry {
  spec: {
    provider: string;
    label: string;
    arch: string;
    price_per_minute: number | null;
    billing?: {
      increment_seconds?: number;
      minimum_seconds?: number;
      grace_seconds?: number;
    };
    pricing_caveat?: string;
  };
  started_at?: string;
  timing?: { queue_seconds?: number; job_seconds?: number };
  benchmarks?: {
    compile_redis?: { seconds?: number };
    cache?: { save_seconds?: number; restore_seconds?: number };
  };
}

export function median(xs: number[]): number | undefined {
  if (xs.length === 0) return undefined;
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1]! + s[m]!) / 2;
}

const num = (v: unknown): v is number =>
  typeof v === "number" && Number.isFinite(v);
const round = (v: number | undefined, d: number) =>
  v === undefined ? undefined : Number(v.toFixed(d));

/**
 * Cost of one Redis compile build, as RunnersBench computes it: the compile
 * seconds, less the grace period, rounded up to the billing increment
 * (default 1 s), then raised to the minimum, at the list price per minute.
 */
export function jobCostUsd(e: Entry): number | undefined {
  const price = e.spec.price_per_minute;
  const secs = e.benchmarks?.compile_redis?.seconds;
  if (!num(price) || !num(secs)) return undefined;
  const bl = e.spec.billing;
  const inc = bl?.increment_seconds ?? 1;
  const after = Math.max(0, secs - (bl?.grace_seconds ?? 0));
  const billed = Math.max(
    Math.ceil(after / inc) * inc,
    bl?.minimum_seconds ?? 0,
  );
  return (price * billed) / 60;
}

export function reduce(
  entries: Entry[],
  retrievedAt: string,
): Record<string, Record<string, Benchmarks>> {
  const groups = new Map<string, Entry[]>();
  for (const e of entries) {
    const k = `${e.spec.provider}\u0000${e.spec.label}\u0000${e.spec.arch}`;
    groups.set(k, [...(groups.get(k) ?? []), e]);
  }
  const out: Record<string, Record<string, Benchmarks>> = {};
  for (const [k, es] of groups) {
    const [provider, label, arch] = k.split("\u0000") as [
      string,
      string,
      string,
    ];
    if (arch !== "x64" && arch !== "arm64") continue;
    const days = es
      .map((e) => e.started_at?.slice(0, 10))
      .filter(Boolean) as string[];
    days.sort();
    const pick = (f: (e: Entry) => unknown) => es.map(f).filter(num);
    const b: Benchmarks = {
      source: {
        name: "runnersbench",
        url: RUNNERSBENCH_RESULTS_URL,
        retrievedAt,
        ranFrom: days[0]!,
        ranTo: days[days.length - 1]!,
      },
      runnerLabel: label,
      arch: arch === "x64" ? "x86_64" : "arm64",
      reps: es.length,
    };
    const q = median(pick((e) => e.timing?.queue_seconds));
    const r = median(pick((e) => e.benchmarks?.compile_redis?.seconds));
    const c = median(pick(jobCostUsd));
    const cs = median(pick((e) => e.benchmarks?.cache?.save_seconds));
    const cr = median(pick((e) => e.benchmarks?.cache?.restore_seconds));
    if (q !== undefined) b.medianQueueSeconds = round(q, 2)!;
    if (r !== undefined) b.medianRedisBuildSeconds = round(r, 2)!;
    if (c !== undefined) b.medianCostPerBuildUsd = round(c, 6)!;
    if (cs !== undefined) b.medianCacheSaveSeconds = round(cs, 2)!;
    if (cr !== undefined) b.medianCacheRestoreSeconds = round(cr, 2)!;
    const cav = es.find((e) => e.spec.pricing_caveat)?.spec.pricing_caveat;
    if (cav && c !== undefined)
      b.notes = [
        `RunnersBench does not rank this cost (not plain pay-as-you-go): ${cav}`,
      ];
    (out[provider] ??= {})[`${label}|${arch}`] = b;
  }
  return out;
}

/** Runner products whose numbers the catalog attaches to a type: provider -> labels|arch. */
export const USED: Record<string, string[]> = {
  avrea: ["avrea-ubuntu-24.04-4-vcpu|x64"],
  boat: ["boat|x64"],
  celesto: ["celesto-large|x64"],
  depot: ["depot-ubuntu-24.04-4|x64"],
  groundbox: ["groundbox-4vcpu|x64"],
  instabox: ["instabox-medium|x64"],
  luxor: ["luxor-ubuntu-medium-4c-8g|x64"],
  namespace: ["nscloud-ubuntu-24.04-amd64-4x8|x64"],
  runcloud: ["runcloud-standard-4|x64"],
  ubicloud: ["ubicloud-standard-4|x64"],
};

/** TypeScript source of `data/runnersbench.ts` for the products in USED. */
export function toTs(entries: Entry[], retrievedAt: string): string {
  const all = reduce(entries, retrievedAt);
  const picked: Record<string, Benchmarks> = {};
  for (const [p, keys] of Object.entries(USED))
    for (const k of keys) {
      const b = all[p]?.[k];
      if (!b) throw new Error(`no results for ${p} ${k}`);
      picked[`${p}/${k.split("|")[0]}`] = b;
    }
  return `// Generated by \`bun scripts/runnersbench.ts <results.json> <date> --ts\` from
// ${RUNNERSBENCH_RESULTS_URL}. Do not edit by hand.
import type { Benchmarks } from "../catalog/types.ts";

/** RunnersBench medians per \`<provider>/<runner label>\`. */
export const RUNNERSBENCH: Record<string, Benchmarks> = ${JSON.stringify(picked, null, 2)};
`;
}

if (import.meta.main) {
  const [file, date] = process.argv.slice(2);
  if (!file || !date) {
    console.error(
      "usage: bun scripts/runnersbench.ts <results.json> <YYYY-MM-DD>",
    );
    process.exit(1);
  }
  const entries = JSON.parse(readFileSync(file, "utf8")) as Entry[];
  if (process.argv.includes("--ts")) {
    process.stdout.write(toTs(entries, date));
    process.exit(0);
  }
  console.log(JSON.stringify(reduce(entries, date), null, 2));
}
