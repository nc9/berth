import { expect, test } from "bun:test";
import { catalog } from "@nc9/berth";
import { BOATDEV_INFO } from "../src/index.ts";

const rec = catalog.getProvider("boatdev");
// Widen the literal types so values compare by value.
const info: {
  createFrom: readonly string[];
  egress: readonly string[];
  domainMax?: number;
  cidrMax?: number;
  pause: boolean;
} = {
  createFrom: BOATDEV_INFO.createFrom,
  egress: BOATDEV_INFO.network.egressPolicy,
  domainMax: BOATDEV_INFO.network.domainMax,
  cidrMax: BOATDEV_INFO.network.cidrMax,
  pause: BOATDEV_INFO.pause,
};

test("the catalog entry links to this adapter", () => {
  expect(rec?.adapter).toEqual({
    package: "@nc9/berth-boatdev",
    path: "packages/boatdev",
  });
});

test("adapter info agrees with the catalog capabilities", () => {
  const caps = rec!.capabilities!;
  expect([...info.createFrom]).toEqual([...(caps.createFrom ?? [])]);
  expect([...info.egress].sort()).toEqual(
    [...(caps.egress?.policies ?? [])].sort(),
  );
  expect(info.domainMax === caps.egress?.domainMax).toBe(true);
  expect(info.cidrMax === caps.egress?.cidrMax).toBe(true);
  expect(info.pause).toBe(caps.pause?.supported ?? false);
});
