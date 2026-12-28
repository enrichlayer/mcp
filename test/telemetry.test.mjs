import { test } from "node:test";
import assert from "node:assert/strict";
import { setTimeout as delay } from "node:timers/promises";
import { context, SpanKind, trace, TraceFlags } from "@opentelemetry/api";
import * as Sentry from "@sentry/node";
import { V3ApiError, V3InterruptedError, V3NetworkError, V3TimeoutError } from "../build/client.js";
import { TokenExchangeError } from "../build/auth/exchange.js";
import { VERSION } from "../build/config.js";
import { knownClient, traceSampleRate } from "../build/telemetry.js";
import { initSentry } from "../build/sentry.js";
import { logCalls } from "../build/call-log.js";
import { scrub, withLookupInputs } from "../build/redaction.js";
import { BASE_URL, PREFIX, SPAN_ID, TRACE_ID, TRACEPARENT, spanRecords, stubFetch, telemetryApp, toolSpans, undiciHeaders } from "./telemetry-helpers.mjs";

function assertRecord(span, { tool = "enrichlayer_contact_validate", entry = "/mcp", client = "codex", status = "ok", cost = 2, ids = ["request-1"] } = {}) {
  assert.equal(span.kind, SpanKind.SERVER);
  assert.equal(span.attributes["mcp.method.name"], "tools/call");
  assert.equal(span.attributes["gen_ai.tool.name"], tool);
  assert.equal(span.attributes[PREFIX + "integration"], "mcp");
  assert.equal(span.attributes[PREFIX + "integration_version"], VERSION);
  assert.equal(span.attributes[PREFIX + "tool"], tool);
  assert.equal(span.attributes[PREFIX + "client"], client);
  assert.equal(span.attributes[PREFIX + "entry"], entry);
  assert.equal(span.attributes[PREFIX + "status_class"], status);
  assert.equal(Number.isInteger(span.attributes[PREFIX + "duration_ms"]), true);
  assert.ok(span.attributes[PREFIX + "duration_ms"] >= 0);
  assert.equal(span.attributes[PREFIX + "credit_cost"], cost === null ? undefined : cost);
  if (cost !== null) assert.equal(Number.isInteger(span.attributes[PREFIX + "credit_cost"]), true);
  assert.deepEqual(span.attributes[PREFIX + "request_ids"], ids);
}

test("AC1: tools/call starts its own trace and links MCP context with a complete call record", async (t) => {
  stubFetch(t);
  const fixture = await telemetryApp(t);
  const result = await fixture.call({ meta: { traceparent: TRACEPARENT, tracestate: "test=caller" }, headers: { traceparent: TRACEPARENT } });
  assert.equal(result.result.isError, undefined);
  const spans = toolSpans(await fixture.spans());
  assert.equal(spans.length, 1);
  const [span] = spans;
  assert.notEqual(span.spanContext().traceId, TRACE_ID);
  assert.equal(span.parentSpanContext, undefined);
  assert.equal(span.links.length, 1);
  assert.equal(span.links[0].context.traceId, TRACE_ID);
  assert.equal(span.links[0].context.spanId, SPAN_ID);
  assert.equal(span.links[0].context.traceState, undefined);
  assertRecord(span);
});

test("AC1: distinct HTTP and MCP contexts are links and the request path is set explicitly", async (t) => {
  stubFetch(t);
  const fixture = await telemetryApp(t);
  await fixture.call({ path: "/v3/mcp", meta: { traceparent: TRACEPARENT }, headers: {
    traceparent: "00-abcdefabcdefabcdefabcdefabcdefab-abcdefabcdefabcd-01", "user-agent": "unrecognized-client",
  } });
  const [span] = toolSpans(await fixture.spans());
  assert.equal(span.links.length, 2);
  assertRecord(span, { entry: "/v3/mcp", client: "other" });
});

test("Links: an MCP-only context loses its caller tracestate before export", async (t) => {
  stubFetch(t);
  const fixture = await telemetryApp(t);
  await fixture.call({ meta: { traceparent: TRACEPARENT, tracestate: "vendor=private-link-marker" } });
  const spans = await fixture.spans();
  const [span] = toolSpans(spans);
  assert.equal(span.links.length, 1);
  assert.equal(span.links[0].context.traceId, TRACE_ID);
  assert.equal(span.links[0].context.traceState, undefined);
  assert.equal(JSON.stringify(spanRecords(spans)).includes("private-link-marker"), false);
});

