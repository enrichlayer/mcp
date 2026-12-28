import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { closeSync, mkdtempSync, openSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const MARKER = "extra-module-loaded";

function probe(mode, extraEnv) {
  const directory = mkdtempSync(join(tmpdir(), "mcp-extra-loading-"));
  const extra = join(directory, "extra.mjs");
  writeFileSync(extra, `process.stderr.write("${MARKER}\\n");\nexport default () => ({ onStart() {}, onEnd() {}, async forceFlush() {}, async shutdown() {} });\n`);
  const env = { ...process.env };
  for (const key of Object.keys(env)) if (key.startsWith("OTEL_") || key.startsWith("SENTRY_") || key.startsWith("AUTH_") || key.startsWith("MCP_")) delete env[key];
  Object.assign(env, { MCP_BASE_URL: "http://localhost", AUTH_JWT_SECRET: "test-secret", MCP_OTEL_EXTRA_MODULES: extra, ...extraEnv });
  const stdout = openSync(join(directory, "stdout"), "w");
  const stderr = openSync(join(directory, "stderr"), "w");
  try {
    const result = spawnSync(process.execPath, ["test/telemetry-probe.mjs", mode], {
      env, stdio: ["ignore", stdout, stderr], timeout: 20_000,
    });
    const errors = readFileSync(join(directory, "stderr"), "utf8");
    assert.equal(result.error, undefined, result.error?.message);
    assert.equal(result.status, 0, errors);
    return errors;
  } finally {
    closeSync(stdout); closeSync(stderr);
    rmSync(directory, { recursive: true, force: true });
  }
}

test("Extra modules loading: the stdio entry never imports an extra module", () => {
  assert.equal(probe("stdio").includes(MARKER), false);
});

test("Extra modules loading: the HTTP entry without an endpoint never imports an extra module", () => {
  assert.equal(probe("http").includes(MARKER), false);
});

test("Extra modules loading: the HTTP entry with an endpoint imports the extra module", () => {
  assert.equal(probe("http", { OTEL_EXPORTER_OTLP_ENDPOINT: "http://127.0.0.1:9" }).includes(MARKER), true);
});
