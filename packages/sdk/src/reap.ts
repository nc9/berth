import { BerthError } from "./errors.ts";
import type { Labels, ProviderBase, SandboxSpec } from "./types.ts";

/**
 * Provider-neutral lifecycle phase. Each adapter maps its own states onto it
 * and never guesses: a state it cannot place is "unknown", which reap skips.
 */
export type ReapPhase =
  "started" | "stopped" | "transitional" | "archived" | "error" | "unknown";

/** A sandbox as reap sees it. Never carries env values or secrets. */
export interface LifecycleSandbox {
  id: string;
  name?: string;
  labels: Labels;
  phase: ReapPhase;
  /** The provider's own state string, for reports only. */
  rawState?: string;
  vcpu?: number;
  /** Epoch ms the sandbox last entered `started`, when the provider reports it. */
  startedAt?: number;
  /** Epoch ms of the last state change (or creation), when reported. */
  stateChangedAt?: number;
}

/** Optional adapter surface that reap needs. */
export interface ProviderLifecycle {
  /** Sandboxes carrying every label in `labels` (any phase). */
  list(labels: Labels): Promise<LifecycleSandbox[]>;
  /** A fresh read; null when the sandbox no longer exists. */
  get(id: string): Promise<LifecycleSandbox | null>;
  stop(id: string): Promise<void>;
  delete(id: string): Promise<void>;
  /** Whether create honours `autoDeleteOnStop`. */
  autoDeleteOnStop: boolean;
}

export type LifecycleProvider = ProviderBase & { lifecycle: ProviderLifecycle };

export interface ReapOwner {
  label: string;
  value: string;
}

export type OwnerVerdict = "live" | "terminal" | "unknown";

export type ReapClass =
  | "error"
  | "stuck_transitional"
  | "overrun"
  | "owner_terminal"
  | "orphan"
  | "archived_expired";

export type ReapAction = "delete" | "stop_then_delete";

export const REAP_CLASSES: readonly ReapClass[] = [
  "error",
  "stuck_transitional",
  "overrun",
  "owner_terminal",
  "orphan",
  "archived_expired",
];

export const DEFAULT_TRANSITIONAL_TIMEOUT_MIN = 30;
export const DEFAULT_ARCHIVED_RETENTION_MIN = 0;
export const DEFAULT_RUN_CAP_MIN = 120;
export const DEFAULT_GRACE_MIN = 10;
export const DEFAULT_MAX_ACTIONS = 25;

export interface ReapPolicy {
  /** Required. Only sandboxes carrying exactly this label and value are touched. */
  owner: ReapOwner;
  /** The owner's verdict from its own records. A throw or bad value skips the sandbox. */
  classify(sandbox: LifecycleSandbox): OwnerVerdict | Promise<OwnerVerdict>;
  /** Default 30. */
  transitionalTimeoutMin?: number;
  /** Default: `runCapMin` (default 120) plus `graceMin` (default 10). */
  maxStartedMin?: number;
  runCapMin?: number;
  graceMin?: number;
  /** Default 0: delete as soon as archived. */
  archivedRetentionMin?: number;
  /** Default true: report only. */
  dryRun?: boolean;
  /** Most actions per call. Default 25. */
  maxActions?: number;
  /** Test seam. Epoch ms. */
  now?: () => number;
}

export interface ReapItem {
  id: string;
  name?: string;
  rawState?: string;
  vcpu?: number;
  action: ReapAction;
}

export interface ReapClassReport {
  count: number;
  vcpu: number;
  items: ReapItem[];
}

export type ReapOutcome =
  "done" | "failed" | "skipped_changed" | "skipped_bound" | "dry_run";

export interface ReapResult {
  id: string;
  class: ReapClass;
  action: ReapAction;
  outcome: ReapOutcome;
  /** Error message (never carries secrets), for `failed`. */
  detail?: string;
}

export interface ReapReport {
  dryRun: boolean;
  owner: ReapOwner;
  classes: Record<ReapClass, ReapClassReport>;
  results: ReapResult[];
  /** Owner-labelled sandboxes left alone, and why. */
  kept: { id: string; reason: string }[];
}

const ACTION: Record<ReapClass, ReapAction> = {
  error: "delete",
  stuck_transitional: "delete",
  overrun: "stop_then_delete",
  owner_terminal: "stop_then_delete",
  orphan: "stop_then_delete",
  archived_expired: "delete",
};

const MIN = 60_000;

