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

const PRICING = "https://luxor.ai/docs/pricing";
const SESSIONS = "https://luxor.ai/docs/sandbox/sessions.md";

const auth = [
  sauth({
    id: "api-key",
    kind: "api_key",
    label: "Luxor API key",
    docsUrl: "https://luxor.ai/docs/sandbox/quickstart",
    fields: [
      secretField(
        "api-key",
        "LUXOR_API_KEY",
        "Workspace API key; only honored when the value starts with lx_ or tk_. `luxor login` issues a 30-day key.",
      ),
      plainField(
        "api-endpoint",
        "LUXOR_API_ENDPOINT",
        "API endpoint override.",
      ),
    ],
  }),
];

export const luxor: Provider = {
  meta: {
    id: "luxor",
    name: "Luxor",
    website: "https://luxor.ai",
    docs: "https://luxor.ai/docs/sandbox/quickstart",
    pricingUrl: PRICING,
    description:
      "Disposable full Linux VM sandboxes driven by the luxor CLI and Go, TypeScript and Python SDKs, with snapshots, pause and egress rules.",
    logo: { brandUrl: "https://luxor.ai" },
    auth,
    envVars: envVarsFromAuth(auth),
    isolation: ["linux-vm"],
    regions: [],
    sizingMode: "free-form",
    freeTier:
      "Starter plan $0 with $100 free credits after adding a payment method",
    status: "unverified",
    verifiedAt: SURVEY_AT,
    capabilities: {
      createFrom: ["snapshot"],
      snapshots: { fs: true, memory: true, fork: true },
      pause: { supported: true, keepsMemory: true },
      labels: true,
      list: true,
      files: { upload: true, download: true },
      egress: {
        policies: ["open", "none", "allowlist"],
        runtimeUpdate: false,
      },
      discovery: { types: false, regions: false, pricing: "docs" },
    },
  },
  types: [
    {
      id: "sandbox",
      provider: "luxor",
      kind: "free-form",
      // Maximums are the Team plan limits; no lower bound is documented, so the
      // minimums are the documented defaults (2 vCPU, 4096 MB, 5 GiB disk).
      vcpu: { min: 2, max: 16 },
      memoryMiB: { min: 4096, max: 65536 },
      diskGiB: 5,
      os: ["linux"],
      arch: [],
      isolation: "linux-vm",
      regions: [],
      notes: [
        `Sizes are free-form (no named presets). Defaults 2 vCPU, 4096 MB, 5 GiB disk (${SESSIONS}); plan maximums 4 vCPU / 8 GB on Starter and 16 vCPU / 64 GB on Team (${PRICING}). Units MB and GB are treated as MiB and GiB (unverified). CPU architecture and regions are not documented.`,
        "The vcpu and memory minimums (2 vCPU, 4096 MiB) are the documented defaults, not documented lower bounds.",
        "Billed per second for vCPU, memory and disk (5 GiB free); no rounding or minimum is stated. Storage (snapshots, volumes, runner caches) is $0.20 per GiB-month. Egress and creation rates are not documented.",
        "No fixed maximum lifetime. Terminated sandboxes keep their disk 7 days as a disk-only snapshot. Egress rules (allowDomains, allowCidrs, allowOutbound) are fixed at create; 169.254.0.0/16 is always blocked. Stage (GA or beta) is not labelled.",
      ],
      price: {
        currency: "USD",
        billing: "wall-clock",
        granularity: "s",
        rates: [
          srate(
            "vcpu",
            "per-vcpu-hour",
            0.000014 * 3600,
            { value: 0.000014, unit: "USD per second per vCPU" },
            PRICING,
          ),
          srate(
            "memory",
            "per-gib-hour",
            0.0000045 * 3600,
            { value: 0.0000045, unit: "USD per GiB per second" },
            PRICING,
          ),
          srate(
            "disk",
            "per-gib-hour",
            0.00000003 * 3600,
            { value: 0.00000003, unit: "USD per GiB per second (5 GiB free)" },
            PRICING,
          ),
          srate(
            "snapshot-storage",
            "per-gb-month",
            0.2,
            { value: 0.2, unit: "USD per GiB per month" },
            PRICING,
          ),
        ],
      },
      benchmarks: bench("luxor/luxor-ubuntu-medium-4c-8g"),
    },
  ],
};
