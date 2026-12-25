import type { CallToolResult } from "@modelcontextprotocol/server";
import type { CallV3, V3Result } from "./client.js";

/** The hosted app's optional hooks; the local entry never loads the telemetry SDK. */
export interface HttpTelemetry {
  request<T>(request: Request, run: () => Promise<T>): Promise<T>;
  tool(name: string, params: unknown, clientName: string | undefined, run: () => Promise<CallToolResult>): Promise<CallToolResult>;
  response(response: Pick<V3Result, "creditCost" | "requestId">): void;
  calls(call: CallV3): CallV3;
  shutdown(): Promise<void>;
}
