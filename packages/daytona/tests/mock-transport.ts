import { NotFoundError } from "@nc9/berth-sdk";
import type {
  DaytonaCreateOptions,
  DaytonaSandbox,
  DaytonaTransport,
} from "../src/transport.ts";

interface Box {
  sandbox: DaytonaSandbox;
  files: Map<string, Uint8Array>;
}

export interface MockDaytona extends DaytonaTransport {
  readonly created: DaytonaCreateOptions[];
  readonly boxes: Map<string, Box>;
  readonly stopped: string[];
  readonly deleted: string[];
  /** Runs at the start of every get(), to change state between list and get. */
  onGet: ((id: string) => void) | undefined;
  /** Puts a sandbox in any raw Daytona state. */
  seed(o: Partial<DaytonaSandbox> & { labels: Record<string, string> }): string;
}

const enc = new TextEncoder();

/** The launcher quotes its argv twice; undo that and read the tokens. */
function parseLauncher(script: string) {
  const quoted = /nohup sh -c (.*) > '/.exec(script)?.[1] ?? "''";
  const inner = quoted.slice(1, -1).replaceAll(`'\\''`, "'");
  const argv = [...inner.split(";")[0]!.matchAll(/'([^']*)'/g)].map(
    (m) => m[1]!,
  );
  const exitPath = /rm -f '([^']*)'/.exec(script)![1]!;
  const logPath = /: > '([^']*)'/.exec(script)![1]!;
  return { argv, exitPath, logPath };
}

/** Emulates the Daytona behaviour the adapter relies on, in memory. */
export function createMockDaytona(): MockDaytona {
  const boxes = new Map<string, Box>();
  const created: DaytonaCreateOptions[] = [];
  const stopped: string[] = [];
  const deleted: string[] = [];
  let seq = 0;
  const get = (id: string): Box => {
    const b = boxes.get(id);
    if (!b) throw new NotFoundError(`sandbox ${id} not found`);
    return b;
  };
  const mock: MockDaytona = {
    created,
    boxes,
    stopped,
    deleted,
    onGet: undefined,
    seed(o) {
      const id = `dt-${++seq}`;
      const now = new Date().toISOString();
      boxes.set(id, {
        sandbox: {
          id,
          name: id,
          state: "started",
          createdAt: now,
          updatedAt: now,
          ...o,
        },
        files: new Map(),
      });
      return id;
    },
    async create(o) {
      created.push(o);
      const id = mock.seed({
        labels: { ...o.labels },
        cpu: o.cpu ?? 1,
        memory: o.memory ?? 1,
        disk: o.disk ?? 3,
        ...(o.networkBlockAll && { networkBlockAll: true }),
        ...(o.networkAllowList && { networkAllowList: o.networkAllowList }),
        ...(o.domainAllowList && { domainAllowList: o.domainAllowList }),
        ...(o.autoStopInterval !== undefined && {
          autoStopInterval: o.autoStopInterval,
        }),
        ...(o.autoDeleteInterval !== undefined && {
          autoDeleteInterval: o.autoDeleteInterval,
        }),
      });
      return { id };
    },
    async get(id) {
      mock.onGet?.(id);
      return { ...get(id).sandbox };
    },
    async list(labels) {
      return [...boxes.values()]
        .map((b) => ({ ...b.sandbox }))
        .filter((s) =>
          Object.entries(labels).every(([k, v]) => s.labels[k] === v),
        );
    },
    async start(id) {
      get(id).sandbox.state = "started";
    },
    async stop(id) {
      stopped.push(id);
      const b = get(id);
      b.sandbox.state = "stopped";
      b.sandbox.updatedAt = new Date().toISOString();
      // Auto-delete on stop: interval 0 deletes at once.
      if (b.sandbox.autoDeleteInterval === 0) boxes.delete(id);
    },
    async delete(id) {
      deleted.push(id);
      return boxes.delete(id);
    },
    async runScript(id, script) {
      const box = get(id);
      const { argv, exitPath, logPath } = parseLauncher(script);
      const [bin, ...args] = argv;
      box.files.set(
        logPath,
        enc.encode(bin === "echo" ? args.join(" ") + "\n" : ""),
      );
      box.files.set(exitPath, enc.encode(bin === "false" ? "1\n" : "0\n"));
      return { exitCode: 0 };
    },
    async readFile(id, path) {
      const data = get(id).files.get(path);
      if (!data) throw new NotFoundError(`file ${path} not found`);
      return data;
    },
    async readRange(id, path, offset, limit) {
      const data = get(id).files.get(path);
      if (!data) throw new NotFoundError(`file ${path} not found`);
      return data.subarray(offset, offset + limit);
    },
    async writeFile(id, path, data) {
      get(id).files.set(path, data);
    },
    async readLimits() {
      return { totalCpuQuota: 10 };
    },
  };
  return mock;
}
