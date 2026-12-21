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

type ScrubScope = "event" | "request" | "extra" | "lookup" | "value";

export function scrub(value: unknown, depth = 0, values: readonly string[] = lookupInputs(), scope: ScrubScope = "event"): unknown {
  if (typeof value === "string") {
    let text = value;
    for (const input of [...values].sort((a, b) => b.length - a.length)) {
      for (const form of new Set([input, encodeURIComponent(input), new URLSearchParams({ v: input }).toString().slice(2)])) {
        text = text.split(form).join(REDACTED);
      }
    }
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