test("AC2: redaction removes lookup inputs from span names, attributes, events and URL records", async (t) => {
  const email = "private-email-marker@example.com";
  const profile = "https://www.linkedin.com/in/private-profile-marker";
  stubFetch(t, () => {
    const span = trace.getActiveSpan();
    span.updateName(`lookup ${email} ${profile}`);
    span.setAttribute("lookup.raw", `${email} ${profile}`);
    span.addEvent(`lookup ${email}`, { "lookup.raw": profile });
    const child = trace.getTracer("test").startSpan(`lookup ${profile}`, { attributes: {
      "url.full": `http://localhost/v3/person?email=${encodeURIComponent(email)}&url=${encodeURIComponent(profile)}`,
      "url.query": `email=${email}`, "lookup.raw": email,
    } });
    child.addEvent(`lookup ${profile}`, { "lookup.raw": email });
    child.end();
    return {};
  });
  const fixture = await telemetryApp(t);
  await fixture.call({ args: { email } });
  await fixture.call({ name: "enrichlayer_people_profile_enrich", args: { profile } });
  const spans = await fixture.spans();
  assert.equal(toolSpans(spans).length, 2);
  const records = spans.map((span) => ({ name: span.name, attributes: span.attributes, events: span.events }));
  const serialized = JSON.stringify(records);
  assert.equal(serialized.includes("private-email-marker"), false);
  assert.equal(serialized.includes("private-profile-marker"), false);
  const urls = spans.map((span) => span.attributes["url.full"]).filter(Boolean);
  assert.equal(urls.length, 2);
  assert.ok(urls.every((url) => !url.includes("?")));
});

test("AC3: a captured Sentry lookup failure contains no lookup markers", async (t) => {
  const email = "private-error-marker@example.com";
  const profile = "https://www.linkedin.com/in/private-error-profile";
  const envelopes = [];
  stubFetch(t, () => ({ status: 503, body: { description: `Unable to find ${email} ${profile}` } }));
  const fixture = await telemetryApp(t, { sentry: {
    dsn: "https://public@localhost/1",
    transport: () => ({ send: async (envelope) => { envelopes.push(envelope); return { statusCode: 200 }; }, flush: async () => true }),
  } });
  const result = await fixture.call({ args: { email } });
  assert.equal(result.result.isError, true);
  await fixture.telemetry.reporter.flush();
  const events = envelopes.flatMap(([, items]) => items.filter(([header]) => header.type === "event").map(([, event]) => event));
  assert.equal(events.length, 1);
  assert.match(JSON.stringify(events[0]), /V3ApiError/);
  assert.equal(JSON.stringify(events).includes("private-error-marker"), false);
  assert.equal(JSON.stringify(events).includes("private-error-profile"), false);
  const [span] = toolSpans(await fixture.spans());
  assertRecord(span, { status: "5xx" });
  assert.equal(span.attributes["error.type"], "5xx");
});

test("AC5: an incoming sampled context cannot override a zero sample rate", async (t) => {
  stubFetch(t);
  const fixture = await telemetryApp(t, { rate: 0 });
  await fixture.call({ meta: { traceparent: TRACEPARENT }, headers: { traceparent: TRACEPARENT } });
  assert.deepEqual(await fixture.spans(), []);
});

test("AC4: response request ids are appended in order to the tool call record", async (t) => {
  stubFetch(t);
  const fixture = await telemetryApp(t);
  await fixture.call();
  assert.deepEqual(toolSpans(await fixture.spans())[0].attributes[PREFIX + "request_ids"], ["request-1"]);
});

