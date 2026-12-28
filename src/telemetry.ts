import { context, createContextKey, ROOT_CONTEXT, SpanKind, SpanStatusCode, trace, TraceFlags, type Attributes, type Link, type SpanStatus } from "@opentelemetry/api";
import { CompositePropagator, W3CTraceContextPropagator } from "@opentelemetry/core";
import { OTLPTraceExporter } from "@opentelemetry/exporter-trace-otlp-grpc";
import { OTLPMetricExporter } from "@opentelemetry/exporter-metrics-otlp-grpc";
import { UndiciInstrumentation } from "@opentelemetry/instrumentation-undici";
import { resourceFromAttributes } from "@opentelemetry/resources";
import { MeterProvider, PeriodicExportingMetricReader, type IMetricReader } from "@opentelemetry/sdk-metrics";
import { BatchSpanProcessor, SamplingDecision, type ReadableSpan, type Sampler, type Span, type SpanExporter, type SpanProcessor } from "@opentelemetry/sdk-trace-base";
import { NodeTracerProvider } from "@opentelemetry/sdk-trace-node";
import { ATTR_ERROR_TYPE, ATTR_SERVICE_NAME, ATTR_SERVICE_VERSION } from "@opentelemetry/semantic-conventions";
import { ATTR_GEN_AI_TOOL_NAME } from "@opentelemetry/semantic-conventions/incubating";
import * as Sentry from "@sentry/node";
import { SentryPropagator, SentrySampler, SentrySpanProcessor } from "@sentry/opentelemetry";
import { failure } from "./call-log.js";
import { V3ApiError, V3InterruptedError } from "./client.js";
import { VERSION } from "./config.js";
import { settleShutdown, withTimeout } from "./http-shutdown.js";
import { addLookupInputs, lookupInputs, scrub, scrubUrl, withLookupInputs, type LookupInputs } from "./redaction.js";
import { initSentry, type ErrorReporter, type SentryOptions } from "./sentry.js";
import { loadExtraSpanProcessors } from "./telemetry-extensions.js";
import type { HttpTelemetry } from "./telemetry-types.js";
import { TOOL_NAMES } from "./tools/definitions.js";

const METHOD = "mcp.method.name";
const ENTRY = "enrichlayer.tool_call.entry";
const PREFIX = "enrichlayer.tool_call.";
const PRODUCT_ATTRIBUTES = [METHOD, ATTR_GEN_AI_TOOL_NAME, ATTR_ERROR_TYPE, ENTRY,
  ...["integration", "integration_version", "tool", "client", "status_class", "request_ids"].map((name) => PREFIX + name)];
const REQUEST = createContextKey("mcp request");
const RECORD = createContextKey("mcp tool call");
const traceContext = new W3CTraceContextPropagator();
const getter = { keys: (carrier: Record<string, string>) => Object.keys(carrier), get: (carrier: Record<string, string>, key: string) => carrier[key] };

interface RequestInfo {
  entry: "/mcp" | "/v3/mcp";
  clientName?: string;
  links: Link[];
}

interface CallRecord {
  requestIds: string[];
  cost: number;
  knownCost: boolean;
  error?: unknown;
}

export interface TelemetryOptions {
  env?: NodeJS.ProcessEnv;
  sentry?: Omit<SentryOptions, "release" | "telemetry" | "sampleRate">;
  traceExporter?: SpanExporter;
  metricReaders?: IMetricReader[];
  spanProcessors?: SpanProcessor[];
  /** How long shutdown waits for tool calls still running to end their spans. */
  toolCallDrainMs?: number;
  /** How long shutdown waits for each OTLP provider to flush and close. */
  otlpShutdownMs?: number;
}

/** Calls cut off by the HTTP drain end within this time once their requests are closed. */
export const TOOL_CALL_DRAIN_MS = 1_000;
/** The trace and metric exporters flush in parallel within this time; each export call is held to it too. */
export const OTLP_SHUTDOWN_MS = 2_000;

export function traceSampleRate(value: string | undefined): number {
  const rate = value === undefined ? 0.1 : Number(value);
  if ((value !== undefined && !value.trim()) || !Number.isFinite(rate) || rate < 0 || rate > 1) {
    throw new Error("MCP_TRACE_SAMPLE_RATE must be a number between 0 and 1.");
  }
  return rate;
}

function incomingLinks(carrier: Record<string, string>): Link[] {
  const incoming = trace.getSpanContext(traceContext.extract(ROOT_CONTEXT, carrier, getter));
  return incoming ? [{ context: incoming }] : [];
}

