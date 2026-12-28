import { AsyncLocalStorage } from "node:async_hooks";

const inputs = new AsyncLocalStorage<LookupInputs>();
const REDACTED = "[REDACTED]";
const SECRET_KEY = /api[_ -]?key|authorization|cookie|credential|password|secret|token|cursor/i;
const LOOKUP_KEY = /^(?:arguments|params|body|data|email|url|uri|q|query|domain|username|firstName|lastName|name|description|exception\.message|exception\.stacktrace)$/i;
const SECRET_VALUES = [/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/g, /\bBearer\s+[A-Za-z0-9._~+/=-]+/gi];

/** Counted over every spelling of a call's inputs: 5,000 person ids fit, and the search stays short. */
const MAX_SPELLINGS = 20_000;
const MAX_SPELLED_CHARS = 500_000;
/** A longer text is hidden whole: a cut could leave a part of an input at its edge. */
const MAX_TEXT_CHARS = 4_096;

/** What one call was given. Without `spellings` its inputs are not known, so none of its text may be exported. */
export interface LookupInputs {
  spellings?: Set<string>;
  chars: number;
}

export const noInputs = (): LookupInputs => ({ spellings: new Set(), chars: 0 });

export function lookupInputs(): LookupInputs {
  return inputs.getStore() ?? noInputs();
}

/** Every spelling an input can have in a URL or a message. */
function spellingsOf(input: string): string[] {
  // encodeURIComponent throws on a lone surrogate; URLs carry U+FFFD in its place.
  const wellFormed = input.replace(/\p{Surrogate}/gu, "\ufffd");
  return [input, wellFormed, encodeURIComponent(wellFormed), new URLSearchParams({ v: wellFormed }).toString().slice(2)];
}

function addInput(store: LookupInputs, input: string): void {
  // An input longer than any text that is searched could only be found in parts.
  if (input.length > MAX_TEXT_CHARS) store.spellings = undefined;
  for (const spelling of store.spellings ? spellingsOf(input) : []) {
    if (store.spellings!.has(spelling)) continue;
    store.spellings!.add(spelling);
    store.chars += spelling.length;
  }
  if (store.chars > MAX_SPELLED_CHARS || (store.spellings?.size ?? 0) > MAX_SPELLINGS) store.spellings = undefined;
}

export function addLookupInputs(value: unknown): void {
  const store = inputs.getStore();
  if (!store) return;
  const seen = new Set<string>();
  const collect = (item: unknown, depth = 0): void => {
    if (depth > 8 || !store.spellings) return;
    if (typeof item === "string" && item && !seen.has(item)) {
      seen.add(item);
      addInput(store, item);
    } else if (item && typeof item === "object") for (const part of Object.values(item)) collect(part, depth + 1);
  };
  collect(value);
}

/**
 * Hides `value` in everything scrubbed while `run` works. Timers outlive the call and keep its async context, so the
 * inputs are dropped when it ends; what is scrubbed later has its text hidden whole.
 */
export function withLookupInputs<T>(value: unknown, run: () => T): T {
  if (inputs.getStore()) {
    addLookupInputs(value);
    return run();
  }
  const store = noInputs();
  const drop = () => { store.spellings = undefined; };
  return inputs.run(store, () => {
    let result: T | undefined;
    try {
      addLookupInputs(value);
      result = run();
      return result instanceof Promise ? result.finally(drop) as T : result;
    } finally {
      if (!(result instanceof Promise)) drop();
    }
  });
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

/** Marks every occurrence, overlapping ones too, in one pass over the text (Knuth-Morris-Pratt). */
function markOccurrences(text: string, spelling: string, hidden: Uint8Array): void {
  const first = text.indexOf(spelling);
  if (first === -1) return;
  const size = spelling.length;
  const joined = spelling + text.slice(first);
  // For each position, how much of the start of `spelling` ends there.
  const matched = new Uint16Array(joined.length);
  let markedTo = 0;
  for (let at = 1, length = 0; at < joined.length; at++) {
    while (length === size || (length > 0 && joined[at] !== joined[length])) length = matched[length - 1];
    if (joined[at] === joined[length]) length++;
    matched[at] = length;
    if (length < size || at < 2 * size - 1) continue;
    const end = first + at + 1 - size;
    hidden.fill(1, Math.max(markedTo, end - size), end);
    markedTo = end;
  }
}

/**
 * Finds every occurrence in the original text before replacing any, so a replacement is never searched
 * again and the text cannot grow with the number of inputs. What is already redacted stays one mark.
 */
function redactInputs(text: string, spellings: Set<string>): string {
  if (!spellings.size || !text) return text;
  const hidden = new Uint8Array(text.length);
  markOccurrences(text, REDACTED, hidden);
  for (const spelling of spellings) markOccurrences(text, spelling, hidden);
  let result = "";
  for (let start = 0, at = 1; at <= text.length; at++) {
    if (at < text.length && hidden[at] === hidden[start]) continue;
    result += hidden[start] ? REDACTED : text.slice(start, at);
    start = at;
  }
  return result;
}

type ScrubScope = "event" | "request" | "extra" | "lookup" | "value";

export function scrub(value: unknown, depth = 0, values: LookupInputs = lookupInputs(), scope: ScrubScope = "event"): unknown {
  if (typeof value === "string") {
    if (!values.spellings || value.length > MAX_TEXT_CHARS) return REDACTED;
    let text = redactInputs(value, values.spellings);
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
