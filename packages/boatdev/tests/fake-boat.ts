import type { FetchLike } from "../src/client.ts";

interface Box {
  id: string;
  state: string;
  labels: Record<string, string>;
  type: string;
  network: { mode: string; allow: string[]; status: string };
  files: Map<string, Uint8Array>;
  /** get() calls left before a transitional state settles. */
  settle: number;
  settleTo: string;
  createdAt: string;
  updatedAt: string;
}

interface Proc {
  status: "running" | "exited";
  exitCode: number | null;
  out: string;
}

const SIZES: Record<string, { vcpu: number; memoryGB: number }> = {
  small: { vcpu: 2, memoryGB: 4 },
  default: { vcpu: 4, memoryGB: 8 },
  large: { vcpu: 8, memoryGB: 16 },
  xlarge: { vcpu: 16, memoryGB: 32 },
};
const ALPHABET = "23456789abcdefghjkmnpqrstuvwxyz";
const enc = new TextEncoder();

/** The inverse of buildCommand's quoting: `sh -c '<script>' 2>&1`. */
function unwrap(command: string): string {
  const m = /^sh -c (.*) 2>&1$/s.exec(command);
  if (!m) throw new Error(`fake boat: unexpected command ${command}`);
  return m[1]!.slice(1, -1).replaceAll(`'\\''`, "'");
}
function tokens(s: string): string[] {
  return [...s.matchAll(/'((?:[^']|'\\'')*)'|(\S+)/g)].map((m) =>
    m[1] !== undefined ? m[1].replaceAll(`'\\''`, "'") : m[2]!,
  );
}

export interface FakeBoat {
  fetch: FetchLike;
  readonly boxes: Map<string, Box>;
  /** Every request: method, path and query (no headers, no bodies). */
  readonly urls: string[];
  /** Every request's headers, for credential checks. */
  readonly headers: Record<string, string>[];
  readonly createBodies: Record<string, any>[];
  readonly stopped: string[];
  readonly deleted: string[];
  /** Network `status` the next create reports forever (default: enforced). */
  stuckNetwork: boolean;
  seed(o: {
    state: string;
    labels?: Record<string, string>;
    updatedAt?: string;
  }): string;
}

