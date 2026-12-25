import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createServer } from "node:net";
import { fileURLToPath } from "node:url";
import { context, propagation, trace } from "@opentelemetry/api";
import * as Sentry from "@sentry/node";
import { SignJWT } from "jose";
import { createHttpApp } from "../build/http-app.js";
import { startHttpServer } from "../build/http-server.js";
import { createStopHandler, exitAfterStop, HTTP_DRAIN_MS, SHUTDOWN_DEADLINE_MS } from "../build/http-shutdown.js";
import { SENTRY_FLUSH_MS } from "../build/sentry.js";
import { createTelemetry, OTLP_SHUTDOWN_MS, TOOL_CALL_DRAIN_MS } from "../build/telemetry.js";
import { headers, startApi } from "./helpers.mjs";

const SECRET = "test-secret-for-the-shutdown-budget";
const BASE_URL = "https://connector.example.com";
const HTTP_ENTRY = fileURLToPath(new URL("../build/http.js", import.meta.url));
/** Docker and Podman send SIGKILL this long after SIGTERM unless told otherwise. */
const CONTAINER_STOP_GRACE_MS = 30_000;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** Records exit codes in place of `process.exit` and resolves on the first one. */
function exitRecorder() {
  const codes = [];
  let resolveFirst;
  const first = new Promise((resolve) => (resolveFirst = resolve));
  return { codes, first, exit: (code) => { codes.push(code); resolveFirst(code); } };
}

/** Waits for the first exit or `ms`, whichever comes first, so a missing exit fails an assertion rather than hanging. */
async function firstExitWithin(recorder, ms) {
  const started = Date.now();
  await Promise.race([recorder.first, sleep(ms)]);
  return Date.now() - started;
}

function signToken() {
  return new SignJWT({ api_key: "test-key-from-token", scope: "api" })
    .setProtectedHeader({ alg: "HS256" })
    .setSubject("client-1").setIssuer(BASE_URL).setAudience(BASE_URL)
    .setIssuedAt().setExpirationTime("1h")
    .sign(new TextEncoder().encode(SECRET));
}

function callTool(url, token) {
  return fetch(`${url}/v3/mcp`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      "mcp-protocol-version": "2025-06-18",
      authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "enrichlayer_contact_validate", arguments: { email: "jane@example.com" } } }),
  }).then((response) => response.text()).catch(() => null);
}

async function waitFor(condition, timeoutMs = 20_000) {
  const deadline = Date.now() + timeoutMs;
  while (!condition()) {
    if (Date.now() > deadline) throw new Error("condition not met in time");
    await sleep(10);
  }
}

async function freePort() {
  const probe = createServer();
  await new Promise((resolve) => probe.listen(0, "127.0.0.1", resolve));
  const { port } = probe.address();
  await new Promise((resolve) => probe.close(resolve));
  return port;
}

test("Budget: the stage budgets fit the shutdown deadline, which leaves headroom inside a 30 s stop grace", () => {
  const stages = HTTP_DRAIN_MS + TOOL_CALL_DRAIN_MS + OTLP_SHUTDOWN_MS + SENTRY_FLUSH_MS;
  assert.ok(stages <= SHUTDOWN_DEADLINE_MS, `stages take ${stages} ms, the deadline is ${SHUTDOWN_DEADLINE_MS} ms`);
  assert.ok(SHUTDOWN_DEADLINE_MS <= CONTAINER_STOP_GRACE_MS - 1_000, `deadline ${SHUTDOWN_DEADLINE_MS} ms leaves under 1 s before SIGKILL`);
});

test("Budget: a clean shutdown exits 0 once and flushes Sentry once", async () => {
  const calls = [];
  const stop = createStopHandler(
    async () => { calls.push("http"); },
    { shutdown: async () => { calls.push("telemetry"); } },
    { flush: async () => { calls.push("sentry"); return true; } },
  );
  const recorder = exitRecorder();
  const onSignal = exitAfterStop(stop, { deadlineMs: 300, exit: recorder.exit });
  onSignal();
  await firstExitWithin(recorder, 2_000);
  await sleep(400);
  assert.deepEqual(recorder.codes, [0]);
  assert.deepEqual(calls, ["http", "telemetry", "sentry"]);
});

test("Budget: a stuck Sentry flush still exits when the overall deadline passes", async (t) => {
  t.mock.method(console, "error", () => {});
  const stop = createStopHandler(async () => {}, undefined, { flush: () => new Promise(() => {}) });
  const recorder = exitRecorder();
  exitAfterStop(stop, { deadlineMs: 300, exit: recorder.exit })();
  const elapsed = await firstExitWithin(recorder, 3_000);
  assert.deepEqual(recorder.codes, [1]);
  assert.ok(elapsed >= 250 && elapsed < 1_500, `exit took ${elapsed} ms`);
});

test("Budget: a second signal forces the exit before the deadline", async (t) => {
  t.mock.method(console, "error", () => {});
  const recorder = exitRecorder();
  const onSignal = exitAfterStop(() => new Promise(() => {}), { deadlineMs: 300, exit: recorder.exit });
  onSignal();
  onSignal();
  assert.deepEqual(recorder.codes, [1]);
  await sleep(500);
  assert.deepEqual(recorder.codes, [1]);
});

