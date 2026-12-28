// Only a type is imported here: the OpenTelemetry packages telemetry.js needs are not installed by
// `npm install` of this server (see tracing/package.json), so it must never be imported eagerly.
type TelemetryModule = typeof import("./telemetry.js");

/** Fixed text: printed once when tracing is configured but its packages are not installed. */
export const TRACING_UNAVAILABLE =
  "Tracing is configured, but the OpenTelemetry packages it needs are not installed; continuing without tracing. "
  + "Install the packages listed in tracing/package.json next to this server, or use the container image, which includes them.";

/** Tracing is on when either OTLP endpoint variable is set. */
export function tracingConfigured(env: NodeJS.ProcessEnv = process.env): boolean {
  return Boolean(env.OTEL_EXPORTER_OTLP_ENDPOINT || env.OTEL_EXPORTER_OTLP_TRACES_ENDPOINT);
}

function isModuleNotFound(error: unknown): boolean {
  return (error as { code?: unknown } | null | undefined)?.code === "ERR_MODULE_NOT_FOUND";
}

/**
 * Loads the tracing module only when tracing is configured. When its packages are missing, as in a
 * plain npm install, the server keeps running without tracing after one line on stderr: tracing is
 * optional, and the standard OTLP variables may be set for other programs on the same machine. Any
 * other failure still stops the start-up.
 */
export async function loadTelemetry(
  env: NodeJS.ProcessEnv = process.env,
  load: () => Promise<TelemetryModule> = () => import("./telemetry.js"),
  warn: (line: string) => void = (line) => console.error(line),
): Promise<TelemetryModule | undefined> {
  if (!tracingConfigured(env)) return undefined;
  try {
    return await load();
  } catch (error) {
    if (!isModuleNotFound(error)) throw error;
    warn(TRACING_UNAVAILABLE);
    return undefined;
  }
}
