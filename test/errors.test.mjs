import { test } from "node:test";
import assert from "node:assert/strict";
import { MissingApiKeyError } from "../build/auth/api-key.js";
import { V3ApiError, V3NetworkError, V3TimeoutError } from "../build/client.js";
import { describeFailure } from "../build/errors.js";

test("a timeout says the call may be charged and how to get the saved copy", () => {
  assert.equal(
    describeFailure(new V3TimeoutError(305_000)),
    "Enrich Layer did not answer within 305 s. A call cut off before the answer arrives may still be charged. To get the copy that was saved in the meantime, call again without maxAgeSeconds; do not repeat a live lookup right away.",
  );
});

test("a network failure and a missing key tell what to fix", () => {
  assert.equal(
    describeFailure(new V3NetworkError("https://api.enrichlayer.com", new Error("getaddrinfo ENOTFOUND"))),
    "Could not reach Enrich Layer at https://api.enrichlayer.com: getaddrinfo ENOTFOUND. Check the network connection and ENRICHLAYER_API_BASE_URL, then call again.",
  );
  assert.equal(
    describeFailure(new MissingApiKeyError()),
    "ENRICHLAYER_API_KEY is not set. Create an API key at https://enrichlayer.com/dashboard, add it to the env of this MCP server and restart the server.",
  );
});

test("a network failure in the hosted connector does not point at an environment variable", () => {
  assert.equal(
    describeFailure(new V3NetworkError("https://api.enrichlayer.com", new Error("getaddrinfo ENOTFOUND")), { hosted: true }),
    "Could not reach Enrich Layer at https://api.enrichlayer.com: getaddrinfo ENOTFOUND. Try again in a few minutes.",
  );
});

test("a request that could not be built does not repeat what fetch said about it", () => {
  const cause = new TypeError('Headers.append: "Bearer FAKE_REVIEW_KEY\nSECOND_LINE" is an invalid header value.');

  assert.equal(
    describeFailure(new V3NetworkError("https://api.enrichlayer.com", cause)),
    "Could not reach Enrich Layer at https://api.enrichlayer.com: the request could not be built. Check the network connection and ENRICHLAYER_API_BASE_URL, then call again.",
  );
});

test("unknown errors are left to the MCP server", () => {
  assert.equal(describeFailure(new Error("boom")), null);
});

test("a search that ended tells to start again without nextToken", () => {
  const error = new V3ApiError("/v3/person/search", 410, { code: 410, name: "Gone", description: "Search expired. Restart without nextToken." }, 0, "req-g");

  assert.equal(
    describeFailure(error),
    "The search ended: Search expired. Restart without nextToken. Call again without `nextToken`, with the filters you want. (credits charged: 0, request id: req-g)",
  );
});

test("used-up free results say when they reset, in days, and that profiles are still charged", () => {
  const error = new V3ApiError(
    "/v3/person/search",
    429,
    { code: 429, name: "Too Many Requests", description: "Free search results used up. They reset in 1209600 seconds. Searches with enrich still work." },
    0,
    "req-f",
    1_209_600,
  );

  assert.equal(
    describeFailure(error),
    "The plan's free search results are used up. They reset in about 14 days (1209600 s). Tell the user, and do not search again before then. enrichlayer_people_profile_enrich with a personId you already have still works and is charged as a profile lookup. (credits charged: 0, request id: req-f)",
  );
});

test("a 429 without Retry-After says nothing was retried and names no window", () => {
  const error = new V3ApiError("/v3/person/search", 429, { description: "Rate limit exceeded. See https://enrichlayer.com/docs/guides/rate-limits" }, 0, "req-m");

  assert.equal(
    describeFailure(error),
    "Rate limit reached: Rate limit exceeded. See https://enrichlayer.com/docs/guides/rate-limits. The limit is counted per account and can be low. Nothing was retried. Wait before the next call and do not repeat this one straight away. (credits charged: 0, request id: req-m)",
  );
});

test("a 429 with a Retry-After of five minutes is the per-account limit, not used-up free results, and names the wait", () => {
  const error = new V3ApiError("/v3/person/search", 429, { description: "Rate limit exceeded" }, 0, "req-w", 287);

  assert.equal(
    describeFailure(error),
    "Rate limit reached: Rate limit exceeded. The limit is counted per account and can be low. Wait 287 s before the next call; a call made sooner is refused too. (credits charged: 0, request id: req-w)",
  );
});

test("used-up free results are told by the free-results headers, whatever the text says", () => {
  const error = new V3ApiError("/v3/person/search", 429, { description: "Too many requests" }, 0, "req-h", 3_600, { limit: 1000, remaining: 0, resetSeconds: 3_600 });

  assert.equal(
    describeFailure(error),
    "The plan's free search results are used up. They reset in 3600 s. Tell the user, and do not search again before then. enrichlayer_people_profile_enrich with a personId you already have still works and is charged as a profile lookup. (credits charged: 0, request id: req-h)",
  );
});

test("a 429 whose free-results headers show results left is the per-account limit even if the text mentions free results", () => {
  const error = new V3ApiError("/v3/person/search", 429, { description: "Free search results used up" }, 0, "req-l", 10, { limit: 1000, remaining: 5, resetSeconds: 3_600 });

  assert.match(describeFailure(error), /^Rate limit reached: /);
});

test("a long description of dots is trimmed at its end without blocking the server", () => {
  const error = new V3ApiError("/v3/person", 500, { description: `${". ".repeat(30_000)}x. . ` }, 0, null);
  const started = performance.now();

  assert.equal(describeFailure(error), `Enrich Layer is unavailable right now (500): ${". ".repeat(30_000)}x. Try again in a few minutes. (credits charged: 0)`);
  assert.ok(performance.now() - started < 1_000);
});
