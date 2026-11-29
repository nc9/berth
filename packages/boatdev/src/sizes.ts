import { UnsupportedError, type SandboxResources } from "@nc9/berth-sdk";

/**
 * boat.dev machine classes (https://docs.boat.dev/api/reference/sandboxes/create-sandbox.md).
 * Docs give memory as "4 GB" and do not say GB or GiB: converted as GiB
 * (x1024 MiB), the same unverified assumption the catalog makes.
 */
export const BOAT_SIZES = [
  { type: "small", vcpu: 2, memoryMiB: 4096 },
  { type: "default", vcpu: 4, memoryMiB: 8192 },
  { type: "large", vcpu: 8, memoryMiB: 16384 },
  { type: "xlarge", vcpu: 16, memoryMiB: 32768 },
] as const;

export type BoatType = (typeof BOAT_SIZES)[number]["type"];

/**
 * The machine class whose vcpu and memory equal every dimension requested.
 * Nothing is rounded: a request no class matches is refused. Returns
 * undefined when no size was requested.
 */
export function pickType(
  r: SandboxResources | undefined,
): BoatType | undefined {
  if (r?.gpu) throw new UnsupportedError("boatdev: GPU is not supported");
  if (r?.diskGiB !== undefined)
    throw new UnsupportedError(
      "boatdev: disk is fixed by the machine class and cannot be requested",
    );
  if (r?.vcpu === undefined && r?.memoryMiB === undefined) return undefined;
  const hit = BOAT_SIZES.find(
    (s) =>
      (r.vcpu === undefined || s.vcpu === r.vcpu) &&
      (r.memoryMiB === undefined || s.memoryMiB === r.memoryMiB),
  );
  if (!hit)
    throw new UnsupportedError(
      `boatdev: no machine class matches vcpu=${String(r.vcpu)} memoryMiB=${String(r.memoryMiB)}; classes: ${BOAT_SIZES.map((s) => `${s.type}=${s.vcpu}vcpu/${s.memoryMiB}MiB`).join(", ")}`,
    );
  return hit.type;
}
