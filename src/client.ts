import { setTimeout as sleep } from "node:timers/promises";
import { TokenExchangeError } from "./auth/exchange.js";

export interface FreeResults {
  limit: number;
  remaining: number;
  resetSeconds: number;
}

export interface V3Result {
  data: unknown;
  creditCost: number | null;
  requestId: string | null;
  freeResults?: FreeResults;
}

export interface V3ErrorBody {
  code?: number;
  name?: string;
  description?: string;
  cachedProfileAgeSeconds?: number;
}

export type V3Params = Record<string, string | number | boolean | undefined>;

export interface V3Request {
  path: string;
  params: V3Params;
  /** Sent as a JSON body in a POST; a request without one is a GET with `params` in the query string. */
  body?: object;
  signal?: AbortSignal;
  clientName?: string;
  tool?: string;
}

export type CallV3 = (request: V3Request) => Promise<V3Result>;

/** The stdio API key credentials, or a hosted token's, whose header may need an exchange first. */
export interface RequestCredentials {
  /** Asked again for every attempt, so a retry never sends a token that expired during an earlier one. */
  authorization(): string | Promise<string>;
  /** Told when the API answered 401 to this header, so a cached exchanged token is not used again. */
  rejected?(authorization: string): void;
}

export interface ClientOptions {
  baseUrl: string;
  userAgent: string;
  credentials: RequestCredentials;
  timeoutMs: number;
  retryDelaysMs: number[];
  /** Observes each API response, including attempts that will be retried. */
  onResponse?: (response: Pick<V3Result, "creditCost" | "requestId">) => void;
}

export class V3ApiError extends Error {
  constructor(
    readonly path: string,
    readonly status: number,
    readonly body: V3ErrorBody,
    readonly creditCost: number | null,
    readonly requestId: string | null,
    readonly retryAfterSeconds: number | null = null,
    readonly freeResults?: FreeResults,
  ) {
    super(`Enrich Layer API error ${status}: ${body.description ?? body.name ?? "no details"}`);
    this.name = "V3ApiError";
  }
}

export class V3TimeoutError extends Error {
  constructor(readonly elapsedMs: number) {
    super(`Enrich Layer did not answer within ${Math.round(elapsedMs / 1000)} s`);
    this.name = "V3TimeoutError";
  }
}

function networkReason(cause: unknown): string {
  if (cause instanceof TypeError) return "the request could not be built";
  return cause instanceof Error ? cause.message : String(cause);
}

export class V3NetworkError extends Error {
  constructor(readonly baseUrl: string, cause: unknown) {
    super(`Could not reach Enrich Layer at ${baseUrl}: ${networkReason(cause)}`);
    this.name = "V3NetworkError";
  }
}

export class V3InterruptedError extends Error {
  constructor(
    readonly status: number,
    readonly creditCost: number | null,
    readonly requestId: string | null,
  ) {
    super(`The connection broke while the answer was arriving (HTTP ${status})`);
    this.name = "V3InterruptedError";
  }
}

const MAX_RETRY_AFTER_MS = 30_000;
const FETCH_HEADERS_TIMEOUT = "UND_ERR_HEADERS_TIMEOUT";

function headerNumber(value: string | null): number | null {
  if (value === null || value.trim() === "") return null;
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}

function retryAfterSeconds(response: Response): number | null {
  const seconds = headerNumber(response.headers.get("retry-after"));
  return seconds === null || seconds < 0 ? null : seconds;
}

function freeResultsOf(response: Response): FreeResults | undefined {
  const limit = headerNumber(response.headers.get("x-enrichlayer-free-results-limit"));
  const remaining = headerNumber(response.headers.get("x-enrichlayer-free-results-remaining"));
  const resetSeconds = headerNumber(response.headers.get("x-enrichlayer-free-results-reset"));
  return limit === null || remaining === null || resetSeconds === null ? undefined : { limit, remaining, resetSeconds };
}

// A 429 is repeated only when the API says how long to wait and the wait is short. Without a wait, or with a longer one, the limit is not a
// pause between two tries but a used-up allowance, and repeating the call only spends more of it; the caller is told and nothing is repeated.
function isWorthRetrying(response: Response, creditCost: number | null): boolean {
  if (response.status === 429) {
    const wait = retryAfterSeconds(response);
    return wait !== null && wait * 1000 <= MAX_RETRY_AFTER_MS;
  }
  return response.status >= 500 && creditCost === 0;
}

