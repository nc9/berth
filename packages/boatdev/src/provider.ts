import {
  BerthError,
  NotFoundError,
  ProviderError,
  UnsupportedError,
  type ExecStatus,
  type Labels,
  type LifecycleSandbox,
  type Provider,
  type ProviderInfo,
  type ProviderLifecycle,
  type SandboxDescription,
  type SandboxSpec,
  type SandboxSummary,
} from "@nc9/berth-sdk";
import {
  createBoatClient,
  redact,
  type BoatClient,
  type FetchLike,
} from "./client.ts";
import { mapEgress, readEgress } from "./egress.ts";
import { pickType, type BoatType } from "./sizes.ts";
import { READY_STATES, toPhase, toSandboxState } from "./states.ts";

/**
 * Declared from https://docs.boat.dev (read 2026-11-29); no live account has
 * been used. Anything the docs do not state is left out or marked here.
 */
export const BOATDEV_INFO = {
  id: "boatdev",
  // The catalog calls it "linux-vm"; the docs do not name the hypervisor.
  isolation: "vm",
  // `from` takes a saved snapshot name or share code. No image source is documented.
  createFrom: ["snapshot"],
  exec: { detached: true, logsByOffset: true, streaming: false, tty: false },
  files: true,
  network: {
    // open | deny | allow. The 100-entry cap is shared by domains and CIDRs.
    egressPolicy: ["none", "open", "allowlist"],
    domainMax: 100,
    cidrMax: 100,
    mutuallyExclusive: false,
    ingress: true,
  },
  // Sizes are fixed machine classes, not free-form: false here means "not
  // free-form". create() accepts vcpu/memoryMiB only when a class matches exactly.
  resources: { vcpu: false, memory: false, disk: false, gpu: false },
  ttl: true,
  labels: true,
  list: true,
  listByLabel: true,
  os: ["linux"],
  arch: ["x86_64"],
  // "No pause" in the docs: pause is stop (disk kept), resume is resume.
  pause: true,
  // Saved snapshots exist, but their save call is not wired here.
  snapshot: false,
  // vcpu and memory come from GET /sandboxes/{id}; outbound network policy too.
  readback: { resources: "provider", egress: "provider" },
} as const satisfies ProviderInfo;

export type BoatdevProvider = Provider<typeof BOATDEV_INFO> & {
  lifecycle: ProviderLifecycle;
};

export interface BoatdevOptions {
  /** From the consumer; never read from the environment, never logged. */
  apiKey: string;
  /** Default https://boat.dev/api/v1. */
  baseUrl?: string;
  /** Billing org (`team_...`, name or `personal`), sent as X-Boat-Org. */
  org?: string;
  /** Machine class when a create names no resources. Default: none sent, so a create from a snapshot takes the snapshot's original size. */
  defaultType?: BoatType;
  /** Test seam. Defaults to the global fetch. */
  fetch?: FetchLike;
  /** Test seam. */
  sleep?: (ms: number) => Promise<void>;
  pollIntervalMs?: number;
  /** Create and resume wait this long for ready. Default 120000. */
  readyTimeoutMs?: number;
  /** Pause waits this long for archived. Default 120000. */
  stopTimeoutMs?: number;
  /** Destroy waits this long for the deletion to complete. Default 60000. */
  deleteTimeoutMs?: number;
}

/** Largest chunk one logs() call returns. */
export const LOG_PAGE_BYTES = 64 * 1024;
/** Inline file limit (docs): larger files need the upload-url endpoints, not wired here. */
export const FILE_MAX_BYTES = 5 * 1024 * 1024;
const TTL_MAX_SEC = 2_592_000;
const LABEL_KEY = /^[A-Za-z0-9][A-Za-z0-9._/-]{0,62}$/;
const ID = /^bx_[2-9a-hjkmnp-z]{8}$/;
const ENV_NAME = /^[A-Za-z_][A-Za-z0-9_]{0,127}$/;
const PID = /^[1-9][0-9]{0,15}$/;
const MIB_PER_GIB = 1024;

/** Index after the last complete UTF-8 sequence. */
export function completeUtf8End(bytes: Uint8Array): number {
  for (let back = 1; back <= Math.min(3, bytes.length); back++) {
    const b = bytes[bytes.length - back] ?? 0;
    if ((b & 0xc0) === 0x80) continue;
    const need = b >= 0xf0 ? 4 : b >= 0xe0 ? 3 : b >= 0xc0 ? 2 : 1;
    return need > back ? bytes.length - back : bytes.length;
  }
  return bytes.length;
}

