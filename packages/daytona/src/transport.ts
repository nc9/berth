/**
 * The narrow surface the adapter needs from Daytona's API. Field names follow
 * Daytona's OpenAPI (`CreateSandbox`, `Sandbox`; research/native.md). The
 * adapter ships no network client: the consumer supplies a transport (an
 * official-SDK wrapper, or an in-memory one in tests), so no credential ever
 * passes through this package.
 *
 * Implementations throw `NotFoundError` (from @nc9/berth-sdk) for a missing
 * sandbox or file, and never put credentials in a thrown message.
 */
export interface DaytonaCreateOptions {
  snapshot: string;
  labels: Record<string, string>;
  cpu?: number;
  /** GiB, as Daytona takes it. */
  memory?: number;
  /** GiB. */
  disk?: number;
  target?: string;
  /** At most one of the three network fields is set (Daytona rejects more). */
  networkBlockAll?: boolean;
  networkAllowList?: string[];
  domainAllowList?: string[];
  /** Minutes, > 0. Never 0: Daytona treats 0 as "disabled". */
  autoStopInterval?: number;
  /** Minutes. 0 deletes immediately on stop; omitted leaves Daytona's default. */
  autoDeleteInterval?: number;
  /** Wall-clock TTL in minutes. */
  ttlMinutes?: number;
  /** Always false from this adapter. */
  public: false;
}

/** What Daytona reports about a sandbox (the fields we use). */
export interface DaytonaSandbox {
  id: string;
  name?: string;
  labels: Record<string, string>;
  /** Daytona's raw state string (SandboxState). */
  state?: string;
  cpu?: number;
  /** GiB. */
  memory?: number;
  /** GiB. */
  disk?: number;
  target?: string;
  networkBlockAll?: boolean;
  networkAllowList?: string[];
  domainAllowList?: string[];
  autoStopInterval?: number;
  autoDeleteInterval?: number;
  /** ISO 8601. */
  createdAt?: string;
  /** ISO 8601. */
  updatedAt?: string;
}

export interface DaytonaTransport {
  /**
   * Optional. One read-only call (org limits or usage) that fails when the
   * credentials are bad. Throw an error with a numeric `status` (the HTTP
   * status) when there is one. Must honour `signal`. Without it the adapter
   * has no `checkCredentials`.
   */
  readLimits?(signal: AbortSignal): Promise<unknown>;
  create(options: DaytonaCreateOptions): Promise<{ id: string }>;
  get(id: string): Promise<DaytonaSandbox>;
  /** Every sandbox (any state) whose labels contain `labels`. */
  list(labels: Record<string, string>): Promise<DaytonaSandbox[]>;
  start(id: string): Promise<void>;
  stop(id: string): Promise<void>;
  /** Returns false when the sandbox does not exist. */
  delete(id: string): Promise<boolean>;
  /** Runs a POSIX sh script to completion. Values in `env` travel in the body, never argv. */
  runScript(
    id: string,
    script: string,
    env?: Record<string, string>,
  ): Promise<{ exitCode: number }>;
  readFile(id: string, path: string): Promise<Uint8Array>;
  /** At most `limit` bytes from `offset`; NotFoundError when missing. */
  readRange(
    id: string,
    path: string,
    offset: number,
    limit: number,
  ): Promise<Uint8Array>;
  writeFile(id: string, path: string, data: Uint8Array): Promise<void>;
}
