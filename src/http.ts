#!/usr/bin/env node

import { apiBaseUrl, httpConfig, VERSION } from "./config.js";
import { createHttpApp } from "./http-app.js";
import { startHttpServer } from "./http-server.js";
import { createStopHandler, exitAfterStop, HTTP_DRAIN_MS } from "./http-shutdown.js";
import { initSentry, isReportable } from "./sentry.js";
import { loadTelemetry } from "./tracing.js";

try {
  const config = httpConfig();
  const tracing = await loadTelemetry();
  const telemetry = await tracing?.startTelemetry({ sentry: { dsn: config.sentryDsn, environment: config.sentryEnvironment } });
  const sentry = telemetry?.reporter ?? initSentry({ dsn: config.sentryDsn, environment: config.sentryEnvironment, release: VERSION });
  const report = (error: unknown) => {
    if (isReportable(error)) sentry.capture(error);
  };
  const app = createHttpApp({
    baseUrl: config.baseUrl,
    jwtSecret: config.jwtSecret,
    issuer: config.issuer,
    allowedOrigins: config.allowedOrigins,
    apiBaseUrl: apiBaseUrl(),
    write: (line) => console.log(line),
    onError: report,
    telemetry,
  });
  const { shutdown } = await startHttpServer(app, { port: config.port, graceMs: HTTP_DRAIN_MS, onError: report });
  console.log(JSON.stringify({ event: "listening", port: config.port, version: VERSION }));

  const stop = createStopHandler(shutdown, telemetry, sentry);
  // A second signal forces the exit instead of waiting for the deadline.
  const onSignal = exitAfterStop(stop);
  process.on("SIGTERM", onSignal);
  process.on("SIGINT", onSignal);
} catch (error) {
  console.error("Unable to start the Enrich Layer v3 MCP HTTP server:", error instanceof Error ? error.message : error);
  process.exitCode = 1;
}
