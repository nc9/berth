import { runConformance, runReapConformance } from "@nc9/berth-conformance";
import type { Provider, ReapPhase } from "@nc9/berth-sdk";
import { createDaytonaProvider } from "../src/index.ts";
import { createMockDaytona } from "./mock-transport.ts";

// Neutral phase -> a raw Daytona state, so the suite exercises the adapter's mapping.
const RAW: Record<ReapPhase, string> = {
  started: "started",
  stopped: "stopped",
  archived: "archived",
  error: "error",
  transitional: "archiving",
  unknown: "some_future_state",
};
runConformance(
  "daytona (mock transport)",
  () =>
    createDaytonaProvider({
      transport: createMockDaytona(),
    }) as unknown as Provider,
  {
    timeoutMs: 5_000,
    baseSpec: {
      source: { snapshot: "daytona-small" },
      // Daytona sets memory in whole GiB.
      resources: { memoryMiB: 1024 },
    },
  },
);

runReapConformance("daytona (mock transport)", () => {
  const t = createMockDaytona();
  const provider = createDaytonaProvider({
    transport: t,
  }) as unknown as Provider;
  const iso = (ms: number | undefined) =>
    new Date(ms ?? Date.now()).toISOString();
  return {
    provider,
    seed: (o) =>
      t.seed({
        labels: o.labels,
        state: RAW[o.phase],
        ...(o.name !== undefined && { name: o.name }),
        ...(o.vcpu !== undefined && { cpu: o.vcpu }),
        // The adapter reads updatedAt for both started and state-change times.
        updatedAt: iso(o.startedAt ?? o.stateChangedAt),
      }),
    set(id, patch) {
      const s = t.boxes.get(id)!.sandbox;
      if (patch.labels) s.labels = { ...patch.labels };
      if (patch.phase) s.state = RAW[patch.phase];
      const at = patch.startedAt ?? patch.stateChangedAt;
      if (at !== undefined) s.updatedAt = iso(at);
    },
    onGet: (fn) => {
      t.onGet = fn;
    },
    stopped: t.stopped,
    deleted: t.deleted,
    has: (id) => t.boxes.has(id),
  };
});
