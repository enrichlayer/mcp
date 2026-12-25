import { test } from "node:test";
import assert from "node:assert/strict";
import { headers, startApi } from "./helpers.mjs";
import { PREFIX, TRACE_ID, TRACEPARENT, spanRecords, telemetryApp, toolSpans } from "./telemetry-helpers.mjs";

test("AC2 HTTP: real email and LinkedIn fetch URL records contain no lookup markers", async (t) => {
  const api = await startApi(() => ({ body: { fullName: "Example Person" }, headers: headers(2, "request-id") }));
  t.after(api.close);
  const fixture = await telemetryApp(t, { apiUrl: api.url });
  await fixture.call({ args: { email: "private-fetch-email@example.com" } });
  await fixture.call({ name: "enrichlayer_people_profile_enrich", args: { profile: "https://www.linkedin.com/in/private-fetch-profile" } });
  assert.equal(api.requests.length, 2);
  assert.equal(api.requests[0].query.email, "private-fetch-email@example.com");
  assert.equal(api.requests[1].query.profile, "https://www.linkedin.com/in/private-fetch-profile");
  const spans = await fixture.spans();
  const serialized = JSON.stringify(spanRecords(spans));
  assert.equal(serialized.includes("private-fetch-email"), false);
  assert.equal(serialized.includes("private-fetch-profile"), false);
  const outgoingStates = JSON.stringify(api.requests.map((request) => request.headers.tracestate));
  assert.equal(outgoingStates.includes("private-fetch-email"), false);
  assert.equal(outgoingStates.includes("private-fetch-profile"), false);
  const urls = spans.map((span) => span.attributes["url.full"]).filter(Boolean);
  assert.equal(urls.length, 2);
  assert.ok(urls.every((url) => url.startsWith(api.url) && !url.includes("?")));
});

test("AC4: real outbound fetch propagates the new trace and appends its response request id", async (t) => {
  const api = await startApi((request) => ({ body: { headers: request.headers }, headers: headers(3, "echo-request-id") }));
  t.after(api.close);
  const fixture = await telemetryApp(t, { apiUrl: api.url });
  const result = await fixture.call({ meta: { traceparent: TRACEPARENT } });
  const [span] = toolSpans(await fixture.spans());
  const echoed = result.result.structuredContent.data.headers;
  const outgoingTrace = echoed.traceparent.split("-");
  const outgoingSentry = echoed["sentry-trace"].split("-");
  assert.notEqual(span.spanContext().traceId, TRACE_ID);
  assert.equal(outgoingTrace[1], span.spanContext().traceId);
  assert.equal(outgoingSentry[0], span.spanContext().traceId);
  assert.equal(outgoingTrace[2], outgoingSentry[1]);
  assert.equal(outgoingTrace[3], "01");
  assert.equal(outgoingSentry[2], "1");
  assert.deepEqual(span.attributes[PREFIX + "request_ids"], ["echo-request-id"]);
  assert.equal(span.attributes[PREFIX + "credit_cost"], 3);
});

test("AC3 HTTP: Sentry's stub transport redacts markers from a real failed lookup", async (t) => {
  const email = "private-http-error@example.com";
  const profile = "https://www.linkedin.com/in/private-http-profile";
  const api = await startApi(() => ({ status: 503, body: { description: `Lookup failed for ${email} ${profile}` }, headers: headers(0, "failed-request") }));
  t.after(api.close);
  const envelopes = [];
  const fixture = await telemetryApp(t, { apiUrl: api.url, sentry: {
    dsn: "https://public@localhost/1",
    transport: () => ({ send: async (envelope) => { envelopes.push(envelope); return { statusCode: 200 }; }, flush: async () => true }),
  } });
  const result = await fixture.call({ args: { email } });
  assert.equal(result.result.isError, true);
  await fixture.telemetry.reporter.flush();
  const events = envelopes.flatMap(([, items]) => items.filter(([header]) => header.type === "event").map(([, event]) => event));
  assert.equal(events.length, 1);
  assert.equal(JSON.stringify(events).includes("private-http-error"), false);
  assert.equal(JSON.stringify(events).includes("private-http-profile"), false);
});
