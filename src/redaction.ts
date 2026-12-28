import { AsyncLocalStorage } from "node:async_hooks";

const inputs = new AsyncLocalStorage<string[]>();
const REDACTED = "[REDACTED]";
const SECRET_KEY = /api[_ -]?key|authorization|cookie|credential|password|secret|token|cursor/i;
const LOOKUP_KEY = /^(?:arguments|params|body|data|email|url|uri|q|query|domain|username|firstName|lastName|name|description|exception\.message|exception\.stacktrace)$/i;
const SECRET_VALUES = [/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/g, /\bBearer\s+[A-Za-z0-9._~+/=-]+/gi];

export function lookupInputs(): readonly string[] {
  return inputs.getStore() ?? [];
}

export function addLookupInputs(value: unknown): void {
  const values = inputs.getStore();
  if (!values) return;
  const collect = (item: unknown, depth = 0): void => {
    if (depth > 8) return;
    if (typeof item === "string" && item) values.push(item);
    else if (item && typeof item === "object") Object.values(item).forEach((part) => collect(part, depth + 1));
  };
  collect(value);
}

export function withLookupInputs<T>(value: unknown, run: () => T): T {
  return inputs.run([], () => { addLookupInputs(value); return run(); });
}

export function scrubUrl(value: string): string {
  try {
    const url = new URL(value);
    url.username = "";
    url.password = "";
    url.search = "";
    url.hash = "";
    // Lookup URLs can identify people and companies in their paths too.
    if (url.hostname === "linkedin.com" || url.hostname.endsWith(".linkedin.com")) url.pathname = "/[REDACTED]";
    return url.toString();
  } catch {
    return value.split(/[?#]/, 1)[0];
  }
}

const formsByInputs = new WeakMap<readonly string[], { count: number; forms: string[] }>();

/** Every spelling an input can have in a URL or a message, computed once per call. */
function inputForms(values: readonly string[]): string[] {
  const known = formsByInputs.get(values);
  if (known?.count === values.length) return known.forms;
  const forms = new Set<string>();
  for (const input of new Set(values)) {
    // encodeURIComponent throws on a lone surrogate; URLs carry U+FFFD in its place.
    const wellFormed = input.replace(/\p{Surrogate}/gu, "\ufffd");
    forms.add(input).add(wellFormed).add(encodeURIComponent(wellFormed)).add(new URLSearchParams({ v: wellFormed }).toString().slice(2));
  }
  formsByInputs.set(values, { count: values.length, forms: [...forms] });
  return [...forms];
}

/**
 * Finds every occurrence in the original text before replacing any, so a replacement is never searched
 * again and the text cannot grow with the number of inputs. What is already redacted stays one mark.
 */
function redactInputs(text: string, values: readonly string[]): string {
  if (!values.length || !text) return text;
  const hidden = new Uint8Array(text.length);
  let found = false;
  for (const form of [REDACTED, ...inputForms(values)]) {
    let end = 0;
    for (let at = text.indexOf(form); at !== -1; at = text.indexOf(form, at + 1)) {
      found = true;
      hidden.fill(1, Math.max(at, end), at + form.length);
      end = at + form.length;
    }
  }
  if (!found) return text;
  let result = "";
  for (let start = 0, at = 1; at <= text.length; at++) {
    if (at < text.length && hidden[at] === hidden[start]) continue;
    result += hidden[start] ? REDACTED : text.slice(start, at);
    start = at;
  }
  return result;
}

type ScrubScope = "event" | "request" | "extra" | "lookup" | "value";

export function scrub(value: unknown, depth = 0, values: readonly string[] = lookupInputs(), scope: ScrubScope = "event"): unknown {
  if (typeof value === "string") {
    let text = redactInputs(value, values);
    text = text.replace(/https?:\/\/[^\s<>"']+/gi, scrubUrl);
    text = text.replace(/\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/gi, REDACTED);
    return SECRET_VALUES.reduce((result, pattern) => result.replace(pattern, REDACTED), text);
  }
  if (value === null || typeof value !== "object") return value;
  if (depth > 12) return REDACTED;
  if (Array.isArray(value)) return value.map((item) => scrub(item, depth + 1, values, scope));
  return Object.fromEntries(Object.entries(value).map(([key, item]) => {
    const inputContainer = (scope === "request" && /^(?:params|data|body|query_string)$/.test(key))
      || ((scope === "event" || scope === "extra") && /^(?:arguments|tool_input)$/.test(key));
    const childScope: ScrubScope = scope === "lookup" ? "lookup"
      : scope === "event" && key === "request" ? "request"
      : scope === "event" && key === "extra" ? "extra" : "value";
    const lookupKey = scope === "lookup" && (LOOKUP_KEY.test(key) || key === "url.query");
    return [key, SECRET_KEY.test(key) || inputContainer || lookupKey
      ? REDACTED : scrub(item, depth + 1, values, childScope)];
  }));
}
