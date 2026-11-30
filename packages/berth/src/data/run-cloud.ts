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

const PRICING = "https://run.cloud/pricing";
const DOCS = "https://docs.run.cloud/sandboxes.md";

const auth = [
  sauth({
    id: "api-key",
    kind: "api_key",
    label: "Run Cloud API key",
    docsUrl: "https://docs.run.cloud/cli/typescript-sdk.md",
    fields: [
      secretField(
        "api-key",
        "RUN_CLOUD_API_KEY",
        "API key (rc_live_ prefix), sent as a Bearer token.",
      ),
      plainField("api-url", "RUN_CLOUD_API_URL", "API host override.", {
        default: "https://api.run.cloud/run-cloud/",
      }),
    ],
  }),
];

export const runCloud: Provider = {
  meta: {
    id: "run-cloud",
    name: "Run Cloud",
    website: "https://run.cloud",
    docs: DOCS,
    pricingUrl: PRICING,
    description:
      "Firecracker microVM Linux sandboxes with burstable CPU, created and driven through a TypeScript SDK, CLI or HTTP API.",
    logo: { brandUrl: "https://run.cloud" },
    auth,
    envVars: envVarsFromAuth(auth),
    isolation: ["microvm"],
    regions: [],
    sizingMode: "free-form",
    freeTier:
      "$5 usage for a new account without a card; with a card, the first $15 of metered usage per month",
    status: "unverified",
    verifiedAt: SURVEY_AT,
    capabilities: {
      createFrom: ["image", "snapshot"],
      pause: { supported: true, keepsMemory: true },
      files: { upload: true, download: true },
      labels: false,
      list: true,
      discovery: { types: false, regions: false, pricing: "docs" },
    },
  },
  types: [
    {
      id: "sandbox",
      provider: "run-cloud",
      kind: "free-form",
      vcpu: { min: 0.125, max: 32 },
      memoryMiB: { min: 128, max: 112 * 1024 },
      os: ["linux"],
      arch: [],
      isolation: "microvm",
      regions: [],
      notes: [
        `Bounds from https://docs.run.cloud/sandboxes/index.md: default reservation 0.125 vCPU and 128 MiB, ceiling 32 vCPU and 112 GiB; cpuLimit allows burst above the reservation, billed at the same rate. Disk quota is set at create; its default and limit are not documented. CPU architecture and regions are not documented.`,
        "Billed per second; the reservation is the billing floor. The vCPU rate is stated per physical core (two vCPUs); the per-vCPU-hour value is derived. The sandboxes page says memory is billed on reservation only while the pricing page says memory can burst: the sources conflict. Disk, egress and creation rates are not documented; snapshot storage is not metered today.",
        "Commands run as root; OCI USER, WORKDIR, ENV and ENTRYPOINT are not applied. Paused and stopped sandboxes keep reserving capacity until destroyed. Stage: the homepage marks other products early access; the sandbox stage is not stated.",
      ],
      price: {
        currency: "USD",
        billing: "wall-clock",
        granularity: "s",
        rates: [
          srate(
            "vcpu",
            "per-vcpu-hour",
            (0.00000492 * 3600) / 2,
            {
              value: 0.00000492,
              unit: "USD per physical core per second (one physical core equals two vCPUs)",
            },
            PRICING,
          ),
          srate(
            "memory",
            "per-gib-hour",
            0.00000083175 * 3600,
            { value: 0.00000083175, unit: "USD per GiB per second" },
            PRICING,
            true,
          ),
        ],
      },
      benchmarks: bench("runcloud/runcloud-standard-4"),
    },
  ],
};