/** Single-quotes a string for POSIX sh. */
export function shellQuote(s: string): string {
  return `'${s.replaceAll("'", `'\\''`)}'`;
}

/**
 * The command string for a detached exec. boat.dev takes one string and has
 * no env or stdin fields, so: argv is quoted, stderr is folded into stdout
 * (logs() reads one stream), a timeout uses `timeout`, and env values are
 * sourced from a file written through the files API (never argv) and removed
 * at once. That the string runs under a POSIX shell is not stated in the docs.
 */
export function buildCommand(o: {
  argv: string[];
  envFile?: string;
  cwd?: string;
  timeoutSec?: number;
}): string {
  const cmd = o.argv.map(shellQuote).join(" ");
  const timed =
    o.timeoutSec !== undefined
      ? `timeout ${Math.max(1, Math.ceil(o.timeoutSec))} ${cmd}`
      : cmd;
  const env = o.envFile
    ? `set -a; . ${shellQuote(o.envFile)}; set +a; rm -f ${shellQuote(o.envFile)}; `
    : "";
  const cd = o.cwd !== undefined ? `cd ${shellQuote(o.cwd)} || exit 1; ` : "";
  return `sh -c ${shellQuote(env + cd + timed)} 2>&1`;
}

const ms = (iso: unknown) => {
  const t = typeof iso === "string" ? Date.parse(iso) : Number.NaN;
  return Number.isNaN(t) ? undefined : t;
};

/** What the adapter reads of a boat.dev sandbox object. */
interface BoatSandbox {
  id: string;
  name?: string;
  state?: string;
  labels?: Labels;
  vcpu?: number;
  memoryGB?: number;
  createdAt?: string;
  updatedAt?: string;
  error?: string | null;
  network?: { mode: string; allow?: string[]; status?: string };
  stop?: { status?: string } | null;
}

export function toLifecycle(s: BoatSandbox): LifecycleSandbox {
  const phase = toPhase(s.state);
  const changed = ms(s.updatedAt) ?? ms(s.createdAt);
  return {
    id: s.id,
    ...(s.name !== undefined && { name: s.name }),
    labels: { ...s.labels },
    phase,
    ...(s.state !== undefined && { rawState: s.state }),
    ...(s.vcpu !== undefined && { vcpu: s.vcpu }),
    // updatedAt is the closest documented timestamp to "last state change".
    ...(phase === "started" && changed !== undefined && { startedAt: changed }),
    ...(changed !== undefined && { stateChangedAt: changed }),
  };
}

export function createBoatdevProvider(
  options: BoatdevOptions,
): BoatdevProvider {
  const { apiKey } = options;
  const client: BoatClient = createBoatClient({
    apiKey,
    ...(options.baseUrl !== undefined && { baseUrl: options.baseUrl }),
    ...(options.fetch && { fetch: options.fetch }),
  });
  const sleep = options.sleep ?? ((t) => new Promise((r) => setTimeout(r, t)));
  const pollMs = options.pollIntervalMs ?? 1000;
  const readyTimeout = options.readyTimeoutMs ?? 120_000;
  const stopTimeout = options.stopTimeoutMs ?? 120_000;
  const deleteTimeout = options.deleteTimeoutMs ?? 60_000;
  const orgHeader: Record<string, string> =
    options.org !== undefined ? { "x-boat-org": options.org } : {};

  const req = (
    what: string,
    method: string,
    path: string,
    r: {
      query?: [string, string][];
      body?: unknown;
      headers?: Record<string, string>;
    } = {},
    allow: readonly number[] = [],
  ) =>
    client.request(
      what,
      method,
      path,
      { ...r, headers: { ...orgHeader, ...r.headers } },
      allow,
    );

  const checkId = (id: string): string => {
    if (!ID.test(id)) throw new NotFoundError("boatdev: sandbox not found");
    return id;
  };

  async function getBox(id: string): Promise<BoatSandbox> {
    const { json } = await req("get", "GET", `/sandboxes/${checkId(id)}`);
    const s = json?.sandbox as BoatSandbox | undefined;
    if (!s)
      throw new ProviderError("boatdev", "get failed: unexpected response");
    // `cancelled` is reported once with only id, state and error, then 404.
    if (s.state === "cancelled")
      throw new NotFoundError("boatdev: sandbox was cancelled");
    return s;
  }

  async function listBoxes(labels: Labels): Promise<BoatSandbox[]> {
    const out: BoatSandbox[] = [];
    let cursor: string | undefined;
    for (let page = 0; page < 100; page++) {
      const { json } = await req("list", "GET", "/sandboxes", {
        query: [
          ["limit", "200"],
          ...Object.entries(labels).map(([k, v]): [string, string] => [
            "label",
            `${k}=${v}`,
          ]),
          ...(cursor ? [["cursor", cursor] as [string, string]] : []),
        ],
      });
      out.push(...((json?.sandboxes ?? []) as BoatSandbox[]));
      cursor = json?.pageInfo?.hasMore ? json.pageInfo.nextCursor : undefined;
      if (!cursor) break;
    }
    // Never trust the server filter alone.
    return out.filter((s) =>
      Object.entries(labels).every(([k, v]) => s.labels?.[k] === v),
    );
  }

  /** Polls until `done`; a terminal failure state throws. */
  async function waitFor(
    id: string,
    what: string,
    timeoutMs: number,
    done: (s: BoatSandbox) => boolean,
  ): Promise<BoatSandbox> {
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      const s = await getBox(id);
      if (s.state === "error")
        throw new ProviderError(
          "boatdev",
          `${what}: sandbox entered state error${s.error ? `: ${redact(String(s.error), apiKey).slice(0, 200)}` : ""}`,
        );
      if (done(s)) return s;
      if (Date.now() > deadline)
        throw new ProviderError(
          "boatdev",
          `${what}: timed out waiting for ${s.state ?? "unknown"}`,
        );
      await sleep(pollMs);
    }
  }

  async function destroy(id: string): Promise<void> {
    checkId(id);
    let res;
    try {
      res = await req("destroy", "DELETE", `/sandboxes/${id}`, {
        headers: { "x-ascii-confirm-delete": id },
      });
    } catch (err) {
      if (err instanceof NotFoundError) return;
      throw err;
    }
    const opId = res.json?.operation?.id as string | undefined;
    if (!opId || res.json?.operation?.status === "completed") return;
    if (!/^bdop_[a-f0-9]{32}$/.test(opId))
      throw new ProviderError(
        "boatdev",
        "destroy failed: unexpected operation id",
      );
    const deadline = Date.now() + deleteTimeout;
    for (;;) {
      const { json } = await req(
        "destroy",
        "GET",
        `/deletion-operations/${opId}`,
      ).catch((err) => {
        if (err instanceof NotFoundError)
          return { json: { operation: { status: "completed" } } };
        throw err;
      });
      if (json?.operation?.status === "completed") return;
      if (Date.now() > deadline)
        throw new ProviderError(
          "boatdev",
          "destroy: deletion accepted but not completed in time",
        );
      await sleep(pollMs);
    }
  }

  const lifecycle: ProviderLifecycle = {
    // boat.dev has no delete-on-stop option.
    autoDeleteOnStop: false,
    async list(labels) {
      return (await listBoxes(labels)).map(toLifecycle);
    },
    async get(id) {
      try {
        return toLifecycle(await getBox(id));
      } catch (err) {
        if (err instanceof NotFoundError) return null;
        throw err;
      }
    },
    async stop(id) {
      await req("stop", "POST", `/sandboxes/${checkId(id)}/stop`, { body: {} });
    },
    delete: destroy,
  };

  const describeBox = (s: BoatSandbox): SandboxDescription => {
    const egress = readEgress(s.network);
    return {
      id: s.id,
      labels: { ...s.labels },
      resources: {
        ...(s.vcpu !== undefined && { vcpu: s.vcpu }),
        ...(s.memoryGB !== undefined && {
          memoryMiB: s.memoryGB * MIB_PER_GIB,
        }),
      },
      ...(egress && { egress }),
      state: toSandboxState(s.state),
    };
  };

  const checkExecId = (execId: string): string => {
    if (!PID.test(execId)) throw new NotFoundError("boatdev: unknown exec");
    return execId;
  };

  const provider = {
    info: BOATDEV_INFO,
    lifecycle,

    async healthcheck() {
      try {
        await req("healthcheck", "GET", "/sandboxes", {
          query: [["limit", "1"]],
        });
        return { ok: true };
      } catch (err) {
        return {
          ok: false,
          detail: err instanceof Error ? err.message : "unreachable",
        };
      }
    },

    async create(spec: SandboxSpec) {
      // Everything that can be refused is refused before the first request.
      const network = mapEgress(BOATDEV_INFO, spec.egress);
      const source = spec.source;
      if (!("snapshot" in source))
        throw new UnsupportedError(
          "boatdev: sandboxes are created from a saved snapshot; image and template sources are not supported",
        );
      const type = pickType(spec.resources) ?? options.defaultType;
      if (spec.region !== undefined)
        throw new UnsupportedError(
          "boatdev: region selection is not supported",
        );
      if (
        spec.ttlSec !== undefined &&
        !(
          Number.isInteger(spec.ttlSec) &&
          spec.ttlSec >= 1 &&
          spec.ttlSec <= TTL_MAX_SEC
        )
      )
        throw new UnsupportedError(
          `boatdev: ttlSec must be an integer from 1 to ${TTL_MAX_SEC}`,
        );
      const entries = Object.entries(spec.labels);
      if (entries.length > 20)
        throw new UnsupportedError("boatdev: at most 20 labels");
      for (const [k, v] of entries)
        if (!LABEL_KEY.test(k) || new TextEncoder().encode(v).length > 256)
          throw new UnsupportedError(
            `boatdev: label "${k}" is not valid (key [A-Za-z0-9][A-Za-z0-9._/-]{0,62}, value <= 256 bytes)`,
          );
      // spec.autoDeleteOnStop is not honoured (lifecycle.autoDeleteOnStop is false);
      // spec.envNames carries names only and sets nothing.

      const { json } = await req("create", "POST", "/sandboxes", {
        headers: { "idempotency-key": crypto.randomUUID() },
        body: {
          from: source.snapshot,
          ...(type !== undefined && { type }),
          ...(spec.ttlSec !== undefined && { ttlSeconds: spec.ttlSec }),
          labels: spec.labels,
          network,
        },
      });
      const id = json?.sandbox?.id as string | undefined;
      if (!id || !ID.test(id))
        throw new ProviderError(
          "boatdev",
          "create failed: unexpected response",
        );
      // Verify, never assume: ready, and the network policy enforced as asked.
      try {
        const s = await waitFor(id, "create", readyTimeout, (b) => {
          if (!READY_STATES.includes(b.state ?? "")) return false;
          const n = b.network;
          if (!n || n.mode !== network.mode) return false;
          return network.mode === "open" ? true : n.status === "enforced";
        });
        if (s.network?.mode !== network.mode)
          throw new ProviderError(
            "boatdev",
            "create: network policy differs from the request",
          );
      } catch (err) {
        await destroy(id).catch(() => {});
        throw err;
      }
      return { id, providerId: BOATDEV_INFO.id };
    },

    async describe(id: string) {
      return describeBox(await getBox(id));
    },

    destroy,

    async list(filter?: { labels?: Labels }): Promise<SandboxSummary[]> {
      return (await listBoxes(filter?.labels ?? {})).map((s) => ({
        id: s.id,
        labels: { ...s.labels },
        state: toSandboxState(s.state),
      }));
    },

    async destroyByLabels(labels: Labels) {
      if (Object.keys(labels).length === 0)
        throw new BerthError(
          "boatdev: destroyByLabels needs at least one label",
        );
      const found = await listBoxes(labels);
      for (const s of found) await destroy(s.id);
      return found.length;
    },

    async pause(id: string) {
      await req("pause", "POST", `/sandboxes/${checkId(id)}/stop`, {
        body: {},
      });
      await waitFor(id, "pause", stopTimeout, (s) => s.state === "archived");
    },

    async resume(id: string) {
      await req("resume", "POST", `/sandboxes/${checkId(id)}/resume`, {
        body: {},
      });
      await waitFor(id, "resume", readyTimeout, (s) =>
        READY_STATES.includes(s.state ?? ""),
      );
    },

    exec: {
      async start(
        id: string,
        o: {
          command: string[];
          cwd?: string;
          env?: Record<string, string>;
          timeoutSec?: number;
        },
      ) {
        checkId(id);
        if (o.command.length === 0)
          throw new BerthError("boatdev: exec needs a command");
        let envFile: string | undefined;
        if (o.env && Object.keys(o.env).length > 0) {
          for (const k of Object.keys(o.env))
            if (!ENV_NAME.test(k))
              throw new BerthError(`boatdev: "${k}" is not a valid env name`);
          envFile = `/tmp/.berth-env-${crypto.randomUUID()}`;
          const text = Object.entries(o.env)
            .map(([k, v]) => `export ${k}=${shellQuote(v)}\n`)
            .join("");
          await provider.files.upload(
            id,
            envFile,
            new TextEncoder().encode(text),
          );
        }
        let json: any;
        try {
          ({ json } = await req("exec", "POST", `/sandboxes/${id}/commands`, {
            body: {
              command: buildCommand({
                argv: o.command,
                ...(envFile && { envFile }),
                ...(o.cwd !== undefined && { cwd: o.cwd }),
                ...(o.timeoutSec !== undefined && { timeoutSec: o.timeoutSec }),
              }),
              detached: true,
              // The API default is 30 s; whether detached commands are exempt is undocumented.
              timeoutSeconds: 600,
            },
          }));
        } catch (err) {
          // The command never started, so it will not remove the env file.
          if (envFile)
            await req("cleanup", "DELETE", `/sandboxes/${id}/files`, {
              query: [["path", envFile]],
            }).catch(() => {});
          throw err;
        }
        const pid = json?.processId;
        if (!Number.isInteger(pid) || pid < 1)
          throw new ProviderError(
            "boatdev",
            "exec failed: no processId in response",
          );
        return { execId: String(pid) };
      },

      async status(id: string, execId: string): Promise<ExecStatus> {
        const { json } = await req(
          "status",
          "GET",
          `/sandboxes/${checkId(id)}/commands/${checkExecId(execId)}`,
          {
            query: [["tailBytes", "1"]],
          },
        );
        if (json?.status === "running") return { state: "running" };
        if (json?.status === "exited" && Number.isInteger(json.exitCode))
          return { state: "exited", exitCode: json.exitCode };
        // `lost` (agent restarted) or no exit code: never guess.
        return { state: "unknown" };
      },

      async logs(id: string, execId: string, offset: number) {
        const start = Number.isFinite(offset)
          ? Math.max(0, Math.trunc(offset))
          : 0;
        const { json } = await req(
          "logs",
          "GET",
          `/sandboxes/${checkId(id)}/commands/${checkExecId(execId)}`,
          {
            query: [
              ["stdoutOffset", String(start)],
              ["stderrOffset", "0"],
            ],
          },
        );
        const bytes = new TextEncoder().encode(
          typeof json?.stdout === "string" ? json.stdout : "",
        );
        const page = bytes.subarray(0, LOG_PAGE_BYTES);
        const whole = page.length === bytes.length;
        const used = whole ? bytes.length : completeUtf8End(page);
        // The server's offsets are authoritative: it may have replaced the log
        // (stdoutOffset differs from the request) or cut mid-character.
        const int = (v: unknown) =>
          Number.isInteger(v) && (v as number) >= 0 ? (v as number) : undefined;
        const base = int(json?.stdoutOffset) ?? start;
        const next = whole ? int(json?.stdoutNextOffset) : undefined;
        return {
          data: new TextDecoder().decode(page.subarray(0, used)),
          nextOffset: next ?? base + used,
        };
      },
    },

    files: {
      async upload(id: string, path: string, data: Uint8Array) {
        if (data.length > FILE_MAX_BYTES)
          throw new UnsupportedError(
            "boatdev: files over 5 MiB need the upload-url endpoint, which is not supported",
          );
        await req("upload", "PUT", `/sandboxes/${checkId(id)}/files`, {
          body: {
            path,
            content: Buffer.from(data).toString("base64"),
            encoding: "base64",
          },
        });
      },
      async download(id: string, path: string) {
        const { json } = await req(
          "download",
          "GET",
          `/sandboxes/${checkId(id)}/files`,
          {
            query: [
              ["path", path],
              ["encoding", "base64"],
            ],
          },
        );
        if (typeof json?.content !== "string")
          throw new ProviderError(
            "boatdev",
            "download failed: unexpected response",
          );
        return new Uint8Array(Buffer.from(json.content, "base64"));
      },
    },
  };

  return provider as unknown as BoatdevProvider;
}
