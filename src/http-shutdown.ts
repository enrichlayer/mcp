import type { ErrorReporter } from "./sentry.js";
import type { HttpTelemetry } from "./telemetry-types.js";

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
