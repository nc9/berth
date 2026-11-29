import { expect, test } from "bun:test";
import {
  createDefaults,
  NotFoundError,
  ProviderError,
  UnsupportedError,
  type Provider,
  type SandboxSpec,
} from "@nc9/berth-sdk";
import {
  BOATDEV_INFO,
  buildCommand,
  checkBaseUrl,
  createBoatdevProvider,
  mapEgress,
  pickType,
  readEgress,
  toPhase,
  toSandboxState,
  type BoatdevProvider,
} from "../src/index.ts";
import { createFakeBoat } from "./fake-boat.ts";

const base: SandboxSpec = {
  source: { snapshot: "snap" },
  egress: { policy: "open" },
  labels: { "ls.run": "1" },
};

function setup() {
  const fake = createFakeBoat();
  const p = createBoatdevProvider({
    apiKey: "boat_test",
    fetch: fake.fetch,
    sleep: async () => {},
  });
  return { fake, p };
}
const asProvider = (p: BoatdevProvider) => p as unknown as Provider;

test("create sends snapshot, labels, ttl, size and network; key only as bearer", async () => {
  const { fake, p } = setup();
  await p.create({
    ...base,
    resources: { vcpu: 8, memoryMiB: 16384 },
    ttlSec: 600,
    egress: {
      policy: "allowlist",
      domains: ["github.com"],
      cidrs: ["192.0.2.0/24"],
    },
  });
  expect(fake.createBodies[0]).toMatchObject({
    from: "snap",
    type: "large",
    ttlSeconds: 600,
    labels: { "ls.run": "1" },
    network: { mode: "allow", allow: ["github.com", "192.0.2.0/24"] },
  });
  expect(fake.urls.join("\n")).not.toContain("boat_test");
  expect(
    fake.headers.every((h) => h.authorization === "Bearer boat_test"),
  ).toBe(true);
});

test("describe reads resources and the allowlist back from the provider", async () => {
  const { p } = setup();
  const { id } = await p.create({
    ...base,
    egress: {
      policy: "allowlist",
      domains: ["github.com", "*.npmjs.org"],
      cidrs: ["192.0.2.0/24"],
    },
  });
  const d = await p.describe(id);
  expect(d.egress).toEqual({
    policy: "allowlist",
    domains: ["github.com", "*.npmjs.org"],
    cidrs: ["192.0.2.0/24"],
  });
  expect(d.resources).toEqual({ vcpu: 4, memoryMiB: 8192 });
  expect(d.state).toBe("running");
  expect(d.requested).toBeUndefined();
});

test("egress mapping: none is deny, empty allowlist is deny, open is open", () => {
  expect(mapEgress(BOATDEV_INFO, { policy: "none" })).toEqual({ mode: "deny" });
  expect(mapEgress(BOATDEV_INFO, { policy: "allowlist" })).toEqual({
    mode: "deny",
  });
  expect(mapEgress(BOATDEV_INFO, { policy: "open" })).toEqual({ mode: "open" });
});

test("egress: unsupported policies and over-cap lists are refused before any request", async () => {
  const { fake, p } = setup();
  for (const egress of [
    { policy: "deny-all-except-proxy" as const },
    { policy: "proxy-domain-filtered" as const },
    {
      policy: "allowlist" as const,
      domains: Array.from({ length: 101 }, (_, i) => `d${i}.example.com`),
    },
    {
      policy: "allowlist" as const,
      domains: Array.from({ length: 60 }, (_, i) => `d${i}.example.com`),
      cidrs: Array.from({ length: 41 }, (_, i) => `10.0.${i}.0/24`),
    },
    { policy: "allowlist" as const, domains: ["bad entry"] },
  ])
    await expect(p.create({ ...base, egress })).rejects.toBeInstanceOf(
      UnsupportedError,
    );
  expect(fake.urls).toEqual([]);
});

test("readEgress leaves out a policy that is not enforced", () => {
  expect(readEgress({ mode: "deny", status: "pending" })).toBeUndefined();
  expect(readEgress({ mode: "deny", status: "enforced" })).toEqual({
    policy: "none",
  });
  expect(readEgress(undefined)).toBeUndefined();
});

