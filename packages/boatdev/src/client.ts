import {
  BerthError,
  LimitExceededError,
  NotFoundError,
  ProviderError,
} from "@nc9/berth-sdk";

export const DEFAULT_BASE_URL = "https://boat.dev/api/v1";

export type FetchLike = (
  input: string,
  init: {
    method: string;
    headers: Record<string, string>;
    body?: string;
  },
) => Promise<{
  status: number;
  text(): Promise<string>;
}>;

export interface BoatClientOptions {
  apiKey: string;
  baseUrl?: string;
  fetch?: FetchLike;
}

export interface BoatRequest {
  query?: [string, string][];
  body?: unknown;
  headers?: Record<string, string>;
}

export interface BoatResponse {
  status: number;
  // The API's JSON, loosely typed: callers read only the fields they need.
  json: any;
}

/** Replaces every occurrence of the key in a message. */
export function redact(message: string, secret: string): string {
  return secret === "" ? message : message.split(secret).join("[redacted]");
}

/** Validates the base URL: https (or loopback http for tests), no embedded credentials. */
export function checkBaseUrl(raw: string): string {
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    throw new BerthError("boatdev: baseUrl is not a valid URL");
  }
  if (u.username !== "" || u.password !== "" || u.search !== "")
    throw new BerthError(
      "boatdev: baseUrl must not carry credentials or a query string",
    );
  const loopback = u.hostname === "localhost" || u.hostname === "127.0.0.1";
  if (u.protocol !== "https:" && !(u.protocol === "http:" && loopback))
    throw new BerthError("boatdev: baseUrl must be https");
  return raw.replace(/\/+$/, "");
}

/**
 * A thin authenticated client. The API key is sent only as a bearer header;
 * it never appears in a URL, a thrown message or a log line.
 */
export function createBoatClient(o: BoatClientOptions) {
  const { apiKey } = o;
  if (typeof apiKey !== "string" || apiKey === "")
    throw new BerthError("boatdev: apiKey is required");
  const base = checkBaseUrl(o.baseUrl ?? DEFAULT_BASE_URL);
  const doFetch: FetchLike = o.fetch ?? ((u, i) => fetch(u, i));

  /** Sends a request. Statuses in `allow` return normally; others throw. */
  async function request(
    what: string,
    method: string,
    path: string,
    r: BoatRequest = {},
    allow: readonly number[] = [],
  ): Promise<BoatResponse> {
    const qs = r.query?.length
      ? "?" +
        r.query
          .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`)
          .join("&")
      : "";
    let res;
    try {
      res = await doFetch(`${base}${path}${qs}`, {
        method,
        headers: {
          authorization: `Bearer ${apiKey}`,
          accept: "application/json",
          ...(r.body !== undefined && { "content-type": "application/json" }),
          ...r.headers,
        },
        ...(r.body !== undefined && { body: JSON.stringify(r.body) }),
      });
    } catch (err) {
      const raw = err instanceof Error ? err.message : String(err);
      throw new ProviderError(
        "boatdev",
        `${what} failed: ${redact(raw, apiKey)}`,
      );
    }
    const text = await res.text();
    let json: any;
    try {
      json = text === "" ? undefined : JSON.parse(text);
    } catch {
      json = undefined;
    }
    if (res.status >= 200 && res.status < 300)
      return { status: res.status, json };
    if (allow.includes(res.status)) return { status: res.status, json };
    const code = String(json?.error?.code ?? json?.code ?? "");
    const msg = redact(
      String(json?.error?.message ?? json?.message ?? ""),
      apiKey,
    ).slice(0, 300);
    const detail = `${what} failed: HTTP ${res.status}${code ? ` ${code}` : ""}${msg ? `: ${msg}` : ""}`;
    if (res.status === 404) throw new NotFoundError(`boatdev: ${detail}`);
    if (res.status === 429 || res.status === 413)
      throw new LimitExceededError(`boatdev: ${detail}`);
    throw new ProviderError("boatdev", detail);
  }

  return { request };
}

export type BoatClient = ReturnType<typeof createBoatClient>;
