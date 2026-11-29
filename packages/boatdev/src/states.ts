import type { ReapPhase, SandboxState } from "@nc9/berth-sdk";

/**
 * boat.dev sandbox `state` values (enum in the API reference) mapped onto
 * berth's neutral phases. `archived` is a stopped sandbox whose disk is kept
 * and which can be resumed, so it is "stopped", not berth's long-term
 * "archived" (reap would delete that at once). A state not listed is
 * "unknown", and reap never acts on it.
 */
const PHASES: Record<string, ReapPhase> = {
  init: "transitional",
  provisioning: "transitional",
  provisioned: "transitional",
  cloning: "transitional",
  archiving: "transitional",
  ready: "started",
  idle: "started",
  running: "started",
  archived: "stopped",
  error: "error",
};

export function toPhase(state: string | undefined): ReapPhase {
  return (state !== undefined && PHASES[state]) || "unknown";
}

export function toSandboxState(state: string | undefined): SandboxState {
  switch (state) {
    case "init":
    case "provisioning":
    case "provisioned":
    case "cloning":
      return "creating";
    case "ready":
    case "idle":
    case "running":
      return "running";
    // Stop is the only way to take a sandbox off the meter: berth's pause.
    case "archived":
      return "paused";
    case "cancelled":
      return "destroyed";
    default:
      return "unknown";
  }
}

export const READY_STATES: readonly string[] = ["ready", "idle", "running"];
