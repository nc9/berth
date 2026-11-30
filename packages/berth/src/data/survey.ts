import type {
  AuthField,
  AuthMethod,
  Benchmarks,
  Rate,
  RateDimension,
  RateUnit,
} from "../catalog/types.ts";
import { RUNNERSBENCH } from "./runnersbench.ts";

/** Day the vendor docs for the RunnersBench survey (`docs/runnersbench-survey.md`) were read. */
export const SURVEY_AT = "2026-11-30";

/** Rate with the survey's verification date. `raw` is the vendor's own value and unit. */
export function srate(
  dimension: RateDimension,
  unit: RateUnit,
  usd: number,
  raw: { value: number; unit: string },
  sourceUrl: string,
  unverified = false,
): Rate {
  return {
    dimension,
    unit,
    usd,
    raw,
    ...(unverified ? { unverified: true } : {}),
    verifiedAt: SURVEY_AT,
    sourceUrl,
  };
}

/** Auth method read on the survey day; secret fields never carry a value. */
export function sauth(
  m: Pick<AuthMethod, "id" | "kind" | "label" | "docsUrl" | "fields"> & {
    default?: boolean;
    notes?: string;
    unverified?: boolean;
  },
): AuthMethod {
  const { unverified, ...rest } = m;
  return {
    ...rest,
    default: m.default ?? true,
    verifiedAt: SURVEY_AT,
    status: unverified ? "unverified" : "verified",
  };
}

export const secretField = (
  name: string,
  env: string | undefined,
  description: string,
  required = true,
): AuthField => ({
  name,
  ...(env !== undefined ? { env } : {}),
  secret: true,
  required,
  description,
});

export const plainField = (
  name: string,
  env: string | undefined,
  description: string,
  extra: { required?: boolean; default?: string } = {},
): AuthField => ({
  name,
  ...(env !== undefined ? { env } : {}),
  secret: false,
  required: extra.required ?? false,
  description,
  ...(extra.default !== undefined ? { default: extra.default } : {}),
});

/** RunnersBench numbers for a `<provider>/<runner label>` key. Throws on a typo. */
export function bench(key: string): Benchmarks {
  const b = RUNNERSBENCH[key];
  if (!b) throw new Error(`no RunnersBench entry for ${key}`);
  return { ...b, notes: [BENCH_NOTE] };
}

const BENCH_NOTE =
  "Benchmark numbers come from the vendor's GitHub Actions runner product measured by RunnersBench, not from this machine API; use them as a speed and cost hint only.";
