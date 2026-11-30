import { describe, expect, test } from "bun:test";
import { authForm, validateAuthInput } from "../src/index.ts";
import type { ProviderMeta } from "../src/index.ts";
import { fixture } from "./fixture.ts";

const SECRET = "sk-test-SECRET-9f8e7d";

const meta = (): ProviderMeta => {
  const m = structuredClone(fixture().meta);
  m.auth = [
    {
      id: "key",
      kind: "api_key",
      label: "API key",
      default: true,
      docsUrl: "https://example.com/docs",
      verifiedAt: "2026-01-01",
      status: "verified",
      notes: "n",
      fields: [
        {
          name: "apiKey",
          env: "X_KEY",
          secret: true,
          required: true,
          description: "key",
          example: SECRET,
        },
        {
          name: "apiUrl",
          env: "X_URL",
          secret: false,
          required: false,
          description: "url",
          example: "https://a",
          default: "https://api",
        },
        { name: "team", secret: false, required: true, description: "team" },
      ],
    },
    {
      id: "other",
      kind: "api_key",
      label: "Other",
      docsUrl: "https://example.com/o",
      verifiedAt: "2026-01-01",
      status: "unverified",
      fields: [],
    },
  ];
  return m;
};

const errs = (r: ReturnType<typeof validateAuthInput>) =>
  r.ok ? [] : r.errors;

describe("authForm", () => {
  test("default method when omitted, with fields", () => {
    const f = authForm(meta())!;
    expect(f.methodId).toBe("key");
    expect(f.label).toBe("API key");
    expect(f.notes).toBe("n");
    expect(f.fields.map((x) => x.name)).toEqual(["apiKey", "apiUrl", "team"]);
    expect(f.fields[1]).toMatchObject({
      env: "X_URL",
      example: "https://a",
      default: "https://api",
    });
  });
  test("secret fields never carry example or default", () => {
    const f = authForm(meta())!;
    expect(f.fields[0]!.example).toBeUndefined();
    expect(JSON.stringify(f)).not.toContain(SECRET);
  });
  test("explicit method; unknown is undefined", () => {
    expect(authForm(meta(), "other")!.status).toBe("unverified");
    expect(authForm(meta(), "nope")).toBeUndefined();
  });
});

describe("validateAuthInput", () => {
  const good = { config: { team: "t" }, credentials: { apiKey: SECRET } };
  test("ok", () => {
    expect(validateAuthInput(meta(), "key", good)).toEqual({ ok: true });
  });
  test("unknown method refused by name", () => {
    expect(validateAuthInput(meta(), "nope", good)).toEqual({
      ok: false,
      errors: [{ field: "nope", code: "unknown_method" }],
    });
  });
  test("missing required refused by name, empty counts as missing", () => {
    expect(
      errs(validateAuthInput(meta(), "key", { config: {}, credentials: {} })),
    ).toEqual([
      { field: "apiKey", code: "missing_required" },
      { field: "team", code: "missing_required" },
    ]);
    expect(
      errs(
        validateAuthInput(meta(), "key", {
          config: { team: "" },
          credentials: { apiKey: SECRET },
        }),
      ),
    ).toEqual([{ field: "team", code: "missing_required" }]);
  });
  test("unknown fields refused by name in either bucket", () => {
    const r = validateAuthInput(meta(), "key", {
      config: { team: "t", bogus: "1" },
      credentials: { apiKey: SECRET, bogus2: SECRET },
    });
    expect(errs(r)).toEqual([
      { field: "bogus", code: "unknown_field" },
      { field: "bogus2", code: "unknown_field" },
    ]);
  });
  test("secret in config refused", () => {
    const r = validateAuthInput(meta(), "key", {
      config: { team: "t", apiKey: SECRET },
    });
    expect(errs(r)).toContainEqual({
      field: "apiKey",
      code: "secret_in_config",
    });
  });
  test("non-secret in credentials refused", () => {
    const r = validateAuthInput(meta(), "key", {
      config: { team: "t" },
      credentials: { apiKey: SECRET, apiUrl: "u" },
    });
    expect(errs(r)).toEqual([
      { field: "apiUrl", code: "non_secret_in_credentials" },
    ]);
  });
  test("non-string value refused, no throw", () => {
    const r = validateAuthInput(meta(), "key", {
      config: { team: 5 as unknown as string },
      credentials: { apiKey: SECRET },
    });
    expect(errs(r)).toContainEqual({ field: "team", code: "invalid_value" });
  });
  test("input may omit buckets", () => {
    expect(validateAuthInput(meta(), "other", {})).toEqual({ ok: true });
  });
  test("a secret value never appears in any result", () => {
    const cases: Parameters<typeof validateAuthInput>[2][] = [
      { config: { apiKey: SECRET, team: "t" } },
      { credentials: { apiKey: SECRET, apiUrl: SECRET } },
      { config: { team: "t" }, credentials: { apiKey: SECRET, extra: SECRET } },
      { config: { team: "t" }, credentials: { apiKey: SECRET } },
    ];
    for (const c of cases) {
      expect(JSON.stringify(validateAuthInput(meta(), "key", c))).not.toContain(
        SECRET,
      );
    }
  });
});
