import { envVarsFromAuth } from "../catalog/auth.ts";
import type { Provider } from "../catalog/types.ts";
import {
  bench,
  plainField,
  sauth,
  secretField,
  srate,
  SURVEY_AT,
} from "./survey.ts";

const OVERVIEW = "https://depot.dev/docs/sandboxes/overview.md";
const SDK = "https://depot.dev/docs/api/sandbox-sdk-reference.md";
const PRICING = "https://depot.dev/pricing";

const auth = [
  sauth({
    id: "token",
    kind: "api_key",
    label: "Depot API token",
    docsUrl: "https://depot.dev/docs/api/authentication.md",
    fields: [
      secretField(
        "token",
        "DEPOT_TOKEN",
        "Bearer token (user, app or service token).",
      ),
      plainField(
        "org-id",
        "DEPOT_ORG_ID",
        "Organization id; required for app and service tokens and for user tokens with several orgs.",
      ),
    ],
  }),
];

export const depot: Provider = {
  meta: {
    id: "depot",
    name: "Depot",
    website: "https://depot.dev",
    docs: OVERVIEW,
    pricingUrl: PRICING,
    description:
      "Depot Sandboxes: isolated Linux microVMs on x86-64 or ARM64, created and driven through the Depot SDK, with filesystem access and snapshots.",
    logo: { brandUrl: "https://depot.dev" },
    auth,
    envVars: envVarsFromAuth(auth),
    isolation: ["microvm"],
    regions: [],
    sizingMode: "free-form",
    freeTier: "7-day trial, no credit card; no permanent free plan documented",
    status: "unverified",
    verifiedAt: SURVEY_AT,
    capabilities: {
      createFrom: ["snapshot"],
      snapshots: { fs: true, memory: false, fork: false },
      pause: { supported: false, keepsMemory: false },
      maxLifetimeSec: 24 * 3600,
      list: true,
      labels: false,
      files: { upload: true, download: true },
      discovery: { types: false, regions: false, pricing: "docs" },
    },
  },
  types: [
    {
      id: "sandbox",
      provider: "depot",
      kind: "free-form",
      vcpu: { min: 2, max: 64 },
      // Default 4096 MB; the memory range is not documented, so only the default is recorded.
      memoryMiB: 4096,
      diskGiB: 100,
      os: ["linux"],
      arch: ["x86_64", "arm64"],
      isolation: "microvm",
      regions: [],
      limits: { maxLifetimeSec: 24 * 3600 },
      notes: [
        `vCPU range is from ${PRICING} ("2 to 64 vCPUs"). Memory (default 4096 MB) and disk (default 100 GB) are the documented defaults from ${SDK}; both are configurable and their limits are not documented. Units are MB and GB in the docs, treated as MiB and GiB (unverified).`,
        "Billed per second with no one-minute minimum; the clock includes provisioning. Included plan minutes are measured at 2 vCPUs. Only the vCPU rate is documented; memory, disk, egress and creation rates are not.",
        "Snapshots cover the home directory and /workspace (25 GiB limit), not processes or memory. A stopped sandbox cannot be restarted; there is no pause. Custom images must be Depot snapshot images. Detached exec is in beta. Default lifetime 120 minutes, maximum 24 hours. Regions and egress controls are not documented.",
        "Status: the docs mention a beta for parts of the API but give no overall stage label.",
      ],
      price: {
        currency: "USD",
        billing: "wall-clock",
        granularity: "s",
        rates: [
          srate(
            "vcpu",
            "per-vcpu-hour",
            0.00005 * 3600,
            { value: 0.00005, unit: "USD per second per vCPU" },
            PRICING,
          ),
        ],
      },
      benchmarks: bench("depot/depot-ubuntu-24.04-4"),
    },
  ],
};
