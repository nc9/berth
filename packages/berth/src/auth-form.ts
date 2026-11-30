import type {
  AuthField,
  AuthKind,
  AuthMethod,
  AuthStatus,
  ProviderMeta,
} from "./catalog/types.ts";

/** One input of a credential form. Example and default never exist for secret fields. */
export interface AuthFormField {
  name: string;
  label: string;
  description: string;
  env?: string;
  secret: boolean;
  required: boolean;
  example?: string;
  default?: string;
}

/** UI-neutral view model of one auth method. */
export interface AuthForm {
  methodId: string;
  label: string;
  kind: AuthKind;
  docsUrl: string;
  status: AuthStatus;
  notes?: string;
  fields: AuthFormField[];
}

export type AuthInputErrorCode =
  | "unknown_method"
  | "unknown_field"
  | "missing_required"
  | "secret_in_config"
  | "non_secret_in_credentials"
  | "invalid_value";

/** `field` is a field name (or the method id for `unknown_method`). Never a value. */
export interface AuthInputError {
  field: string;
  code: AuthInputErrorCode;
}

export type AuthInputResult =
  { ok: true } | { ok: false; errors: AuthInputError[] };

function findMethod(
  meta: ProviderMeta,
  methodId?: string,
): AuthMethod | undefined {
  return methodId === undefined
    ? meta.auth.find((m) => m.default === true)
    : meta.auth.find((m) => m.id === methodId);
}

function formField(f: AuthField): AuthFormField {
  const out: AuthFormField = {
    name: f.name,
    label: f.name,
    description: f.description,
    secret: f.secret,
    required: f.required,
  };
  if (f.env !== undefined) out.env = f.env;
  if (!f.secret) {
    if (f.example !== undefined) out.example = f.example;
    if (f.default !== undefined) out.default = f.default;
  }
  return out;
}

/**
 * Form view model for one auth method (the default when `methodId` is
 * omitted). Returns `undefined` when the method does not exist.
 */
export function authForm(
  meta: ProviderMeta,
  methodId?: string,
): AuthForm | undefined {
  const m = findMethod(meta, methodId);
  if (!m) return undefined;
  const form: AuthForm = {
    methodId: m.id,
    label: m.label,
    kind: m.kind,
    docsUrl: m.docsUrl,
    status: m.status,
    fields: m.fields.map(formField),
  };
  if (m.notes !== undefined) form.notes = m.notes;
  return form;
}

/**
 * Presence and shape check of a consumer's input, no network. Non-secret
 * values go in `config`, secret ones in `credentials`. Errors name fields,
 * never values; user input never throws.
 */
export function validateAuthInput(
  meta: ProviderMeta,
  methodId: string,
  input: {
    config?: Record<string, string>;
    credentials?: Record<string, string>;
  },
): AuthInputResult {
  const method = findMethod(meta, methodId);
  if (!method) {
    return {
      ok: false,
      errors: [{ field: String(methodId), code: "unknown_method" }],
    };
  }
  const byName = new Map(method.fields.map((f) => [f.name, f]));
  const errors: AuthInputError[] = [];
  const given = new Set<string>();
  const buckets = [
    ["config", input.config],
    ["credentials", input.credentials],
  ] as const;
  for (const [bucket, values] of buckets) {
    if (values === undefined || values === null) continue;
    if (typeof values !== "object" || Array.isArray(values)) {
      errors.push({ field: bucket, code: "invalid_value" });
      continue;
    }
    for (const name of Object.keys(values)) {
      const f = byName.get(name);
      if (!f) {
        errors.push({ field: name, code: "unknown_field" });
        continue;
      }
      if (bucket === "config" && f.secret) {
        errors.push({ field: name, code: "secret_in_config" });
        continue;
      }
      if (bucket === "credentials" && !f.secret) {
        errors.push({ field: name, code: "non_secret_in_credentials" });
        continue;
      }
      const v = values[name];
      if (typeof v !== "string") {
        errors.push({ field: name, code: "invalid_value" });
        continue;
      }
      if (v !== "") given.add(name);
    }
  }
  for (const f of method.fields) {
    if (f.required && !given.has(f.name)) {
      errors.push({ field: f.name, code: "missing_required" });
    }
  }
  return errors.length ? { ok: false, errors } : { ok: true };
}
