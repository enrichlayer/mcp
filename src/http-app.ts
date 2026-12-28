import {
  createMcpHandler,
  hostHeaderValidationResponse,
  requireBearerAuth,
  type McpServerFactory,
} from "@modelcontextprotocol/server";
import { tokenExchanger } from "./auth/exchange.js";
import type { IssuerConfig } from "./auth/issuer.js";
import { isExchangedToken, tokenCredentials, tokenVerifier } from "./auth/token.js";
import { logCalls, type LogWriter } from "./call-log.js";
import { createV3Client } from "./client.js";
import { REQUEST_TIMEOUT_MS, RETRY_DELAYS_MS, SSE_KEEP_ALIVE_MS, USER_AGENT, VERSION } from "./config.js";
import { createServer } from "./server.js";
import type { HttpTelemetry } from "./telemetry-types.js";

export const MCP_PATHS = ["/v3/mcp", "/mcp"];
export const HEALTH_PATH = "/v3/health";
export const RESOURCE_METADATA_PATH = "/.well-known/oauth-protected-resource";
const LOCAL_HOSTS = ["localhost", "127.0.0.1"];
const SCOPE = "api";
const CORS_METHODS = "GET, POST, DELETE, OPTIONS";
const CORS_REQUEST_HEADERS = "Authorization, Content-Type, Accept, MCP-Protocol-Version, Mcp-Session-Id, Last-Event-ID";
const CORS_EXPOSED_HEADERS = "WWW-Authenticate, Mcp-Session-Id";
const PREFLIGHT_MAX_AGE_SECONDS = "600";

function isLocalOrigin(origin: string): boolean {
  const { protocol, hostname } = new URL(origin);
  return (protocol === "http:" || protocol === "https:") && LOCAL_HOSTS.includes(hostname);
}

function withCors(response: Response, origin: string): Response {
  const headers = new Headers(response.headers);
  headers.set("Access-Control-Allow-Origin", origin);
  headers.set("Access-Control-Expose-Headers", CORS_EXPOSED_HEADERS);
  headers.append("Vary", "Origin");
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
}

export interface HttpAppOptions {
  baseUrl: string;
  /** Checks HS256 tokens; without it none is accepted. */
  jwtSecret?: string;
  /** The sign-in service whose ES256 tokens are accepted and exchanged; HS256 tokens only when unset. */
  issuer?: IssuerConfig;
  /** Exact origins, besides the base URL's and localhost's, whose browser clients are trusted. */
  allowedOrigins?: string[];
  apiBaseUrl: string;
  write: LogWriter;
  onError?: (error: unknown) => void;
  keepAliveMs?: number;
  timeoutMs?: number;
  retryDelaysMs?: number[];
  telemetry?: HttpTelemetry;
}

export interface HttpApp {
  fetch(request: Request): Promise<Response>;
  close(): Promise<void>;
}

function getOnly(request: Request, respond: () => Response): Response {
  if (request.method === "GET") return respond();
  return Response.json({ error: "method_not_allowed" }, { status: 405, headers: { Allow: "GET" } });
}

