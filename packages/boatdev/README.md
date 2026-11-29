# @nc9/berth-boatdev

[boat.dev](https://boat.dev) adapter for the berth `Provider` contract. Zero runtime dependencies beyond `@nc9/berth-sdk`: it talks to the REST API (`https://boat.dev/api/v1`) with `fetch`.

Built from the public docs (https://docs.boat.dev, read 2026-11-29). **No live boat.dev account has run it yet**: the CI suite uses an in-memory fake of the API, and live conformance is skipped until a key exists. Treat every statement below as docs-derived, not observed.

```ts
import { createBoatdevProvider } from "@nc9/berth-boatdev";

const boat = createBoatdevProvider({ apiKey }); // from the consumer
const { id } = await boat.create({
  source: { snapshot: "my-saved-snapshot" },
  resources: { vcpu: 4, memoryMiB: 8192 }, // must match a machine class exactly
  egress: { policy: "allowlist", domains: ["github.com", "*.npmjs.org"] },
  labels: { "ls.run": "42" },
});
const d = await boat.describe(id); // vcpu, memory, labels and egress as boat.dev reports them
```

## Auth

An API key (`boat_...`), sent as `Authorization: Bearer`. **The adapter never reads the environment**: pass `apiKey` at construction. The catalog names the variable `BOAT_API_KEY` (and `BOAT_API_BASE` for the base URL); that is for consumers, not this package. The key is never put in a URL, never logged, and is redacted from error messages (errors carry no `cause`). `baseUrl` must be https (loopback http allowed for tests) with no embedded credentials or query string. `org` (optional) sets `X-Boat-Org`, the billing wallet.

## Resource limits

boat.dev has four machine classes, not free-form sizes, so `info.resources` is all `false` (meaning "not free-form"). `create` accepts `vcpu` and/or `memoryMiB` only when one class matches every dimension given; nothing is rounded, anything else throws `UnsupportedError`. Without resources no `type` is sent, so a create from a snapshot takes the snapshot's original size (or `defaultType` when set).

| Class     | vCPU | Memory (MiB) | Notes                               |
| --------- | ---- | ------------ | ----------------------------------- |
| `small`   | 2    | 4096         |                                     |
| `default` | 4    | 8192         |                                     |
| `large`   | 8    | 16384        | Not on the free trial               |
| `xlarge`  | 16   | 32768        | Needs the $100/month plan or higher |

Memory units are unverified: the docs say "4 GB" and `memoryGB`; berth converts as GiB (x1024), as the catalog does. Disk is fixed by the class and cannot be requested; GPU is not offered. Other limits from the docs: `ttlSec` 1 to 2,592,000 (default 1 h; the trial caps it at 2 h); at most 20 labels (key `[A-Za-z0-9][A-Za-z0-9._/-]{0,62}`, value up to 256 bytes); network allow list up to 100 entries, domains and CIDRs together; inline files up to 5 MiB.

## Mapping

- **create:** `POST /sandboxes` with `from` (a saved snapshot name or share code), `type`, `ttlSeconds`, `labels` and `network`, then polls until the sandbox is ready **and** the requested network policy is `enforced`. If it never is (or the sandbox errors), the sandbox is destroyed and `create` throws. Only `snapshot` sources exist; `image`, `template` and `region` throw `UnsupportedError`.
- **egress:** `open` -> `open`; `none` -> `deny`; `allowlist` -> `allow` (domains, `*.` wildcards, IPs and CIDRs in one list; an empty list becomes `deny`). `deny-all-except-proxy` and `proxy-domain-filtered` are unsupported. The policy can be changed on a running sandbox, but the adapter sets it only at create.
- **describe:** `GET /sandboxes/{id}`. `vcpu`, `memoryMiB`, labels and the outbound policy are read back from boat.dev (`readback.resources` and `readback.egress` are `provider`). The allow list **is** readable. Egress is left out of `describe()` unless boat.dev reports `status: enforced`, so a pending policy (for example on a stopped sandbox) is never presented as confirmed. No region field exists in the API.
- **exec:** detached (`POST .../commands` with `detached: true`); `execId` is boat.dev's `processId`. `status` maps `running` / `exited` (with `exitCode`); `lost` is `unknown`. `logs` reads stdout by byte offset (`stdoutOffset`), returning the server page as-is with `nextOffset` from the server (`stdoutNextOffset`, else offset plus bytes returned); the adapter does not cut pages itself. stderr is folded into stdout (`2>&1`) because `logs` is one stream.
- **env:** the commands API has no env field. Values are written to a `/tmp/.berth-env-*` file through the files API (request body, never argv), sourced, and deleted by the command itself. The file is briefly on disk with default permissions; if the command fails to start, the adapter deletes it.
- **files:** `PUT`/`GET .../files` with base64. Paths must resolve under `/home/user` or `/tmp`. Files over 5 MiB are refused (the upload-url endpoints are not wired).
- **labels / list:** native labels; `list` filters with repeatable `label=k=v` and re-checks client-side. `destroyByLabels({})` is refused.
- **pause / resume:** boat.dev says "there is no pause". `pause` is **stop** (disk kept, memory and processes only usually when resumed within 10 minutes) and waits for `archived`; `resume` waits for ready. `describe().state` is `paused` while stopped.
- **destroy:** `DELETE` with the required `X-Ascii-Confirm-Delete: <id>` header, then polls the deletion operation. A missing sandbox succeeds. Irreversible.
- **lifecycle (reap):** `info` maps `archived` to the neutral phase `stopped`, never `archived` (that would make reap delete resumable sandboxes). `autoDeleteOnStop` is `false`: `createDefaults()` reports it in `unmet`, and `create` ignores `spec.autoDeleteOnStop`. `ttlSec` (auto-stop) is honoured.

## Pricing (from the catalog, USD per VM-hour, per-second billing while running)

small 0.018, default 0.036, large 0.072, xlarge 0.20. A stopped sandbox has no compute charge. Extra starts above the plan's included starts cost 0.03 to 0.07 each, and create, resume and fork each count as one start. Source: https://docs.boat.dev/pricing.md. Read `@nc9/berth` (`catalog.getProvider("boatdev")`) for the raw values, units and `verifiedAt`.

## Known gaps

- **Unverified live.** Nothing here has run against a real account.
- **Exec limits:** detached commands have no server-side time limit per the boat.dev docs (`timeoutSeconds` applies to synchronous commands only), so the adapter does not send it; `timeoutSec` is enforced with `timeout` inside the shell. `cwd` is applied with `cd` inside the shell string, since the API takes only a relative directory.
- **Network allow list:** entries open TCP 443 and 80 only (per the docs).
- **Snapshots:** `info.snapshot` is `false`. Saved snapshots and fork exist in the API, but their save call is not wired, so `snapshot()` does not exist; sandboxes can only be created from a snapshot that already exists. The conformance snapshot test is skipped.
- **Ingress:** hosted ports and inbound policy exist; the adapter leaves inbound at boat.dev's default and does not verify it is closed. `info.network.ingress` is `true` (the provider can), not "closed".
- **Shell assumption:** the commands API takes one string; the docs do not say it runs under a POSIX shell. `exec` relies on `sh -c '...' 2>&1`, and on `timeout` for `timeoutSec`.
- **Idempotent destroy of a running sandbox:** the docs do not say whether `DELETE` needs the sandbox stopped first.
- **Log page boundaries:** boat.dev pages may split a multi-byte character, which then arrives as U+FFFD on both sides of the cut. The adapter passes pages through as received and does not repair it. Unchecked live.
- **Create with a malformed id:** if `POST /sandboxes` succeeds but the returned id does not match the documented `bx_` pattern, `create` makes one best-effort `DELETE` of the named id (only when it is a plain `[A-Za-z0-9_-]` string of at most 64 characters, so nothing odd reaches the path) and then throws an error saying a sandbox may have leaked. The delete is not awaited to completion or verified, so check the console.
- **Log lag:** the docs say detached output is copied to history about every 30 s; `logs` reads live status output and has not been checked for lag.
- **Isolation** (`vm`) comes from the catalog; the docs do not name the hypervisor.
- No reap conformance suite run: it assumes a long-term `archived` phase boat.dev does not have.

## Tests

`bun test packages/boatdev/tests/conformance.test.ts` runs the berth conformance suite through the real HTTP client against an in-memory API (no credentials). `conformance.live.test.ts` runs it against boat.dev only when both `BOATDEV_API_KEY` and `BOATDEV_SNAPSHOT` (a saved snapshot to create from) are set; otherwise it prints a skip message. The key is read by the test and passed to the adapter, never committed, logged or put in argv.
