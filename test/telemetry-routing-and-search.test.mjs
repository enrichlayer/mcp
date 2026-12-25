import assert from "node:assert/strict";
import test from "node:test";
import { BASE_URL, PREFIX, stubFetch, telemetryApp, toolSpans } from "./telemetry-helpers.mjs";

const JSON_RPC = JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "enrichlayer_contact_validate", arguments: { email: "test@example.com" } } });
const MARKERS = ["Zorblat", "Quenby", "Wexcombe Analytics", "Ostrander"];
const FILTERS = {
  firstName: "Zorblat",
  lastName: "Quenby",
  currentRole: { title: "Ostrander", company: { name: "Wexcombe Analytics" } },
};
const FREE_RESULTS = {
  "x-enrichlayer-credit-cost": "0",
  "x-enrichlayer-free-results-limit": "100",
  "x-enrichlayer-free-results-remaining": "97",
  "x-enrichlayer-free-results-reset": "3600",
};
const SENTRY_TRANSPORT = (envelopes) => () => ({ send: async (envelope) => { envelopes.push(envelope); return { statusCode: 200 }; }, flush: async () => true });
const sentryEvents = (envelopes) => envelopes.flatMap(([, items]) => items.filter(([header]) => header.type === "event").map(([, event]) => event));

test("a request refused by its Origin creates no tool-call span", async (t) => {
  const requests = stubFetch(t);
  const fixture = await telemetryApp(t);
  const response = await fixture.app.fetch(new Request(`${BASE_URL}/mcp`, {
    method: "POST",
    headers: { host: "localhost", origin: "https://evil.example", authorization: "Bearer x", "content-type": "application/json", accept: "application/json, text/event-stream" },
    body: JSON_RPC,
  }));
  assert.equal(response.status, 403);
  assert.deepEqual(await fixture.spans(), []);
  assert.equal(requests.length, 0);
});

test("a browser preflight creates no span", async (t) => {
  stubFetch(t);
  const fixture = await telemetryApp(t);
  const response = await fixture.app.fetch(new Request(`${BASE_URL}/mcp`, {
    method: "OPTIONS",
    headers: { host: "localhost", origin: "http://localhost", "access-control-request-method": "POST" },
  }));
  assert.equal(response.status, 204);
  assert.deepEqual(await fixture.spans(), []);
});

test("a request without a token gets the 401 challenge and creates no span", async (t) => {
  stubFetch(t);
  const fixture = await telemetryApp(t);
  const response = await fixture.app.fetch(new Request(`${BASE_URL}/mcp`, {
    method: "POST",
    headers: { host: "localhost", "content-type": "application/json", accept: "application/json, text/event-stream" },
    body: JSON_RPC,
  }));
  assert.equal(response.status, 401);
  assert.deepEqual(await fixture.spans(), []);
});

test("a trusted browser origin with a token still gets one tool-call span", async (t) => {
  stubFetch(t);
  const fixture = await telemetryApp(t);
  await fixture.call({ headers: { origin: "http://localhost" } });
  assert.equal(toolSpans(await fixture.spans()).length, 1);
});

test("enrichlayer_people_search filters reach no span, span event or metric label", async (t) => {
  const requests = stubFetch(t, () => ({ body: { data: [], totalCount: 0 }, headers: FREE_RESULTS }));
  const fixture = await telemetryApp(t);
  await fixture.call({ name: "enrichlayer_people_search", args: { filters: FILTERS, pageSize: 1 } });
  await fixture.reader.forceFlush();
  const spans = await fixture.spans();
  const serialized = JSON.stringify({
    spans: spans.map((span) => ({ name: span.name, attributes: span.attributes, events: span.events, links: span.links, status: span.status })),
    metrics: fixture.metrics.getMetrics(),
  });
  assert.equal(requests.length, 1);
  for (const marker of MARKERS) assert.equal(serialized.includes(marker), false, marker);
  const [span] = toolSpans(spans);
  assert.equal(span.attributes[PREFIX + "tool"], "enrichlayer_people_search");
  assert.equal(span.attributes[PREFIX + "status_class"], "ok");
  assert.equal(span.attributes[PREFIX + "credit_cost"], 0);
  assert.deepEqual(span.attributes[PREFIX + "request_ids"], ["request-1"]);
});

test("enrichlayer_people_search records only the closed attribute names, with no trace of the free results", async (t) => {
  stubFetch(t, () => ({ body: { data: [], totalCount: 0 }, headers: FREE_RESULTS }));
  const fixture = await telemetryApp(t);
  await fixture.call({ name: "enrichlayer_people_search", args: { filters: FILTERS } });
  const [span] = toolSpans(await fixture.spans());
  assert.deepEqual(Object.keys(span.attributes).sort(), [
    PREFIX + "client", PREFIX + "credit_cost", PREFIX + "duration_ms", PREFIX + "entry",
    PREFIX + "integration", PREFIX + "integration_version", PREFIX + "request_ids", PREFIX + "status_class", PREFIX + "tool",
    "gen_ai.tool.name", "mcp.method.name", "sentry.sample_rate",
  ]);
});

