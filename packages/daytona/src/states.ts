import type { ReapPhase, SandboxState } from "@nc9/berth-sdk";

/**
 * Daytona SandboxState values (OpenAPI enum) mapped onto berth's neutral
 * phases. A state not listed here is "unknown", and reap never acts on it.
 * The list is from Daytona's published enum and is unverified against a live
 * account; extend it when Daytona documents more states.
 */
const PHASES: Record<string, ReapPhase> = {
  started: "started",
  stopped: "stopped",
  archived: "archived",
  error: "error",
  build_failed: "error",
  creating: "transitional",
  starting: "transitional",
  stopping: "transitional",
  archiving: "transitional",
  restoring: "transitional",
  resizing: "transitional",
  destroying: "transitional",
  pending_build: "transitional",
  building_snapshot: "transitional",
  pulling_snapshot: "transitional",
};

export function toPhase(state: string | undefined): ReapPhase {
  return (state !== undefined && PHASES[state]) || "unknown";
}

export function toSandboxState(state: string | undefined): SandboxState {
  switch (toPhase(state)) {
    case "started":
      return "running";
    case "stopped":
    case "archived":
      return "stopped";
    case "transitional":
      return state === "creating" ? "creating" : "unknown";
    default:
      return state === "destroyed" ? "destroyed" : "unknown";
  }
}
