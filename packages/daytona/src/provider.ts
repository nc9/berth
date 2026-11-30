import {
  BerthError,
  NotFoundError,
  ProviderError,
  UnsupportedError,
  CREDENTIAL_CHECK_TIMEOUT_MS,
  type CredentialCheckResult,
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
import { mapEgress, readEgress } from "./egress.ts";
import { buildLauncher } from "./launcher.ts";
import { toPhase, toSandboxState } from "./states.ts";
import type { DaytonaSandbox, DaytonaTransport } from "./transport.ts";

export const DAYTONA_INFO = {
  id: "daytona",
  // Daytona's docs say a dedicated kernel per sandbox but do not name the
  // technology for the container class (unverified): the weaker claim is used.
  isolation: "container",
  createFrom: ["snapshot"],
  exec: { detached: true, logsByOffset: true, streaming: false, tty: false },
  files: true,
  network: {
    egressPolicy: ["none", "open", "allowlist"],
    domainMax: 100,
    cidrMax: 10,
    mutuallyExclusive: true,
    ingress: false,
  },
  resources: { vcpu: true, memory: true, disk: true, gpu: false },
  ttl: true,
  labels: true,
  list: true,
  listByLabel: true,
  os: ["linux"],
  // Not documented.
  arch: [],
  pause: false,
  snapshot: false,
  readback: { resources: "provider", egress: "provider" },
} as const satisfies ProviderInfo;

export type DaytonaProvider = Provider<typeof DAYTONA_INFO> & {
  lifecycle: ProviderLifecycle;
};

export interface DaytonaOptions {
  /** The consumer's transport. Credentials live in it, never here. */
  transport: DaytonaTransport;
  /** Bound for checkCredentials, in ms. Default 10000. */
  checkTimeoutMs?: number;
}

/** Fixed messages: nothing from the vendor response or error is echoed. */
const CHECK_FAILURES = {
  auth: "daytona: credentials rejected",
  quota: "daytona: rate or quota limit reached",
  provider: "daytona: provider error",
  network: "daytona: could not reach the provider in time",
  unknown: "daytona: credential check failed",
} as const;

function classify(err: unknown): keyof typeof CHECK_FAILURES {
  const status = (err as { status?: unknown } | null)?.status;
  if (typeof status === "number") {
    if (status === 401 || status === 403) return "auth";
    if (status === 429) return "quota";
    if (status >= 500) return "provider";
    return "unknown";
  }
  const name = (err as { name?: unknown } | null)?.name;
  if (
    name === "AbortError" ||
    name === "TimeoutError" ||
    err instanceof TypeError
  )
    return "network";
  return "unknown";
}

const EXEC_DIR = "/tmp/.berth/exec";
const paths = (execId: string) => ({
  logPath: `${EXEC_DIR}/${execId}.log`,
  exitPath: `${EXEC_DIR}/${execId}.exit`,
});
export const LOG_PAGE_BYTES = 64 * 1024;
const EXEC_ID = /^[a-z0-9-]+$/;
const MIB_PER_GIB = 1024;

/** Index after the last complete UTF-8 sequence. */
function completeUtf8End(bytes: Uint8Array): number {
  for (let back = 1; back <= Math.min(3, bytes.length); back++) {
    const b = bytes[bytes.length - back] ?? 0;
    if ((b & 0xc0) === 0x80) continue;
    const need = b >= 0xf0 ? 4 : b >= 0xe0 ? 3 : b >= 0xc0 ? 2 : 1;
    return need > back ? bytes.length - back : bytes.length;
  }
  return bytes.length;
}

const ms = (iso: string | undefined) => {
  const t = iso === undefined ? Number.NaN : Date.parse(iso);
  return Number.isNaN(t) ? undefined : t;
};

/** A sandbox in reap's terms. */
export function toLifecycle(s: DaytonaSandbox): LifecycleSandbox {
  const phase = toPhase(s.state);
  // `updatedAt` is the closest documented timestamp to "last state change".
  // For `started` it can only be later than the real start, so overrun errs late.
  const changed = ms(s.updatedAt) ?? ms(s.createdAt);
  return {
    id: s.id,
    ...(s.name !== undefined && { name: s.name }),
    labels: { ...s.labels },
    phase,
    ...(s.state !== undefined && { rawState: s.state }),
    ...(s.cpu !== undefined && { vcpu: s.cpu }),
    ...(phase === "started" && changed !== undefined && { startedAt: changed }),
    ...(changed !== undefined && { stateChangedAt: changed }),
  };
}

export function createDaytonaProvider(
  options: DaytonaOptions,
): DaytonaProvider {
  const transport = options?.transport;
  if (!transport) throw new BerthError("daytona: a transport is required");

  async function call<T>(what: string, fn: () => Promise<T>): Promise<T> {
    try {
      return await fn();
    } catch (err) {
      if (err instanceof BerthError) throw err;
      // No `cause`: SDK errors can carry request details.
      const raw = err instanceof Error ? err.message : String(err);
      throw new ProviderError("daytona", `${what} failed: ${raw}`);
    }
  }

  const describeBox = (s: DaytonaSandbox): SandboxDescription => ({
    id: s.id,
    labels: { ...s.labels },
    resources: {
      ...(s.cpu !== undefined && { vcpu: s.cpu }),
      ...(s.memory !== undefined && { memoryMiB: s.memory * MIB_PER_GIB }),
      ...(s.disk !== undefined && { diskGiB: s.disk }),
    },
    egress: readEgress(s),
    state: toSandboxState(s.state),
    ...(s.target !== undefined && { region: s.target }),
  });

  const matches = (have: Labels, want: Labels) =>
    Object.entries(want).every(([k, v]) => have[k] === v);

  const listAll = async (labels: Labels) =>
    (await call("list", () => transport.list(labels))).filter((s) =>
      matches(s.labels, labels),
    );

  const lifecycle: ProviderLifecycle = {
    autoDeleteOnStop: true,
    async list(labels) {
      return (await listAll(labels)).map(toLifecycle);
    },
    async get(id) {
      try {
        return toLifecycle(await call("get", () => transport.get(id)));
      } catch (err) {
        if (err instanceof NotFoundError) return null;
        throw err;
      }
    },
    async stop(id) {
      await call("stop", () => transport.stop(id));
    },
    async delete(id) {
      await call("delete", () => transport.delete(id));
    },
  };

  function checkExecId(execId: string): string {
    if (!EXEC_ID.test(execId)) throw new NotFoundError("daytona: unknown exec");
    return execId;
  }

  async function readOptional(id: string, path: string, limit: number) {
    try {
      return await call("read", () => transport.readRange(id, path, 0, limit));
    } catch (err) {
      if (!(err instanceof NotFoundError)) throw err;
      await call("read", () => transport.get(id));
      return undefined;
    }
  }

  const checkTimeoutMs = options.checkTimeoutMs ?? CREDENTIAL_CHECK_TIMEOUT_MS;
  const readLimits = transport.readLimits?.bind(transport);
  async function checkCredentials(): Promise<CredentialCheckResult> {
    if (!readLimits)
      return { ok: false, error: "unknown", message: "unreachable" };
    const ctl = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timedOut = new Promise<"timeout">((r) => {
      timer = setTimeout(() => {
        ctl.abort();
        r("timeout");
      }, checkTimeoutMs);
    });
    try {
      const r = await Promise.race([
        readLimits(ctl.signal).then(() => "ok" as const),
        timedOut,
      ]);
      if (r === "ok") return { ok: true };
      return { ok: false, error: "network", message: CHECK_FAILURES.network };
    } catch (err) {
      const error = ctl.signal.aborted ? "network" : classify(err);
      return { ok: false, error, message: CHECK_FAILURES[error] };
    } finally {
      clearTimeout(timer);
    }
  }

  const provider = {
    info: DAYTONA_INFO,
    lifecycle,
    ...(readLimits && { checkCredentials }),

    async healthcheck() {
      try {
        await call("healthcheck", () => transport.list({}));
        return { ok: true };
      } catch (err) {
        return {
          ok: false,
          detail: err instanceof Error ? err.message : "unreachable",
        };
      }
    },

    async create(spec: SandboxSpec) {
      const source = spec.source;
      const net = mapEgress(DAYTONA_INFO, spec.egress);
      if (!("snapshot" in source))
        throw new UnsupportedError(
          "daytona: sandboxes are created from a snapshot; image and template sources are not supported",
        );
      if (spec.resources?.gpu)
        throw new UnsupportedError("daytona: GPU is not supported");
      if (
        spec.resources?.memoryMiB !== undefined &&
        spec.resources.memoryMiB % MIB_PER_GIB !== 0
      )
        throw new UnsupportedError(
          "daytona: memory is set in whole GiB; memoryMiB must be a multiple of 1024",
        );
      if (spec.ttlSec !== undefined && !(spec.ttlSec > 0))
        throw new UnsupportedError(
          "daytona: ttlSec must be > 0 (0 would disable auto-stop)",
        );
      const r = spec.resources;
      const minutes =
        spec.ttlSec !== undefined
          ? Math.max(1, Math.ceil(spec.ttlSec / 60))
          : undefined;
      const { id } = await call("create", () =>
        transport.create({
          snapshot: source.snapshot,
          labels: spec.labels,
          ...(r?.vcpu !== undefined && { cpu: r.vcpu }),
          ...(r?.memoryMiB !== undefined && {
            memory: r.memoryMiB / MIB_PER_GIB,
          }),
          ...(r?.diskGiB !== undefined && { disk: r.diskGiB }),
          ...(spec.region !== undefined && { target: spec.region }),
          ...net,
          ...(minutes !== undefined && {
            autoStopInterval: minutes,
            ttlMinutes: minutes,
          }),
          ...(spec.autoDeleteOnStop && { autoDeleteInterval: 0 }),
          public: false,
        }),
      );
      return { id, providerId: DAYTONA_INFO.id };
    },

    async describe(id: string) {
      return describeBox(await call("describe", () => transport.get(id)));
    },

    async destroy(id: string) {
      await call("destroy", () => transport.delete(id));
    },

    async list(filter?: { labels?: Labels }): Promise<SandboxSummary[]> {
      return (await listAll(filter?.labels ?? {})).map((s) => ({
        id: s.id,
        labels: { ...s.labels },
        state: toSandboxState(s.state),
      }));
    },

    async destroyByLabels(labels: Labels) {
      if (Object.keys(labels).length === 0)
        throw new BerthError(
          "daytona: destroyByLabels needs at least one label",
        );
      let n = 0;
      for (const s of await listAll(labels))
        if (await call("destroy", () => transport.delete(s.id))) n++;
      return n;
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
        if (o.command.length === 0)
          throw new BerthError("daytona: exec needs a command");
        const execId = crypto.randomUUID();
        const script = buildLauncher({
          argv: o.command,
          ...paths(execId),
          ...(o.cwd !== undefined && { cwd: o.cwd }),
          ...(o.timeoutSec !== undefined && { timeoutSec: o.timeoutSec }),
        });
        const { exitCode } = await call("exec", () =>
          transport.runScript(id, script, o.env),
        );
        if (exitCode !== 0)
          throw new ProviderError("daytona", "exec failed to launch");
        return { execId };
      },

      async status(id: string, execId: string): Promise<ExecStatus> {
        const { logPath, exitPath } = paths(checkExecId(execId));
        const exit = await readOptional(id, exitPath, 64);
        if (exit) {
          const code = Number.parseInt(
            new TextDecoder().decode(exit).trim(),
            10,
          );
          return Number.isNaN(code)
            ? { state: "unknown" }
            : { state: "exited", exitCode: code };
        }
        return (await readOptional(id, logPath, 1))
          ? { state: "running" }
          : { state: "unknown" };
      },

      async logs(id: string, execId: string, offset: number) {
        const { logPath } = paths(checkExecId(execId));
        const start = Number.isFinite(offset)
          ? Math.max(0, Math.trunc(offset))
          : 0;
        const bytes = await call("logs", () =>
          transport.readRange(id, logPath, start, LOG_PAGE_BYTES),
        );
        const used = completeUtf8End(bytes);
        return {
          data: new TextDecoder().decode(bytes.subarray(0, used)),
          nextOffset: start + used,
        };
      },
    },

    files: {
      async upload(id: string, path: string, data: Uint8Array) {
        await call("upload", () => transport.writeFile(id, path, data));
      },
      async download(id: string, path: string) {
        return call("download", () => transport.readFile(id, path));
      },
    },
  };

  return provider as unknown as DaytonaProvider;
}
