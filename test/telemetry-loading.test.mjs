import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { closeSync, mkdtempSync, openSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

function probe(mode) {
  const env = { ...process.env, MCP_BASE_URL: "http://localhost", AUTH_JWT_SECRET: "test-secret" };
  for (const key of Object.keys(env)) if (key.startsWith("OTEL_") || key.startsWith("SENTRY_") || key.startsWith("AUTH_")) delete env[key];
  env.AUTH_JWT_SECRET = "test-secret";
  const directory = mkdtempSync(join(tmpdir(), "mcp-telemetry-"));
  const stdout = openSync(join(directory, "stdout"), "w");
  const stderr = openSync(join(directory, "stderr"), "w");
  try {
    const result = spawnSync(process.execPath, ["test/telemetry-probe.mjs", mode], {
      env, stdio: ["ignore", stdout, stderr], timeout: 10_000,
    });
    const output = readFileSync(join(directory, "stdout"), "utf8");
    const errors = readFileSync(join(directory, "stderr"), "utf8");
    assert.equal(result.error, undefined, result.error?.message);
    assert.equal(result.status, 0, errors);
    return { stderr: errors, data: JSON.parse(output.trim().split("\n").at(-1)) };
  } finally {
    closeSync(stdout); closeSync(stderr);
    rmSync(directory, { recursive: true, force: true });
  }
}

test("AC9: HTTP entry without an endpoint starts no provider and cannot export spans", () => {
  assert.deepEqual(probe("http").data, { providers: 0, providerRegistered: false });
});

test("AC9: importing the stdio entry loads no OpenTelemetry SDK module", () => {
  const result = probe("stdio");
  assert.deepEqual(result.data.sdkModules, []);
  assert.equal(result.stderr.includes("telemetry-sdk-loaded"), false);
});
