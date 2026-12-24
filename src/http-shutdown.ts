import type { ErrorReporter } from "./sentry.js";
import type { HttpTelemetry } from "./telemetry-types.js";

/**
 * Container runtimes default to a 10 s stop timeout before SIGKILL, so the whole
 * shutdown is held to one deadline below that. Requests in flight get the HTTP drain;
 * tool-call spans, the OTLP flush (`telemetry.ts`) and the Sentry flush (`sentry.ts`)
 * have their own smaller budgets inside the same deadline.
 */
export const HTTP_DRAIN_MS = 4_000;
/** After this, the process exits whatever is still pending. */
export const SHUTDOWN_DEADLINE_MS = 8_500;

/** Error details can contain request URLs, so shutdown diagnostics use fixed names. */
export async function settleShutdown(steps: readonly { name: string; run: () => unknown }[]): Promise<void> {
  const results = await Promise.allSettled(steps.map((step) => Promise.resolve().then(step.run)));
  results.forEach((result, index) => {
    if (result.status === "rejected") console.error(`${steps[index].name} shutdown failed.`);
  });
}

/** Rejects after `ms`; the timer is cleared as soon as `run` settles, so it never holds the process. */
export function withTimeout<T>(run: () => T | PromiseLike<T>, ms: number): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  return Promise.race([
    Promise.resolve().then(run),
    new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error("timed out")), ms); }),
  ]).finally(() => clearTimeout(timer));
}

export function createStopHandler(
  shutdown: () => Promise<void>,
  telemetry: Pick<HttpTelemetry, "shutdown"> | undefined,
  sentry: Pick<ErrorReporter, "flush">,
): () => Promise<void> {
  let stopping: Promise<void> | undefined;
  return () => (stopping ??= (async () => {
    await settleShutdown([{ name: "HTTP server", run: shutdown }]);
    await settleShutdown([{ name: "Telemetry", run: () => telemetry?.shutdown() }]);
    await settleShutdown([{ name: "Sentry", run: () => sentry.flush() }]);
  })());
}

/**
 * Returns a signal handler: the first signal runs `stop` and exits 0 once it settles,
 * or 1 if `deadlineMs` passes first. Any further signal exits 1 at once.
 */
export function exitAfterStop(
  stop: () => Promise<void>,
  options: { deadlineMs?: number; exit?: (code: number) => void } = {},
): () => void {
  const exit = options.exit ?? ((code: number) => process.exit(code));
  let exited = false;
  const exitOnce = (code: number) => {
    if (exited) return;
    exited = true;
    exit(code);
  };
  let timer: NodeJS.Timeout | undefined;
  return () => {
    if (timer) {
      clearTimeout(timer);
      exitOnce(1);
      return;
    }
    timer = setTimeout(() => {
      console.error(`Shutdown did not finish within ${options.deadlineMs ?? SHUTDOWN_DEADLINE_MS} ms; exiting.`);
      exitOnce(1);
    }, options.deadlineMs ?? SHUTDOWN_DEADLINE_MS);
    void stop().then(() => 0, () => 1).then((code) => {
      clearTimeout(timer);
      exitOnce(code);
    });
  };
}
