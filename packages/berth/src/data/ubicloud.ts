import { envVarsFromAuth } from "../catalog/auth.ts";
import type { ContainerType, Provider } from "../catalog/types.ts";
import { bench, sauth, secretField, srate, SURVEY_AT } from "./survey.ts";

const PRICING = "https://ubicloud.com/docs/about/pricing.md";

const auth = [
  sauth({
    id: "personal-access-token",
    kind: "api_key",
    label: "Ubicloud personal access token",
    docsUrl: "https://ubicloud.com/docs/api-reference/overview.md",
    fields: [
      secretField(
        "token",
        "UBI_TOKEN",
        "Personal access token from the project Tokens page. UBI_TOKEN is read by the ubi CLI.",
      ),
    ],
    unverified: true,
    notes:
      "The REST page does not state the header format or a variable name; OpenAPI says BearerAuth. UBI_TOKEN is stated for the CLI only.",
  }),
];

// [id, family, vCPU, GB memory, GB storage, USD per minute]. Prices are for
// Hetzner Germany (eu-central-h1); the page says the Leaseweb US region is
// "priced comparably". "GB" is not defined as GB or GiB.
const SIZES = [
  ["standard-2", "standard", 2, 8, 40, 0.00104],
  ["standard-4", "standard", 4, 16, 80, 0.00208],
  ["standard-8", "standard", 8, 32, 160, 0.00416],
  ["standard-16", "standard", 16, 64, 320, 0.00831],
  ["standard-30", "standard", 30, 120, 600, 0.01559],
  ["standard-60", "standard", 60, 240, 1200, 0.03117],
  ["burstable-1", "burstable", 1, 2, 10, 0.00026],
  ["burstable-2", "burstable", 2, 4, 20, 0.00052],
] as const;

const types: ContainerType[] = SIZES.map(
  ([id, family, vcpu, gb, disk, perMin]) => ({
    id,
    provider: "ubicloud",
    kind: "preset",
    vcpu,
    memoryMiB: gb * 1024,
    diskGiB: disk,
    os: ["linux"],
    arch: [],
    isolation: "linux-vm",
    regions: ["eu-central-h1", "us-east-a2"],
    notes: [
      `${family === "standard" ? "Standard: dedicated CPU, 4 GB per vCPU" : "Burstable: shared CPU, 2 GB per vCPU"}. Memory and storage are documented as GB without saying GB or GiB; converted as GiB. Unverified unit.`,
      "Price is per minute for the whole VM (vCPU, memory and storage bundled; Hetzner Germany region); the per-vCPU-hour rate is derived. Billed per minute, pro-rated, monthly. No minimum is stated. Egress: 0.625 TB per 2 vCPUs free, then $3 per TB. Machine images cost about $0.15 per GiB-month.",
      "A full VM, reached over SSH: the REST API creates, lists, starts, stops and deletes VMs; command execution and file transfer go through ubi vm ssh, scp and sftp, not a REST exec endpoint. The firewall is inbound only. A credit card is required before creating resources. Stage (GA or beta) is not labelled.",
    ],
    price: {
      currency: "USD",
      billing: "wall-clock",
      granularity: "min",
      rates: [
        srate(
          "vcpu",
          "per-vcpu-hour",
          (perMin * 60) / vcpu,
          {
            value: perMin,
            unit: `USD per minute per VM (${vcpu} vCPU / ${gb} GB / ${disk} GB storage)`,
          },
          PRICING,
        ),
        srate(
          "egress",
          "per-gb",
          0.003,
          { value: 3, unit: "USD per TB overage" },
          PRICING,
        ),
      ],
    },
    ...(id === "standard-4"
      ? { benchmarks: bench("ubicloud/ubicloud-standard-4") }
      : {}),
  }),
);

export const ubicloud: Provider = {
  meta: {
    id: "ubicloud",
    name: "Ubicloud",
    website: "https://www.ubicloud.com",
    docs: "https://ubicloud.com/docs/api-reference/overview.md",
    pricingUrl: PRICING,
    description:
      "Open source cloud VMs on bare metal (Hetzner, Leaseweb) created and destroyed through a REST API or the ubi CLI.",
    logo: { brandUrl: "https://www.ubicloud.com" },
    auth,
    envVars: envVarsFromAuth(auth),
    isolation: ["linux-vm"],
    regions: [
      {
        id: "eu-central-h1",
        name: "Hetzner",
        geo: "Falkenstein, Germany",
        selectable: true,
      },
      {
        id: "us-east-a2",
        name: "Leaseweb",
        geo: "Manassas, VA, US",
        selectable: true,
      },
    ],
    sizingMode: "presets",
    freeTier: "$2.5 monthly credit (1,250 GitHub runner minutes)",
    status: "unverified",
    verifiedAt: SURVEY_AT,
    capabilities: {
      list: true,
      egress: { policies: ["open"] },
      discovery: { types: false, regions: false, pricing: "docs" },
    },
  },
  types,
};
