import { runConformance } from "@nc9/berth-conformance";
import type { Provider } from "@nc9/berth-sdk";
import { createBoatdevProvider } from "../src/index.ts";
import { createFakeBoat } from "./fake-boat.ts";

// The adapter's real HTTP client against an in-memory boat.dev API.
// runConformance takes the widest Provider type; ours has pause: true.
runConformance(
  "boatdev (fake API)",
  () =>
    createBoatdevProvider({
      apiKey: "boat_test",
      fetch: createFakeBoat().fetch,
      sleep: async () => {},
    }) as unknown as Provider,
  {
    timeoutMs: 5_000,
    baseSpec: { source: { snapshot: "base-snapshot" } },
  },
);
