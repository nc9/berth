import { envVarsFromAuth } from "../catalog/auth.ts";
import type { ContainerType, Provider } from "../catalog/types.ts";
import { bench, sauth, secretField, srate, SURVEY_AT } from "./survey.ts";

const PRICING = "https://celesto.ai/pricing";
const RESOURCES = "https://celesto.ai/docs/cloud/features/resources";

const auth = [
  sauth({
    id: "api-key",
    kind: "api_key",
    label: "Celesto API key",
    docsUrl: "https://celesto.ai/sandboxes.md",
    fields: [
      secretField(
        "api-key",
        "CELESTO_API_KEY",
        "API key from https://celesto.ai/api-key; scoped keys use computers:read, computers:exec, computers:admin.",
      ),
    ],
    notes:
      "The API base URL and auth header are not documented on the pages read.",
  }),
];

// Sizes and bundled hourly prices as printed. "GB" is not defined as GB or GiB.
const SIZES = [
  ["micro", 1, 2, 20, 0.015],
  ["small", 1, 4, 25, 0.02],
  ["standard", 2, 4, 30, 0.03],
  ["memory", 2, 8, 40, 0.04],
  ["large", 4, 16, 60, 0.08],
  ["xl", 8, 32, 100, 0.16],
] as const;

const types: ContainerType[] = SIZES.map(([id, vcpu, gb, disk, hourly]) => ({
  id,
  provider: "celesto",
  kind: "preset",
  vcpu,
  memoryMiB: gb * 1024,
  diskGiB: disk,
  os: ["linux"],
  arch: [],
  isolation: "linux-vm",
  regions: [],
  notes: [
    `Sizes from ${RESOURCES}. Memory and disk are documented as GB without saying GB or GiB; converted as GiB. Unverified unit.`,
    "Price is per running hour for the whole size (vCPU, memory and root disk bundled); the per-vCPU-hour rate is derived. Metering granularity and minimums are not documented. Sizes are fixed: no CPU, memory or disk overrides.",
    "Isolation: each sandbox is its own KVM virtual machine with its own kernel; microVM is the vendor's wording on its security page.",
    'Metering granularity and minimums are not documented (the docs say only "billed only while running"); granularity "s" is an assumption and the rate is marked unverified.',
    "Stopped root disks are kept free for 30 days. Trial credit covers sizes up to standard.",
  ],
  price: {
    currency: "USD",
    billing: "wall-clock",
    granularity: "s",
    rates: [
      {
        ...srate(
          "vcpu",
          "per-vcpu-hour",
          hourly / vcpu,
          {
            value: hourly,
            unit: `USD per running hour (${id}: ${vcpu} vCPU / ${gb} GB / ${disk} GB disk)`,
          },
          PRICING,
        ),
        // The docs say only "billed only while running"; rounding is not stated.
        unverified: true,
      },
    ],
  },
  ...(id === "large" ? { benchmarks: bench("celesto/celesto-large") } : {}),
}));

export const celesto: Provider = {
  meta: {
    id: "celesto",
    name: "Celesto",
    website: "https://celesto.ai",
    docs: "https://celesto.ai/sandboxes.md",
    pricingUrl: PRICING,
    description:
      "KVM-isolated Linux sandboxes (computers) created, exec'd in and deleted through a Python or TypeScript SDK, CLI or REST API.",
    logo: { brandUrl: "https://celesto.ai" },
    auth,
    envVars: envVarsFromAuth(auth),
    isolation: ["linux-vm"],
    regions: [],
    sizingMode: "presets",
    freeTier:
      "$5 one-time trial credit, no card, expires 30 days after activation",
    status: "unverified",
    verifiedAt: SURVEY_AT,
    capabilities: {
      list: true,
      labels: false,
      pause: { supported: false, keepsMemory: false },
      egress: { policies: ["open", "none"] },
      discovery: { types: true, regions: false, pricing: "docs" },
    },
  },
  types,
};