interface Limits {
  now: number;
  transitionalTimeoutMin: number;
  maxStartedMin: number;
  archivedRetentionMin: number;
}

/** Pure: which class (if any) a sandbox falls in. `undefined` means keep. */
export function classifySandbox(
  sb: LifecycleSandbox,
  verdict: OwnerVerdict | undefined,
  p: Limits,
): ReapClass | undefined {
  const age = (t: number | undefined) =>
    t === undefined ? undefined : p.now - t;
  if (sb.phase === "error") return "error";
  if (sb.phase === "transitional") {
    const a = age(sb.stateChangedAt);
    // No timestamp means no proof it is stuck: keep.
    return a !== undefined && a >= p.transitionalTimeoutMin * MIN
      ? "stuck_transitional"
      : undefined;
  }
  if (sb.phase === "archived") {
    if (p.archivedRetentionMin <= 0) return "archived_expired";
    const a = age(sb.stateChangedAt);
    return a !== undefined && a >= p.archivedRetentionMin * MIN
      ? "archived_expired"
      : undefined;
  }
  if (sb.phase !== "started" && sb.phase !== "stopped") return undefined;
  if (verdict === "terminal") return "owner_terminal";
  if (verdict === "unknown") return "orphan";
  if (verdict === "live" && sb.phase === "started") {
    const a = age(sb.startedAt);
    if (a !== undefined && a >= p.maxStartedMin * MIN) return "overrun";
  }
  return undefined;
}

export function hasLifecycle(p: ProviderBase): p is LifecycleProvider {
  return (p as { lifecycle?: unknown }).lifecycle !== undefined;
}

const hasOwner = (labels: Labels, o: ReapOwner) =>
  Object.hasOwn(labels, o.label) && labels[o.label] === o.value;

function emptyClasses(): Record<ReapClass, ReapClassReport> {
  return Object.fromEntries(
    REAP_CLASSES.map((c) => [c, { count: 0, vcpu: 0, items: [] }]),
  ) as unknown as Record<ReapClass, ReapClassReport>;
}

function checkOwner(owner: ReapOwner | undefined): ReapOwner {
  if (
    !owner ||
    typeof owner.label !== "string" ||
    owner.label === "" ||
    typeof owner.value !== "string" ||
    owner.value === ""
  )
    throw new BerthError(
      "reap: owner {label, value} is required; refusing to run",
    );
  return { label: owner.label, value: owner.value };
}

function minutes(name: string, v: number): number {
  if (!Number.isFinite(v) || v < 0)
    throw new BerthError(`reap: ${name} must be a number >= 0`);
  return v;
}

/**
 * Cleans up sandboxes the owner labelled. Run it on every tick of the owner's
 * own daemon. Executes only when `dryRun` is false; every action is bounded by
 * `maxActions` and re-checks the sandbox with a fresh get() first.
 */
