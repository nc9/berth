import { expect, test } from "bun:test";
import {
  createDefaults,
  UnsupportedError,
  type Provider,
} from "@nc9/berth-sdk";
import { createDaytonaProvider, toPhase } from "../src/index.ts";
import { createMockDaytona } from "./mock-transport.ts";

const base = {
  source: { snapshot: "daytona-small" },
  egress: { policy: "open" as const },
  labels: { "ls.run": "1" },
};

test("state mapping: neutral phases, unknown states are unknown", () => {
  expect(toPhase("started")).toBe("started");
  expect(toPhase("error")).toBe("error");
  expect(toPhase("build_failed")).toBe("error");
  for (const s of [
    "starting",
    "stopping",
    "archiving",
    "restoring",
    "building_snapshot",
    "pending_build",
  ])
    expect(toPhase(s)).toBe("transitional");
  expect(toPhase("archived")).toBe("archived");
  expect(toPhase("brand_new")).toBe("unknown");
  expect(toPhase(undefined)).toBe("unknown");
});

test("create with createDefaults sets auto-stop > 0, auto-delete on stop and the labels", async () => {
  const t = createMockDaytona();
  const p = createDaytonaProvider({ transport: t }) as unknown as Provider;
  const d = createDefaults(p, { label: "ls.fleet", value: "f1" }, 60);
  expect(d.unmet).toEqual([]);
  await p.create({ ...base, ...d.spec, labels: d.spec.labels });
  const o = t.created[0]!;
  expect(o.autoStopInterval).toBe(70);
  expect(o.autoDeleteInterval).toBe(0);
  expect(o.ttlMinutes).toBe(70);
  expect(o.labels).toEqual({ "ls.fleet": "f1" });
  expect(o.public).toBe(false);
});

test("a tiny ttl never becomes 0 (0 disables auto-stop)", async () => {
  const t = createMockDaytona();
  const p = createDaytonaProvider({ transport: t }) as unknown as Provider;
  await p.create({ ...base, ttlSec: 1 });
  expect(t.created[0]!.autoStopInterval).toBe(1);
  await expect(p.create({ ...base, ttlSec: 0 })).rejects.toBeInstanceOf(
    UnsupportedError,
  );
});

test("egress maps to one Daytona control; combined domains and cidrs are refused", async () => {
  const t = createMockDaytona();
  const p = createDaytonaProvider({ transport: t }) as unknown as Provider;
  await p.create({ ...base, egress: { policy: "none" } });
  await p.create({
    ...base,
    egress: { policy: "allowlist", domains: ["a.example"] },
  });
  await p.create({
    ...base,
    egress: { policy: "allowlist", cidrs: ["10.0.0.0/8"] },
  });
  expect(
    t.created.map((c) => [
      c.networkBlockAll,
      c.domainAllowList,
      c.networkAllowList,
    ]),
  ).toEqual([
    [true, undefined, undefined],
    [undefined, ["a.example"], undefined],
    [undefined, undefined, ["10.0.0.0/8"]],
  ]);
  await expect(
    p.create({
      ...base,
      egress: { policy: "allowlist", domains: ["a"], cidrs: ["10.0.0.0/8"] },
    }),
  ).rejects.toBeInstanceOf(UnsupportedError);
  expect(t.created).toHaveLength(3);
});

test("describe reports memory in MiB and a source other than snapshot is refused", async () => {
  const t = createMockDaytona();
  const p = createDaytonaProvider({ transport: t }) as unknown as Provider;
  const { id } = await p.create({
    ...base,
    resources: { vcpu: 2, memoryMiB: 2048 },
  });
  expect(t.created[0]!.memory).toBe(2);
  expect((await p.describe(id)).resources).toMatchObject({
    vcpu: 2,
    memoryMiB: 2048,
  });
  await expect(
    p.create({ ...base, source: { image: "x" } }),
  ).rejects.toBeInstanceOf(UnsupportedError);
});

test("memory that is not whole GiB is refused, not rounded", async () => {
  const p = createDaytonaProvider({
    transport: createMockDaytona(),
  }) as unknown as Provider;
  await expect(
    p.create({ ...base, resources: { memoryMiB: 512 } }),
  ).rejects.toBeInstanceOf(UnsupportedError);
});
