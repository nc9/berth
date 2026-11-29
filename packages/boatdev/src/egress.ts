import {
  canApply,
  UnsupportedError,
  type EgressSpec,
  type ProviderInfo,
} from "@nc9/berth-sdk";

/** boat.dev's shared cap on allow-list entries (domains, wildcards, IPs, CIDRs together). */
export const ALLOW_MAX = 100;

export interface BoatNetworkRequest {
  mode: "open" | "deny" | "allow";
  allow?: string[];
}

/** What boat.dev reports as `sandbox.network`. */
export interface BoatNetwork {
  mode: string;
  allow?: string[];
  status?: string;
}

const IP_LIKE =
  /^(\d{1,3}\.){3}\d{1,3}(\/\d{1,2})?$|^[0-9a-f:]+:[0-9a-f:]*(\/\d{1,3})?$/i;

/**
 * Maps an egress request onto boat.dev's network policy
 * (https://docs.boat.dev/api/reference/sandboxes/set-network-policy.md):
 * open -> `open`, none -> `deny`, allowlist -> `allow` with domains, `*.`
 * wildcards, IPs and CIDRs in one list of at most 100. An empty allowlist is
 * `deny`. Throws UnsupportedError before any request.
 */
export function mapEgress(
  info: Pick<ProviderInfo, "network">,
  egress: EgressSpec,
): BoatNetworkRequest {
  const check = canApply(info, egress);
  if (!check.ok) throw new UnsupportedError(`boatdev: ${check.reason}`);
  switch (egress.policy) {
    case "open":
      return { mode: "open" };
    case "none":
      return { mode: "deny" };
    case "allowlist": {
      const allow = [...(egress.domains ?? []), ...(egress.cidrs ?? [])];
      if (allow.length > ALLOW_MAX)
        throw new UnsupportedError(
          `boatdev: ${allow.length} allow entries exceeds the shared maximum of ${ALLOW_MAX}`,
        );
      for (const e of allow)
        if (e === "" || e === "*" || /\s/.test(e))
          throw new UnsupportedError(`boatdev: "${e}" is not a valid entry`);
      return allow.length === 0 ? { mode: "deny" } : { mode: "allow", allow };
    }
    default:
      throw new UnsupportedError(
        `boatdev: egress policy "${egress.policy}" is not supported`,
      );
  }
}

/**
 * The egress boat.dev reports, in berth terms. Undefined unless the policy is
 * `enforced`: a pending policy (for example on a stopped sandbox) is not
 * confirmed, so describe() leaves it out rather than present it as fact.
 */
export function readEgress(n: BoatNetwork | undefined): EgressSpec | undefined {
  if (!n) return undefined;
  if (n.mode === "open") return { policy: "open" };
  if (n.status !== "enforced") return undefined;
  if (n.mode === "deny") return { policy: "none" };
  if (n.mode === "allow") {
    const allow = n.allow ?? [];
    return {
      policy: "allowlist",
      domains: allow.filter((e) => !IP_LIKE.test(e)),
      cidrs: allow.filter((e) => IP_LIKE.test(e)),
    };
  }
  return undefined;
}