test("AC4 diagnostics: Undici injects the new trace and records a sanitized outgoing URL", async (t) => {
  const sent = [];
  stubFetch(t, (request) => {
    sent.push(undiciHeaders(request));
    return {};
  });
  const fixture = await telemetryApp(t);
  await fixture.call({ args: { email: "private-diagnostics-marker@example.com" }, meta: { traceparent: TRACEPARENT } });
  const spans = await fixture.spans();
  const [tool] = toolSpans(spans);
  const outgoing = spans.find((span) => span.kind === SpanKind.CLIENT);
  assert.ok(outgoing);
  assert.equal(outgoing.parentSpanContext.spanId, tool.spanContext().spanId);
  assert.equal(sent[0].traceparent.split("-")[1], tool.spanContext().traceId);
  assert.equal(sent[0]["sentry-trace"].split("-")[0], tool.spanContext().traceId);
  assert.equal(sent[0].traceparent.split("-")[2], outgoing.spanContext().spanId);
  assert.equal(sent[0]["sentry-trace"].split("-")[1], outgoing.spanContext().spanId);
  assert.equal(outgoing.attributes["url.full"], "http://localhost/v3/email/validate");
  assert.equal(JSON.stringify(spanRecords(spans)).includes("private-diagnostics-marker"), false);
  assert.equal(JSON.stringify(sent).includes("private-diagnostics-marker"), false);
});

test("Fetch privacy: unsampled outbound tracestate contains no lookup markers", async (t) => {
  const sent = [];
  stubFetch(t, (request) => { sent.push(undiciHeaders(request)); return {}; });
  const fixture = await telemetryApp(t, { rate: 0 });
  await fixture.call({ args: { email: "private-unsampled-marker@example.com" } });
  await fixture.call({ name: "enrichlayer_people_profile_enrich", args: { profile: "https://www.linkedin.com/in/private-unsampled-profile" } });
  assert.equal(sent.length, 2);
  assert.ok(sent.every((headers) => typeof headers.tracestate === "string"));
  for (const marker of ["private-unsampled-marker", "private-unsampled-profile"]) assert.equal(JSON.stringify(sent).includes(marker), false);
  assert.deepEqual(await fixture.spans(), []);
});

test("Fetch privacy: the span processor scrubs URL values in sampled span tracestate", async (t) => {
  stubFetch(t, () => {
    const span = trace.getTracer("test").startSpan("lookup", { kind: SpanKind.CLIENT, attributes: {
      "http.request.method": "GET", "url.full": "http://localhost/v3/person?email=private-state-marker%40example.com",
    } });
    assert.equal(span.spanContext().traceState.serialize().includes("private-state-marker"), false);
    span.spanContext().traceState = span.spanContext().traceState
      .set("vendor", "private-state-marker@example.com")
      .set("sentry.url", "http://localhost/private-state-marker@example.com");
    span.end();
    return {};
  });
  const fixture = await telemetryApp(t);
  await fixture.call({ args: { email: "private-state-marker@example.com" } });
  const spans = await fixture.spans();
  assert.equal(spans.length, 2);
  assert.equal(JSON.stringify(spanRecords(spans)).includes("private-state-marker"), false);
});

test("AC8: rate zero records three complete tool spans and exports none", async (t) => {
  stubFetch(t);
  const ended = [];
  const fixture = await telemetryApp(t, { rate: 0, spanProcessors: [{
    onStart() {}, onEnd(span) { ended.push(span); }, async shutdown() {}, async forceFlush() {},
  }] });
  for (let i = 0; i < 3; i++) await fixture.call({ meta: { traceparent: TRACEPARENT } });
  const spans = toolSpans(ended);
  assert.equal(spans.length, 3);
  for (const [i, span] of spans.entries()) {
    assertRecord(span, { ids: [`request-${i + 1}`] });
    assert.equal(span.spanContext().traceFlags & TraceFlags.SAMPLED, 0);
  }
  assert.deepEqual(await fixture.spans(), []);
});

test("Metric: one tool call records one seconds histogram point with exactly the permitted labels", async (t) => {
  stubFetch(t, async () => { await delay(1_200); return {}; });
  const fixture = await telemetryApp(t, { rate: 0 });
  await fixture.call();
  await fixture.reader.forceFlush();
  const metrics = fixture.metrics.getMetrics().flatMap((resource) => resource.scopeMetrics.flatMap((scope) => scope.metrics));
  assert.equal(metrics.length, 1);
  const [metric] = metrics;
  assert.equal(metric.descriptor.name, "mcp.server.operation.duration");
  assert.equal(metric.descriptor.unit, "s");
  assert.equal(metric.dataPoints.length, 1);
  assert.deepEqual(metric.dataPoints[0].attributes, {
    "mcp.method.name": "tools/call", "gen_ai.tool.name": "enrichlayer_contact_validate", [PREFIX + "entry"]: "/mcp",
  });
  assert.equal(metric.dataPoints[0].value.count, 1);
  assert.ok(metric.dataPoints[0].value.sum >= 1.1);
  assert.ok(metric.dataPoints[0].value.sum < 3);
});

