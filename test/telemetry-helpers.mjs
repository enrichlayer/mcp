import { context, propagation, trace } from "@opentelemetry/api";
import { InMemorySpanExporter } from "@opentelemetry/sdk-trace-base";
import { AggregationTemporality, InMemoryMetricExporter, PeriodicExportingMetricReader } from "@opentelemetry/sdk-metrics";
import * as Sentry from "@sentry/node";
import { SignJWT } from "jose";
import { channel } from "node:diagnostics_channel";
import { createHttpApp } from "../build/http-app.js";
import { createTelemetry, startTelemetry } from "../build/telemetry.js";

export const BASE_URL = "http://localhost";
const SECRET = "test-secret-for-mcp-telemetry";
export const PREFIX = "enrichlayer.tool_call.";
export const TRACE_ID = "1234567890abcdef1234567890abcdef";
export const SPAN_ID = "1234567890abcdef";
export const TRACEPARENT = `00-${TRACE_ID}-${SPAN_ID}-01`;

export async function telemetryApp(t, options = {}) {
  const exporter = new InMemorySpanExporter();
  const metrics = new InMemoryMetricExporter(AggregationTemporality.CUMULATIVE);
  const reader = new PeriodicExportingMetricReader({ exporter: metrics, exportIntervalMillis: 60_000 });
  const telemetryOptions = {
    env: { MCP_TRACE_SAMPLE_RATE: String(options.rate ?? 1), ...options.env },
    traceExporter: exporter,
    metricReaders: [reader],
    spanProcessors: options.spanProcessors,
    sentry: options.sentry,
    toolCallDrainMs: options.toolCallDrainMs,
  };
  // The hosted entry loads extra modules from the environment; other tests pass processors directly.
  const telemetry = options.extraModules ? await startTelemetry(telemetryOptions) : createTelemetry(telemetryOptions);
  const app = createHttpApp({
    baseUrl: BASE_URL, jwtSecret: SECRET, apiBaseUrl: options.apiUrl ?? "http://localhost",
    write: () => {}, telemetry,
    timeoutMs: options.timeoutMs ?? 2_000,
    retryDelaysMs: options.retryDelaysMs ?? [],
    onError: options.onError ?? ((error) => telemetry.reporter.capture(error)),
  });
  t.after(async () => {
    await app.close();
    await telemetry.shutdown();
    await Sentry.close();
    trace.disable(); context.disable(); propagation.disable();
  });
  const token = await new SignJWT({ api_key: "test-key", scope: "api" })
    .setProtectedHeader({ alg: "HS256" }).setSubject("test-client")
    .setIssuer(BASE_URL).setAudience(BASE_URL).setExpirationTime("1h")
    .sign(new TextEncoder().encode(SECRET));
  const call = async ({ name = "enrichlayer_contact_validate", args = { email: "test@example.com" }, meta, path = "/mcp", headers = {} } = {}) => {
    const response = await app.fetch(new Request(`${BASE_URL}${path}`, {
      method: "POST",
      headers: {
        host: "localhost", authorization: `Bearer ${token}`, "content-type": "application/json",
        accept: "application/json, text/event-stream", "mcp-protocol-version": "2025-06-18",
        "user-agent": "codex", ...headers,
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args, _meta: meta } }),
    }));
    const text = await response.text();
    const data = text.split("\n").filter((line) => line.startsWith("data: ")).at(-1);
    if (!data) throw new Error(`MCP did not return a result: ${text}`);
    return JSON.parse(data.slice(6));
  };
  const spans = async () => { await telemetry.provider.forceFlush(); return exporter.getFinishedSpans(); };
  return { app, call, telemetry, exporter, spans, metrics, reader };
}

export function stubFetch(t, respond = () => ({})) {
  const requests = [];
  t.mock.method(globalThis, "fetch", async (url, init) => {
    const request = { url: String(url), headers: new Headers(init.headers), signal: init.signal };
    requests.push(request);
    const reply = await respond(request, requests.length);
    return Response.json(reply.body ?? { emailStatus: "valid" }, {
      status: reply.status ?? 200,
      headers: { "x-enrichlayer-credit-cost": "2", "x-request-id": `request-${requests.length}`, ...reply.headers },
    });
  });
  return requests;
}

export function toolSpans(spans) {
  return spans.filter((span) => span.attributes["mcp.method.name"] === "tools/call");
}

export function undiciHeaders(request) {
  const url = new URL(request.url);
  const headers = Object.fromEntries(request.headers);
  const outgoing = {
    origin: url.origin, path: url.pathname + url.search, method: "GET",
    headers: [...request.headers].flat(), addHeader(name, value) { headers[name] = value; },
  };
  channel("undici:request:create").publish({ request: outgoing });
  channel("undici:request:headers").publish({ request: outgoing, response: { statusCode: 200, headers: [] } });
  channel("undici:request:trailers").publish({ request: outgoing });
  return headers;
}

export function spanRecords(spans) {
  return spans.map((span) => ({
    name: span.name, attributes: span.attributes, events: span.events,
    traceState: span.spanContext().traceState?.serialize(),
    parentTraceState: span.parentSpanContext?.traceState?.serialize(),
    links: span.links.map((link) => ({ ...link, context: { ...link.context, traceState: link.context.traceState?.serialize() } })),
  }));
}
