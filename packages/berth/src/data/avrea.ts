import { envVarsFromAuth } from "../catalog/auth.ts";
import type { ContainerType, Provider } from "../catalog/types.ts";
import {
  bench,
  plainField,
  sauth,
  secretField,
  srate,
  SURVEY_AT,
} from "./survey.ts";

const RUNNERS = "https://docs.avrea.com/runners/";

const auth = [
  sauth({
    id: "token",
    kind: "api_key",
    label: "Avrea access token",
    docsUrl: "https://docs.avrea.com/access-tokens/",
    fields: [
      secretField(
        "token",
        "AVR_TOKEN",
        "Service token for CI, sent as a bearer token to the API.",
      ),
      plainField("org", "AVR_ORG", "Organization id."),
      plainField("host", "AVR_HOST", "API host.", {
        default: "https://api.avrea.com",
      }),
    ],
  }),
];

// Linux x86_64 sizes from the runners page. Sandboxes bill at the same rates as
// runners (billing page). The docs say "GB" for memory and do not say GB or GiB.
const SIZES = [
  [1, 4, 0.002],
  [2, 8, 0.004],
  [4, 8, 0.006],
  [4, 16, 0.008],
  [8, 16, 0.012],
  [8, 32, 0.016],
  [16, 64, 0.032],
  [32, 128, 0.064],
] as const;

const types: ContainerType[] = SIZES.map(([vcpu, gb, perMin]) => ({
  id: `linux-x86-64-${vcpu}vcpu-${gb}gb`,
  provider: "avrea",
  kind: "preset",
  vcpu,
  memoryMiB: gb * 1024,
  os: ["linux"],
  arch: ["x86_64"],
  isolation: "linux-vm",
  regions: [],
  limits: { maxLifetimeSec: 7 * 24 * 3600 },
  notes: [
    "Memory is documented as GB without saying GB or GiB; converted as GiB (x1024 MiB). Unverified unit.",
    "Price is per minute for the whole size (vCPU and memory bundled); the per-vCPU-hour rate is derived. Sandboxes are billed for reserved time at runner rates; no per-size disk, snapshot or egress rate is documented.",
    "Isolation: docs say 'isolated machines' and the CLI calls them VMs; microVM or full VM is not stated.",
    "Linux arm64, Windows and macOS sizes exist and are not modelled. Pause works only on Linux x86_64. Default sandbox time limit is 8 hours, maximum 7 days.",
  ],
  price: {
    currency: "USD",
    billing: "wall-clock",
    granularity: "s",
    rates: [
      srate(
        "vcpu",
        "per-vcpu-hour",
        (perMin * 60) / vcpu,
        {
          value: perMin,
          unit: `USD per minute (${vcpu} vCPU / ${gb} GB, Linux x86_64)`,
        },
        RUNNERS,
      ),
    ],
  },
  ...(vcpu === 4 && gb === 16
    ? { benchmarks: bench("avrea/avrea-ubuntu-24.04-4-vcpu") }
    : {}),
}));

export const avrea: Provider = {
  meta: {
    id: "avrea",
    name: "Avrea",
    website: "https://avrea.com",
    docs: "https://docs.avrea.com/",
    pricingUrl: "https://avrea.com/pricing",
    description:
      "CI runners plus sandboxes: isolated machines created, paused, forked and deleted from the avr CLI or REST API.",
    logo: { brandUrl: "https://avrea.com" },
    auth,
    envVars: envVarsFromAuth(auth),
    isolation: ["linux-vm"],
    regions: [],
    sizingMode: "presets",
    freeTier: "$12 monthly credit per organization (https://avrea.com/pricing)",
    status: "unverified",
    verifiedAt: SURVEY_AT,
    capabilities: {
      pause: { supported: true, keepsMemory: true },
      snapshots: { fs: false, memory: false, fork: true },
      maxLifetimeSec: 7 * 24 * 3600,
      list: true,
      egress: { policies: ["open", "allowlist"] },
      discovery: { types: false, regions: false, pricing: "docs" },
    },
  },
  types,
};