test("a enrichlayer_people_search answer that says the free results are used up is a 4xx call record without filters", async (t) => {
  stubFetch(t, () => ({
    status: 429,
    body: { description: "No free results left for Zorblat Quenby" },
    headers: { ...FREE_RESULTS, "x-enrichlayer-free-results-remaining": "0" },
  }));
  const fixture = await telemetryApp(t);
  const result = await fixture.call({ name: "enrichlayer_people_search", args: { filters: FILTERS } });
  const spans = await fixture.spans();
  const [span] = toolSpans(spans);
  assert.equal(result.result.isError, true);
  assert.equal(span.attributes[PREFIX + "status_class"], "4xx");
  assert.equal(span.attributes["error.type"], "4xx");
  assert.equal(span.attributes[PREFIX + "credit_cost"], 0);
  for (const marker of MARKERS) assert.equal(JSON.stringify(spans.map((item) => [item.name, item.attributes, item.events])).includes(marker), false, marker);
});

test("a enrichlayer_people_search failure sent to Sentry carries none of the filter values", async (t) => {
  const envelopes = [];
  stubFetch(t, () => ({ status: 503, body: { description: "Search failed for Zorblat Quenby at Wexcombe Analytics as Ostrander" } }));
  const fixture = await telemetryApp(t, { sentry: { dsn: "https://public@localhost/1", transport: SENTRY_TRANSPORT(envelopes) } });
  const result = await fixture.call({ name: "enrichlayer_people_search", args: { filters: FILTERS } });
  await fixture.telemetry.reporter.flush();
  const events = sentryEvents(envelopes);
  assert.equal(result.result.isError, true);
  assert.equal(events.length, 1);
  for (const marker of MARKERS) assert.equal(JSON.stringify(events).includes(marker), false, marker);
});

test("a local refusal of enrichlayer_people_search makes a 4xx call record with no API request and no filter values", async (t) => {
  const requests = stubFetch(t);
  const fixture = await telemetryApp(t);
  const result = await fixture.call({ name: "enrichlayer_people_search", args: { filters: FILTERS, enrich: { workEmail: "include" } } });
  const spans = await fixture.spans();
  const [span] = toolSpans(spans);
  assert.equal(result.result.isError, true);
  assert.equal(requests.length, 0);
  assert.equal(span.attributes[PREFIX + "status_class"], "4xx");
  assert.equal(span.attributes[PREFIX + "credit_cost"], 0);
  assert.deepEqual(span.attributes[PREFIX + "request_ids"], []);
  for (const marker of MARKERS) assert.equal(JSON.stringify(spans.map((item) => [item.name, item.attributes, item.events])).includes(marker), false, marker);
});

test("the retry rule of the client feeds the call record: a free 5xx is retried and both responses are counted", async (t) => {
  stubFetch(t, (_, attempt) => (attempt === 1 ? { status: 503, headers: { "x-enrichlayer-credit-cost": "0" } } : { headers: { "x-enrichlayer-credit-cost": "2" } }));
  const fixture = await telemetryApp(t, { retryDelaysMs: [0] });
  await fixture.call();
  const [span] = toolSpans(await fixture.spans());
  assert.equal(span.attributes[PREFIX + "credit_cost"], 2);
  assert.deepEqual(span.attributes[PREFIX + "request_ids"], ["request-1", "request-2"]);
});

test("a charged 5xx is not retried and is recorded once with its cost", async (t) => {
  const requests = stubFetch(t, () => ({ status: 503 }));
  const fixture = await telemetryApp(t, { retryDelaysMs: [0] });
  await fixture.call();
  const [span] = toolSpans(await fixture.spans());
  assert.equal(requests.length, 1);
  assert.equal(span.attributes[PREFIX + "credit_cost"], 2);
  assert.deepEqual(span.attributes[PREFIX + "request_ids"], ["request-1"]);
});

test("a call with an old tool name is recorded once, under the new name", async (t) => {
  stubFetch(t, () => ({ body: { emailStatus: "valid" }, headers: { "X-EnrichLayer-Request-ID": "request-1", "X-EnrichLayer-Credit-Cost": "1" } }));
  const fixture = await telemetryApp(t);

  const result = await fixture.call({ name: "validate_email", args: { email: "test@example.com" } });

  const spans = toolSpans(await fixture.spans());
  assert.equal(result.isError, undefined);
  assert.deepEqual(spans.map((span) => span.attributes[PREFIX + "tool"]), ["enrichlayer_contact_validate"]);
});
