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

const BILLING = "https://namespace.so/docs/workspaces/billing-and-limits.md";
const MANAGE =
  "https://namespace.so/docs/reference/typescript-sdk/compute/manage.md";
const PRICING = "https://namespace.so/pricing";

const auth = [
  sauth({
    id: "bearer-token",
    kind: "other",
    label: "Namespace bearer token",
    docsUrl:
      "https://namespace.so/docs/reference/typescript-sdk/compute/authentication.md",
    fields: [
      plainField(
        "token-file",
        "NSC_TOKEN_FILE",
        "Path of the token file. Resolution order: NSC_TOKEN_FILE, then /var/run/nsc/token.json, then the user token file from `nsc login`.",
      ),
      secretField(
        "bearer-token",
        undefined,
        "Bearer token (JWT) from `nsc login` or an OIDC workload-identity exchange; the SDK also accepts one directly via fromBearerToken.",
        false,
      ),
      plainField(
        "region",
        undefined,
        "Compute region, such as us or eu (default us).",
        {
          default: "us",
        },
      ),
    ],
    notes:
      "Not a static API key. Variables such as OIDC_TOKEN and NAMESPACE_TOKEN appear only in doc examples and are not listed as fields.",
  }),
];

export const namespace: Provider = {
  meta: {
    id: "namespace",
    name: "Namespace",
    website: "https://namespace.so",
    docs: "https://namespace.so/docs/reference/typescript-sdk/compute/manage.md",
    pricingUrl: PRICING,
    description:
      "Micro-VM backed compute instances created, exec'd in, suspended and destroyed through the Namespace SDK or nsc CLI.",
    logo: { brandUrl: "https://namespace.so" },
    auth,
    envVars: envVarsFromAuth(auth),
    isolation: ["microvm"],
    regions: [
      {
        id: "us",
        name: "us",
        geo: "unverified",
        selectable: true,
      },
      { id: "eu", name: "eu", geo: "unverified", selectable: true },
    ],
    sizingMode: "free-form",
    freeTier: "30-day trial on the Developer plan, no credit card",
    status: "unverified",
    verifiedAt: SURVEY_AT,
    capabilities: {
      snapshots: { fs: false, memory: true, fork: false },
      pause: { supported: true, keepsMemory: true },
      labels: true,
      list: true,
      discovery: { types: false, regions: false, pricing: "docs" },
    },
  },
  types: [
    {
      id: "instance",
      provider: "namespace",
      kind: "free-form",
      vcpu: { min: 1, max: 64 },
      memoryMiB: { min: 2048, max: 524288 },
      os: ["linux"],
      arch: ["x86_64", "arm64"],
      isolation: "microvm",
      regions: ["us", "eu"],
      notes: [
        `The compute API takes a free-form shape (virtualCpu, memoryMegabytes; ${MANAGE}). The vCPU and memory bounds are the Linux shapes listed on ${PRICING} (1 to 64 vCPU, 2 to 512 GB; GB or GiB not stated, treated as GiB). Windows and macOS shapes exist and are not modelled. Region ids us and eu come from an SDK option description; the docs do not name the locations.`,
        `Billing is in unit minutes: one unit minute is 1 vCPU with 2 GB RAM, Linux multiplier 1 (${BILLING}). The rate below is the overage price; plans prepay at $0.001 per unit minute. How shapes with more than 2 GB per vCPU convert to units is not stated here, so the per-vCPU rate is exact only for 2 GB per vCPU shapes.`,
        "Instances can be suspended (RAM and disks snapshotted) and woken. Exec is a single RPC per command; no detached exec is documented. File upload and download exist in the CLI only. Egress policies (ALLOW, INJECT, PROXY rules; BLOCK or ADVISORY mode) are applied by policy tag at create. Stage (GA or beta) is not labelled.",
      ],
      price: {
        currency: "USD",
        billing: "wall-clock",
        granularity: "min",
        rates: [
          srate(
            "vcpu",
            "per-vcpu-hour",
            0.0015 * 60,
            {
              value: 0.0015,
              unit: "USD per unit minute overage (1 vCPU + 2 GB RAM, Linux multiplier 1)",
            },
            BILLING,
          ),
        ],
      },
    },
    {
      id: "linux-4x8",
      provider: "namespace",
      kind: "preset",
      vcpu: 4,
      memoryMiB: 8192,
      os: ["linux"],
      arch: ["x86_64", "arm64"],
      isolation: "microvm",
      regions: ["us", "eu"],
      notes: [
        `The 4 vCPU / 8 GB Linux shape from ${PRICING}; it is the shape RunnersBench measured. GB or GiB not stated, treated as GiB.`,
        "Four unit minutes per minute (4 vCPU with 2 GB each), so the vCPU rate equals the instance type's.",
      ],
      price: {
        currency: "USD",
        billing: "wall-clock",
        granularity: "min",
        rates: [
          srate(
            "vcpu",
            "per-vcpu-hour",
            0.0015 * 60,
            {
              value: 0.0015,
              unit: "USD per unit minute overage (1 vCPU + 2 GB RAM, Linux multiplier 1)",
            },
            BILLING,
          ),
        ],
      },
      benchmarks: bench("namespace/nscloud-ubuntu-24.04-amd64-4x8"),
    },
  ],
};
