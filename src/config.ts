import { createRequire } from "node:module";
import { issuerConfig, type IssuerConfig } from "./auth/issuer.js";

const { version } = createRequire(import.meta.url)("../package.json") as { version: string };

export const VERSION = version;
export const USER_AGENT = `enrichlayer-mcp-v3/${version}`;
export const DEFAULT_API_BASE_URL = "https://api.enrichlayer.com";
export const REQUEST_TIMEOUT_MS = 305_000;
export const RETRY_DELAYS_MS = [1_000, 3_000];
export const PAGE_BYTES = 24_000;
export const CACHE_ONLY_MAX_AGE_SECONDS = 3_153_600_000;
export const MAX_INPUT_CHARS = 512;

export function apiBaseUrl(env: NodeJS.ProcessEnv = process.env): string {
  return (env.ENRICHLAYER_API_BASE_URL || DEFAULT_API_BASE_URL).replace(/\/+$/, "");
}

export const DEFAULT_HTTP_PORT = 3000;
export const SSE_KEEP_ALIVE_MS = 15_000;

export interface HttpConfig {
  port: number;
  baseUrl: string;
  /** Checks HS256 tokens; without it none is accepted. */
  jwtSecret?: string;
  /** Set only when all five AUTH_* issuer settings are; see issuerConfig. */
  issuer?: IssuerConfig;
  /** Origins, besides the base URL's and localhost's, whose browser clients may call the MCP and discovery paths. */
  allowedOrigins: string[];
  sentryDsn?: string;
  sentryEnvironment?: string;
}

function allowedOrigins(value: string | undefined): string[] {
  const origins = (value ?? "").split(",").map((entry) => entry.trim()).filter(Boolean);
  for (const origin of origins) {
    if (!URL.canParse(origin) || new URL(origin).origin !== origin)
      throw new Error(`MCP_ALLOWED_ORIGINS has an entry that is not an exact origin (scheme, host and optional port, no path or trailing slash): ${origin}`);
  }
  return origins;
}

export function httpConfig(env: NodeJS.ProcessEnv = process.env): HttpConfig {
  const baseUrl = env.MCP_BASE_URL?.trim().replace(/\/+$/, "");
  if (!baseUrl) throw new Error("Set MCP_BASE_URL to start the HTTP server.");
  if (!URL.canParse(baseUrl)) throw new Error(`MCP_BASE_URL is not a URL: ${baseUrl}`);
  const issuer = issuerConfig(env);
  const jwtSecret = env.AUTH_JWT_SECRET?.trim() ? env.AUTH_JWT_SECRET : undefined;
  if (!jwtSecret && !issuer) throw new Error("Set AUTH_JWT_SECRET, or all five AUTH_* settings of the sign-in service, to start the HTTP server.");
  return {
    port: Number(env.PORT) || DEFAULT_HTTP_PORT,
    baseUrl,
    ...(jwtSecret && { jwtSecret }),
    ...(issuer && { issuer }),
    allowedOrigins: allowedOrigins(env.MCP_ALLOWED_ORIGINS),
    sentryDsn: env.SENTRY_DSN || undefined,
    sentryEnvironment: env.SENTRY_ENVIRONMENT || undefined,
  };
}
