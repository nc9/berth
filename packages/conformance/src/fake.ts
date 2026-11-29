import {
  canApply,
  NotFoundError,
  UnsupportedError,
  type ExecStartOptions,
  type Labels,
  type LifecycleSandbox,
  type Provider,
  type ProviderInfo,
  type ReapPhase,
  type SandboxDescription,
  type SandboxSpec,
  type SandboxState,
} from "@nc9/berth-sdk";

/** Default info for the fake: everything optional is off. */
export const FAKE_INFO: ProviderInfo = {
  id: "fake",
  isolation: "container",
  createFrom: ["image", "snapshot"],
  exec: { detached: true, logsByOffset: true, streaming: false, tty: false },
  files: true,
  network: { egressPolicy: ["none", "open", "allowlist"], ingress: false },
  resources: { vcpu: true, memory: true, disk: true, gpu: false },
  ttl: true,
  labels: true,
  list: true,
  listByLabel: true,
  os: ["linux"],
  arch: ["x86_64"],
  pause: false,
  snapshot: false,
  readback: { resources: "provider", egress: "provider" },
};

export interface FakeOptions {
  /** Overrides merged over FAKE_INFO. `pause` / `snapshot` switch those paths on. */
  info?: Partial<ProviderInfo>;
  /** Max characters returned per logs() call, to force paging. Default 16. */
  logPageSize?: number;
}

interface FakeExec {
  output: string;
  exitCode: number;
}

interface FakeSandbox {
  id: string;
  spec: SandboxSpec;
  state: SandboxState;
  name: string;
  phase: ReapPhase;
  vcpu?: number;
  startedAt?: number;
  stateChangedAt: number;
  files: Map<string, Uint8Array>;
  execs: Map<string, FakeExec>;
}

/** Test control over a fake's lifecycle: seed sandboxes in any phase and observe actions. */
export interface FakeControl {
  seed(o: {
    labels: Labels;
    phase: ReapPhase;
    name?: string;
    vcpu?: number;
    /** Epoch ms. Default: now for started, absent otherwise. */
    startedAt?: number;
    /** Epoch ms. Default: now. */
    stateChangedAt?: number;
  }): string;
  set(
    id: string,
    patch: Partial<{
      labels: Labels;
      phase: ReapPhase;
      startedAt: number;
      stateChangedAt: number;
    }>,
  ): void;
  /** Runs at the start of every lifecycle.get(), to change state between list and get. */
  onGet(fn: ((id: string) => void) | undefined): void;
  readonly stopped: string[];
  readonly deleted: string[];
  has(id: string): boolean;
}

const controls = new WeakMap<object, FakeControl>();

/** The control handle for a provider made by createFakeProvider. */
export function fakeControl(provider: Provider): FakeControl {
  const c = controls.get(provider);
  if (!c) throw new Error("not a fake provider");
  return c;
}

/**
 * Tiny command model: `echo ...args` prints its args, `false` exits 1, any
 * other command exits 0 with no output.
 */
function runCommand(command: string[]): FakeExec {
  const [bin, ...args] = command;
  if (bin === "echo") return { output: args.join(" ") + "\n", exitCode: 0 };
  if (bin === "false") return { output: "", exitCode: 1 };
  return { output: "", exitCode: 0 };
}

