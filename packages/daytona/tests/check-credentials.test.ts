import { afterAll, describe, expect, spyOn, test } from "bun:test";
import type { Provider } from "@nc9/berth-sdk";
import { createDaytonaProvider } from "../src/index.ts";
import type { DaytonaTransport } from "../src/index.ts";
import { createMockDaytona } from "./mock-transport.ts";

const SECRET = "dtn_sk_test_SECRET_0123456789";

let mode = "ok";
const hits: { method: string; path: string }[] = [];
const server = Bun.serve({
  port: 0,
  async fetch(req) {
    hits.push({ method: req.method, path: new URL(req.url).pathname });
    if (req.headers.get("authorization") !== `Bearer ${SECRET}`)
      return new Response("bad", { status: 401 });
    // Hostile bodies: echo the credential back, to prove it is never relayed.
    const echo = `leaked ${SECRET}`;
    switch (mode) {
      case "401":
        return new Response(echo, { status: 401 });
      case "429":
        return new Response(echo, { status: 429 });
      case "503":
        return new Response(echo, { status: 503 });
      case "hang":
        return new Promise<Response>(() => {});
      default:
        return Response.json({ totalCpuQuota: 10 });
    }
  },
});
afterAll(() => server.stop(true));

/** A transport that does only the read call, against the fake server. */
function transport(key: string): DaytonaTransport {
  const base = createMockDaytona();
  return {
    ...base,
    async readLimits(signal) {
      const res = await fetch(`http://localhost:${server.port}/api/limits`, {
        headers: { authorization: `Bearer ${key}` },
        signal,
      });
      if (!res.ok)
        throw Object.assign(
          new Error(`HTTP ${res.status} ${await res.text()}`),
          {
            status: res.status,
          },
        );
      return res.json();
    },
  };
}

const make = (key = SECRET, checkTimeoutMs?: number) =>
  createDaytonaProvider({
    transport: transport(key),
    ...(checkTimeoutMs !== undefined && { checkTimeoutMs }),
  }) as unknown as Provider;

describe("daytona checkCredentials", () => {
  test("ok is a single read-only GET", async () => {
    mode = "ok";
    hits.length = 0;
    expect(await make().checkCredentials!()).toEqual({ ok: true });
    expect(hits).toEqual([{ method: "GET", path: "/api/limits" }]);
  });

  test.each([
    ["401", "auth"],
    ["429", "quota"],
    ["503", "provider"],
  ])("%s maps to %s", async (m, error) => {
    mode = m;
    const r = await make().checkCredentials!();
    expect(r).toMatchObject({ ok: false, error });
  });

  test("a hung server times out as network", async () => {
    mode = "hang";
    const started = Date.now();
    const r = await make(SECRET, 150).checkCredentials!();
    expect(r).toMatchObject({ ok: false, error: "network" });
    expect(Date.now() - started).toBeLessThan(2_000);
  });

  test("an unreachable server is network", async () => {
    const t = transport(SECRET);
    const dead = {
      ...t,
      readLimits: async (s: AbortSignal) => {
        await fetch("http://127.0.0.1:1/x", { signal: s });
      },
    };
    const p = createDaytonaProvider({ transport: dead }) as unknown as Provider;
    expect(await p.checkCredentials!()).toMatchObject({
      ok: false,
      error: "network",
    });
  });

  test("the default bound is 10 s", async () => {
    const real = globalThis.setTimeout;
    const delays: unknown[] = [];
    globalThis.setTimeout = ((fn: () => void, d?: number, ...a: unknown[]) => {
      delays.push(d);
      return real(fn, d, ...a);
    }) as typeof setTimeout;
    mode = "ok";
    try {
      await make().checkCredentials!();
    } finally {
      globalThis.setTimeout = real;
    }
    expect(delays).toContain(10_000);
  });

  test("the credential never appears in the result or logs", async () => {
    const logs = [
      spyOn(console, "log"),
      spyOn(console, "error"),
      spyOn(console, "warn"),
      spyOn(console, "info"),
      spyOn(console, "debug"),
    ];
    const results: unknown[] = [];
    try {
      for (const m of ["ok", "401", "429", "503"]) {
        mode = m;
        results.push(await make().checkCredentials!());
      }
      mode = "hang";
      results.push(await make(SECRET, 100).checkCredentials!());
    } finally {
      for (const l of logs) l.mockRestore();
    }
    expect(JSON.stringify(results)).not.toContain(SECRET);
    for (const l of logs)
      expect(JSON.stringify(l.mock.calls)).not.toContain(SECRET);
  });

  test("a transport without readLimits has no checkCredentials", () => {
    const p = createDaytonaProvider({
      transport: (({ readLimits: _r, ...rest }) => rest)(createMockDaytona()),
    });
    expect(
      (p as { checkCredentials?: unknown }).checkCredentials,
    ).toBeUndefined();
  });
});
