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

const PRICING = "https://instabox.sh/docs/account/pricing.md";
const SIZES_URL = "https://instabox.sh/docs/machines/sizes.md";

const auth = [
  sauth({
    id: "api-key",
    kind: "api_key",
    label: "InstaBox API key",
    docsUrl: "https://instabox.sh/docs/security/api-keys.md",
    fields: [
      secretField(
        "api-key",
        "INSTABOX_API_KEY",
        "API key (ibk_ prefix), sent as X-API-Key or as a Bearer token.",
      ),
      plainField("api-url", "INSTABOX_API_URL", "API base URL.", {
        default: "https://api.instabox.sh",
      }),
    ],
  }),
];

const SIZES = [
  [2, 4],
  [4, 8],
  [8, 16],
  [16, 32],
  [32, 64],
] as const;

const types: ContainerType[] = SIZES.map(([vcpu, gib]) => ({
  id: `${vcpu}vcpu-${gib}gib`,
  provider: "instabox",
  kind: "preset",
  vcpu,
  memoryMiB: gib * 1024,
  os: ["linux"],
  arch: [],
  isolation: "microvm",
  regions: [],
  notes: [
    `Sizes from ${SIZES_URL}. Memory is in GiB in the docs (the API field is memMiB). Larger sizes need a paid plan: Free 4 vCPU / 8 GiB, Pro up to 8 / 16, Builder 16 / 32, Team 32 / 64. Default disk 20 GiB; Pro up to 200 GiB, Builder 500, Team 1 TiB.`,
    "Linux machines are Firecracker microVMs. Billed per second while running with no minimum; paused or stopped machines pay disk only. Egress beyond the monthly plan allowance is $0.02 per GiB; snapshots are free; extra starts beyond the plan's allowance cost $0.05 each (not modelled). GPU and macOS machines exist and are not modelled. Region is not selectable.",
    "Free plan runs are capped at 120 minutes (extendable to 480); paid plans have no default cap. networkPolicy is documented as not enabled yet. Some CLI flags are marked 'Not switched on yet'. Stage (GA or beta) is not labelled.",
  ],
  price: {
    currency: "USD",
    billing: "wall-clock",
    granularity: "s",
    rates: [
      srate(
        "vcpu",
        "per-vcpu-hour",
        0.004,
        { value: 0.004, unit: "USD per vCPU-hour" },
        PRICING,
      ),
      srate(
        "memory",
        "per-gib-hour",
        0.00225,
        { value: 0.00225, unit: "USD per GiB-hour" },
        PRICING,
      ),
      srate(
        "disk",
        "per-gb-month",
        0.08,
        {
          value: 0.08,
          unit: "USD per GiB-month beyond included disk (also stated as $0.00011 per GiB-hour)",
        },
        PRICING,
      ),
      srate(
        "egress",
        "per-gb",
        0.02,
        {
          value: 0.02,
          unit: "USD per GiB beyond the plan's monthly egress; ingress free",
        },
        PRICING,
      ),
    ],
  },
  ...(vcpu === 4 ? { benchmarks: bench("instabox/instabox-medium") } : {}),
}));

export const instabox: Provider = {
  meta: {
    id: "instabox",
    name: "InstaBox",
    website: "https://instabox.sh",
    docs: "https://instabox.sh/docs/reference/cli.md",
    pricingUrl: PRICING,
    description:
      "Linux microVM machines created, exec'd in, snapshotted and removed from the instabox CLI or API, billed per second.",
    logo: { brandUrl: "https://instabox.sh" },
    auth,
    envVars: envVarsFromAuth(auth),
    isolation: ["microvm"],
    regions: [],
    sizingMode: "presets",
    freeTier:
      "Free plan: 1 machine, 4 vCPU / 8 GiB, 20 GiB disk, 100 GiB egress, 5 snapshots, no credits",
    status: "unverified",
    verifiedAt: SURVEY_AT,
    capabilities: {
      createFrom: ["snapshot"],
      snapshots: { fs: true, memory: false, fork: true },
      pause: { supported: true, keepsMemory: true },
      files: { upload: true, download: true, maxBytes: 5 * 1024 ** 3 },
      labels: true,
      list: true,
      egress: { policies: ["open"] },
      discovery: { types: false, regions: false, pricing: "docs" },
    },
  },
  types,
};