test("a network policy that never becomes enforced destroys the sandbox and throws", async () => {
  const { fake, p } = setup();
  fake.stuckNetwork = true;
  const slow = createBoatdevProvider({
    apiKey: "boat_test",
    fetch: fake.fetch,
    sleep: async () => {},
    readyTimeoutMs: 0,
  });
  await expect(
    slow.create({ ...base, egress: { policy: "none" } }),
  ).rejects.toBeInstanceOf(ProviderError);
  expect(fake.boxes.size).toBe(0);
  void p;
});

test("create refuses what boat.dev cannot do, before any request", async () => {
  const { fake, p } = setup();
  const bad: Partial<SandboxSpec>[] = [
    { source: { image: "alpine:3" } },
    { source: { template: "t" } },
    { resources: { vcpu: 1 } },
    { resources: { vcpu: 4, memoryMiB: 4096 } },
    { resources: { diskGiB: 10 } },
    { resources: { gpu: { type: "a100", count: 1 } } },
    { region: "de" },
    { ttlSec: 0 },
    { ttlSec: 2_592_001 },
    { labels: { "bad key": "x" } },
    { labels: { k: "x".repeat(257) } },
    {
      labels: Object.fromEntries(
        Array.from({ length: 21 }, (_, i) => [`k${i}`, "v"]),
      ),
    },
  ];
  for (const o of bad)
    await expect(p.create({ ...base, ...o })).rejects.toBeInstanceOf(
      UnsupportedError,
    );
  expect(fake.urls).toEqual([]);
});

test("pickType matches whole classes only", () => {
  expect(pickType(undefined)).toBeUndefined();
  expect(pickType({ vcpu: 2 })).toBe("small");
  expect(pickType({ memoryMiB: 32768 })).toBe("xlarge");
  expect(() => pickType({ vcpu: 3 })).toThrow(UnsupportedError);
});

test("defaultType applies when no resources are requested", async () => {
  const fake = createFakeBoat();
  const p = createBoatdevProvider({
    apiKey: "boat_test",
    fetch: fake.fetch,
    sleep: async () => {},
    defaultType: "small",
  });
  await p.create(base);
  expect(fake.createBodies[0]!.type).toBe("small");
});

test("exec: env travels in a file, never argv or the command string, and is removed", async () => {
  const { fake, p } = setup();
  const { id } = await p.create(base);
  const { execId } = await p.exec.start(id, {
    command: ["printenv", "TOKEN"],
    env: { TOKEN: "s3cr'et" },
    timeoutSec: 5,
  });
  const post = fake.urls.findIndex((u) => u.endsWith("/commands"));
  expect(post).toBeGreaterThan(-1);
  const logs = await p.exec.logs(id, execId, 0);
  expect(logs.data).toBe("s3cr'et\n");
  expect([...fake.boxes.get(id)!.files.keys()]).toEqual([]);
});

test("buildCommand quotes argv, folds stderr, adds timeout", () => {
  expect(buildCommand({ argv: ["echo", "a b", "it's"], timeoutSec: 1.2 })).toBe(
    `sh -c 'timeout 2 '\\''echo'\\'' '\\''a b'\\'' '\\''it'\\''\\'\\'''\\''s'\\''' 2>&1`,
  );
});

test("exec status: exited carries the code; unknown exec is NotFound", async () => {
  const { p } = setup();
  const { id } = await p.create(base);
  const { execId } = await p.exec.start(id, { command: ["false"] });
  expect(await p.exec.status(id, execId)).toEqual({
    state: "exited",
    exitCode: 1,
  });
  await expect(p.exec.status(id, "999")).rejects.toBeInstanceOf(NotFoundError);
  await expect(p.exec.status(id, "../x")).rejects.toBeInstanceOf(NotFoundError);
});

test("logs pages by the server byte offset", async () => {
  const { p } = setup();
  const { id } = await p.create(base);
  const { execId } = await p.exec.start(id, { command: ["echo", "héllo"] });
  const a = await p.exec.logs(id, execId, 0);
  expect(a.data).toBe("héllo\n");
  expect(a.nextOffset).toBe(7);
  expect((await p.exec.logs(id, execId, a.nextOffset)).data).toBe("");
});

test("files: missing file is NotFound; over 5 MiB is refused", async () => {
  const { p } = setup();
  const { id } = await p.create(base);
  await expect(p.files.download(id, "/tmp/none")).rejects.toBeInstanceOf(
    NotFoundError,
  );
  await expect(
    p.files.upload(id, "/tmp/big", new Uint8Array(5 * 1024 * 1024 + 1)),
  ).rejects.toBeInstanceOf(UnsupportedError);
});

