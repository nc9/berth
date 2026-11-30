import { envVarsFromAuth } from "../catalog/auth.ts";
import type { ContainerType, Provider } from "../catalog/types.ts";
import { bench, sauth, secretField, srate, SURVEY_AT } from "./survey.ts";

const DOCS = "https://groundbox.dev/docs/sandboxes.md";
const PRICING = "https://groundbox.dev/pricing";

const auth = [
  sauth({
    id: "api-key",
    kind: "api_key",
    label: "Groundbox API key",
    docsUrl: DOCS,
    fields: [
      secretField(
        "api-key",
        "GROUNDBOX_API_KEY",
        "API key (gbx_ prefix) sent as a Bearer token. gbx_test_ keys cannot start billable resources.",
      ),
    ],
    unverified: true,
    notes:
      "The variable name appears only in curl examples, not in prose; the docs do not describe it as a client convention.",
  }),
];

const common = {
  provider: "groundbox",
  kind: "free-form",
  vcpu: { min: 1, max: 16 },
  // 2 GB per vCPU by default, up to 4 GB per vCPU; "GB" is not defined as GB or GiB.
  memoryMiB: { min: 2048, max: 16 * 4096 },
  diskGiB: 20,
  os: ["linux"],
  arch: ["x86_64"],
  isolation: "linux-vm",
  regions: [],
  limits: { maxLifetimeSec: 720 * 3600 },
} satisfies Partial<ContainerType>;

const notes = [
  `Limits from ${DOCS}: 1 to 16 vCPU; memory 2 GB per vCPU by default, up to 4 GB per vCPU (unit GB or GiB not stated, treated as GiB); disk_gb is a minimum, default 20 GB. Sandboxes above 8 vCPU: at most 2 per team and they boot cold. Images must be linux/amd64.`,
  "Billed per second; memory up to 4 GB per vCPU is included in the vCPU rate. Paused and stopped sandboxes pay $0.05 per GB-month storage. No egress, creation or separate disk rate is documented. Maximum lifetime 720 hours (default 60 minutes). Regions are not documented.",
  "Snapshots (50 per team) and fork (up to 50 copies) exist; whether snapshots include memory is not captured. Status stage (GA or beta) is not labelled in the docs.",
];

const types: ContainerType[] = [
  {
    ...common,
    id: "on-demand",
    notes,
    price: {
      currency: "USD",
      billing: "wall-clock",
      granularity: "s",
      rates: [
        srate(
          "vcpu",
          "per-vcpu-hour",
          0.04,
          { value: 0.04, unit: "USD per vCPU-hour (on-demand)" },
          PRICING,
        ),
      ],
    },
    benchmarks: bench("groundbox/groundbox-4vcpu"),
  },
  {
    ...common,
    id: "flex",
    notes: [
      ...notes,
      "Flex sandboxes that have not started after 24 hours fail.",
    ],
    price: {
      currency: "USD",
      billing: "wall-clock",
      granularity: "s",
      rates: [
        srate(
          "vcpu",
          "per-vcpu-hour",
          0.02,
          { value: 0.02, unit: "USD per vCPU-hour (flex)" },
          PRICING,
        ),
      ],
    },
  },
];

export const groundbox: Provider = {
  meta: {
    id: "groundbox",
    name: "Groundbox",
    website: "https://groundbox.dev",
    docs: DOCS,
    pricingUrl: PRICING,
    description:
      "Linux VM sandboxes with a REST API: create, exec, files, snapshots, fork and delete, billed per second.",
    logo: { brandUrl: "https://groundbox.dev" },
    auth,
    envVars: envVarsFromAuth(auth),
    isolation: ["linux-vm"],
    regions: [],
    sizingMode: "free-form",
    freeTier:
      "$5 of usage; before a card is added: 2 concurrent sandboxes, 2 vCPU, 4 GB, 1 hour each",
    status: "unverified",
    verifiedAt: SURVEY_AT,
    capabilities: {
      pause: { supported: true, keepsMemory: true },
      maxLifetimeSec: 720 * 3600,
      files: { upload: true, download: true, maxBytes: 100_000_000 },
      labels: true,
      list: true,
      egress: { policies: ["open", "allowlist"] },
      discovery: { types: false, regions: false, pricing: "docs" },
    },
  },
  types,
};