function errorBody(text: string): V3ErrorBody {
  try {
    const parsed = JSON.parse(text);
    if (parsed && typeof parsed === "object") return parsed as V3ErrorBody;
  } catch {
    // not JSON — keep the raw text below
  }
  return { description: text.slice(0, 300) || undefined };
}

function untilAborted<T>(value: T | Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const stop = () => reject(signal.reason);
    signal.addEventListener("abort", stop, { once: true });
    if (signal.aborted) stop();
    Promise.resolve(value)
      .then(resolve, reject)
      .finally(() => signal.removeEventListener("abort", stop));
  });
}

export function userAgentFor(userAgent: string, clientName: string | undefined): string {
  const name = clientName?.replace(/[^\x20-\x7e]|[()]/g, "").trim().slice(0, 64);
  return name ? `${userAgent} (${name})` : userAgent;
}

export function createV3Client(options: ClientOptions): CallV3 {
  return async ({ path, params, body, signal, clientName }) => {
    const userAgent = userAgentFor(options.userAgent, clientName);
    const query = new URLSearchParams();
    for (const [key, value] of Object.entries(params)) {
      if (value !== undefined && value !== "") query.set(key, String(value));
    }
    const url = `${options.baseUrl}${path}${query.size > 0 ? `?${query}` : ""}`;
    const started = performance.now();
    const deadline = AbortSignal.timeout(options.timeoutMs);
    const abort = signal ? AbortSignal.any([signal, deadline]) : deadline;
    let isSent = false;

    try {
      for (let attempt = 0; ; attempt++) {
        abort.throwIfAborted();
        const authorization = await untilAborted(options.credentials.authorization(), abort);
        abort.throwIfAborted();
        isSent = true;
        let response: Response;
        try {
          response = await fetch(url, {
            method: body ? "POST" : "GET",
            headers: {
              Authorization: authorization,
              Accept: "application/json",
              "User-Agent": userAgent,
              ...(body && { "Content-Type": "application/json" }),
            },
            body: body ? JSON.stringify(body) : undefined,
            signal: abort,
          });
        } catch (error) {
          if (abort.aborted) throw error;
          const cause = (error as Error).cause ?? error;
          if ((cause as { code?: unknown }).code === FETCH_HEADERS_TIMEOUT) throw new V3TimeoutError(performance.now() - started);
          throw new V3NetworkError(options.baseUrl, cause);
        }

        const creditCost = headerNumber(response.headers.get("x-enrichlayer-credit-cost"));
        const requestId = response.headers.get("x-request-id");
        options.onResponse?.({ creditCost, requestId });

        if (isWorthRetrying(response, creditCost) && attempt < options.retryDelaysMs.length) {
          await response.body?.cancel();
          const wait = retryAfterSeconds(response);
          await sleep(wait === null ? options.retryDelaysMs[attempt] : Math.min(wait * 1000, MAX_RETRY_AFTER_MS), undefined, { signal: abort });
          continue;
        }

        let text: string;
        try {
          text = await response.text();
        } catch (error) {
          if (abort.aborted) throw error;
          throw new V3InterruptedError(response.status, creditCost, requestId);
        }
        if (response.status === 401) options.credentials.rejected?.(authorization);
        if (!response.ok) throw new V3ApiError(path, response.status, errorBody(text), creditCost, requestId, retryAfterSeconds(response), freeResultsOf(response));
        try {
          const freeResults = freeResultsOf(response);
          return { data: JSON.parse(text), creditCost, requestId, ...(freeResults && { freeResults }) };
        } catch {
          throw new V3ApiError(path, response.status, { description: "The answer is not valid JSON" }, creditCost, requestId);
        }
      }
    } catch (error) {
      if (deadline.aborted && !signal?.aborted) {
        const elapsedMs = performance.now() - started;
        if (!isSent) throw new TokenExchangeError(`The sign-in service did not answer within ${Math.round(elapsedMs / 1000)} s`);
        throw new V3TimeoutError(elapsedMs);
      }
      throw error;
    }
  };
}
