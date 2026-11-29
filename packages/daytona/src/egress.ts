import {
  canApply,
  UnsupportedError,
  type EgressSpec,
  type ProviderInfo,
} from "@nc9/berth-sdk";
import type { DaytonaCreateOptions, DaytonaSandbox } from "./transport.ts";

type Net = Pick<
  DaytonaCreateOptions,
  "networkBlockAll" | "networkAllowList" | "domainAllowList"
>;

/**
 * Daytona (network-limits docs): `networkBlockAll`; `networkAllowList` is
 * IPv4 CIDRs only (max 10); `domainAllowList` (max 100). At most one of the
 * three per create. Refused before any request.
 */
export function mapEgress(
  info: Pick<ProviderInfo, "network">,
  egress: EgressSpec,
): Net {
  const check = canApply(info, egress);
  if (!check.ok) throw new UnsupportedError(`daytona: ${check.reason}`);
  if (egress.policy === "open") return {};
  if (egress.policy === "none") return { networkBlockAll: true };
  if (egress.policy !== "allowlist")
    throw new UnsupportedError(
      `daytona: egress policy "${egress.policy}" is not supported`,
    );
  const domains = egress.domains ?? [];
  const cidrs = egress.cidrs ?? [];
  if (domains.length === 0 && cidrs.length === 0)
    return { networkBlockAll: true };
  return domains.length > 0
    ? { domainAllowList: domains }
    : { networkAllowList: cidrs };
}

export function readEgress(s: DaytonaSandbox): EgressSpec {
  if (s.networkBlockAll) return { policy: "none" };
  if (s.domainAllowList?.length)
    return { policy: "allowlist", domains: s.domainAllowList };
  if (s.networkAllowList?.length)
    return { policy: "allowlist", cidrs: s.networkAllowList };
  return { policy: "open" };
}