export function createFakeBoat(): FakeBoat {
  const boxes = new Map<string, Box>();
  const procs = new Map<string, Proc[]>();
  const ops = new Map<string, { id: string; polls: number }>();
  const urls: string[] = [];
  const headers: Record<string, string>[] = [];
  const createBodies: Record<string, any>[] = [];
  const stopped: string[] = [];
  const deleted: string[] = [];
  let seq = 0;
  const now = () => new Date().toISOString();

  const newId = () => {
    let n = ++seq;
    let s = "";
    for (let i = 0; i < 8; i++) {
      s = ALPHABET[n % 31]! + s;
      n = Math.floor(n / 31);
    }
    return `bx_${s}`;
  };

  const view = (b: Box) => {
    const size = SIZES[b.type]!;
    return {
      id: b.id,
      name: b.id,
      state: b.state,
      labels: b.labels,
      type: b.type,
      ...size,
      createdAt: b.createdAt,
      updatedAt: b.updatedAt,
      desktopAvailable: false,
      snapshotAvailable: false,
      network: { ...b.network, updatedAt: now() },
    };
  };

  const settle = (b: Box) => {
    if (b.settle > 0 && --b.settle === 0) b.state = b.settleTo;
  };

  const fake: FakeBoat = {
    boxes,
    urls,
    headers,
    createBodies,
    stopped,
    deleted,
    stuckNetwork: false,
    seed(o) {
      const id = newId();
      const t = o.updatedAt ?? now();
      boxes.set(id, {
        id,
        state: o.state,
        labels: o.labels ?? {},
        type: "default",
        network: { mode: "open", allow: [], status: "none" },
        files: new Map(),
        settle: 0,
        settleTo: o.state,
        createdAt: t,
        updatedAt: t,
      });
      procs.set(id, []);
      return id;
    },
    async fetch(url, init) {
      const u = new URL(url);
      const path = u.pathname.replace(/^\/api\/v1/, "");
      urls.push(`${init.method} ${path}${u.search}`);
      headers.push({ ...init.headers });
      const body = init.body ? JSON.parse(init.body) : undefined;
      const reply = (status: number, json: unknown) => ({
        status,
        text: async () => JSON.stringify(json),
      });
      const err = (status: number, code: string, message = code) =>
        reply(status, {
          ok: false,
          status,
          code,
          message,
          error: { code, message, status },
        });
      if (init.headers.authorization !== "Bearer boat_test")
        return err(401, "unauthorized");

      if (init.method === "POST" && path === "/sandboxes") {
        createBodies.push(body);
        const id = fake.seed({ state: "provisioning", labels: body.labels });
        const b = boxes.get(id)!;
        b.type = body.type ?? "default";
        const n = body.network;
        b.network = {
          mode: n.mode,
          allow: n.allow ?? [],
          status: fake.stuckNetwork
            ? "pending"
            : n.mode === "open"
              ? "none"
              : "enforced",
        };
        b.settle = 2;
        b.settleTo = "ready";
        return reply(202, {
          ok: true,
          status: "provisioning",
          sandbox: view(b),
        });
      }
      if (init.method === "GET" && path === "/sandboxes") {
        const want = u.searchParams
          .getAll("label")
          .map((l) => l.split("=") as [string, string]);
        const list = [...boxes.values()].filter((b) =>
          want.every(([k, v]) => b.labels[k] === v),
        );
        return reply(200, {
          ok: true,
          sandboxes: list.map(view),
          pageInfo: { nextCursor: null, hasMore: false, limit: 200 },
        });
      }
      const dop = /^\/deletion-operations\/(bdop_[a-f0-9]{32})$/.exec(path);
      if (dop) {
        const op = ops.get(dop[1]!);
        if (!op) return err(404, "not_found");
        const done = ++op.polls >= 2;
        if (done && boxes.delete(op.id)) deleted.push(op.id);
        return reply(200, {
          ok: true,
          operation: { id: dop[1], status: done ? "completed" : "processing" },
        });
      }
      const m = /^\/sandboxes\/(bx_[^/]+)(?:\/(.*))?$/.exec(path);
      if (!m) return err(404, "not_found");
      const b = boxes.get(m[1]!);
      const sub = m[2];
      if (!b) return err(404, "not_found");

      if (!sub && init.method === "GET") {
        const out = view(b);
        settle(b);
        return reply(200, { ok: true, type: "sandbox.info", sandbox: out });
      }
      if (!sub && init.method === "DELETE") {
        if (init.headers["x-ascii-confirm-delete"] !== b.id)
          return err(409, "confirm_required");
        const id = `bdop_${String(seq++).padStart(32, "0")}`;
        ops.set(id, { id: b.id, polls: 0 });
        return reply(202, { ok: true, operation: { id, status: "pending" } });
      }
      if (sub === "stop") {
        stopped.push(b.id);
        if (b.state === "archived")
          return reply(200, { ok: true, status: "archived" });
        b.state = "archiving";
        b.settle = 2;
        b.settleTo = "archived";
        return reply(202, { ok: true, status: "archiving" });
      }
      if (sub === "resume") {
        b.state = "provisioning";
        b.settle = 2;
        b.settleTo = "ready";
        return reply(202, { ok: true, status: "resuming" });
      }
      if (sub === "files") {
        const p =
          init.method === "PUT" ? body.path : u.searchParams.get("path")!;
        if (!/^\/(home\/user|tmp)\//.test(p)) return err(400, "invalid_path");
        if (init.method === "PUT") {
          b.files.set(p, new Uint8Array(Buffer.from(body.content, "base64")));
          return reply(200, {
            ok: true,
            type: "file.written",
            size: body.content.length,
          });
        }
        if (init.method === "DELETE") {
          if (!b.files.delete(p)) return err(404, "not_found");
          return reply(200, { ok: true, type: "file.deleted" });
        }
        const f = b.files.get(p);
        if (!f) return err(404, "not_found");
        return reply(200, {
          ok: true,
          type: "file.read",
          content: Buffer.from(f).toString("base64"),
          encoding: "base64",
          size: f.length,
        });
      }
      if (sub === "commands" && init.method === "POST") {
        if (b.state === "archived") return err(409, "sandbox_not_ready");
        const script = unwrap(body.command);
        const env: Record<string, string> = {};
        const src =
          /^set -a; \. '([^']*)'; set \+a; rm -f '[^']*'; (.*)$/s.exec(script);
        let rest = script;
        if (src) {
          const f = b.files.get(src[1]!);
          for (const line of new TextDecoder().decode(f).split("\n")) {
            const e = /^export ([A-Za-z_]\w*)='(.*)'$/.exec(line);
            if (e) env[e[1]!] = e[2]!.replaceAll(`'\\''`, "'");
          }
          b.files.delete(src[1]!);
          rest = src[2]!;
        }
        const argv = tokens(rest.replace(/^timeout \d+ /, ""));
        const [bin, ...args] = argv;
        let out = "";
        let exitCode = 0;
        if (bin === "echo") out = args.join(" ") + "\n";
        else if (bin === "printenv") out = (env[args[0]!] ?? "") + "\n";
        else if (bin === "false") exitCode = 1;
        const list = procs.get(b.id)!;
        list.push({ status: "exited", exitCode, out });
        return reply(200, {
          ok: true,
          type: "command.started",
          success: true,
          processId: list.length,
          pid: 100 + list.length,
          command: body.command,
          startedAt: now(),
        });
      }
      const c = /^commands\/(\d+)$/.exec(sub ?? "");
      if (c && init.method === "GET") {
        const p = procs.get(b.id)![Number(c[1]) - 1];
        if (!p) return err(404, "not_found");
        const off = Number(u.searchParams.get("stdoutOffset") ?? 0);
        const data = enc.encode(p.out);
        // The server cuts mid-character like a byte-offset read would; JSON carries the text it decodes to.
        const tail = new TextDecoder().decode(data.subarray(off));
        return reply(200, {
          ok: true,
          type: "command.status",
          success: true,
          processId: Number(c[1]),
          status: p.status,
          running: p.status === "running",
          exitCode: p.exitCode,
          stdout: tail,
          stderr: "",
          stdoutNextOffset: data.length,
        });
      }
      return err(404, "not_found");
    },
  };
  return fake;
}
