# @nc9/berth-daytona

Daytona adapter for the berth `Provider` contract. It ships no network client: pass a `DaytonaTransport` (see `src/transport.ts`, fields follow Daytona's OpenAPI) so credentials stay with the consumer. Tests run against an in-memory transport; no real Daytona call is made.

```ts
import { createDaytonaProvider } from "@nc9/berth-daytona";
import { createDefaults, reap } from "@nc9/berth-sdk";

const daytona = createDaytonaProvider({ transport }); // transport holds your credentials
const d = createDefaults(daytona, { label: "ls.fleet", value: "f1" }, 120);
```

- **Sources:** snapshot only. Memory is whole GiB (`memoryMiB` must be a multiple of 1024). No GPU.
- **Egress:** `none` (`networkBlockAll`), `open`, `allowlist` with domains (max 100) or CIDRs (max 10), never both.
- **Failure mode:** `ttlSec` sets `autoStopInterval` and `ttlMinutes` (minutes, at least 1, never 0) and `autoDeleteOnStop` sets `autoDeleteInterval: 0`.
- **reap:** `lifecycle` maps Daytona's `SandboxState` onto neutral phases (`started`, `stopped`, `archived`, `error`/`build_failed`, and the transitional `creating`, `starting`, `stopping`, `archiving`, `restoring`, `resizing`, `destroying`, `pending_build`, `building_snapshot`, `pulling_snapshot`). Any other state is `unknown` and never acted on. Timestamps come from `updatedAt` (unverified as "last state change"; for `started` it can only make `overrun` fire late).