test("Metric: failures add only the closed error.type label", async (t) => {
  stubFetch(t, () => ({ status: 503, body: { description: "Try again" } }));
  const fixture = await telemetryApp(t);
  await fixture.call();
  await fixture.reader.forceFlush();
  const [metric] = fixture.metrics.getMetrics().flatMap((resource) => resource.scopeMetrics.flatMap((scope) => scope.metrics));
  assert.deepEqual(metric.dataPoints[0].attributes, {
    "mcp.method.name": "tools/call", "gen_ai.tool.name": "enrichlayer_contact_validate", "error.type": "5xx", [PREFIX + "entry"]: "/mcp",
  });
});

test("call records aggregate every retry and API response in order and omit unknown costs", async (t) => {
  stubFetch(t, (_, attempt) => (attempt === 1 ? { status: 503, headers: { "x-enrichlayer-credit-cost": "0" } } : {}));
  const fixture = await telemetryApp(t, { retryDelaysMs: [0] });
  await fixture.call();
  assertRecord(toolSpans(await fixture.spans())[0], { cost: 2, ids: ["request-1", "request-2"] });
  await fixture.telemetry.request(new Request(`${BASE_URL}/mcp`), () => fixture.telemetry.tool("enrichlayer_contact_validate", {}, "codex", async () => {
    fixture.telemetry.response({ creditCost: 2, requestId: "first" });
    fixture.telemetry.response({ creditCost: null, requestId: "second" });
    return { content: [] };
  }));
  assertRecord(toolSpans(await fixture.spans())[1], { cost: null, ids: ["first", "second"] });
});

test("validation and unknown tools each receive one tool span without an API call", async (t) => {
  const requests = stubFetch(t);
  const fixture = await telemetryApp(t);
  await fixture.call({ args: { email: "test@example.com", unexpected: true } });
  await fixture.call({ name: "missing-tool" });
  assert.equal(requests.length, 0);
  const spans = toolSpans(await fixture.spans());
  assert.equal(spans.length, 2);
  assertRecord(spans[0], { status: "4xx", cost: 0, ids: [] });
  assertRecord(spans[1], { tool: "other", status: "4xx", cost: 0, ids: [] });
});

test("short lookup values cannot change product attribute names or closed product values", async (t) => {
  stubFetch(t, () => ({ body: [] }));
  const fixture = await telemetryApp(t);
  for (const q of ["a", "mcp", "other", VERSION, "request", "1"]) await fixture.call({ name: "enrichlayer_company_logo_search", args: { q } });
  const spans = toolSpans(await fixture.spans());
  assert.equal(spans.length, 6);
  spans.forEach((span, i) => {
    assertRecord(span, { tool: "enrichlayer_company_logo_search", ids: [`request-${i + 1}`] });
    assert.equal(span.name, "tools/call enrichlayer_company_logo_search");
  });
});

test("Sentry errors redact arbitrary lookup text even when tracing is disabled", async (t) => {
  const envelopes = [];
  const reporter = initSentry({ release: VERSION, dsn: "https://public@localhost/1", transport: () => ({
    send: async (envelope) => { envelopes.push(envelope); return { statusCode: 200 }; }, flush: async () => true,
  }) });
  t.after(() => Sentry.close());
  const error = new V3ApiError("/v3/company/search", 503, { description: "Could not find private-company-marker" }, 0, "request-id");
  const call = logCalls(async () => { throw error; }, () => {}, reporter.capture);
  await assert.rejects(call({ path: "/v3/company/search", params: { q: "private-company-marker" } }), error);
  await reporter.flush();
  const events = envelopes.flatMap(([, items]) => items.filter(([header]) => header.type === "event").map(([, event]) => event));
  assert.equal(events.length, 1);
  assert.equal(events[0].contexts.runtime.name, "node");
  assert.equal(events[0].sdk.name, "sentry.javascript.node");
  assert.equal(events[0].release, VERSION);
  assert.equal(JSON.stringify(events).includes("private-company-marker"), false);
});