const KNOWN_CLIENTS = new Map([
  ...["claude", "claude-code", "claude-desktop", "codex", "cursor", "vscode", "windsurf", "antigravity"].map((name) => [name, name] as const),
  ["claude-ai", "claude"],
  ["anthropic", "claude"],
  ["codex-mcp-client", "codex"],
  ["visual-studio-code", "vscode"],
]);

/** Matches the name before the version: `claude-code/2.1.0 (cli)` is `claude-code`. */
export function knownClient(name: string | undefined): string {
  return KNOWN_CLIENTS.get(name?.split("/", 1)[0].trim().toLowerCase() ?? "") ?? "other";
}

/** Keep the call record at every rate; exporters still receive sampled spans only. */
export class ToolCallSampler implements Sampler {
  constructor(private readonly delegate: Sampler) {}
  shouldSample(...args: Parameters<Sampler["shouldSample"]>): ReturnType<Sampler["shouldSample"]> {
    const result = this.delegate.shouldSample(...args);
    const [, , , kind, attributes] = args;
    return kind === SpanKind.SERVER && attributes[METHOD] === "tools/call" && result.decision === SamplingDecision.NOT_RECORD
      ? { ...result, decision: SamplingDecision.RECORD } : result;
  }
  toString(): string { return `ToolCallSampler(${this.delegate.toString()})`; }
}

/** Runs before Sentry's lifecycle hooks and before any span export. */
export class RedactingSpanProcessor implements SpanProcessor {
  private readonly values = new WeakMap<ReadableSpan, LookupInputs>();
  private redact(span: ReadableSpan): void {
    const values = this.values.get(span) ?? lookupInputs();
    const mutable = span as unknown as { name: string; status: SpanStatus };
    const productName = `tools/call ${span.attributes[ATTR_GEN_AI_TOOL_NAME]}`;
    if (span.kind !== SpanKind.SERVER || span.name !== productName) mutable.name = String(scrub(span.name, 0, values));
    const attributes = scrub(span.attributes, 0, values, "lookup") as Attributes;
    // Product vocabulary and API response IDs are independent of lookup arguments.
    for (const key of PRODUCT_ATTRIBUTES) if (span.attributes[key] !== undefined) attributes[key] = span.attributes[key];
    for (const key of Object.keys(span.attributes)) delete span.attributes[key];
    Object.assign(span.attributes, attributes);
    for (const event of span.events) {
      event.name = String(scrub(event.name, 0, values));
      if (event.attributes) event.attributes = scrub(event.attributes, 0, values, "lookup") as Attributes;
    }
    const spanContext = span.spanContext();
    let state = spanContext.traceState;
    for (const member of state?.serialize().split(",") ?? []) {
      const separator = member.indexOf("=");
      const key = member.slice(0, separator);
      const value = member.slice(separator + 1);
      if (key === "sentry.url") state = state!.set(key, String(scrub(scrubUrl(value), 0, values)));
      else if (scrub(value, 0, values) !== value) state = state!.unset(key);
    }
    spanContext.traceState = state;
    for (const link of span.links) {
      if (link.attributes) link.attributes = scrub(link.attributes, 0, values, "lookup") as Attributes;
      // A caller can put arbitrary text in tracestate; only the link's ids are needed.
      delete link.context.traceState;
    }
    if (span.status.message) mutable.status = { code: span.status.code };
  }
  onStart(span: Span): void { this.values.set(span, lookupInputs()); this.redact(span); }
  onEnding(span: Span): void { this.redact(span); }
  onEnd(span: ReadableSpan): void { this.redact(span); }
  async forceFlush(): Promise<void> {}
  async shutdown(): Promise<void> {}
}

function sampledOnly(processor: SpanProcessor): SpanProcessor {
  const sampled = (span: ReadableSpan) => Boolean(span.spanContext().traceFlags & TraceFlags.SAMPLED);
  return {
    onStart: (span, parent) => { if (sampled(span)) processor.onStart(span, parent); },
    onEnding: (span) => { if (sampled(span)) processor.onEnding?.(span); },
    onEnd: (span) => { if (sampled(span)) processor.onEnd(span); },
    forceFlush: () => processor.forceFlush(),
    shutdown: () => processor.shutdown(),
  };
}

