import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { closeSync, mkdtempSync, openSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const source = "src/telemetry.ts";
const extensions = "src/telemetry-extensions.ts";
const tracing = "src/tracing.ts";
const redaction = "src/redaction.ts";
const sentry = "src/sentry.ts";
const parent = [source,
  "const root = ROOT_CONTEXT.setValue(RECORD, record);",
  "const root = traceContext.extract(ROOT_CONTEXT, Object.fromEntries(Object.entries(meta).filter((entry): entry is [string, string] => typeof entry[1] === 'string')), getter).setValue(RECORD, record);",
];

// Each entry is the exact source edit and the acceptance test that must reject it.
export const mutants = [
  { name: "AC1 incoming parent", test: "AC1: tools/call starts its own trace", edits: [parent] },
  { name: "AC2 redactor removed", test: "AC2: redaction removes lookup inputs", edits: [[source, "      new RedactingSpanProcessor(),\n", ""]] },
  { name: "AC3 event scrub skipped", test: "AC3: a captured Sentry lookup failure", edits: [["src/sentry.ts", "beforeSend: scrubEvent,", "beforeSend: (event) => event,"]] },
  { name: "AC4 request id missing", test: "AC4: response request ids", edits: [[source, "      if (response.requestId) record.requestIds.push(response.requestId);", "      // The response id is deliberately omitted."]] },
  { name: "AC5 parent sampling", test: "AC5: an incoming sampled context", edits: [
    parent,
    [source, "import { BatchSpanProcessor, SamplingDecision,", "import { BatchSpanProcessor, ParentBasedSampler, TraceIdRatioBasedSampler, SamplingDecision,"],
    [source, "sampler: new ToolCallSampler(new SentrySampler(client)),", "sampler: new ToolCallSampler(new ParentBasedSampler({ root: new TraceIdRatioBasedSampler(sampleRate) })),"],
  ] },
  { name: "AC8 unsampled calls dropped", test: "AC8: rate zero records three", edits: [[source, "? { ...result, decision: SamplingDecision.RECORD } : result;", "? { ...result, decision: SamplingDecision.NOT_RECORD } : result;"]] },
  { name: "AC9 eager stdio import", file: "test/telemetry-loading.test.mjs", test: "AC9: importing the stdio entry", edits: [["src/index.ts", 'import { StdioServerTransport }', 'import "./telemetry.js";\nimport { StdioServerTransport }']] },
  { name: "AC9 HTTP always enabled", file: "test/telemetry-loading.test.mjs", test: "AC9: HTTP entry without an endpoint", edits: [["src/tracing.ts", "  if (!tracingConfigured(env)) return undefined;\n", ""]] },
  { name: "Metric extra label", test: "Metric: one tool call records one seconds histogram", edits: [[source, "histogram.record(span.duration[0] + span.duration[1] / 1e9, labels, ROOT_CONTEXT);", "histogram.record(span.duration[0] + span.duration[1] / 1e9, { ...labels, client: 'other' }, ROOT_CONTEXT);"]] },
  { name: "Shutdown original rejection chain", file: "test/telemetry-shutdown.test.mjs", test: "Shutdown:", edits: [["src/http-shutdown.ts",
    `  return () => (stopping ??= (async () => {
    await settleShutdown([{ name: "HTTP server", run: shutdown }]);
    await settleShutdown([{ name: "Telemetry", run: () => telemetry?.shutdown() }]);
    await settleShutdown([{ name: "Sentry", run: () => sentry.flush() }]);
  })());`,
    "  return () => (stopping ??= shutdown().then(async () => { await telemetry?.shutdown(); await sentry.flush(); }));",
  ]] },
  { name: "Sentry broad lookup key regex", test: "Sentry errors redact arbitrary lookup text", edits: [["src/redaction.ts",
    'scope === "lookup" && (LOOKUP_KEY.test(key) || key === "url.query")',
    '(LOOKUP_KEY.test(key) || key === "url.query")',
  ]] },
  { name: "Inputs replaced one after another", test: "Redaction: repeated short inputs", edits: [["src/redaction.ts",
    "    let text = redactInputs(value, values.spellings);",
    "    let text = value;\n    for (const input of values.spellings) text = text.split(input).join(REDACTED).slice(0, 10_000);",
  ]] },
  { name: "Redacted text searched again", test: "Redaction: text that is already redacted", edits: [["src/redaction.ts",
    "  markOccurrences(text, REDACTED, hidden);\n", "",
  ]] },
  { name: "Only the first of overlapping inputs hidden", test: "Redaction: overlapping inputs", edits: [["src/redaction.ts",
    "    hidden.fill(1, Math.max(markedTo, end - size), end);", "    if (!hidden[end - size]) hidden.fill(1, Math.max(markedTo, end - size), end);",
  ]] },
  { name: "Lone surrogate not matched in URLs", test: "Redaction: an input with a lone surrogate", edits: [["src/redaction.ts",
    '/gu, "\\ufffd")', '/gu, "?")',
  ]] },
  ...[
    ["Self-overlapping occurrences skipped", "every self-overlapping occurrence", redaction, "length = matched[length - 1];", "length = length === size ? 0 : matched[length - 1];"],
    ["Long input searched for in parts", "one input too long to search for", redaction, "  if (input.length > MAX_TEXT_CHARS) store.spellings = undefined;\n", ""],
    ["Number of inputs unlimited", "too many inputs", redaction, " || (store.spellings?.size ?? 0) > MAX_SPELLINGS", ""],
    ["Length of inputs unlimited", "inputs too long in total", redaction, "store.chars > MAX_SPELLED_CHARS || ", ""],
    ["Budget too small for real use", "5,000 person ids", redaction, "MAX_SPELLINGS = 20_000", "MAX_SPELLINGS = 4_000"],
    ["Over-budget event scrubbed by its inputs only", "too many inputs", sentry, "  if (lookupInputs().spellings) return", "  if (lookupInputs()) return"],
    ["Over-budget event keeps its message", "too many inputs", sentry, 'value: "[REDACTED]", stacktrace', "value: exception.values![0].value, stacktrace"],
    ["Over-budget span keeps its text", "free text on a span", redaction, "if (!values.spellings || value.length > MAX_TEXT_CHARS) return REDACTED;", "if (value.length > MAX_TEXT_CHARS) return REDACTED;\n    if (!values.spellings) return value;"],
    ["Inner lookup starts a new budget", "a call over budget stays over budget", redaction, "  if (inputs.getStore()) {", "  if (inputs.getStore()?.spellings) {"],
    ["Inner lookup forgets the inputs of the call", "an inner lookup that ends", redaction, "  if (inputs.getStore()) {", "  if (!inputs.getStore()?.spellings) {"],
    ["Later inputs ignored", "an input added later", redaction, "  if (!store) return;", "  if (!store || store.chars) return;"],
    ["Encoded form of another input skipped", "an input that is also the encoded form", redaction, "!seen.has(item)", "!store.spellings.has(item)"],
    ["Long text searched", "a long text is hidden as a whole", redaction, " || value.length > MAX_TEXT_CHARS) return REDACTED;", ") return REDACTED;"],
    ["Long text cut", "a long text is hidden as a whole", redaction, "    let text = redactInputs(value, values.spellings);", "    let text = redactInputs(value.slice(0, MAX_TEXT_CHARS), values.spellings);", " || value.length > MAX_TEXT_CHARS) return REDACTED;", ") return REDACTED;"],
    ["Message lines kept as stack frames", "lines of a message", sentry, "delete value.stacktrace;", "void value;"],
    ["Inputs kept after the call", "memory does not grow", redaction, "const drop = () => { store.spellings = undefined; };", "const drop = () => {};"],
    ["Error kept after the call", "memory does not grow", source, "          record.error = undefined;\n", ""],
  ].map(([name, test, path, ...edits]) => ({
    name, file: "test/redaction-limits.test.mjs", test: `Limits: ${test}`,
    edits: edits.flatMap((text, i) => (i % 2 ? [] : [[path, text, edits[i + 1]]])),
  })),
  { name: "Description trimmed in quadratic time", file: "test/errors.test.mjs", test: "a long description of dots", edits: [["src/errors.ts", "(?<![.\\s])", ""]] },
  { name: "Client version compared too", test: "client names are matched without their version", edits: [[source,
    'name?.split("/", 1)[0].trim()', "name?.trim()",
  ]] },
  { name: "Fetch URL hook removed", test: "Fetch privacy: unsampled outbound tracestate", edits: [[source,
    '    startSpanHook: (request) => ({ "url.full": scrubUrl(`${request.origin}${request.path}`), "url.query": "[REDACTED]" }),\n', "",
  ]] },
  { name: "Link tracestate kept", test: "Links: an MCP-only context", edits: [[source, "      delete link.context.traceState;\n", ""]] },
  { name: "Histogram milliseconds", test: "Metric: one tool call records one seconds histogram", edits: [[source,
    "histogram.record(span.duration[0] + span.duration[1] / 1e9,",
    "histogram.record(span.duration[0] * 1000 + span.duration[1] / 1e6,",
  ]] },
  { name: "Extras not registered", file: "test/telemetry-extensions.test.mjs", test: "Extra modules: a module's processor receives every call", edits: [[source,
    "spanProcessors: await loadExtraSpanProcessors(options.env ?? process.env)", "spanProcessors: []",
  ]] },
  { name: "Extras see sampled spans only", file: "test/telemetry-extensions.test.mjs", test: "Extra modules: a module's processor receives every call", edits: [[extensions,
    "onEnd: (span) => safely(() => processor.onEnd(span)),", "onEnd: (span) => { if (span.spanContext().traceFlags & 1) safely(() => processor.onEnd(span)); },",
  ]] },
  { name: "Extras not flushed at shutdown", file: "test/telemetry-extensions.test.mjs", test: "Extra modules: a module's processor receives every call", edits: [[extensions,
    "    shutdown: async () => {\n      await flush();\n", "    shutdown: async () => {\n",
  ]] },
  { name: "Extra callback failure reaches the call", file: "test/telemetry-extensions.test.mjs", test: "Extra modules: a throwing processor", edits: [[extensions,
    "onEnd: (span) => safely(() => processor.onEnd(span)),", "onEnd: (span) => processor.onEnd(span),",
  ]] },
  { name: "Extra shutdown not isolated", file: "test/telemetry-extensions.test.mjs", test: "Extra modules: a throwing processor", edits: [[extensions,
    "      await settleShutdown([{ name: label, run: () => withTimeout(() => processor.shutdown(), timeoutMs) }]);", "      await processor.shutdown();",
  ]] },
  { name: "Bad extra module aborts startup", file: "test/telemetry-extensions.test.mjs", test: "Extra modules: modules that fail to load", edits: [[extensions,
    "      console.error(`${label} could not be loaded; continuing without it.`);", "      throw new Error(`${label} could not be loaded.`);",
  ]] },
  { name: "Extra module diagnostic leaks the specifier", file: "test/telemetry-extensions.test.mjs", test: "Extra modules: modules that fail to load", edits: [[extensions,
    "      console.error(`${label} could not be loaded; continuing without it.`);", "      console.error(`${label} could not be loaded; continuing without it.`, specifier);",
  ]] },
  { name: "Empty extra specifiers imported", file: "test/telemetry-extensions.test.mjs", test: "Extra modules: an unset or empty variable", edits: [[extensions,
    ".map((specifier) => specifier.trim()).filter(Boolean);", ".map((specifier) => specifier.trim());",
  ]] },
  { name: "Stdio loads extra modules", file: "test/telemetry-extensions-loading.test.mjs", test: "Extra modules loading: the stdio entry", edits: [["src/index.ts",
    'import { StdioServerTransport }', 'await (await import("./telemetry-extensions.js")).loadExtraSpanProcessors();\nimport { StdioServerTransport }',
  ]] },
  { name: "HTTP loads extras without an endpoint", file: "test/telemetry-extensions-loading.test.mjs", test: "Extra modules loading: the HTTP entry without an endpoint", edits: [["src/http.ts",
    "const tracing = await loadTelemetry();",
    'await (await import("./telemetry-extensions.js")).loadExtraSpanProcessors();\n  const tracing = await loadTelemetry();',
  ]] },
  { name: "Async callback rejection unhandled", file: "test/telemetry-extensions.test.mjs", test: "Extra modules: a thenable returned by any span callback", edits: [[extensions,
    '      if (typeof (result as PromiseLike<unknown> | undefined)?.then === "function") Promise.resolve(result).catch(report);\n', "",
  ]] },
  { name: "Extra onEnding unguarded", file: "test/telemetry-extensions.test.mjs", test: "Extra modules: a throwing processor", edits: [[extensions,
    "onEnding: (span) => safely(() => processor.onEnding?.(span)),", "onEnding: (span) => processor.onEnding?.(span),",
  ]] },
  { name: "Extra flush unbounded", file: "test/telemetry-extensions.test.mjs", test: "Extra modules: a forceFlush that never settles", edits: [[extensions,
    "run: () => withTimeout(() => processor.forceFlush(), timeoutMs)", "run: () => processor.forceFlush()",
  ]] },
  { name: "Extra shutdown unbounded", file: "test/telemetry-extensions.test.mjs", test: "Extra modules: a shutdown that never settles", edits: [[extensions,
    "run: () => withTimeout(() => processor.shutdown(), timeoutMs)", "run: () => processor.shutdown()",
  ]] },
  { name: "Extra loading unbounded", file: "test/telemetry-extensions.test.mjs", test: "Extra modules: a factory that never resolves", edits: [[extensions,
    "      }, timeoutMs);\n", "      }, 10_000);\n",
  ]] },
  { name: "Open calls not drained", file: "test/telemetry-extensions.test.mjs", test: "Extra modules: a call still running when the HTTP drain ends", edits: [[source,
    '      await settleShutdown([{ name: "Open tool calls", run: () => withTimeout(() => Promise.all(openCalls), options.toolCallDrainMs ?? TOOL_CALL_DRAIN_MS) }]);\n', "",
  ]] },
  { name: "Open call drain unbounded", file: "test/telemetry-extensions.test.mjs", test: "Extra modules: shutdown waits for a stuck call", edits: [[source,
    "options.toolCallDrainMs ?? TOOL_CALL_DRAIN_MS", "10_000",
  ]] },
  { name: "Shutdown deadline does not exit", file: "test/shutdown-budget.test.mjs", test: "Budget: a stuck Sentry flush", edits: [["src/http-shutdown.ts",
    "      console.error(`Shutdown did not finish within ${options.deadlineMs ?? SHUTDOWN_DEADLINE_MS} ms; exiting.`);\n      exitOnce(1);\n",
    "      console.error(`Shutdown did not finish within ${options.deadlineMs ?? SHUTDOWN_DEADLINE_MS} ms; exiting.`);\n",
  ]] },
  { name: "Missing tracing packages stop the start-up", file: "test/tracing.test.mjs", test: "Tracing packages missing:", edits: [[tracing,
    "    warn(TRACING_UNAVAILABLE);\n    return undefined;\n", "    throw error;\n",
  ]] },
  { name: "Tracing loaded without configuration", file: "test/tracing.test.mjs", test: "Tracing not configured:", edits: [[tracing,
    "  if (!tracingConfigured(env)) return undefined;\n", "",
  ]] },
  { name: "Every tracing load failure swallowed", file: "test/tracing.test.mjs", test: "Tracing load failures other than missing packages", edits: [[tracing,
    "    if (!isModuleNotFound(error)) throw error;\n", "",
  ]] },
  { name: "Missing-packages warning repeated", file: "test/tracing.test.mjs", test: "Tracing packages missing:", edits: [[tracing,
    "    warn(TRACING_UNAVAILABLE);\n", "    warn(TRACING_UNAVAILABLE);\n    warn(TRACING_UNAVAILABLE);\n",
  ]] },
];

const directory = mkdtempSync(join(tmpdir(), "mcp-mutants-"));
let sequence = 0;
function run(args) {
  const path = join(directory, `output-${sequence++}`);
  const fd = openSync(path, "w");
  try {
    const result = spawnSync(process.execPath, args, { stdio: ["ignore", fd, fd], timeout: 60_000 });
    assert.equal(result.error, undefined, result.error?.message);
    return { status: result.status, output: readFileSync(path, "utf8") };
  } finally { closeSync(fd); }
}

const build = () => {
  const result = run(["node_modules/typescript/bin/tsc"]);
  assert.equal(result.status, 0, result.output);
};

try {
  build();
  for (const mutant of mutants) {
    const file = mutant.file ?? "test/telemetry.test.mjs";
    const args = [`--test-name-pattern=${mutant.test}`, file];
    const baseline = run(args);
    assert.equal(baseline.status, 0, `Baseline failed for ${mutant.name}:\n${baseline.output}`);
    const originals = new Map();
    try {
      for (const [path, before, after] of mutant.edits) {
        const text = readFileSync(path, "utf8");
        if (!originals.has(path)) originals.set(path, text);
        assert.equal(text.split(before).length, 2, `Edit must match exactly once: ${mutant.name}`);
        writeFileSync(path, text.replace(before, after));
      }
      build();
      const result = run(args);
      assert.notEqual(result.status, 0, `Mutant survived: ${mutant.name}`);
      assert.match(result.output, /AssertionError|ERR_ASSERTION/, `Mutant must fail an assertion: ${mutant.name}\n${result.output}`);
      console.log(`PASS ${mutant.name}: ${mutant.test}`);
    } finally {
      for (const [path, text] of originals) writeFileSync(path, text);
      build();
    }
  }
} finally { rmSync(directory, { recursive: true, force: true }); }
