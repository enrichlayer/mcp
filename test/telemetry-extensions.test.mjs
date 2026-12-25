import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { request } from "node:http";
import { setTimeout as delay } from "node:timers/promises";
import { SignJWT } from "jose";
import { guardedSpanProcessor, loadExtraSpanProcessors } from "../build/telemetry-extensions.js";
import { startHttpServer } from "../build/http-server.js";
import { createStopHandler } from "../build/http-shutdown.js";
import { PREFIX, stubFetch, telemetryApp, toolSpans } from "./telemetry-helpers.mjs";

function moduleFile(t, source, name = "extra.mjs") {
  const directory = mkdtempSync(join(tmpdir(), "mcp-extra-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const path = join(directory, name);
  writeFileSync(path, source);
  return path;
}

// Buffers tool-call records and releases them only on forceFlush, like a batching writer.
const BUFFERING = `
export function createSpanProcessors(context) {
  const sink = globalThis.extraSink;
  sink.context = context;
  let buffer = [];
  return {
    onStart() {},
    onEnd(span) {
      if (span.attributes["mcp.method.name"] === "tools/call") buffer.push({ tool: span.attributes["gen_ai.tool.name"], ids: span.attributes["${PREFIX}request_ids"] });
    },
    async forceFlush() { sink.calls.push("forceFlush"); sink.rows.push(...buffer); buffer = []; },
    async shutdown() { sink.calls.push("shutdown"); },
  };
}
`;

test("Extra modules: a module's processor receives every call at rate zero and is drained before shutdown settles", async (t) => {
  const sink = globalThis.extraSink = { rows: [], calls: [] };
  t.after(() => { delete globalThis.extraSink; });
  stubFetch(t);
  const path = moduleFile(t, BUFFERING);
  const fixture = await telemetryApp(t, { rate: 0, extraModules: true, env: { MCP_OTEL_EXTRA_MODULES: path } });
  for (let call = 0; call < 3; call++) await fixture.call();
  assert.deepEqual(sink.rows, []);
  await fixture.telemetry.shutdown();
  assert.deepEqual(sink.calls, ["forceFlush", "shutdown"]);
  assert.deepEqual(sink.rows, [1, 2, 3].map((id) => ({ tool: "enrichlayer_contact_validate", ids: [`request-${id}`] })));
  assert.equal(toolSpans(fixture.exporter.getFinishedSpans()).length, 0);
  assert.deepEqual(sink.context, { serviceName: "enrichlayer-mcp-v3", serviceVersion: sink.context.serviceVersion });
  assert.equal(typeof sink.context.serviceVersion, "string");
});

test("Extra modules: modules that fail to load or export no processor are skipped and calls keep working", async (t) => {
  const diagnostics = [];
  t.mock.method(console, "error", (...args) => diagnostics.push(args.join(" ")));
  const sink = globalThis.extraSink = { rows: [], calls: [] };
  t.after(() => { delete globalThis.extraSink; });
  stubFetch(t);
  const missing = join(tmpdir(), "mcp-extra-private-marker", "missing.mjs");
  const invalid = moduleFile(t, "export default () => ({ onEnd() {} });", "invalid.mjs");
  const good = moduleFile(t, BUFFERING);
  const env = { MCP_OTEL_EXTRA_MODULES: `${missing}, ${invalid}, ${good}` };
  let processors;
  await assert.doesNotReject(async () => { processors = await loadExtraSpanProcessors(env); });
  assert.equal(processors.length, 1);
  assert.deepEqual(diagnostics, [
    "Extra telemetry module 1 could not be loaded; continuing without it.",
    "Extra telemetry module 2 could not be loaded; continuing without it.",
  ]);
  const fixture = await telemetryApp(t, { rate: 0, extraModules: true, env });
  const result = await fixture.call();
  assert.equal(result.result.isError, undefined);
  await fixture.telemetry.provider.forceFlush();
  assert.equal(sink.rows.length, 1);
  assert.equal(JSON.stringify(diagnostics).includes("private-marker"), false);
});

test("Extra modules: a throwing processor cannot fail a tool call or the shutdown", async (t) => {
  const diagnostics = [];
  t.mock.method(console, "error", (line) => diagnostics.push(line));
  stubFetch(t);
  const path = moduleFile(t, `
export default () => [{
  onStart() { throw new Error("start failed"); },
  onEnding() { throw new Error("ending failed"); },
  onEnd() { throw new Error("end failed"); },
  async forceFlush() { throw new Error("flush failed"); },
  async shutdown() { throw new Error("shutdown failed"); },
}];
`);
  const fixture = await telemetryApp(t, { rate: 1, extraModules: true, env: { MCP_OTEL_EXTRA_MODULES: path } });
  const result = await fixture.call();
  assert.equal(result.error, undefined);
  assert.equal(result.result.isError, undefined);
  assert.equal(toolSpans(await fixture.spans()).length, 1);
  await assert.doesNotReject(fixture.telemetry.shutdown());
  assert.deepEqual(diagnostics, [
    "Extra telemetry module 1 failed while processing a span.",
    "Extra telemetry module 1 flush shutdown failed.",
    "Extra telemetry module 1 flush shutdown failed.",
    "Extra telemetry module 1 shutdown failed.",
  ]);
});

test("Extra modules: an unset or empty variable loads nothing", async (t) => {
  const diagnostics = [];
  t.mock.method(console, "error", (line) => diagnostics.push(line));
  assert.deepEqual(await loadExtraSpanProcessors({}), []);
  assert.deepEqual(await loadExtraSpanProcessors({ MCP_OTEL_EXTRA_MODULES: " , ," }), []);
  assert.deepEqual(diagnostics, []);
});

function within(promise, ms) {
  return Promise.race([promise.then(() => "settled"), delay(ms).then(() => "still pending")]);
}

test("Extra modules: a rejecting async span callback is reported once and never becomes an unhandled rejection", async (t) => {
  const unhandled = [];
  const observe = (error) => unhandled.push(error);
  process.on("unhandledRejection", observe);
  t.after(() => process.off("unhandledRejection", observe));
  const diagnostics = [];
  t.mock.method(console, "error", (...args) => diagnostics.push(args.join(" ")));
  stubFetch(t);
  const path = moduleFile(t, `export default () => ({
  async onStart() { throw new Error("start failed"); },
  async onEnding() { throw new Error("ending failed"); },
  async onEnd() { throw new Error("write failed"); },
  async forceFlush() {}, async shutdown() {},
});`);
  const fixture = await telemetryApp(t, { rate: 0, extraModules: true, env: { MCP_OTEL_EXTRA_MODULES: path } });
  for (let call = 0; call < 2; call++) {
    const result = await fixture.call();
    assert.equal(result.error, undefined);
  }
  await delay(20);
  assert.deepEqual(unhandled, []);
  assert.deepEqual(diagnostics, ["Extra telemetry module 1 failed while processing a span."]);
});

for (const which of ["forceFlush", "shutdown"]) {
  test(`Extra modules: a ${which} that never settles is bounded and the error flush still runs`, async (t) => {
    const diagnostics = [];
    t.mock.method(console, "error", (...args) => diagnostics.push(args.join(" ")));
    stubFetch(t);
    const path = moduleFile(t, `export default () => ({ onStart() {}, onEnd() {},
  forceFlush() { return ${which === "forceFlush" ? "new Promise(() => {})" : "Promise.resolve()"}; },
  shutdown() { return ${which === "shutdown" ? "new Promise(() => {})" : "Promise.resolve()"}; } });`);
    const spanProcessors = await loadExtraSpanProcessors({ MCP_OTEL_EXTRA_MODULES: path }, 200);
    const fixture = await telemetryApp(t, { rate: 1, spanProcessors });
    await fixture.call();
    const log = [];
    const stop = createStopHandler(async () => {}, fixture.telemetry, { flush: async () => { log.push("sentry"); return true; } });
    assert.equal(await within(stop(), 3_000), "settled");
    assert.deepEqual(log, ["sentry"]);
    assert.deepEqual(diagnostics, [which === "forceFlush" ? "Extra telemetry module 1 flush shutdown failed." : "Extra telemetry module 1 shutdown failed."]);
  });
}

test("Extra modules: a factory that never resolves is skipped after the timeout", async (t) => {
  const diagnostics = [];
  t.mock.method(console, "error", (...args) => diagnostics.push(args.join(" ")));
  const path = moduleFile(t, "export function createSpanProcessors() { return new Promise(() => {}); }");
  let processors;
  const loading = loadExtraSpanProcessors({ MCP_OTEL_EXTRA_MODULES: path }, 200).then((value) => { processors = value; });
  assert.equal(await within(loading, 3_000), "settled");
  assert.deepEqual(processors, []);
  assert.deepEqual(diagnostics, ["Extra telemetry module 1 could not be loaded; continuing without it."]);
});

test("Extra modules: a call still running when the HTTP drain ends reaches the processor before its flush", async (t) => {
  const log = globalThis.extraLog = [];
  t.after(() => { delete globalThis.extraLog; });
  stubFetch(t, (request) => new Promise((_, reject) => request.signal.addEventListener("abort", () => reject(request.signal.reason))));
  const path = moduleFile(t, `let down = false;
export default () => ({
  onStart() {},
  onEnd(span) { if (span.attributes["mcp.method.name"] === "tools/call") globalThis.extraLog.push(down ? "end after shutdown" : "end"); },
  async forceFlush() { globalThis.extraLog.push("flush"); },
  async shutdown() { down = true; globalThis.extraLog.push("shutdown"); },
});`);
  const fixture = await telemetryApp(t, { rate: 0, extraModules: true, env: { MCP_OTEL_EXTRA_MODULES: path }, timeoutMs: 60_000 });
  const server = await startHttpServer(fixture.app, { port: 0, host: "127.0.0.1", graceMs: 200 });
  const token = await new SignJWT({ api_key: "test-key", scope: "api" }).setProtectedHeader({ alg: "HS256" }).setSubject("test-client")
    .setIssuer("http://localhost").setAudience("http://localhost").setExpirationTime("1h")
    .sign(new TextEncoder().encode("test-secret-for-mcp-telemetry"));
  const pending = request({ host: "127.0.0.1", port: server.server.address().port, path: "/mcp", method: "POST", headers: {
    host: "localhost", authorization: `Bearer ${token}`, "content-type": "application/json",
    accept: "application/json, text/event-stream", "mcp-protocol-version": "2025-06-18",
  } });
  pending.on("error", () => {});
  pending.on("response", (response) => response.resume());
  pending.end(JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "enrichlayer_contact_validate", arguments: { email: "test@example.com" } } }));
  await delay(300);
  const stop = createStopHandler(server.shutdown, fixture.telemetry, { flush: async () => { log.push("sentry"); return true; } });
  await stop();
  await delay(300);
  assert.deepEqual(log, ["end", "flush", "shutdown", "sentry"]);
});

