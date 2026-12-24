import * as Sentry from "@sentry/node";
import { TokenExchangeError } from "./auth/exchange.js";
import { V3ApiError, V3TimeoutError } from "./client.js";
import { scrub } from "./redaction.js";
export { scrub } from "./redaction.js";

export function isReportable(error: unknown): boolean {
  if (error instanceof V3ApiError) return error.status >= 500;
  if (error instanceof V3TimeoutError) return false;
  if (error instanceof TokenExchangeError) return !error.isGrantRefused;
  return !(error instanceof Error && error.name === "AbortError");
}

/** Sentry's share of the shutdown deadline in `http-shutdown.ts`. */
export const SENTRY_FLUSH_MS = 1_000;

export interface ErrorReporter {
  capture(error: unknown): void;
  flush(): Promise<boolean>;
}

export interface SentryOptions {
  dsn?: string;
  environment?: string;
  release: string;
  sampleRate?: number;
  telemetry?: boolean;
  transport?: Sentry.NodeOptions["transport"];
}

export function initSentry(options: SentryOptions): ErrorReporter {
  if (!options.dsn && !options.telemetry) return { capture: () => {}, flush: async () => true };
  Sentry.init({
    dsn: options.dsn,
    environment: options.environment,
    release: options.release,
    defaultIntegrations: false,
    sendDefaultPii: false,
    tracesSampleRate: options.telemetry ? options.sampleRate ?? 0.1 : 0,
    skipOpenTelemetrySetup: true,
    registerEsmLoaderHooks: false,
    transport: options.transport,
    beforeSend: (event) => scrub(event) as Sentry.ErrorEvent,
  });
  return {
    capture: (error) => {
      Sentry.captureException(error);
    },
    flush: () => Sentry.flush(SENTRY_FLUSH_MS),
  };
}