export function createHttpApp(options: HttpAppOptions): HttpApp {
  const allowedHosts = [new URL(options.baseUrl).hostname, ...LOCAL_HOSTS];
  // RFC 9728 section 3.3: a client refuses a document whose `resource` is not the URL it called. The token audience stays the origin.
  const resourceMetadata = (path: string) => ({
    resource: `${options.baseUrl}${path}`,
    authorization_servers: [options.issuer?.issuer ?? options.baseUrl],
    scopes_supported: [SCOPE],
    resource_name: "Enrich Layer v3 MCP Server",
    resource_documentation: "https://github.com/enrichlayer/mcp#readme",
  });
  const verifier = tokenVerifier({ issuer: options.baseUrl, secret: options.jwtSecret, es256: options.issuer });
  // A refusal names the metadata document of the path that was called, so every MCP path has its own gate.
  const gates = new Map(
    MCP_PATHS.map((path) => [
      path,
      requireBearerAuth({ verifier, requiredScopes: [SCOPE], resourceMetadataUrl: `${options.baseUrl}${RESOURCE_METADATA_PATH}${path}` }),
    ]),
  );
  const metadataPaths = [RESOURCE_METADATA_PATH, ...MCP_PATHS.map((path) => `${RESOURCE_METADATA_PATH}${path}`)];

  const exchanger = options.issuer && tokenExchanger(options.issuer);

  const factory: McpServerFactory = ({ authInfo, requestInfo }) => {
    const callV3 = createV3Client({
      baseUrl: options.apiBaseUrl,
      userAgent: USER_AGENT,
      credentials: tokenCredentials(authInfo, exchanger),
      timeoutMs: options.timeoutMs ?? REQUEST_TIMEOUT_MS,
      retryDelaysMs: options.retryDelaysMs ?? RETRY_DELAYS_MS,
      onResponse: (response) => options.telemetry?.response(response),
    });
    const observed = options.telemetry?.calls(callV3) ?? callV3;
    const logged = logCalls(observed, options.write, options.onError);
    const httpUserAgent = requestInfo?.headers.get("user-agent") ?? undefined;
    return createServer((request) => logged({ ...request, clientName: request.clientName ?? httpUserAgent }), {
      hosted: true,
      signedIn: isExchangedToken(authInfo),
      progressMs: options.keepAliveMs,
      telemetry: options.telemetry,
    });
  };

  const mcp = createMcpHandler(factory, {
    legacy: "stateless",
    responseMode: "sse",
    keepAliveMs: options.keepAliveMs ?? SSE_KEEP_ALIVE_MS,
    onerror: options.onError,
  });

  const trustedOrigins = new Set([new URL(options.baseUrl).origin, ...(options.allowedOrigins ?? [])]);
  // Opaque ("null") and unparsable origins are untrusted: the standard asks for 403 on an Origin that is present and invalid.
  const isTrusted = (origin: string) => URL.canParse(origin) && (trustedOrigins.has(origin) || (new URL(origin).origin === origin && isLocalOrigin(origin)));

  async function route(request: Request, pathname: string): Promise<Response> {
    const authenticate = gates.get(pathname);
    if (authenticate) {
      const wrongHost = hostHeaderValidationResponse(request, allowedHosts);
      if (wrongHost) return wrongHost;
      if (!request.headers.get("authorization"))
        return Response.json(
          { error: "unauthorized", error_description: "Authorization header is required" },
          { status: 401, headers: { "WWW-Authenticate": `Bearer scope="${SCOPE}", resource_metadata="${options.baseUrl}${RESOURCE_METADATA_PATH}${pathname}"` } },
        );
      const auth = await authenticate(request);
      if (auth instanceof Response) return auth;
      const run = () => mcp.fetch(request, { authInfo: auth });
      return options.telemetry ? options.telemetry.request(request, run) : run();
    }
    if (pathname === HEALTH_PATH) return getOnly(request, () => Response.json({ status: "ok", version: VERSION }));
    if (metadataPaths.includes(pathname)) return getOnly(request, () => Response.json(resourceMetadata(pathname.slice(RESOURCE_METADATA_PATH.length))));
    return Response.json({ error: "not_found" }, { status: 404 });
  }

  return {
    async fetch(request) {
      const { pathname } = new URL(request.url);
      const origin = request.headers.get("origin");
      const isBrowserPath = gates.has(pathname) || metadataPaths.includes(pathname);
      if (!isBrowserPath || origin === null) return route(request, pathname);

      if (!isTrusted(origin)) {
        options.write(JSON.stringify({ event: "origin_refused", origin: origin.slice(0, 200) }));
        return Response.json({ jsonrpc: "2.0", error: { code: -32000, message: "Forbidden: the Origin header is not allowed" }, id: null }, { status: 403 });
      }
      if (request.method === "OPTIONS")
        return new Response(null, {
          status: 204,
          headers: {
            "Access-Control-Allow-Origin": origin,
            "Access-Control-Allow-Methods": CORS_METHODS,
            "Access-Control-Allow-Headers": CORS_REQUEST_HEADERS,
            "Access-Control-Max-Age": PREFLIGHT_MAX_AGE_SECONDS,
            Vary: "Origin",
          },
        });
      return withCors(await route(request, pathname), origin);
    },
    close: () => mcp.close(),
  };
}
