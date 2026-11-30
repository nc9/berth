import { envVarsFromAuth } from "../catalog/auth.ts";
import { AUTH } from "./auth.ts";
import type { Provider } from "../catalog/types.ts";
import { READ_AT } from "./helpers.ts";

// A local or self-run Docker host. There is no vendor billing, so this entry
// has no container types and no price rows. `pricingUrl` is Docker's own plans
// page (Desktop, Hub and Business subscriptions), not a price for running
// containers; the Docker Engine itself is free to run.

export const docker: Provider = {
  meta: {
    id: "docker",
    name: "Docker",
    website: "https://www.docker.com",
    docs: "https://docs.docker.com/engine/",
    pricingUrl: "https://www.docker.com/pricing/",
    description:
      "A local or self-run Docker host. Containers run on the consumer's own machine or server; sizes, regions and costs are whatever that host provides.",
    logo: { simpleIcons: "docker", brandUrl: "https://www.docker.com" },
    auth: AUTH.docker,
    envVars: envVarsFromAuth(AUTH.docker),
    isolation: ["container"],
    regions: [],
    sizingMode: "free-form",
    freeTier: "unverified (self-hosted: no vendor billing for container time)",
    status: "unverified",
    selfHosted: true,
    verifiedAt: READ_AT,
  },
  types: [],
};
