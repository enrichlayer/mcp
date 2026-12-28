import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { SpanKind } from "@opentelemetry/api";
import * as Sentry from "@sentry/node";
import { logCalls } from "../build/call-log.js";
import { V3ApiError } from "../build/client.js";
import { VERSION } from "../build/config.js";
import { addLookupInputs, scrub, withLookupInputs } from "../build/redaction.js";
import { initSentry } from "../build/sentry.js";
import { PREFIX, spanRecords, stubFetch, telemetryApp, toolSpans, undiciHeaders } from "./telemetry-helpers.mjs";

const MARKER = "private-limit-marker";
const HIDDEN = "[REDACTED]";
const personIds = (count) => Array.from({ length: count }, (_, i) => `person-id-${String(i).padStart(14, "0")}`);
const search = (languages) => ({ name: "enrichlayer_people_search", args: { filters: { languages } } });

function sentryStub() {
  const envelopes = [];
  const transport = () => ({ send: async (envelope) => { envelopes.push(envelope); return { statusCode: 200 }; }, flush: async () => true });
  const events = () => envelopes.flatMap(([, items]) => items.filter(([header]) => header.type === "event").map(([, event]) => event));
  return { options: { dsn: "https://public@localhost/1", transport }, envelopes, events };
}

async function reportedEvent(t, error, params) {
  const sentry = sentryStub();
  const reporter = initSentry({ release: VERSION, ...sentry.options });
  t.after(() => Sentry.close());
  await assert.rejects(logCalls(async () => { throw error; }, () => {}, reporter.capture)({ path: "/v3/person", params }), error);
  await reporter.flush();
  assert.equal(sentry.events().length, 1);
  return sentry.events()[0];
}

/** The API answers with a part of the input, which no search for the whole input can find. */
async function assertNothingExported(t, languages) {
  const sentry = sentryStub();
  const part = `${MARKER}-par`;
  stubFetch(t, (_, attempt) => (attempt === 1 ? { body: { totalCount: 0, teasers: [] } } : { status: 503, body: { description: `Failed for ${part}` } }));
  const fixture = await telemetryApp(t, { sentry: sentry.options });

  const answered = await fixture.call(search(languages));
  const failed = await fixture.call(search(languages));
  await fixture.telemetry.reporter.flush();

  assert.equal(answered.result.isError, undefined);
  assert.equal(failed.result.isError, true);
  const spans = await fixture.spans();
  const tools = toolSpans(spans);
  assert.equal(JSON.stringify(spanRecords(spans)).includes(MARKER), false);
  assert.equal(JSON.stringify(sentry.envelopes).includes(MARKER), false);
  assert.deepEqual(tools.map((span) => span.name), ["tools/call enrichlayer_people_search", "tools/call enrichlayer_people_search"]);
  assert.deepEqual(tools.map((span) => span.attributes[PREFIX + "client"]), ["codex", "codex"]);
  assert.deepEqual(tools.map((span) => span.attributes[PREFIX + "status_class"]), ["ok", "5xx"]);
  assert.deepEqual(tools.map((span) => span.attributes[PREFIX + "request_ids"]), [["request-1"], ["request-2"]]);
  const [event] = sentry.events();
  assert.match(event.event_id, /^[0-9a-f]{32}$/);
  assert.equal(event.release, VERSION);
  assert.equal(event.level, "error");
  assert.equal(event.contexts.runtime.name, "node");
  assert.equal(event.exception.values[0].type, "V3ApiError");
  assert.equal(event.exception.values[0].value, HIDDEN);
  assert.match(JSON.stringify(event.exception.values[0].stacktrace.frames), /client|telemetry/);
}

test("Limits: one input too long to search for exports nothing the user typed", async (t) => {
  await assertNothingExported(t, [`${MARKER}-part-`.repeat(1_000)]);
});

test("Limits: too many inputs export nothing the user typed", async (t) => {
  await assertNothingExported(t, [`${MARKER}-part`, ...Array.from({ length: 25_000 }, (_, i) => `_${i}`)]);
});

test("Limits: inputs too long in total export nothing the user typed", async (t) => {
  await assertNothingExported(t, Array.from({ length: 300 }, (_, i) => `${MARKER}-part-${i}-`.padEnd(3_000, "x")));
});

test("Limits: free text on a span of an over-budget call is hidden whole", async (t) => {
  const text = withLookupInputs({ languages: ["x".repeat(5_000)] }, () => scrub({ "lookup.raw": `Failed for ${MARKER}`, "http.status": 503 }));

  assert.deepEqual(text, { "lookup.raw": HIDDEN, "http.status": 503 });
});

