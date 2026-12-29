import type { CallToolResult, McpServer, ServerContext } from "@modelcontextprotocol/server";
import { z } from "zod";
import type { HttpTelemetry } from "../telemetry-types.js";
import type { CallV3, V3Params } from "../client.js";
import { CACHE_ONLY_MAX_AGE_SECONDS, PAGE_BYTES, SSE_KEEP_ALIVE_MS } from "../config.js";
import { describeFailure, type MessageOptions } from "../errors.js";
import { isOutdatedCursor, KIND_PATHS, kindOf, readCursor, sectionsLeft } from "../fit/cursor.js";
import { compact } from "../fit/compact.js";
import { firstPage, isWithin, nextPage } from "../fit/pages.js";
import { v3Defaults, v3Params } from "../generated/v3-params.js";
import { answerTooLarge, INVALID_CURSOR, listGone, missingTool, moreToolDef, OUTDATED_CURSOR, pageTooLarge, SEARCH_PAGE_TOO_LARGE, TOOL_NAMES, tooLongInput, toolDefs, type ToolDef, unknownNestedFields, unknownParams } from "./definitions.js";
import { RENAMED_TOOLS } from "./renamed-tools.js";

// Plain numbers: z.int() would add its safe-integer bounds to every field of every output schema in the tool list.
const moreEntry = z.object({
  items: z.number().optional(),
  chars: z.number().optional(),
  approxChars: z.number(),
  pages: z.number(),
  cursor: z.string(),
});

const freeResultsSchema = z.object({ limit: z.number(), remaining: z.number(), resetSeconds: z.number() });

function outputSchema(def: ToolDef) {
  return z.object({
    data: def.returns === "array" ? z.array(z.looseObject({})) : z.looseObject({}),
    creditCost: z.number().nullable(),
    requestId: z.string().nullable(),
    ...(def.isBody && { freeResults: freeResultsSchema.optional() }),
    more: z.record(z.string(), moreEntry).optional(),
    note: z.string().optional(),
  });
}

const pageSchema = z.object({
  path: z.string(),
  items: z.number().optional(),
  chars: z.number().optional(),
  from: z.number(),
  list: z.array(z.unknown()).optional(),
  text: z.string().optional(),
  more: z.record(z.string(), moreEntry).optional(),
  nextCursor: z.string().nullable(),
  creditCost: z.number().nullable(),
  requestId: z.string().nullable(),
  changed: z.boolean().optional(),
  restartCursor: z.string().optional(),
  note: z.string().optional(),
});

// The API lists a person's articles in every answer; here they come with the posts, only when `activities` was asked for.
function withoutArticles(data: unknown): unknown {
  const person = data as { activities?: { articles?: unknown } } | null;
  if (!person?.activities) return data;
  const { articles, ...activities } = person.activities;
  return { ...person, activities };
}

const ANNOTATIONS = { readOnlyHint: true, destructiveHint: false, openWorldHint: true };

function failure(message: string): CallToolResult {
  return { isError: true, content: [{ type: "text", text: message }] };
}

function success(value: object): CallToolResult {
  return { content: [{ type: "text", text: JSON.stringify(value) }], structuredContent: { ...value } };
}

export interface ToolOptions extends MessageOptions {
  progressMs?: number;
  telemetry?: HttpTelemetry;
}

