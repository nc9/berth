// Live conformance against a real boat.dev account. Listed in tests.txt but a
// no-op unless BOATDEV_API_KEY and BOATDEV_SNAPSHOT (a saved snapshot name to
// create from) are both set. The key is read here, in the test, and handed to
// the adapter: the adapter itself never reads the environment.
// Run: BOATDEV_API_KEY=... BOATDEV_SNAPSHOT=... bun test packages/boatdev/tests/conformance.live.test.ts
import { runConformance } from "@nc9/berth-conformance";
import type { Provider } from "@nc9/berth-sdk";
import { createBoatdevProvider } from "../src/index.ts";

const apiKey = process.env.BOATDEV_API_KEY;
const snapshot = process.env.BOATDEV_SNAPSHOT;

if (apiKey && snapshot) {
  runConformance(
    "boatdev (live)",
    () => createBoatdevProvider({ apiKey }) as unknown as Provider,
    {
      timeoutMs: 300_000,
      baseSpec: { source: { snapshot } },
    },
  );
} else {
  console.warn(
    `boatdev live conformance skipped: ${
      apiKey ? "BOATDEV_SNAPSHOT" : "BOATDEV_API_KEY"
    } is not set`,
  );
}