test("Budget: a stuck HTTP request is cut off and the process still exits 0 within the deadline", async (t) => {
  const api = await startApi(() => ({ body: { emailStatus: "valid" }, headers: headers(1, "req-1"), delayMs: 3_000 }));
  t.after(() => api.close());
  const app = createHttpApp({ baseUrl: BASE_URL, jwtSecret: SECRET, apiBaseUrl: api.url, write: () => {}, retryDelaysMs: [0, 0] });
  const { server, shutdown } = await startHttpServer(app, { port: 0, host: "127.0.0.1", graceMs: 200 });
  const call = callTool(`http://127.0.0.1:${server.address().port}`, await signToken());
  await waitFor(() => api.requests.length === 1);

  let flushes = 0;
  const stop = createStopHandler(shutdown, undefined, { flush: async () => { flushes++; return true; } });
  const recorder = exitRecorder();
  exitAfterStop(stop, { deadlineMs: 2_000, exit: recorder.exit })();
  const elapsed = await firstExitWithin(recorder, 4_000);
  await call;

  assert.deepEqual(recorder.codes, [0]);
  assert.equal(flushes, 1);
  assert.ok(elapsed >= 150 && elapsed < 2_000, `exit took ${elapsed} ms`);
});

test("Budget: a stuck OTLP exporter is abandoned, Sentry still flushes once and the process exits 0", async (t) => {
  const diagnostics = [];
  t.mock.method(console, "error", (line) => diagnostics.push(line));
  const stuck = { export: () => {}, shutdown: () => new Promise(() => {}), forceFlush: () => new Promise(() => {}) };
  const telemetry = createTelemetry({
    env: { MCP_TRACE_SAMPLE_RATE: "1" }, traceExporter: stuck, metricReaders: [],
    toolCallDrainMs: 50, otlpShutdownMs: 200,
  });
  t.after(async () => { await Sentry.close(); trace.disable(); context.disable(); propagation.disable(); });

  let flushes = 0;
  const stop = createStopHandler(async () => {}, telemetry, { flush: async () => { flushes++; return true; } });
  const recorder = exitRecorder();
  exitAfterStop(stop, { deadlineMs: 2_000, exit: recorder.exit })();
  const elapsed = await firstExitWithin(recorder, 4_000);

  assert.deepEqual(recorder.codes, [0]);
  assert.equal(flushes, 1);
  assert.ok(elapsed >= 150 && elapsed < 2_000, `exit took ${elapsed} ms`);
  assert.ok(diagnostics.includes("OTLP trace exporter shutdown failed."), JSON.stringify(diagnostics));
});

async function startEntry(t, api) {
  const port = await freePort();
  const child = spawn(process.execPath, [HTTP_ENTRY], {
    env: { PATH: process.env.PATH, PORT: String(port), MCP_BASE_URL: BASE_URL, AUTH_JWT_SECRET: SECRET, ENRICHLAYER_API_BASE_URL: api.url },
    stdio: ["ignore", "pipe", "ignore"],
  });
  t.after(() => child.kill("SIGKILL"));
  let stdout = "";
  child.stdout.on("data", (chunk) => (stdout += chunk));
  await waitFor(() => stdout.includes('"event":"listening"'));
  const exited = new Promise((resolve) => child.once("exit", (code, signal) => resolve({ code, signal, at: Date.now() })));
  callTool(`http://127.0.0.1:${port}`, await signToken());
  await waitFor(() => api.requests.length === 1);
  return { child, exited };
}

test("Budget: the HTTP entry exits 0 after the HTTP drain when a request is stuck", async (t) => {
  const api = await startApi(() => ({ body: { emailStatus: "valid" }, headers: headers(1, "req-1"), delayMs: HTTP_DRAIN_MS + 2_000 }));
  t.after(() => api.close());
  const { child, exited } = await startEntry(t, api);
  const sent = Date.now();
  child.kill("SIGTERM");
  const { code, signal, at } = await exited;
  assert.deepEqual({ code, signal }, { code: 0, signal: null });
  assert.ok(at - sent >= HTTP_DRAIN_MS - 500 && at - sent < SHUTDOWN_DEADLINE_MS, `exit took ${at - sent} ms`);
});

test("Budget: a second SIGTERM makes the HTTP entry exit 1 at once", async (t) => {
  const api = await startApi(() => ({ body: { emailStatus: "valid" }, headers: headers(1, "req-1"), delayMs: HTTP_DRAIN_MS + 2_000 }));
  t.after(() => api.close());
  const { child, exited } = await startEntry(t, api);
  child.kill("SIGTERM");
  await sleep(200);
  const sent = Date.now();
  child.kill("SIGTERM");
  const { code, signal, at } = await exited;
  assert.deepEqual({ code, signal }, { code: 1, signal: null });
  assert.ok(at - sent < 2_000, `exit took ${at - sent} ms`);
});
