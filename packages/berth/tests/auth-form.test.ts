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
  r.ok ? [] : r.errors.map(({ field, code }) => ({ field, code }));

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
  const good = { config: { team: "t" }, credentials: { apiKey: "present" } };
  test("ok", () => {
    expect(validateAuthInput(meta(), "key", good)).toEqual({ ok: true });
  });
  test("unknown method refused by name", () => {
    expect(errs(validateAuthInput(meta(), "nope", good))).toEqual([
      { field: "nope", code: "unknown_method" },
    ]);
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
          credentials: { apiKey: "present" },
        }),
      ),
    ).toEqual([{ field: "team", code: "missing_required" }]);
  });
  test("unknown fields refused by name in either bucket", () => {
    const r = validateAuthInput(meta(), "key", {
      config: { team: "t", bogus: "1" },
      credentials: { apiKey: "present", bogus2: "present" },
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
      credentials: { apiKey: "present", apiUrl: "u" },
    });
    expect(errs(r)).toEqual([
      { field: "apiUrl", code: "non_secret_in_credentials" },
    ]);
  });
  test("non-string value refused, no throw", () => {
    const r = validateAuthInput(meta(), "key", {
      config: { team: 5 as unknown as string },
      credentials: { apiKey: "present" },
    });
    expect(errs(r)).toContainEqual({ field: "team", code: "invalid_value" });
  });
  test("input may omit buckets", () => {
    expect(validateAuthInput(meta(), "other", {})).toEqual({ ok: true });
  });
  test("a secret value never appears in any result", () => {
    const cases: Parameters<typeof validateAuthInput>[2][] = [
      { config: { apiKey: SECRET, team: "t" } },
      { credentials: { apiKey: "present", apiUrl: "present" } },
      {
        config: { team: "t" },
        credentials: { apiKey: "present", extra: SECRET },
      },
      { config: { team: "t" }, credentials: { apiKey: "present" } },
    ];
    for (const c of cases) {
      expect(JSON.stringify(validateAuthInput(meta(), "key", c))).not.toContain(
        SECRET,
      );
    }
  });
});

describe("validateAuthInput against the catalog", () => {
  const full = (r: ReturnType<typeof validateAuthInput>) =>
    r.ok ? [] : r.errors;
  const codes = (r: ReturnType<typeof validateAuthInput>) =>
    errs(r).map((e) => `${e.code}: ${e.field}`);

  test("daytona ok", () => {
    expect(
      validateAuthInput("daytona", "api-key", {
        credentials: ["api-key"],
        config: { target: "us" },
      }),
    ).toEqual({ ok: true });
  });
  test("daytona nothing is missing_required", () => {
    expect(codes(validateAuthInput("daytona", "api-key", {}))).toEqual([
      "missing_required: api-key",
    ]);
  });
  test("daytona unknown credential field", () => {
    expect(
      codes(
        validateAuthInput("daytona", "api-key", {
          credentials: ["api-key", "bogus"],
        }),
      ),
    ).toEqual(["unknown_field: bogus"]);
  });
  test("daytona swapped fields, never echoing the value", () => {
    const r = validateAuthInput("daytona", "api-key", {
      credentials: ["target"],
      config: { "api-key": "x" },
    });
    expect(codes(r)).toEqual([
      "secret_in_config: api-key",
      "non_secret_in_credentials: target",
      "missing_required: api-key",
    ]);
    for (const e of full(r)) expect(e.message).not.toMatch(/\bx\b/);
  });
  test("secret reference in config is invalid, case-insensitive and trimmed", () => {
    for (const v of ["env://X", "  OP://vault/item  ", "Env://y"]) {
      const r = validateAuthInput("daytona", "api-key", {
        credentials: ["api-key"],
        config: { target: v },
      });
      expect(full(r)).toHaveLength(1);
      expect(full(r)[0]!.code).toBe("invalid_value");
      expect(full(r)[0]!.message).toContain("must not be a secret reference");
      expect(JSON.stringify(r)).not.toContain(v.trim());
    }
  });
  test("config value limits", () => {
    const run = (v: unknown) =>
      validateAuthInput("daytona", "api-key", {
        credentials: ["api-key"],
        config: { target: v as string },
      });
    expect(run("a".repeat(300))).toEqual({ ok: true });
    expect(codes(run("a".repeat(301)))).toEqual(["invalid_value: target"]);
    expect(codes(run("a\nb"))).toEqual(["invalid_value: target"]);
    expect(codes(run("a\u007fb"))).toEqual(["invalid_value: target"]);
    expect(codes(run(5))).toEqual(["invalid_value: target"]);
  });
  test("inline secret in credentials is refused without echo", () => {
    const r = validateAuthInput("daytona", "api-key", {
      credentials: { "api-key": SECRET },
    });
    expect(codes(r)).toEqual([
      "inline_secret: api-key",
      "missing_required: api-key",
    ]);
    expect(JSON.stringify(r)).not.toContain(SECRET);
    expect(
      validateAuthInput("daytona", "api-key", {
        credentials: { "api-key": "op://v/i" },
      }),
    ).toEqual({ ok: true });
  });
  test("modal token-pair", () => {
    expect(
      validateAuthInput("modal", "token-pair", {
        credentials: ["token-id", "token-secret"],
      }),
    ).toEqual({ ok: true });
    expect(
      codes(
        validateAuthInput("modal", "token-pair", {
          credentials: ["token-id"],
          config: { x: "1" },
        }),
      ),
    ).toEqual(["unknown_field: x", "missing_required: token-secret"]);
  });
  test("unknown provider and method", () => {
    expect(codes(validateAuthInput("nope", "api-key", {}))).toEqual([
      "unknown_provider: nope",
    ]);
    const r = validateAuthInput("daytona", "nope", {});
    expect(codes(r)).toEqual(["unknown_method: nope"]);
    expect(full(r)[0]!.message).toContain("api-key");
  });
});