/** An in-memory provider that passes the conformance suite. */
export function createFakeProvider(options: FakeOptions = {}): Provider {
  const info: ProviderInfo = {
    ...FAKE_INFO,
    ...options.info,
    network: { ...FAKE_INFO.network, ...options.info?.network },
  };
  const pageSize = options.logPageSize ?? 16;
  const boxes = new Map<string, FakeSandbox>();
  const snapshots = new Map<string, SandboxSpec>();
  let seq = 0;

  const get = (id: string): FakeSandbox => {
    const box = boxes.get(id);
    if (!box) throw new NotFoundError(`sandbox ${id} not found`);
    return box;
  };
  const matches = (have: Labels, want: Labels | undefined): boolean =>
    Object.entries(want ?? {}).every(([k, v]) => have[k] === v);

  const provider = {
    info,
    async healthcheck() {
      return { ok: true };
    },
    async create(spec: SandboxSpec) {
      const verdict = canApply(info, spec.egress);
      if (!verdict.ok) throw new UnsupportedError(verdict.reason);
      let source = spec;
      if ("snapshot" in spec.source) {
        const base = snapshots.get(spec.source.snapshot);
        if (!base) throw new NotFoundError("snapshot not found");
        source = { ...spec, resources: spec.resources ?? base.resources };
      }
      const id = `fake-${++seq}`;
      boxes.set(id, {
        id,
        spec: source,
        state: "running",
        name: id,
        phase: "started",
        startedAt: Date.now(),
        stateChangedAt: Date.now(),
        ...(spec.resources?.vcpu !== undefined && {
          vcpu: spec.resources.vcpu,
        }),
        files: new Map(),
        execs: new Map(),
      });
      return { id, providerId: info.id };
    },
    async describe(id: string): Promise<SandboxDescription> {
      const box = get(id);
      return {
        id,
        labels: { ...box.spec.labels },
        resources: { ...box.spec.resources },
        egress: { ...box.spec.egress },
        state: box.state,
        ...(box.spec.region !== undefined && { region: box.spec.region }),
      };
    },
    async destroy(id: string) {
      boxes.delete(id);
    },
    async destroyByLabels(labels: Labels) {
      let n = 0;
      for (const box of [...boxes.values()]) {
        if (matches(box.spec.labels, labels)) {
          boxes.delete(box.id);
          n++;
        }
      }
      return n;
    },
    async list(filter?: { labels?: Labels }) {
      return [...boxes.values()]
        .filter((b) => matches(b.spec.labels, filter?.labels))
        .map((b) => ({
          id: b.id,
          labels: { ...b.spec.labels },
          state: b.state,
        }));
    },
    exec: {
      async start(id: string, opts: ExecStartOptions) {
        const box = get(id);
        const execId = `exec-${box.execs.size + 1}`;
        box.execs.set(execId, runCommand(opts.command));
        return { execId };
      },
      async status(id: string, execId: string) {
        const exec = get(id).execs.get(execId);
        if (!exec) return { state: "unknown" as const };
        return { state: "exited" as const, exitCode: exec.exitCode };
      },
      async logs(id: string, execId: string, offset: number) {
        const exec = get(id).execs.get(execId);
        if (!exec) throw new NotFoundError(`exec ${execId} not found`);
        const data = exec.output.slice(offset, offset + pageSize);
        return { data, nextOffset: offset + data.length };
      },
    },
    files: {
      async upload(id: string, path: string, data: Uint8Array) {
        get(id).files.set(path, new Uint8Array(data));
      },
      async download(id: string, path: string) {
        const data = get(id).files.get(path);
        if (!data) throw new NotFoundError(`file ${path} not found`);
        return new Uint8Array(data);
      },
    },
  };

  const stopped: string[] = [];
  const deleted: string[] = [];
  let getHook: ((id: string) => void) | undefined;
  const view = (b: FakeSandbox): LifecycleSandbox => ({
    id: b.id,
    name: b.name,
    labels: { ...b.spec.labels },
    phase: b.phase,
    rawState: b.phase,
    ...(b.vcpu !== undefined && { vcpu: b.vcpu }),
    ...(b.startedAt !== undefined && { startedAt: b.startedAt }),
    stateChangedAt: b.stateChangedAt,
  });
  Object.assign(provider, {
    lifecycle: {
      autoDeleteOnStop: true,
      async list(labels: Labels) {
        return [...boxes.values()]
          .filter((b) => matches(b.spec.labels, labels))
          .map(view);
      },
      async get(id: string) {
        getHook?.(id);
        const b = boxes.get(id);
        return b ? view(b) : null;
      },
      async stop(id: string) {
        const b = get(id);
        stopped.push(id);
        b.phase = "stopped";
        b.state = "stopped";
        b.stateChangedAt = Date.now();
        if (b.spec.autoDeleteOnStop) boxes.delete(id);
      },
      async delete(id: string) {
        deleted.push(id);
        boxes.delete(id);
      },
    },
  });
  controls.set(provider, {
    seed(o) {
      const id = `fake-${++seq}`;
      boxes.set(id, {
        id,
        spec: {
          source: { image: "seed" },
          egress: { policy: "none" },
          labels: { ...o.labels },
        },
        state: o.phase === "started" ? "running" : "stopped",
        name: o.name ?? id,
        phase: o.phase,
        ...(o.vcpu !== undefined && { vcpu: o.vcpu }),
        ...((o.startedAt ??
          (o.phase === "started" ? Date.now() : undefined)) !== undefined && {
          startedAt: o.startedAt ?? Date.now(),
        }),
        stateChangedAt: o.stateChangedAt ?? Date.now(),
        files: new Map(),
        execs: new Map(),
      });
      return id;
    },
    set(id, patch) {
      const b = get(id);
      if (patch.labels) b.spec = { ...b.spec, labels: { ...patch.labels } };
      if (patch.phase) b.phase = patch.phase;
      if (patch.startedAt !== undefined) b.startedAt = patch.startedAt;
      if (patch.stateChangedAt !== undefined)
        b.stateChangedAt = patch.stateChangedAt;
    },
    onGet(fn) {
      getHook = fn;
    },
    stopped,
    deleted,
    has: (id) => boxes.has(id),
  } satisfies FakeControl);

  if (info.pause) {
    Object.assign(provider, {
      async pause(id: string) {
        get(id).state = "paused";
      },
      async resume(id: string) {
        get(id).state = "running";
      },
    });
  }
  if (info.snapshot) {
    Object.assign(provider, {
      async snapshot(id: string) {
        const snapshot = `snap-${++seq}`;
        snapshots.set(snapshot, get(id).spec);
        return { snapshot };
      },
    });
  }
  return provider as unknown as Provider;
}