test("Sentry metadata: lookup key redaction stays inside request params, tool input and span attributes", () => {
  const marker = "private-scope-marker";
  const event = {
    contexts: { runtime: { name: "node", data: { description: "runtime data" } }, custom: { description: marker } },
    sdk: { name: "sentry.javascript.node" }, release: VERSION, environment: "test", tags: { name: "runtime", data: "safe" },
    request: { params: { name: marker }, data: { name: marker } },
    extra: { tool_input: { name: marker }, description: "application error" },
  };
  const clean = withLookupInputs({ q: marker }, () => scrub(event));
  assert.deepEqual(clean.contexts.runtime, event.contexts.runtime);
  assert.deepEqual(clean.sdk, event.sdk);
  assert.deepEqual(clean.tags, event.tags);
  assert.equal(clean.release, VERSION);
  assert.equal(clean.environment, "test");
  assert.equal(clean.extra.description, "application error");
  assert.equal(clean.contexts.custom.description, "[REDACTED]");
  assert.equal(clean.request.params, "[REDACTED]");
  assert.equal(clean.request.data, "[REDACTED]");
  assert.equal(clean.extra.tool_input, "[REDACTED]");
  assert.equal(JSON.stringify(clean).includes(marker), false);
  assert.deepEqual(scrub({ name: marker }, 0, undefined, "lookup"), { name: "[REDACTED]" });
});

test("MCP clientInfo takes precedence over the HTTP User-Agent", async (t) => {
  stubFetch(t);
  const fixture = await telemetryApp(t);
  await fixture.call({
    meta: {
      "io.modelcontextprotocol/protocolVersion": "2026-07-28",
      "io.modelcontextprotocol/clientInfo": { name: "cursor", version: "1.0.0" },
      "io.modelcontextprotocol/clientCapabilities": {},
    },
    headers: { "mcp-protocol-version": "2026-07-28", "mcp-method": "tools/call", "mcp-name": "enrichlayer_contact_validate" },
  });
  assertRecord(toolSpans(await fixture.spans())[0], { client: "cursor" });
});

test("failure classification stays closed for API, interrupted, timeout, network, sign-in and cancellation errors", async (t) => {
  const fixture = await telemetryApp(t);
  const cancelled = new Error("request cancelled"); cancelled.name = "AbortError";
  const cases = [
    [new V3ApiError("/v3/person", 404, {}, 0, "request"), "4xx", "4xx"],
    [new V3InterruptedError(200, 1, "request"), "cut", "cut"],
    [new V3TimeoutError(100), "timeout", "timeout"],
    [new V3NetworkError("http://localhost", new Error("connection closed")), "network", "error"],
    [new TokenExchangeError("sign-in failed"), "exchange", "error"],
    [cancelled, "cancelled", "cancelled"],
    [new Error("unexpected failure"), "error", "error"],
  ];
  for (const [error] of cases) {
    await assert.rejects(fixture.telemetry.request(new Request(`${BASE_URL}/mcp`), () => fixture.telemetry.tool("enrichlayer_contact_validate", {}, "codex", () => {
      return fixture.telemetry.calls(async () => { throw error; })({ path: "/v3/email/validate", params: {} });
    })), error);
  }
  const spans = toolSpans(await fixture.spans());
  assert.equal(spans.length, cases.length);
  cases.forEach(([, type, status], i) => {
    assert.equal(spans[i].attributes["error.type"], type);
    assert.equal(spans[i].attributes[PREFIX + "status_class"], status);
    if (status === "timeout" || status === "error" || status === "cancelled") assert.equal(PREFIX + "credit_cost" in spans[i].attributes, false);
  });
});

