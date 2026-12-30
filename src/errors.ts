import { DASHBOARD_URL, InvalidApiKeyError, MissingApiKeyError } from "./auth/api-key.js";
import { TokenExchangeError } from "./auth/exchange.js";
import { V3ApiError, V3InterruptedError, V3NetworkError, V3TimeoutError } from "./client.js";

const DAY_SECONDS = 86_400;
// The API does a live lookup, at no extra cost, when the stored copy is older than this. For people it is the longest promise:
// 90 days in the US and 180 days elsewhere, and a 409 does not tell the country.
const PROMISE_SECONDS: Record<string, number> = { "/v3/company": 30 * DAY_SECONDS, "/v3/person": 180 * DAY_SECONDS };
export const SUPPORT_EMAIL = "support@enrichlayer.com";

export const CUT_OFF_ADVICE =
  "A call cut off before the answer arrives may still be charged. To get the copy that was saved in the meantime, call again without maxAgeSeconds; do not repeat a live lookup right away.";

function details(error: V3ApiError | V3InterruptedError): string {
  const parts = [`credits charged: ${error.creditCost ?? "unknown"}`];
  if (error.requestId) parts.push(`request id: ${error.requestId}`);
  return ` (${parts.join(", ")})`;
}

export interface MessageOptions {
  hosted?: boolean;
  /** The hosted call was authorized by a sign-in, not by an API key the user pasted. */
  signedIn?: boolean;
}

// The free-results headers tell the used-up allowance from the per-account limit; the text of the answer does when the headers are missing.
function isFreeResultsUsedUp(error: V3ApiError): boolean {
  if (error.freeResults) return error.freeResults.remaining === 0;
  return /free search results used up/i.test(error.body.description ?? "");
}

function apiErrorMessage(error: V3ApiError, hosted: boolean, signedIn: boolean): string {
  const reason = (error.body.description ?? error.body.name ?? `HTTP ${error.status}`).replace(/(?<![.\s])[.\s]+$/, "");
  const age = error.body.cachedProfileAgeSeconds;

  if (error.status === 400) return `The request was rejected as invalid: ${reason}. Fix the parameters and call again.`;
  if (error.status === 401 && signedIn)
    return `The sign-in was rejected: ${reason}. Reconnect Enrich Layer in your MCP client and sign in again.`;
  if (error.status === 401)
    return hosted
      ? `The API key was rejected: ${reason}. Reconnect Enrich Layer in your MCP client and sign in again with a valid API key from ${DASHBOARD_URL}.`
      : `The API key was rejected: ${reason}. Set ENRICHLAYER_API_KEY to a valid key from ${DASHBOARD_URL} and restart the MCP server.`;
  if (error.status === 403) {
    if (/insufficient credits|top.?up/i.test(reason))
      return `Not enough credits: ${reason}. Top up the account at ${DASHBOARD_URL}, then call again.`;
    if (signedIn)
      return `Access denied for ${error.path}: ${reason}. This account cannot use this endpoint; reconnect and sign in with an account that can, or contact ${SUPPORT_EMAIL}.`;
    const fix = hosted ? "reconnect and sign in with a key that can" : "use a key that can";
    return `Access denied for ${error.path}: ${reason}. This key or its account cannot use this endpoint; ${fix}, or contact ${SUPPORT_EMAIL}.`;
  }
  if (error.status === 404 && error.path === "/v3/job") return `Not found: ${reason}. Check the job URL or the jobId.`;
  if (error.status === 404)
    return `Not found: ${reason}. Check the identifier (URL, username, email or domain), or look it up by another identifier.`;
  if (error.status === 409 && typeof age === "number" && age > PROMISE_SECONDS[error.path])
    return `The newest stored copy is ${Math.floor(age / DAY_SECONDS)} days old (${age} s), and a live lookup did not succeed. Try again later, or set maxAgeSeconds to ${age + DAY_SECONDS} to accept the stored copy.`;
  if (error.status === 409) {
    // The API sends one text for every 409, also when no live lookup was tried, so it is not repeated here.
    // The copy gets older until the next call, so its exact age would be refused again: accept a day more.
    const accept =
      typeof age === "number"
        ? `The newest is ${Math.floor(age / DAY_SECONDS)} days old (${age} s). To accept it, set maxAgeSeconds to ${age + DAY_SECONDS}.`
        : "To accept an older copy, raise maxAgeSeconds.";
    return `No stored copy is as fresh as you asked. ${accept} If the user wants fresher data and accepts that it costs more, set allowPaidRefresh to "true". If it was already "true", the live lookup did not succeed: try again later.`;
  }
  if (error.status === 410)
    return `The search ended: ${reason}. Call again without \`nextToken\`, with the filters you want.`;
  if (error.status === 429 && isFreeResultsUsedUp(error)) {
    const seconds = error.retryAfterSeconds ?? error.freeResults?.resetSeconds ?? 0;
    const wait = seconds >= DAY_SECONDS ? `about ${Math.round(seconds / DAY_SECONDS)} days (${seconds} s)` : `${seconds} s`;
    return `The plan's free search results are used up. They reset in ${wait}. Tell the user, and do not search again before then. enrichlayer_people_profile_enrich with a personId you already have still works and is charged as a profile lookup.`;
  }
  if (error.status === 429) {
    const wait = error.retryAfterSeconds === null ? "Nothing was retried. Wait before the next call and do not repeat this one straight away." : `Wait ${error.retryAfterSeconds} s before the next call; a call made sooner is refused too.`;
    return `Rate limit reached: ${reason}. The limit is counted per account and can be low. ${wait}`;
  }
  if (error.status >= 500)
    return `Enrich Layer is unavailable right now (${error.status}): ${reason}. Try again in a few minutes.`;
  return `Enrich Layer API error ${error.status}: ${reason}. Try again later; if it keeps failing, contact ${SUPPORT_EMAIL} with the request id.`;
}

export function describeFailure(error: unknown, { hosted = false, signedIn = false }: MessageOptions = {}): string | null {
  if (error instanceof V3ApiError) return apiErrorMessage(error, hosted, signedIn) + details(error);
  if (error instanceof V3InterruptedError) return `${error.message}. ${CUT_OFF_ADVICE}${details(error)}`;
  if (error instanceof V3TimeoutError) return `${error.message}. ${CUT_OFF_ADVICE}`;
  if (error instanceof V3NetworkError)
    return hosted
      ? `${error.message}. Try again in a few minutes.`
      : `${error.message}. Check the network connection and ENRICHLAYER_API_BASE_URL, then call again.`;
  if (error instanceof TokenExchangeError)
    return error.isGrantRefused
      ? `${error.message}. Reconnect Enrich Layer in your MCP client and sign in again.`
      : `${error.message}. Try again in a few minutes.`;
  if (error instanceof MissingApiKeyError || error instanceof InvalidApiKeyError) return error.message;
  return null;
}
