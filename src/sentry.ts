import * as Sentry from "@sentry/node";
import { TokenExchangeError } from "./auth/exchange.js";
import { V3ApiError, V3TimeoutError } from "./client.js";
import { lookupInputs, noInputs, scrub } from "./redaction.js";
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

/** An event for a call whose inputs are not known: only what the SDK and this server write themselves. */
function withoutText({ event_id, timestamp, platform, level, release, environment, server_name, sdk, contexts, exception }: Sentry.ErrorEvent): Sentry.ErrorEvent {
  return {
    type: undefined, event_id, timestamp, platform, level, release, environment, server_name, sdk,
    contexts: { trace: contexts?.trace, runtime: contexts?.runtime },
    exception: { values: exception?.values?.map(({ type, stacktrace }) => ({ type, value: "[REDACTED]", stacktrace })) },
  };
}

function scrubEvent(event: Sentry.ErrorEvent, { originalException: error }: Sentry.EventHint): Sentry.ErrorEvent {
  // The SDK reads stack frames from every line after the first, so a longer message would supply its own.
  if (error instanceof Error && error.message.includes("\n")) for (const value of event.exception?.values ?? []) delete value.stacktrace;
  if (lookupInputs().spellings) return scrub(event) as Sentry.ErrorEvent;
  return scrub(withoutText(event), 0, noInputs()) as Sentry.ErrorEvent;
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
    beforeSend: scrubEvent,
  });
  return {
    capture: (error) => {
      Sentry.captureException(error);
    },
    flush: () => Sentry.flush(SENTRY_FLUSH_MS),
  };
}