export function registerTools(server: McpServer, callV3: CallV3, options: ToolOptions = {}): void {
  const progressMs = options.progressMs ?? SSE_KEEP_ALIVE_MS;

  // The old name a call was made with, for the call log.
  const oldNames = new WeakMap<ServerContext, string>();

  async function answer(ctx: ServerContext, call: () => Promise<CallToolResult>): Promise<CallToolResult> {
    const progressToken = ctx.mcpReq._meta?.progressToken;
    let progress = 0;
    const progressTimer =
      progressToken === undefined
        ? undefined
        : setInterval(() => {
            progress += 1;
            ctx.mcpReq.notify({ method: "notifications/progress", params: { progressToken, progress } }).catch(() => {});
          }, progressMs);
    try {
      return await call();
    } catch (error) {
      const message = describeFailure(error, options);
      if (message === null) throw error;
      return failure(message);
    } finally {
      clearInterval(progressTimer);
    }
  }

  for (const def of toolDefs) {
    server.registerTool(
      def.name,
      {
        title: def.title,
        description: def.description,
        // Unknown keys reach the handler, which refuses them by name before any call; z.object would drop them silently
        // and the lookup would be charged without the data they asked for.
        inputSchema: z.looseObject(v3Params[def.path]),
        outputSchema: outputSchema(def),
        annotations: { title: def.title, ...ANNOTATIONS },
      },
      async (params, ctx) => {
        const problem = unknownParams(def.name, def.path, params) ?? unknownNestedFields(def.path, params) ?? tooLongInput(params) ?? def.checkParams?.(params);
        if (problem) return failure(problem);
        const args = { ...v3Defaults[def.path], ...params };
        return answer(ctx, async () => {
          const result = await callV3({
            path: def.path,
            params: def.isBody ? {} : (args as V3Params),
            ...(def.isBody && { body: params }),
            signal: ctx.mcpReq.signal,
            clientName: server.server.getClientVersion()?.name,
            tool: oldNames.get(ctx) ?? def.name,
          });
          if (def.isBody) {
            const { freeResults, creditCost, requestId } = result;
            const page = { data: compact(result.data), creditCost, requestId, ...(freeResults && { freeResults }) };
            return isWithin(page, PAGE_BYTES) ? success(page) : failure(SEARCH_PAGE_TOO_LARGE);
          }
          const kind = kindOf(def.path);
          const asked = kind === "p" && args.activities !== "include" ? { ...result, data: withoutArticles(result.data) } : result;
          const page = firstPage(asked, { kind, args, budget: PAGE_BYTES });
          return isWithin(page, PAGE_BYTES) ? success(page) : failure(answerTooLarge(def.name, sectionsLeft(kind, args, page.data), result));
        });
      },
    );
  }

  server.registerTool(
    moreToolDef.name,
    {
      title: moreToolDef.title,
      description: moreToolDef.description,
      inputSchema: z.object({ cursor: z.string().describe(moreToolDef.cursorDescription) }),
      outputSchema: pageSchema,
      annotations: { title: moreToolDef.title, ...ANNOTATIONS },
    },
    async ({ cursor: text }, ctx) => {
      if (isOutdatedCursor(text)) return failure(OUTDATED_CURSOR);
      const cursor = readCursor(text);
      if (!cursor) return failure(INVALID_CURSOR);
      return answer(ctx, async () => {
        const isProfile = cursor.t === "p" || cursor.t === "c";
        const result = await callV3({
          path: KIND_PATHS[cursor.t],
          params: { ...cursor.a, ...(isProfile && { maxAgeSeconds: CACHE_ONLY_MAX_AGE_SECONDS }) },
          signal: ctx.mcpReq.signal,
          clientName: server.server.getClientVersion()?.name,
          tool: oldNames.get(ctx) ?? moreToolDef.name,
        });
        const page = nextPage(result, cursor, { budget: PAGE_BYTES });
        if (!page) return failure(listGone(cursor.t, result.creditCost));
        return isWithin(page, PAGE_BYTES) ? success(page) : failure(pageTooLarge(cursor.t, page.nextCursor, result));
      });
    },
  );

  // The SDK has no hook for a tool name it does not know, so its own tools/call handler is read through a protected method and wrapped.
  const registered = server.server["_getRequestHandler"]("tools/call") as (request: unknown, ctx: ServerContext) => Promise<CallToolResult>;
  server.server.setRequestHandler("tools/call", (request, ctx) => {
    const { name } = request.params;
    const tool = Object.hasOwn(RENAMED_TOOLS, name) ? RENAMED_TOOLS[name] : name;
    const run = async () => {
      if (tool === name) return TOOL_NAMES.includes(name) ? registered(request, ctx) : failure(missingTool(name));
      oldNames.set(ctx, name);
      return registered({ ...request, params: { ...request.params, name: tool } }, ctx);
    };
    return options.telemetry ? options.telemetry.tool(tool, request.params, server.server.getClientVersion()?.name, run) : run();
  });
}
