import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { closeSync, mkdtempSync, openSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadTelemetry, TRACING_UNAVAILABLE, tracingConfigured } from "../build/tracing.js";

const ENDPOINT = "http://127.0.0.1:9";
const TRACING_PACKAGE = /^@opentelemetry\/|^@sentry\/opentelemetry$/;

function missing(specifier) {
  const error = new Error(`Cannot find package '${specifier}'`);
  error.code = "ERR_MODULE_NOT_FOUND";
  return error;
}

function recorder(load) {
  const calls = { load: 0, warnings: [] };
  return {
    calls,
    load: async () => { calls.load++; return load(); },
    warn: (line) => { calls.warnings.push(line); },
  };
}

test("Tracing not configured: nothing tries to load the tracing module", async () => {
  for (const env of [{}, { OTEL_EXPORTER_OTLP_ENDPOINT: "", OTEL_EXPORTER_OTLP_TRACES_ENDPOINT: "" }, { OTEL_EXPORTER_OTLP_METRICS_ENDPOINT: ENDPOINT }]) {
    const { calls, load, warn } = recorder(() => { throw new Error("must not load"); });
    assert.equal(await loadTelemetry(env, load, warn).catch((error) => error), undefined);
    assert.equal(tracingConfigured(env), false);
    assert.deepEqual(calls, { load: 0, warnings: [] });
  }
});

test("Tracing configured with its packages present: the real tracing module loads", async () => {
  for (const env of [{ OTEL_EXPORTER_OTLP_ENDPOINT: ENDPOINT }, { OTEL_EXPORTER_OTLP_TRACES_ENDPOINT: ENDPOINT }]) {
    const warnings = [];
    const tracing = await loadTelemetry(env, undefined, (line) => warnings.push(line));
    assert.equal(typeof tracing?.startTelemetry, "function");
    assert.deepEqual(warnings, []);
  }
});

test("Tracing packages missing: one warning and no tracing, the start-up goes on", async () => {
  const { calls, load, warn } = recorder(() => { throw missing("@opentelemetry/sdk-trace-node"); });
  const result = await loadTelemetry({ OTEL_EXPORTER_OTLP_ENDPOINT: ENDPOINT }, load, warn).catch((error) => error);
  assert.equal(result, undefined);
  assert.deepEqual(calls, { load: 1, warnings: [TRACING_UNAVAILABLE] });
  assert.equal(TRACING_UNAVAILABLE.includes(ENDPOINT), false);
});

test("Tracing load failures other than missing packages still stop the start-up", async () => {
  const { calls, load, warn } = recorder(() => { throw new Error("broken module"); });
  const result = await loadTelemetry({ OTEL_EXPORTER_OTLP_ENDPOINT: ENDPOINT }, load, warn).catch((error) => error);
  assert.equal(result?.message, "broken module");
  assert.deepEqual(calls.warnings, []);
});

function probeHttp(extraEnv, nodeArgs = []) {
  const env = { ...process.env };
  for (const key of Object.keys(env)) if (key.startsWith("OTEL_") || key.startsWith("SENTRY_") || key.startsWith("AUTH_") || key.startsWith("MCP_")) delete env[key];
  Object.assign(env, { MCP_BASE_URL: "http://localhost", AUTH_JWT_SECRET: "test-secret", ...extraEnv });
  const directory = mkdtempSync(join(tmpdir(), "mcp-tracing-"));
  const stdout = openSync(join(directory, "stdout"), "w");
  const stderr = openSync(join(directory, "stderr"), "w");
  try {
    const result = spawnSync(process.execPath, [...nodeArgs, "test/telemetry-probe.mjs", "http"], {
      env, stdio: ["ignore", stdout, stderr], timeout: 20_000,
    });
    const errors = readFileSync(join(directory, "stderr"), "utf8");
    assert.equal(result.error, undefined, result.error?.message);
    assert.equal(result.status, 0, errors);
    const lines = readFileSync(join(directory, "stdout"), "utf8").trim().split("\n").map((line) => JSON.parse(line));
    return { stderr: errors, lines, data: lines.at(-1) };
  } finally {
    closeSync(stdout); closeSync(stderr);
    rmSync(directory, { recursive: true, force: true });
  }
}

test("Tracing configured with its packages present: the HTTP entry starts a tracer provider", () => {
  const result = probeHttp({ OTEL_EXPORTER_OTLP_ENDPOINT: ENDPOINT });
  assert.equal(result.data.providerRegistered, true);
  assert.equal(result.stderr.includes(TRACING_UNAVAILABLE), false);
});

test("Tracing packages missing: the HTTP entry warns once, listens and runs untraced", () => {
  const result = probeHttp({ OTEL_EXPORTER_OTLP_ENDPOINT: ENDPOINT }, ["--import", "./test/tracing-hide-packages-register.mjs"]);
  assert.equal(result.stderr.split(TRACING_UNAVAILABLE).length - 1, 1, result.stderr);
  assert.equal(result.lines.filter((line) => line.event === "listening").length, 1);
  assert.equal(result.data.providerRegistered, false);
});

test("Tracing packages are not dependencies of the npm package; the tracing workspace declares them", () => {
  const root = JSON.parse(readFileSync("package.json", "utf8"));
  const workspace = JSON.parse(readFileSync("tracing/package.json", "utf8"));
  assert.deepEqual(Object.keys({ ...root.dependencies, ...root.optionalDependencies, ...root.peerDependencies }).filter((name) => TRACING_PACKAGE.test(name)), []);
  assert.deepEqual(root.workspaces, ["tracing"]);
  assert.equal(workspace.private, true);
  assert.equal(root.files.some((entry) => entry.startsWith("tracing")), false);

  // Only the lazily loaded tracing module may import them, and the workspace must cover every one it imports.
  const imports = (file) => [...readFileSync(join("build", file), "utf8").matchAll(/(?:from|import)\s*\(?\s*["']([^"'.][^"']*)["']/g)]
    .map(([, specifier]) => specifier.split("/").slice(0, specifier.startsWith("@") ? 2 : 1).join("/"));
  const files = readdirSync("build", { recursive: true }).filter((file) => file.endsWith(".js"));
  assert.deepEqual(files.filter((file) => file !== "telemetry.js" && imports(file).some((name) => TRACING_PACKAGE.test(name))), []);
  const needed = [...new Set(imports("telemetry.js"))].filter((name) => !name.startsWith("node:") && !(name in root.dependencies));
  assert.deepEqual(needed.filter((name) => !(name in workspace.dependencies)), []);
  assert.ok(needed.length > 0);
});