test("ids are validated before they reach a URL", async () => {
  const { fake, p } = setup();
  await expect(p.describe("../../etc")).rejects.toBeInstanceOf(NotFoundError);
  await expect(p.destroy("bx_x")).rejects.toBeInstanceOf(NotFoundError);
  expect(fake.urls).toEqual([]);
});

test("destroy sends the confirm header, waits for the operation, and is idempotent", async () => {
  const { fake, p } = setup();
  const { id } = await p.create(base);
  await p.destroy(id);
  const del = fake.headers.find((h) => h["x-ascii-confirm-delete"]);
  expect(del?.["x-ascii-confirm-delete"]).toBe(id);
  expect(fake.deleted).toEqual([id]);
  await p.destroy(id);
});

test("errors carry status and code but never the key", async () => {
  const fake = createFakeBoat();
  const p = createBoatdevProvider({
    apiKey: "boat_wrong",
    fetch: fake.fetch,
    sleep: async () => {},
  });
  const err = await p.create(base).catch((e: unknown) => e as Error);
  expect(err).toBeInstanceOf(ProviderError);
  expect((err as Error).message).toContain("401 unauthorized");
  expect((err as Error).message).not.toContain("boat_wrong");
  const leaky = createBoatdevProvider({
    apiKey: "boat_secretkey",
    fetch: async () => {
      throw new Error("connect failed for boat_secretkey");
    },
  });
  const e2 = await leaky
    .describe("bx_23456789")
    .catch((e: unknown) => e as Error);
  expect((e2 as Error).message).not.toContain("boat_secretkey");
  expect((e2 as ProviderError).cause).toBeUndefined();
});

test("baseUrl must be https without credentials", () => {
  expect(checkBaseUrl("https://boat.dev/api/v1/")).toBe(
    "https://boat.dev/api/v1",
  );
  expect(() => checkBaseUrl("https://user:pw@boat.dev/api/v1")).toThrow();
  expect(() => checkBaseUrl("https://boat.dev/api/v1?key=x")).toThrow();
  expect(() => checkBaseUrl("http://boat.dev/api/v1")).toThrow();
  expect(() => createBoatdevProvider({ apiKey: "" })).toThrow();
});

test("pause is stop and waits for archived; resume waits for ready", async () => {
  const { p } = setup();
  const { id } = await p.create(base);
  await p.pause(id);
  expect((await p.describe(id)).state).toBe("paused");
  await p.resume(id);
  expect((await p.describe(id)).state).toBe("running");
});

test("state mapping: archived is stopped (never reap's archived); unknown stays unknown", () => {
  expect(toPhase("archived")).toBe("stopped");
  expect(toPhase("archiving")).toBe("transitional");
  expect(toPhase("running")).toBe("started");
  expect(toPhase("error")).toBe("error");
  expect(toPhase("cancelled")).toBe("unknown");
  expect(toPhase("some_future_state")).toBe("unknown");
  expect(toSandboxState("provisioning")).toBe("creating");
  expect(toSandboxState("cancelled")).toBe("destroyed");
  expect(toSandboxState("archiving")).toBe("unknown");
});

test("lifecycle: list, get, stop, delete; get returns null when gone", async () => {
  const { fake, p } = setup();
  const old = new Date(Date.now() - 3 * 3600_000).toISOString();
  const mine = fake.seed({
    state: "idle",
    labels: { owner: "me" },
    updatedAt: old,
  });
  fake.seed({ state: "idle", labels: { owner: "you" } });
  const list = await p.lifecycle.list({ owner: "me" });
  expect(list.map((s) => s.id)).toEqual([mine]);
  expect(list[0]).toMatchObject({
    phase: "started",
    rawState: "idle",
    vcpu: 4,
    startedAt: Date.parse(old),
  });
  await p.lifecycle.stop(mine);
  expect(fake.stopped).toEqual([mine]);
  await p.lifecycle.delete(mine);
  expect(await p.lifecycle.get(mine)).toBeNull();
});