test("Extra modules: shutdown waits for a stuck call only up to its bound", async (t) => {
  const diagnostics = [];
  t.mock.method(console, "error", (...args) => diagnostics.push(args.join(" ")));
  stubFetch(t, () => new Promise(() => {}));
  const fixture = await telemetryApp(t, { rate: 0, toolCallDrainMs: 200, timeoutMs: 60_000 });
  void fixture.call().catch(() => {});
  await delay(100);
  assert.equal(await within(fixture.telemetry.shutdown(), 3_000), "settled");
  assert.deepEqual(diagnostics, ["Open tool calls shutdown failed."]);
});

test("Extra modules: a thenable returned by any span callback gets a rejection handler that reports once", async (t) => {
  const diagnostics = [];
  t.mock.method(console, "error", (...args) => diagnostics.push(args.join(" ")));
  const handled = [];
  const rejecting = (name) => () => ({ then(resolve, reject) { handled.push(name); reject(new Error(`${name} failed`)); } });
  const guarded = guardedSpanProcessor({
    onStart: rejecting("onStart"), onEnding: rejecting("onEnding"), onEnd: rejecting("onEnd"),
    forceFlush: async () => {}, shutdown: async () => {},
  }, "Extra telemetry module 1");
  guarded.onStart({}, undefined);
  guarded.onEnding({});
  guarded.onEnd({});
  await delay(10);
  assert.deepEqual(handled, ["onStart", "onEnding", "onEnd"]);
  assert.deepEqual(diagnostics, ["Extra telemetry module 1 failed while processing a span."]);
});
