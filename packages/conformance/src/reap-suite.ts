import { describe, expect, test } from "bun:test";
import {
  BerthError,
  createDefaults,
  reap,
  type OwnerVerdict,
  type Provider,
  type ReapPolicy,
} from "@nc9/berth-sdk";
import type { FakeControl } from "./fake.ts";

/**
 * Reap conformance. `makeHarness` returns a provider plus a way to put
 * sandboxes in any phase and to observe stop/delete calls. Each test builds a
 * fresh harness, so nothing leaks between tests.
 */
export type ReapHarness = FakeControl & { provider: Provider };

const OWNER = { label: "test.owner", value: "me" };
const MIN = 60_000;
const NOW = 1_000_000_000_000;

export function runReapConformance(
  name: string,
  makeHarness: () => ReapHarness,
): void {
  const policy = (
    verdicts: Record<string, OwnerVerdict> = {},
    over: Partial<ReapPolicy> = {},
  ): ReapPolicy => ({
    owner: OWNER,
    classify: (sb) => verdicts[sb.id] ?? "live",
    now: () => NOW,
    dryRun: false,
    ...over,
  });
  const mine = { [OWNER.label]: OWNER.value };

  describe(`reap conformance: ${name}`, () => {
    test("refuses without an owner and touches nothing", async () => {
      const h = makeHarness();
      const id = h.seed({ labels: mine, phase: "error" });
      const bad = [
        undefined,
        { label: "", value: "x" },
        { label: "x", value: "" },
      ];
      for (const owner of bad)
        await expect(
          reap(h.provider, {
            ...policy(),
            owner: owner as never,
          }),
        ).rejects.toBeInstanceOf(BerthError);
      expect(h.has(id)).toBe(true);
    });

    test("label isolation: other owners and unlabelled sandboxes are never touched", async () => {
      const h = makeHarness();
      const other = h.seed({
        labels: { [OWNER.label]: "you" },
        phase: "error",
      });
      const otherKey = h.seed({
        labels: { "other.owner": "me" },
        phase: "error",
      });
      const bare = h.seed({ labels: {}, phase: "error" });
      const ours = h.seed({ labels: mine, phase: "error" });
      const report = await reap(
        h.provider,
        policy({}, { classify: () => "unknown" }),
      );
      expect(h.has(ours)).toBe(false);
      for (const id of [other, otherKey, bare]) expect(h.has(id)).toBe(true);
      expect(report.classes.error.items.map((i) => i.id)).toEqual([ours]);
      expect(h.deleted).toEqual([ours]);
    });

    test("error: deleted", async () => {
      const h = makeHarness();
      const id = h.seed({ labels: mine, phase: "error", vcpu: 2 });
      const r = await reap(h.provider, policy());
      expect(r.classes.error.count).toBe(1);
      expect(r.classes.error.vcpu).toBe(2);
      expect(r.classes.error.items[0]?.action).toBe("delete");
      expect(h.has(id)).toBe(false);
      expect(h.stopped).toEqual([]);
    });

    test("stuck_transitional: only past the timeout (default 30 min)", async () => {
      const h = makeHarness();
      const stuck = h.seed({
        labels: mine,
        phase: "transitional",
        stateChangedAt: NOW - 31 * MIN,
      });
      const fresh = h.seed({
        labels: mine,
        phase: "transitional",
        stateChangedAt: NOW - 5 * MIN,
      });
      const r = await reap(h.provider, policy());
      expect(r.classes.stuck_transitional.items.map((i) => i.id)).toEqual([
        stuck,
      ]);
      expect(h.has(stuck)).toBe(false);
      expect(h.has(fresh)).toBe(true);
      const custom = await reap(
        h.provider,
        policy({}, { transitionalTimeoutMin: 1 }),
      );
      expect(custom.classes.stuck_transitional.count).toBe(1);
    });

    test("overrun: started past maxStartedMin while the owner says live; stop then delete", async () => {
      const h = makeHarness();
      const over = h.seed({
        labels: mine,
        phase: "started",
        startedAt: NOW - 200 * MIN,
      });
      const ok = h.seed({
        labels: mine,
        phase: "started",
        startedAt: NOW - 20 * MIN,
      });
      const r = await reap(h.provider, policy());
      expect(r.classes.overrun.items.map((i) => i.id)).toEqual([over]);
      expect(r.classes.overrun.items[0]?.action).toBe("stop_then_delete");
      expect(h.stopped).toEqual([over]);
      expect(h.deleted).toEqual([over]);
      expect(h.has(ok)).toBe(true);
    });

    test("overrun default is the run cap plus grace; maxStartedMin overrides", async () => {
      const h = makeHarness();
      h.seed({ labels: mine, phase: "started", startedAt: NOW - 100 * MIN });
      const a = await reap(
        h.provider,
        policy({}, { dryRun: true, runCapMin: 60, graceMin: 10 }),
      );
      expect(a.classes.overrun.count).toBe(1);
      const b = await reap(
        h.provider,
        policy({}, { dryRun: true, maxStartedMin: 101 }),
      );
      expect(b.classes.overrun.count).toBe(0);
    });

    test("owner_terminal: started is stopped then deleted; stopped is deleted", async () => {
      const h = makeHarness();
      const a = h.seed({ labels: mine, phase: "started" });
      const b = h.seed({ labels: mine, phase: "stopped" });
      const r = await reap(
        h.provider,
        policy({ [a]: "terminal", [b]: "terminal" }),
      );
      expect(r.classes.owner_terminal.count).toBe(2);
      expect(h.stopped).toEqual([a]);
      expect(h.deleted.sort()).toEqual([a, b].sort());
    });

    test("orphan: the owner does not know it", async () => {
      const h = makeHarness();
      const a = h.seed({ labels: mine, phase: "started" });
      const r = await reap(h.provider, policy({ [a]: "unknown" }));
      expect(r.classes.orphan.items.map((i) => i.id)).toEqual([a]);
      expect(h.has(a)).toBe(false);
    });

    test("live sandboxes are kept; a failing classify keeps the sandbox", async () => {
      const h = makeHarness();
      const live = h.seed({ labels: mine, phase: "started" });
      const bad = h.seed({ labels: mine, phase: "started" });
      const r = await reap(
        h.provider,
        policy(
          {},
          {
            classify: (sb) => {
              if (sb.id === bad) throw new Error("db down");
              return "live";
            },
          },
        ),
      );
      expect(h.has(live)).toBe(true);
      expect(h.has(bad)).toBe(true);
      expect(r.kept).toContainEqual({ id: bad, reason: "classify_failed" });
    });

    test("archived_expired: deleted at once by default, kept inside retention", async () => {
      const h = makeHarness();
      const a = h.seed({
        labels: mine,
        phase: "archived",
        stateChangedAt: NOW - MIN,
      });
      const r = await reap(
        h.provider,
        policy({}, { archivedRetentionMin: 10 }),
      );
      expect(r.classes.archived_expired.count).toBe(0);
      expect(h.has(a)).toBe(true);
      const r2 = await reap(h.provider, policy());
      expect(r2.classes.archived_expired.items[0]?.action).toBe("delete");
      expect(h.has(a)).toBe(false);
    });

    test("unknown phases are never acted on", async () => {
      const h = makeHarness();
      const a = h.seed({ labels: mine, phase: "unknown" });
      await reap(h.provider, policy({ [a]: "terminal" }));
      expect(h.has(a)).toBe(true);
    });

    test("state change between list and get: skipped", async () => {
      const h = makeHarness();
      const gone = h.seed({ labels: mine, phase: "error" });
      const relabelled = h.seed({ labels: mine, phase: "error" });
      const recovered = h.seed({ labels: mine, phase: "error" });
      h.onGet((id) => {
        if (id === relabelled) h.set(id, { labels: { [OWNER.label]: "you" } });
        if (id === recovered) h.set(id, { phase: "started" });
      });
      h.set(gone, { phase: "error" });
      const stale = h.seed({
        labels: mine,
        phase: "started",
        startedAt: NOW - 500 * MIN,
      });
      h.onGet((id) => {
        if (id === relabelled) h.set(id, { labels: { [OWNER.label]: "you" } });
        if (id === recovered) h.set(id, { phase: "started", startedAt: NOW });
        if (id === stale) h.set(id, { startedAt: NOW });
      });
      const r = await reap(h.provider, policy());
      const outcome = (id: string) =>
        r.results.find((x) => x.id === id)?.outcome;
      expect(outcome(relabelled)).toBe("skipped_changed");
      expect(outcome(recovered)).toBe("skipped_changed");
      expect(outcome(stale)).toBe("skipped_changed");
      expect(outcome(gone)).toBe("done");
      for (const id of [relabelled, recovered, stale])
        expect(h.has(id)).toBe(true);
      expect(h.deleted).toEqual([gone]);
      expect(h.stopped).toEqual([]);
    });

    test("dry-run (the default) reports and changes nothing", async () => {
      const h = makeHarness();
      const a = h.seed({ labels: mine, phase: "error", vcpu: 4, name: "n1" });
      const explicit = await reap(h.provider, policy({}, { dryRun: true }));
      const { dryRun: _omit, ...rest } = policy();
      const implicit = await reap(h.provider, rest);
      for (const r of [explicit, implicit]) {
        expect(r.dryRun).toBe(true);
        expect(r.classes.error.items[0]).toMatchObject({
          id: a,
          name: "n1",
          vcpu: 4,
        });
        expect(r.results[0]?.outcome).toBe("dry_run");
      }
      expect(h.has(a)).toBe(true);
      expect(h.deleted).toEqual([]);
      expect(h.stopped).toEqual([]);
    });

    test("bounds: at most maxActions per call, the rest wait for the next tick", async () => {
      const h = makeHarness();
      const ids = [1, 2, 3, 4, 5].map(() =>
        h.seed({ labels: mine, phase: "error" }),
      );
      const r = await reap(h.provider, policy({}, { maxActions: 2 }));
      expect(r.classes.error.count).toBe(5);
      expect(r.results.filter((x) => x.outcome === "done")).toHaveLength(2);
      expect(
        r.results.filter((x) => x.outcome === "skipped_bound"),
      ).toHaveLength(3);
      expect(ids.filter((id) => h.has(id))).toHaveLength(3);
      const r2 = await reap(h.provider, policy({}, { maxActions: 0 }));
      expect(r2.results.every((x) => x.outcome === "skipped_bound")).toBe(true);
    });

    test("the report carries ids and names, never labels or env", async () => {
      const h = makeHarness();
      h.seed({ labels: { ...mine, secret: "s3cr3t" }, phase: "error" });
      const r = await reap(h.provider, policy());
      expect(JSON.stringify(r)).not.toContain("s3cr3t");
    });

    test("createDefaults: auto-stop > 0 within cap plus grace, auto-delete, owner labels", () => {
      const h = makeHarness();
      const d = createDefaults(h.provider, OWNER, 60);
      expect(d.spec.labels).toEqual(mine);
      expect(d.spec.ttlSec).toBeGreaterThan(0);
      expect(d.spec.ttlSec).toBeLessThanOrEqual((60 + 10) * 60);
      expect(d.spec.autoDeleteOnStop).toBe(true);
      expect(d.unmet).toEqual([]);
      expect(() => createDefaults(h.provider, OWNER, 0)).toThrow(BerthError);
      expect(() => createDefaults(h.provider, undefined as never, 60)).toThrow(
        BerthError,
      );
    });

    test("createDefaults reports what a provider cannot honour", () => {
      const h = makeHarness();
      const bare = {
        info: { ...h.provider.info, ttl: false },
      } as unknown as Provider;
      const d = createDefaults(bare, OWNER, 60);
      expect(d.unmet.length).toBe(2);
    });
  });
}