test("Limits: 5,000 person ids are hidden one by one and the text around them stays", async (t) => {
  const ids = personIds(5_000);
  const sentry = sentryStub();
  stubFetch(t, () => ({ status: 503, body: { description: `Could not exclude ${ids[4_999]} today` } }));
  const fixture = await telemetryApp(t, { sentry: sentry.options });

  await fixture.call({ name: "enrichlayer_people_search", args: { filters: { firstName: "Zorblat" }, exclude: { personId: ids } } });
  await fixture.telemetry.reporter.flush();

  assert.equal(sentry.events()[0].exception.values[0].value, `Enrich Layer API error 503: Could not exclude ${HIDDEN} today`);
});

test("Limits: a call over budget stays over budget in what it runs", () => {
  const text = withLookupInputs({ languages: ["x".repeat(5_000)] }, () => withLookupInputs({ q: "short" }, () => scrub(`Failed for ${MARKER}`)));

  assert.equal(text, HIDDEN);
});

test("Limits: an inner lookup that ends leaves the inputs of the call known", () => {
  const text = withLookupInputs({ q: "outer" }, () => {
    withLookupInputs({ q: "inner" }, () => {});
    return scrub("outer and inner value");
  });

  assert.equal(text, `${HIDDEN} and ${HIDDEN} value`);
});

test("Limits: requests of an over-budget call follow its own sampling decision", async (t) => {
  stubFetch(t, (request) => { undiciHeaders(request); return {}; });
  const fixture = await telemetryApp(t, { rate: 0.5 });

  for (let i = 0; i < 40; i++) await fixture.call(search(["x".repeat(5_000)]));

  const spans = await fixture.spans();
  const calls = new Set(toolSpans(spans).map((span) => span.spanContext().spanId));
  const requests = spans.filter((span) => span.kind === SpanKind.CLIENT).map((span) => span.parentSpanContext.spanId);
  assert.deepEqual(new Set(requests), calls);
});

test("Limits: an input added later in the call is hidden after an earlier search", () => {
  const texts = withLookupInputs({ q: "first" }, () => {
    const before = scrub("first and second value");
    addLookupInputs({ q: "second value" });
    return [before, scrub("first and second value")];
  });

  assert.deepEqual(texts, [`${HIDDEN} and second value`, `${HIDDEN} and ${HIDDEN}`]);
});

test("Limits: an input that is also the encoded form of another has its own encoded form hidden", () => {
  assert.equal(withLookupInputs({ a: "a b", b: "a%20b" }, () => scrub("x a%2520b y")), `x ${HIDDEN} y`);
});

test("Limits: every self-overlapping occurrence is hidden", () => {
  assert.equal(withLookupInputs({ q: "abab" }, () => scrub("x abababa ababab y")), `x ${HIDDEN}a ${HIDDEN} y`);
  assert.equal(withLookupInputs({ q: "aabaa" }, () => scrub("x aabaabaaabaa y")), `x ${HIDDEN} y`);
});

test("Limits: a long text is hidden as a whole, up to the limit it is searched", () => {
  const long = `Failed for ${MARKER} `.padEnd(4_097, "x");

  assert.equal(scrub(long), HIDDEN);
  assert.equal(withLookupInputs({ q: MARKER }, () => scrub(long.slice(0, 4_096))), `Failed for ${HIDDEN} ${"x".repeat(4_096 - 32)}`);
});

test("Limits: lines of a message are not exported as stack frames", async (t) => {
  const input = `first\n    at ${MARKER} (/${MARKER}/file.js:1:1)`;
  const event = await reportedEvent(t, new V3ApiError("/v3/person", 503, { description: `Failed for ${input}` }, 0, "request"), { q: input });

  assert.equal(event.exception.values[0].type, "V3ApiError");
  assert.equal(event.exception.values[0].value, `Enrich Layer API error 503: Failed for ${HIDDEN}`);
  assert.equal(JSON.stringify(event).includes(MARKER), false);
});

test("Limits: memory does not grow over many large calls", () => {
  for (const [kind, heapMb] of [["over", 96], ["under", 96], ["error", 96]]) {
    const { status, stderr } = spawnSync(process.execPath, [`--max-old-space-size=${heapMb}`, "test/redaction-memory-probe.mjs", kind], { encoding: "utf8", timeout: 30_000 });
    assert.equal(status, 0, `${kind}: ${stderr.slice(-500)}`);
  }
});

test("Limits: huge inputs and long repetitive texts are handled in bounded time", () => {
  const distinct = Array.from({ length: 400_000 }, (_, i) => `v${i.toString(36)}`);
  const overlapping = Array.from({ length: 100 }, (_, i) => "ab".repeat(1_500 + i));
  const cases = [
    [{ languages: distinct }, "short text"],
    [{ languages: ["ab".repeat(150_000)] }, "ab".repeat(150_000)],
    [{ languages: overlapping }, "ab".repeat(2_000)],
    [{ q: "short" }, "a.".repeat(150_000)],
  ];
  for (const [inputs, text] of cases) {
    const started = performance.now();
    assert.equal(withLookupInputs(inputs, () => scrub(text)), HIDDEN);
    assert.ok(performance.now() - started < 1_000);
  }
});
