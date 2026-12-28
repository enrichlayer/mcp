import { isAbsolute, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import type { SpanProcessor } from "@opentelemetry/sdk-trace-base";
import { VERSION } from "./config.js";
import { settleShutdown, withTimeout } from "./http-shutdown.js";

/** Comma-separated module specifiers whose span processors join the hosted server's tracer provider. */
export const EXTRA_MODULES_VARIABLE = "MCP_OTEL_EXTRA_MODULES";

/** Upper bound for loading one extra module and for each processor's forceFlush() and shutdown(). */
export const EXTRA_MODULE_TIMEOUT_MS = 5_000;

/** Passed to each extra module's factory. */
export interface ExtraModuleContext {
  serviceName: string;
  serviceVersion: string;
}

function specifiers(value: string | undefined): string[] {
  return (value ?? "").split(",").map((specifier) => specifier.trim()).filter(Boolean);
}

/** Paths resolve from the working directory; anything else is a package name. */
function importTarget(specifier: string): string {
  return specifier.startsWith(".") || isAbsolute(specifier) ? pathToFileURL(resolve(specifier)).href : specifier;
}

function isSpanProcessor(value: unknown): value is SpanProcessor {
  const candidate = value as Partial<SpanProcessor> | null | undefined;
  return typeof candidate?.onStart === "function" && typeof candidate.onEnd === "function"
    && typeof candidate.forceFlush === "function" && typeof candidate.shutdown === "function";
}

/** A failing extra processor never fails a tool call, another processor or the error flush. */
export function guardedSpanProcessor(processor: SpanProcessor, label: string, timeoutMs = EXTRA_MODULE_TIMEOUT_MS): SpanProcessor {
  let reported = false;
  const report = () => {
    if (!reported) console.error(`${label} failed while processing a span.`);
    reported = true;
  };
  // Span callbacks are typed as synchronous, but an async one must not become an unhandled rejection.
  const safely = (run: () => unknown) => {
    try {
      const result = run();
      if (typeof (result as PromiseLike<unknown> | undefined)?.then === "function") Promise.resolve(result).catch(report);
    } catch { report(); }
  };
  const flush = () => settleShutdown([{ name: `${label} flush`, run: () => withTimeout(() => processor.forceFlush(), timeoutMs) }]);
  return {
    onStart: (span, parentContext) => safely(() => processor.onStart(span, parentContext)),
    onEnding: (span) => safely(() => processor.onEnding?.(span)),
    onEnd: (span) => safely(() => processor.onEnd(span)),
    forceFlush: flush,
    shutdown: async () => {
      await flush();
      await settleShutdown([{ name: label, run: () => withTimeout(() => processor.shutdown(), timeoutMs) }]);
    },
  };
}

/**
 * Each module exports `createSpanProcessors(context)` or a default function returning one span
 * processor or an array of them. A module that cannot be loaded within the timeout is skipped with one
 * diagnostic line.
 */
export async function loadExtraSpanProcessors(env: NodeJS.ProcessEnv = process.env, timeoutMs = EXTRA_MODULE_TIMEOUT_MS): Promise<SpanProcessor[]> {
  const loaded: SpanProcessor[] = [];
  for (const [index, specifier] of specifiers(env[EXTRA_MODULES_VARIABLE]).entries()) {
    const label = `Extra telemetry module ${index + 1}`;
    try {
      const processors = await withTimeout(async () => {
        const module = await import(importTarget(specifier)) as { createSpanProcessors?: unknown; default?: unknown };
        const factory = typeof module.createSpanProcessors === "function" ? module.createSpanProcessors : module.default;
        if (typeof factory !== "function") throw new TypeError("no factory");
        const context: ExtraModuleContext = { serviceName: "enrichlayer-mcp-v3", serviceVersion: VERSION };
        const created: unknown = await factory(context);
        return Array.isArray(created) ? created : [created];
      }, timeoutMs);
      if (!processors.length || !processors.every(isSpanProcessor)) throw new TypeError("no span processor");
      loaded.push(...processors.map((processor, position) =>
        guardedSpanProcessor(processor, processors.length > 1 ? `${label}.${position + 1}` : label, timeoutMs)));
    } catch {
      // Specifiers and import errors can carry paths or URLs, so the diagnostic is fixed text.
      console.error(`${label} could not be loaded; continuing without it.`);
    }
  }
  return loaded;
}
