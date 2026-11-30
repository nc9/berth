import type {
  AuthField,
  AuthKind,
  AuthMethod,
  AuthStatus,
  ProviderMeta,
} from "./catalog/types.ts";
import { providers } from "./data/index.ts";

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
  | "unknown_provider"
  | "unknown_method"
  | "unknown_field"
  | "missing_required"
  | "secret_in_config"
  | "non_secret_in_credentials"
  | "inline_secret"
  | "invalid_value";

/**
 * `field` is a field name (or the provider/method id for the unknown_*
 * codes). `message` is fixed text built from names only. Never a value.
 */
export interface AuthInputError {
  field: string;
  code: AuthInputErrorCode;
  message: string;
}

export type AuthInputResult =
  { ok: true } | { ok: false; errors: AuthInputError[] };

/** What a caller passes for a secret field: presence, never the secret. */
export const CREDENTIAL_PRESENT = "present";

const MAX_CONFIG_LENGTH = 300;
const CONTROL_CHARS = /[\u0000-\u001f\u007f]/;
const SECRET_REF = /^(op|env):\/\//i;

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

const err = (
  field: string,
  code: AuthInputErrorCode,
  message: string,
): AuthInputError => ({ field, code, message });

function checkConfig(
  config: unknown,
  byName: Map<string, AuthField>,
  errors: AuthInputError[],
  given: Set<string>,
): void {
  if (typeof config !== "object" || config === null || Array.isArray(config)) {
    errors.push(err("config", "invalid_value", "config must be an object"));
    return;
  }
  const values = config as Record<string, unknown>;
  for (const name of Object.keys(values)) {
    const f = byName.get(name);
    if (!f) {
      errors.push(err(name, "unknown_field", `unknown field: ${name}`));
      continue;
    }
    if (f.secret) {
      errors.push(
        err(
          name,
          "secret_in_config",
          `${name} is a secret: put its reference in credentials`,
        ),
      );
      continue;
    }
    const v = values[name];
    let problem: string | undefined;
    if (typeof v !== "string") problem = "must be a string";
    else if (v.length > MAX_CONFIG_LENGTH)
      problem = `must be at most ${MAX_CONFIG_LENGTH} characters`;
    else if (CONTROL_CHARS.test(v))
      problem = "must not contain control characters";
    else if (SECRET_REF.test(v.trim()))
      problem = "must not be a secret reference";
    if (problem) errors.push(err(name, "invalid_value", `${name} ${problem}`));
    else if (v !== "") given.add(name);
  }
}

function checkCredentials(
  creds: unknown,
  byName: Map<string, AuthField>,
  errors: AuthInputError[],
  given: Set<string>,
): void {
  let entries: [string, unknown][];
  if (Array.isArray(creds)) {
    entries = creds.map((n): [string, unknown] => [
      String(n),
      CREDENTIAL_PRESENT,
    ]);
  } else if (typeof creds === "object" && creds !== null) {
    entries = Object.entries(creds);
  } else {
    errors.push(
      err("credentials", "invalid_value", "credentials must be field names"),
    );
    return;
  }
  for (const [name, v] of entries) {
    const f = byName.get(name);
    if (!f) {
      errors.push(err(name, "unknown_field", `unknown field: ${name}`));
    } else if (!f.secret) {
      errors.push(
        err(
          name,
          "non_secret_in_credentials",
          `${name} is not a secret: put it in config`,
        ),
      );
    } else if (
      typeof v !== "string" ||
      (v !== CREDENTIAL_PRESENT && !SECRET_REF.test(v.trim()))
    ) {
      errors.push(
        err(
          name,
          "inline_secret",
          `${name} must be passed as presence or a secret reference, never inline`,
        ),
      );
    } else given.add(name);
  }
}

/**
 * Presence and shape check of a consumer's input, no network. Non-secret
 * values go in `config`. `credentials` is presence only: an array of field
 * names, or a record whose values are `"present"` or a secret reference
 * (`op://`, `env://`). Errors name fields, never values; input never throws.
 *
 * `provider` is a built-in catalog id or a `ProviderMeta`.
 */
export function validateAuthInput(
  provider: string | ProviderMeta,
  methodId: string,
  input: {
    config?: Record<string, string>;
    credentials?: string[] | Record<string, string>;
  },
): AuthInputResult {
  const meta =
    typeof provider === "string"
      ? providers.find((p) => p.meta.id === provider)?.meta
      : provider;
  if (!meta) {
    return {
      ok: false,
      errors: [err(String(provider), "unknown_provider", "unknown provider")],
    };
  }
  const method = findMethod(meta, methodId);
  if (!method) {
    return {
      ok: false,
      errors: [
        err(
          String(methodId),
          "unknown_method",
          `unknown method for ${meta.id}; methods: ${meta.auth.map((m) => m.id).join(", ")}`,
        ),
      ],
    };
  }
  const byName = new Map(method.fields.map((f) => [f.name, f]));
  const errors: AuthInputError[] = [];
  const given = new Set<string>();
  if (input.config != null) checkConfig(input.config, byName, errors, given);
  if (input.credentials != null)
    checkCredentials(input.credentials, byName, errors, given);
  for (const f of method.fields) {
    if (f.required && !given.has(f.name)) {
      errors.push(
        err(f.name, "missing_required", `missing required field: ${f.name}`),
      );
    }
  }
  return errors.length ? { ok: false, errors } : { ok: true };
}