export async function reap(
  provider: ProviderBase,
  policy: ReapPolicy,
): Promise<ReapReport> {
  const owner = checkOwner(policy.owner);
  if (typeof policy.classify !== "function")
    throw new BerthError("reap: policy.classify is required");
  if (!hasLifecycle(provider))
    throw new BerthError(
      `reap: provider ${provider.info.id} does not expose lifecycle`,
    );
  const lc = provider.lifecycle;
  const dryRun = policy.dryRun ?? true;
  const maxActions = Math.trunc(policy.maxActions ?? DEFAULT_MAX_ACTIONS);
  if (!Number.isFinite(maxActions) || maxActions < 0)
    throw new BerthError("reap: maxActions must be >= 0");
  const limits: Limits = {
    now: (policy.now ?? Date.now)(),
    transitionalTimeoutMin: minutes(
      "transitionalTimeoutMin",
      policy.transitionalTimeoutMin ?? DEFAULT_TRANSITIONAL_TIMEOUT_MIN,
    ),
    maxStartedMin: minutes(
      "maxStartedMin",
      policy.maxStartedMin ??
        (policy.runCapMin ?? DEFAULT_RUN_CAP_MIN) +
          (policy.graceMin ?? DEFAULT_GRACE_MIN),
    ),
    archivedRetentionMin: minutes(
      "archivedRetentionMin",
      policy.archivedRetentionMin ?? DEFAULT_ARCHIVED_RETENTION_MIN,
    ),
  };
  const verdictOf = async (sb: LifecycleSandbox) => {
    try {
      const v = await policy.classify(sb);
      return v === "live" || v === "terminal" || v === "unknown"
        ? v
        : undefined;
    } catch {
      return undefined;
    }
  };
  const classOf = async (sb: LifecycleSandbox) => {
    // Only started/stopped sandboxes need the owner's verdict.
    const needs = sb.phase === "started" || sb.phase === "stopped";
    const verdict = needs ? await verdictOf(sb) : undefined;
    return {
      cls: classifySandbox(sb, verdict, limits),
      // The owner's callback failed: never act on a guess.
      failed: needs && verdict === undefined,
    };
  };

  const report: ReapReport = {
    dryRun,
    owner,
    classes: emptyClasses(),
    results: [],
    kept: [],
  };
  // Label isolation is enforced here too, not only by the provider's filter.
  const listed = (await lc.list({ [owner.label]: owner.value })).filter((s) =>
    hasOwner(s.labels, owner),
  );
  const planned: { sb: LifecycleSandbox; cls: ReapClass }[] = [];
  for (const sb of listed) {
    const { cls, failed } = await classOf(sb);
    if (failed) report.kept.push({ id: sb.id, reason: "classify_failed" });
    else if (!cls) report.kept.push({ id: sb.id, reason: "healthy" });
    else planned.push({ sb, cls });
  }
  for (const { sb, cls } of planned) {
    const c = report.classes[cls];
    c.count++;
    c.vcpu += sb.vcpu ?? 0;
    c.items.push({
      id: sb.id,
      ...(sb.name !== undefined && { name: sb.name }),
      ...(sb.rawState !== undefined && { rawState: sb.rawState }),
      ...(sb.vcpu !== undefined && { vcpu: sb.vcpu }),
      action: ACTION[cls],
    });
  }

  let acted = 0;
  for (const { sb, cls } of planned) {
    const action = ACTION[cls];
    const base = { id: sb.id, class: cls, action };
    if (dryRun) {
      report.results.push({ ...base, outcome: "dry_run" });
      continue;
    }
    if (acted >= maxActions) {
      report.results.push({ ...base, outcome: "skipped_bound" });
      continue;
    }
    acted++;
    try {
      const fresh = await lc.get(sb.id);
      // Gone, relabelled, or in a different phase or class now: skip.
      if (
        !fresh ||
        !hasOwner(fresh.labels, owner) ||
        fresh.phase !== sb.phase ||
        (await classOf(fresh)).cls !== cls
      ) {
        report.results.push({ ...base, outcome: "skipped_changed" });
        continue;
      }
      if (action === "stop_then_delete" && fresh.phase === "started")
        await lc.stop(sb.id);
      await lc.delete(sb.id);
      report.results.push({ ...base, outcome: "done" });
    } catch (err) {
      report.results.push({
        ...base,
        outcome: "failed",
        detail: err instanceof Error ? err.message : "unknown error",
      });
    }
  }
  return report;
}

/** Failure-mode create parameters. */
export interface CreateDefaults {
  /** Spread into SandboxSpec. `ttlSec` is the auto-stop, always > 0. */
  spec: Pick<SandboxSpec, "labels" | "ttlSec"> & { autoDeleteOnStop: true };
  /** What this provider cannot honour. Empty when everything holds. */
  unmet: string[];
}

/**
 * Create parameters that keep working when the owner's daemon is dead:
 * auto-stop (never 0) within the run cap plus grace, auto-delete on stop, and
 * the owner label. `unmet` says what the provider cannot honour.
 */
export function createDefaults(
  provider: ProviderBase,
  owner: ReapOwner,
  runCapMin: number,
  graceMin: number = DEFAULT_GRACE_MIN,
): CreateDefaults {
  const o = checkOwner(owner);
  if (!Number.isFinite(runCapMin) || runCapMin <= 0)
    throw new BerthError("createDefaults: runCapMin must be > 0");
  if (!Number.isFinite(graceMin) || graceMin < 0)
    throw new BerthError("createDefaults: graceMin must be >= 0");
  const unmet: string[] = [];
  if (!provider.info.ttl) unmet.push("auto-stop (ttl) is not supported");
  if (!provider.info.labels) unmet.push("labels are not supported");
  if (!hasLifecycle(provider) || !provider.lifecycle.autoDeleteOnStop)
    unmet.push("auto-delete on stop is not supported");
  return {
    spec: {
      labels: { [o.label]: o.value },
      ttlSec: Math.ceil((runCapMin + graceMin) * 60),
      autoDeleteOnStop: true,
    },
    unmet,
  };
}
