import { V3ApiError } from "../build/client.js";
import { createTelemetry } from "../build/telemetry.js";

// Each call leaves a timer behind that keeps its async context, as the API client's timeout does.
const kinds = {
  over: { calls: 40, inputs: (i) => [String(i) + "\u4f60".repeat(1_300_000)] },
  under: { calls: 400, inputs: (i) => Array.from({ length: 40 }, (_, n) => `${i}-${n}-` + "\u4f60".repeat(1_200)) },
  error: { calls: 80, inputs: (i) => [String(i)], description: 3_000_000 },
};
const { calls, inputs, description = 10 } = kinds[process.argv[2]];
const telemetry = createTelemetry({ env: { MCP_TRACE_SAMPLE_RATE: "0" }, traceExporter: { export: (_, done) => done({ code: 0 }), shutdown: async () => {} } });

for (let i = 0; i < calls; i++) {
  await telemetry.tool("enrichlayer_people_search", { arguments: { filters: { languages: inputs(i) } } }, "codex", () =>
    telemetry.calls(async () => {
      AbortSignal.timeout(300_000);
      throw new V3ApiError("/v3/person/search", 503, { description: `${i}${"x".repeat(description)}`.split("").reverse().join("") }, 0, "request");
    })({ path: "/v3/person/search", params: {} })).catch(() => {});
}
process.exit(0);