/** The hosted entry: extra modules named in the environment add span processors after redaction. */
export async function startTelemetry(options: Omit<TelemetryOptions, "spanProcessors"> = {}): Promise<ReturnType<typeof createTelemetry>> {
  return createTelemetry({ ...options, spanProcessors: await loadExtraSpanProcessors(options.env ?? process.env) });
}

export function createTelemetry(options: TelemetryOptions = {}): HttpTelemetry & {
  reporter: ErrorReporter;
  provider: NodeTracerProvider;
  meterProvider: MeterProvider;
} {
  const env = options.env ?? process.env;
  const sampleRate = traceSampleRate(env.MCP_TRACE_SAMPLE_RATE);
  const reporter = initSentry({ ...options.sentry, release: VERSION, telemetry: true, sampleRate });
  const client = Sentry.getClient()!;
  const resource = resourceFromAttributes({ [ATTR_SERVICE_NAME]: "enrichlayer-mcp-v3", [ATTR_SERVICE_VERSION]: VERSION });
  const metricEndpoint = env.OTEL_EXPORTER_OTLP_METRICS_ENDPOINT || env.OTEL_EXPORTER_OTLP_ENDPOINT;
  const readers = options.metricReaders ?? (metricEndpoint ? [new PeriodicExportingMetricReader({
    exporter: new OTLPMetricExporter({ url: metricEndpoint, timeoutMillis: OTLP_SHUTDOWN_MS }),
    exportTimeoutMillis: OTLP_SHUTDOWN_MS,
  })] : []);
  const meterProvider = new MeterProvider({ resource, readers });
  const histogram = meterProvider.getMeter("enrichlayer-mcp-v3", VERSION).createHistogram("mcp.server.operation.duration", {
    unit: "s", description: "Duration of an MCP tool call",
  });
  const durationProcessor: SpanProcessor = {
    onStart: () => {},
    onEnd: (span) => {
      if (span.kind !== SpanKind.SERVER || span.attributes[METHOD] !== "tools/call") return;
      const labels: Attributes = {
        [METHOD]: span.attributes[METHOD],
        [ATTR_GEN_AI_TOOL_NAME]: span.attributes[ATTR_GEN_AI_TOOL_NAME],
        [ENTRY]: span.attributes[ENTRY],
      };
      if (span.attributes[ATTR_ERROR_TYPE]) labels[ATTR_ERROR_TYPE] = span.attributes[ATTR_ERROR_TYPE];
      histogram.record(span.duration[0] + span.duration[1] / 1e9, labels, ROOT_CONTEXT);
    },
    forceFlush: async () => {}, shutdown: async () => {},
  };
  const provider = new NodeTracerProvider({
    resource,
    sampler: new ToolCallSampler(new SentrySampler(client)),
    spanProcessors: [
      new RedactingSpanProcessor(),
      sampledOnly(new SentrySpanProcessor({ client })),
      new BatchSpanProcessor(options.traceExporter ?? new OTLPTraceExporter({
        url: env.OTEL_EXPORTER_OTLP_TRACES_ENDPOINT || env.OTEL_EXPORTER_OTLP_ENDPOINT,
        timeoutMillis: OTLP_SHUTDOWN_MS,
      }), { exportTimeoutMillis: OTLP_SHUTDOWN_MS }),
      durationProcessor,
      ...options.spanProcessors ?? [],
    ],
  });
  const contextManager = new Sentry.SentryContextManager();
  provider.register({
    contextManager,
    propagator: new CompositePropagator({ propagators: [traceContext, new SentryPropagator()] }),
  });
  const instrumentation = new UndiciInstrumentation({
    requireParentforSpans: true,
    ignoreRequestHook: () => !context.active().getValue(RECORD),
    startSpanHook: (request) => ({ "url.full": scrubUrl(`${request.origin}${request.path}`), "url.query": "[REDACTED]" }),
  });
  instrumentation.setTracerProvider(provider);
  instrumentation.enable();
  const tracer = provider.getTracer("enrichlayer-mcp-v3", VERSION);
  // Every processor, including extra ones, must see a call's span before the provider shuts down.
  const openCalls = new Set<Promise<unknown>>();

  return {
    reporter, provider, meterProvider,
    request(request, run) {
      const pathname = new URL(request.url).pathname;
      const info: RequestInfo = {
        entry: pathname === "/mcp" ? "/mcp" : "/v3/mcp",
        clientName: request.headers.get("user-agent") ?? undefined,
        links: incomingLinks(Object.fromEntries(request.headers)),
      };
      return context.with(ROOT_CONTEXT.setValue(REQUEST, info), run);
    },
    tool(name, params, clientName, run) {
      const info = context.active().getValue(REQUEST) as RequestInfo | undefined;
      const requestParams = params as { _meta?: Record<string, unknown>; arguments?: unknown };
      const meta = requestParams._meta ?? {};
      const links = [...info?.links ?? [], ...incomingLinks(Object.fromEntries(
        Object.entries(meta).filter((entry): entry is [string, string] => typeof entry[1] === "string"),
      ))].filter((link, index, all) => all.findIndex((other) => other.context.traceId === link.context.traceId && other.context.spanId === link.context.spanId) === index);
      const tool = TOOL_NAMES.includes(name) ? name : "other";
      const record: CallRecord = { requestIds: [], cost: 0, knownCost: true };
      const root = ROOT_CONTEXT.setValue(RECORD, record);
      const call = withLookupInputs(requestParams.arguments, () => Sentry.withIsolationScope(() => tracer.startActiveSpan(`tools/call ${tool}`, {
        kind: SpanKind.SERVER, links,
        attributes: {
          [METHOD]: "tools/call", [ATTR_GEN_AI_TOOL_NAME]: tool,
          [PREFIX + "integration"]: "mcp", [PREFIX + "integration_version"]: VERSION,
          [PREFIX + "tool"]: tool, [PREFIX + "client"]: knownClient(clientName ?? info?.clientName),
          [ENTRY]: info?.entry ?? "/v3/mcp",
        },
      }, root, async (span) => {
        const started = performance.now();
        let statusClass = "ok";
        let errorType: string | undefined;
        const failed = (error: unknown) => {
          const { status } = failure(error);
          errorType = typeof status === "number" ? status >= 500 ? "5xx" : status >= 400 ? "4xx" : "error" : status;
          statusClass = errorType === "network" || errorType === "exchange" ? "error" : errorType;
        };
        try {
          const result = await run();
          if (result.isError) {
            if (record.error) failed(record.error);
            else { statusClass = "4xx"; errorType = "error"; }
          }
          return result;
        } catch (error) {
          failed(error);
          throw error;
        } finally {
          span.setAttributes({
            [PREFIX + "status_class"]: statusClass,
            [PREFIX + "duration_ms"]: Math.trunc(performance.now() - started),
            [PREFIX + "request_ids"]: record.requestIds,
          });
          if (record.knownCost) span.setAttribute(PREFIX + "credit_cost", Math.trunc(record.cost));
          if (errorType) { span.setAttribute(ATTR_ERROR_TYPE, errorType); span.setStatus({ code: SpanStatusCode.ERROR }); }
          span.end();
          // The API client's timeout keeps this record after the call; the error holds the API's whole answer.
          record.error = undefined;
        }
      })));
      const settled: Promise<unknown> = call.then(() => {}, () => {}).finally(() => openCalls.delete(settled));
      openCalls.add(settled);
      return call;
    },
    response(response) {
      const record = context.active().getValue(RECORD) as CallRecord | undefined;
      if (!record) return;
      if (response.requestId) record.requestIds.push(response.requestId);
      if (response.creditCost === null) record.knownCost = false;
      else record.cost += response.creditCost;
    },
    calls(call) {
      return async (request) => {
        const record = context.active().getValue(RECORD) as CallRecord | undefined;
        addLookupInputs(request.params);
        try { return await call(request); }
        catch (error) {
          if (record) {
            record.error = error;
            if (!(error instanceof V3ApiError || error instanceof V3InterruptedError)) record.knownCost = false;
          }
          throw error;
        }
      };
    },
    async shutdown() {
      const otlpShutdownMs = options.otlpShutdownMs ?? OTLP_SHUTDOWN_MS;
      await settleShutdown([{ name: "Open tool calls", run: () => withTimeout(() => Promise.all(openCalls), options.toolCallDrainMs ?? TOOL_CALL_DRAIN_MS) }]);
      await settleShutdown([{ name: "Fetch instrumentation", run: () => instrumentation.disable() }]);
      await settleShutdown([
        { name: "OTLP trace exporter", run: () => withTimeout(() => provider.shutdown(), otlpShutdownMs) },
        { name: "OTLP metric exporter", run: () => withTimeout(() => meterProvider.shutdown(), otlpShutdownMs) },
      ]);
      await settleShutdown([{ name: "Trace context", run: () => contextManager.disable() }]);
    },
  };
}
