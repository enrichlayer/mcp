import { test } from "node:test";
import assert from "node:assert/strict";
import { setImmediate } from "node:timers/promises";
import { createStopHandler } from "../build/http-shutdown.js";
import { V3ApiError } from "../build/client.js";
import { stubFetch, telemetryApp } from "./telemetry-helpers.mjs";

test("Shutdown: rejected trace and metric providers still flush Sentry without unhandled rejections", async (t) => {
  const unhandled = [];
  const observe = (error) => unhandled.push(error);
  process.on("unhandledRejection", observe);
  t.after(() => process.off("unhandledRejection", observe));
  const diagnostics = [];
  t.mock.method(console, "error", (line) => diagnostics.push(line));
  const pending = [];
  const delivered = [];
  stubFetch(t);
  const fixture = await telemetryApp(t, { sentry: {
    dsn: "https://public@localhost/1",
    transport: () => ({
      send: async (envelope) => { pending.push(envelope); return { statusCode: 200 }; },
      flush: async () => { delivered.push(...pending.splice(0)); return true; },
    }),
  } });
  await fixture.call();
  const failure = new Error("Export failed at http://localhost/private-export-marker");
  const traceStop = t.mock.method(fixture.telemetry.provider, "shutdown", async () => { throw failure; });
  const metricStop = t.mock.method(fixture.telemetry.meterProvider, "shutdown", () => { throw failure; });
  const flush = fixture.telemetry.reporter.flush.bind(fixture.telemetry.reporter);
  const sentryFlush = t.mock.method(fixture.telemetry.reporter, "flush", flush);
  try {
    const stop = createStopHandler(async () => {
      fixture.telemetry.reporter.capture(new V3ApiError("/v3/email/validate", 503, { description: "Try again" }, 0, "drain-request"));
    }, fixture.telemetry, fixture.telemetry.reporter);
    await assert.doesNotReject(stop());
    await setImmediate();
    assert.equal(traceStop.mock.callCount(), 1);
    assert.equal(metricStop.mock.callCount(), 1);
    assert.equal(sentryFlush.mock.callCount(), 1);
    const events = delivered.flatMap(([, items]) => items.filter(([header]) => header.type === "event").map(([, event]) => event));
    assert.equal(events.length, 1);
    assert.match(JSON.stringify(events[0]), /V3ApiError/);
    assert.deepEqual(diagnostics, ["OTLP trace exporter shutdown failed.", "OTLP metric exporter shutdown failed."]);
    assert.equal(JSON.stringify(diagnostics).includes("http://"), false);
    assert.deepEqual(unhandled, []);
  } finally {
    traceStop.mock.restore(); metricStop.mock.restore(); sentryFlush.mock.restore();
  }
});

test("Shutdown: every stop stage settles and Sentry flush is always attempted once", async (t) => {
  const diagnostics = [];
  t.mock.method(console, "error", (line) => diagnostics.push(line));
  const calls = [];
  const stop = createStopHandler(
    async () => { calls.push("http"); throw new Error("drain failed"); },
    { shutdown: async () => { calls.push("telemetry"); throw new Error("export failed"); } },
    { flush: async () => { calls.push("sentry"); throw new Error("flush failed"); } },
  );
  const stopping = stop();
  assert.equal(stop(), stopping);
  await assert.doesNotReject(stopping);
  assert.deepEqual(calls, ["http", "telemetry", "sentry"]);
  assert.deepEqual(diagnostics, ["HTTP server shutdown failed.", "Telemetry shutdown failed.", "Sentry shutdown failed."]);
});