test("simultaneous MCP calls keep independent traces and response records", async (t) => {
  stubFetch(t, async (request) => {
    const first = request.url.includes("first");
    await new Promise((resolve) => setTimeout(resolve, first ? 15 : 1));
    return { headers: { "x-request-id": first ? "first" : "second" } };
  });
  const fixture = await telemetryApp(t);
  await Promise.all([
    fixture.call({ args: { email: "first@example.com" } }),
    fixture.call({ args: { email: "second@example.com" }, path: "/v3/mcp" }),
  ]);
  const spans = toolSpans(await fixture.spans());
  assert.equal(spans.length, 2);
  assert.notEqual(spans[0].spanContext().traceId, spans[1].spanContext().traceId);
  assertRecord(spans.find((span) => span.attributes[PREFIX + "entry"] === "/mcp"), { ids: ["first"] });
  assertRecord(spans.find((span) => span.attributes[PREFIX + "entry"] === "/v3/mcp"), { entry: "/v3/mcp", ids: ["second"] });
  assert.equal(trace.getSpan(context.active()), undefined);
});

test("sample rate defaults to 0.1, validates bounds and client names come from an exact allow-list", () => {
  assert.equal(traceSampleRate(undefined), 0.1);
  for (const value of ["0", "0.1", "1"]) assert.equal(traceSampleRate(value), Number(value));
  for (const value of ["", " ", "NaN", "-1", "1.1"]) assert.throws(() => traceSampleRate(value), /MCP_TRACE_SAMPLE_RATE/);
  assert.equal(knownClient("Codex"), "codex");
  assert.equal(knownClient("codex private@example.com"), "other");
  assert.equal(knownClient(undefined), "other");
});

test("client names are matched without their version, by exact or alias name", () => {
  assert.equal(knownClient("claude-code/2.1.0 (cli)"), "claude-code");
  assert.equal(knownClient("Cursor/1.7.0"), "cursor");
  assert.equal(knownClient("codex-mcp-client/0.174.0-alpha.17"), "codex");
  assert.equal(knownClient("claude-ai"), "claude");
  assert.equal(knownClient("Anthropic/ClaudeAI"), "claude");
  assert.equal(knownClient("private@example.com/codex"), "other");
});

test("Redaction: repeated short inputs are replaced in one pass, so the text cannot grow", () => {
  const text = "e and E in one sentence";
  const once = withLookupInputs({ languages: ["e", "E"] }, () => scrub(text));
  const repeated = withLookupInputs({ languages: ["e", ...Array(200).fill("E")] }, () => scrub(text));

  assert.equal(once, "[REDACTED] and [REDACTED] in on[REDACTED] s[REDACTED]nt[REDACTED]nc[REDACTED]");
  assert.equal(repeated, once);
});

test("Redaction: text that is already redacted stays as it is", () => {
  const inputs = { languages: ["E", "D", "[", "ACT"] };
  const first = withLookupInputs(inputs, () => scrub("name E"));

  assert.equal(first, "name [REDACTED]");
  assert.equal(withLookupInputs(inputs, () => scrub(first)), first);
});

test("Redaction: overlapping inputs leave no part of either behind", () => {
  assert.equal(withLookupInputs({ a: "abc", b: "cdefg" }, () => scrub("x abcdefg y")), "x [REDACTED] y");
});

test("Redaction: an input with a lone surrogate neither fails nor leaks", () => {
  const input = "jane\ud800@example";
  const url = `lookup ${input} ${encodeURIComponent("jane\ufffd@example")}`;

  assert.equal(withLookupInputs({ email: input }, () => scrub(url)), "lookup [REDACTED] [REDACTED]");
});

test("a tool call with repeated short inputs or a lone surrogate succeeds with tracing on", async (t) => {
  stubFetch(t);
  const fixture = await telemetryApp(t);
  const started = performance.now();
  const search = await fixture.call({ name: "enrichlayer_people_search", args: { filters: { languages: ["e", ...Array(40).fill("E")] } } });
  const email = await fixture.call({ args: { email: "jane\ud800@example.com" } });

  assert.ok(performance.now() - started < 2_000);
  assert.equal(search.result.isError, undefined);
  assert.equal(email.result.isError, undefined);
  assert.equal(JSON.stringify(search).includes("URI malformed"), false);
  assert.equal(JSON.stringify(email).includes("URI malformed"), false);
  assert.equal(toolSpans(await fixture.spans()).length, 2);
});