test("createDefaults reports that auto-delete on stop is unmet; create ignores the flag", async () => {
  const { fake, p } = setup();
  const d = createDefaults(
    asProvider(p),
    { label: "ls.fleet", value: "f1" },
    60,
  );
  expect(d.unmet).toEqual(["auto-delete on stop is not supported"]);
  expect(d.spec.ttlSec).toBe(4200);
  await p.create({ ...base, ...d.spec });
  expect(fake.createBodies[0]).toMatchObject({
    ttlSeconds: 4200,
    labels: { "ls.fleet": "f1" },
  });
  expect(JSON.stringify(fake.createBodies[0])).not.toContain("autoDelete");
});

test("destroyByLabels refuses an empty filter and removes only matches", async () => {
  const { fake, p } = setup();
  const a = await p.create({ ...base, labels: { g: "a" } });
  const b = await p.create({ ...base, labels: { g: "b" } });
  await expect(p.destroyByLabels({})).rejects.toThrow();
  expect(await p.destroyByLabels({ g: "a" })).toBe(1);
  expect([...fake.boxes.keys()]).toEqual([b.id]);
  void a;
});

test("info declares what boat.dev cannot do", () => {
  expect(BOATDEV_INFO.createFrom).toEqual(["snapshot"]);
  expect(BOATDEV_INFO.snapshot).toBe(false);
  expect(BOATDEV_INFO.resources).toEqual({
    vcpu: false,
    memory: false,
    disk: false,
    gpu: false,
  });
  expect(BOATDEV_INFO.network.egressPolicy).not.toContain(
    "deny-all-except-proxy",
  );
});

test("buildCommand puts cwd in the shell string, quoted", () => {
  expect(buildCommand({ argv: ["ls"], cwd: "/tmp/a b" })).toContain(
    `cd '\\''/tmp/a b'\\'' || exit 1; `,
  );
});

test("logs trust the server's offsets over the re-encoded length", async () => {
  const { fake, p } = setup();
  const { id } = await p.create(base);
  const { execId } = await p.exec.start(id, { command: ["echo", "hi"] });
  const wrap = (extra: Record<string, unknown>) =>
    createBoatdevProvider({
      apiKey: "boat_test",
      sleep: async () => {},
      fetch: async (input, init) => {
        const res = await fake.fetch(input, init);
        if (!String(input).includes("/commands/")) return res;
        const json = JSON.parse(await res.text()) as Record<string, unknown>;
        return {
          status: res.status,
          text: async () => JSON.stringify({ ...json, ...extra }),
        };
      },
    });
  const cut = await wrap({ stdout: "a\uFFFD", stdoutNextOffset: 2 }).exec.logs(
    id,
    execId,
    0,
  );
  expect(cut.nextOffset).toBe(2);
  const replaced = await wrap({
    stdout: "abc",
    stdoutOffset: 0,
    stdoutNextOffset: 3,
  }).exec.logs(id, execId, 100);
  expect(replaced.nextOffset).toBe(3);
});

test("a failed command start deletes the env file", async () => {
  const fake = createFakeBoat();
  const p = createBoatdevProvider({
    apiKey: "boat_test",
    sleep: async () => {},
    fetch: async (input, init) => {
      if (init?.method === "POST" && String(input).endsWith("/commands"))
        return {
          status: 502,
          text: async () =>
            JSON.stringify({ ok: false, code: "boat_direct_failed" }),
        };
      return fake.fetch(input, init);
    },
  });
  const { id } = await p.create(base);
  await expect(
    p.exec.start(id, { command: ["true"], env: { A: "b" } }),
  ).rejects.toThrow();
  expect([...fake.boxes.get(id)!.files.keys()]).toEqual([]);
});

test("a malformed create id is destroyed best-effort, then create throws", async () => {
  const fake = createFakeBoat();
  const deletes: string[] = [];
  const p = createBoatdevProvider({
    apiKey: "boat_test",
    sleep: async () => {},
    fetch: async (input, init) => {
      const url = String(input);
      if (init?.method === "POST" && url.endsWith("/sandboxes")) {
        const res = await fake.fetch(input, init);
        const j = JSON.parse(await res.text());
        j.sandbox.id = "weird_id";
        return { status: res.status, text: async () => JSON.stringify(j) };
      }
      if (init?.method === "DELETE") {
        deletes.push(url);
        return { status: 200, text: async () => JSON.stringify({ ok: true }) };
      }
      return fake.fetch(input, init);
    },
  });
  await expect(p.create(base)).rejects.toThrow(/may have leaked/);
  expect(deletes).toHaveLength(1);
  expect(deletes[0]).toEndWith("/sandboxes/weird_id");
});
