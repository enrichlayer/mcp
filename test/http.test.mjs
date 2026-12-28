import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { toNodeHandler } from "@modelcontextprotocol/node";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { SignJWT } from "jose";
import { httpConfig } from "../build/config.js";
import { createHttpApp } from "../build/http-app.js";
import { bigCompany } from "./big-answers.mjs";
import { headers, startApi } from "./helpers.mjs";

const SECRET = "test-secret-for-the-hosted-connector";
const BASE_URL = "https://connector.example.com";
const API_KEY = "test-key-from-token";
const METADATA_URL = `${BASE_URL}/.well-known/oauth-protected-resource/v3/mcp`;
const VALIDATE = { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "enrichlayer_contact_validate", arguments: { email: "jane@example.com" } } };

function signToken(claims = {}, { secret = SECRET, issuer = BASE_URL, audience = BASE_URL, expiresAt = "1h" } = {}) {
  return new SignJWT({ api_key: API_KEY, scope: "api", ...claims })
    .setProtectedHeader({ alg: "HS256" })
    .setSubject("client-1")
    .setIssuer(issuer)
    .setAudience(audience)
    .setIssuedAt()
    .setExpirationTime(expiresAt)
    .sign(new TextEncoder().encode(secret));
}

async function setup(t, respond, options = {}) {
  const api = await startApi(respond);
  const lines = [];
  const app = createHttpApp({
    baseUrl: BASE_URL,
    jwtSecret: SECRET,
    apiBaseUrl: api.url,
    write: (line) => lines.push(line),
    timeoutMs: 2_000,
    retryDelaysMs: [0, 0],
    ...options,
  });
  const server = createServer(toNodeHandler(app));
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(async () => {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
    await app.close();
    await api.close();
  });
  return { api, app, lines, url: `http://127.0.0.1:${server.address().port}` };
}

function post(url, body, { token, headers: extra = {}, method = "POST", path = "/v3/mcp" } = {}) {
  return fetch(`${url}${path}`, {
    method,
    headers: {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      "mcp-protocol-version": "2025-06-18",
      ...(token && { authorization: `Bearer ${token}` }),
      ...extra,
    },
    body: method === "POST" ? JSON.stringify(body) : undefined,
  });
}

function lastData(sse) {
  const data = sse.split("\n").filter((line) => line.startsWith("data: "));
  return JSON.parse(data.at(-1).slice("data: ".length));
}

function dataMessages(sse) {
  return sse
    .split("\n")
    .filter((line) => line.startsWith("data: "))
    .map((line) => JSON.parse(line.slice("data: ".length)));
}

function challenge(error, description, metadataUrl = METADATA_URL) {
  return `Bearer error="${error}", error_description="${description}", scope="api", resource_metadata="${metadataUrl}"`;
}

test("a tool call through MCP sends the key from the token to the API and logs one line without secrets", async (t) => {
  const { api, lines, url } = await setup(t, () => ({ body: { emailStatus: "valid" }, headers: headers(1, "req-1") }));
  const token = await signToken();
  const client = new Client({ name: "test-client", version: "0.0.0" });
  const requestInit = { headers: { Authorization: `Bearer ${token}`, "User-Agent": "test-agent/1.0" } };
  await client.connect(new StreamableHTTPClientTransport(new URL(`${url}/v3/mcp`), { requestInit }));
  t.after(() => client.close());

  const result = await client.callTool({ name: "enrichlayer_contact_validate", arguments: { email: "jane@example.com" } });

  assert.deepEqual(result.structuredContent, { data: { emailStatus: "valid" }, creditCost: 1, requestId: "req-1" });
  assert.equal(api.requests[0].headers.authorization, `Bearer ${API_KEY}`);
  assert.match(api.requests[0].headers["user-agent"], /^enrichlayer-mcp-v3\/\d+\.\d+\.\d+ \(test-agent\/1\.0\)$/);
  assert.equal(lines.length, 1);
  const { ms, ...line } = JSON.parse(lines[0]);
  assert.deepEqual(line, { tool: "enrichlayer_contact_validate", client: "test-agent/1.0", status: "ok", creditCost: 1, requestId: "req-1" });
  assert.equal(typeof ms, "number");
  assert.equal(lines[0].includes(API_KEY) || lines[0].includes(token), false);
});

test("a missing, forged, expired or foreign token gets 401 with the metadata link and never reaches the API", async (t) => {
  const { api, url } = await setup(t, () => ({ body: {} }));
  const past = Math.floor(Date.now() / 1000) - 60;
  const cases = [
    ["not-a-jwt", "The access token is invalid or has expired"],
    [await signToken({}, { secret: "another-secret-of-the-same-length!!" }), "The access token is invalid or has expired"],
    [await signToken({}, { expiresAt: past }), "The access token is invalid or has expired"],
    [await signToken({}, { audience: `${BASE_URL}/mcp` }), "The access token is invalid or has expired"],
    [await signToken({}, { issuer: "https://auth.example.com" }), "The access token is invalid or has expired"],
    [await signToken({ api_key: undefined }), "The access token does not carry a usable API key"],
    [await signToken({ api_key: "key\nwith-a-line-break" }), "The access token does not carry a usable API key"],
  ];

  for (const [token, description] of cases) {
    const response = await post(url, VALIDATE, { token });
    assert.equal(response.status, 401);
    assert.equal(response.headers.get("www-authenticate"), challenge("invalid_token", description));
  }
  assert.equal(api.requests.length, 0);
});

test("a token without the api scope gets 403 insufficient_scope", async (t) => {
  const { api, url } = await setup(t, () => ({ body: {} }));

  for (const token of [await signToken({ scope: undefined }), await signToken({ scope: "read" })]) {
    const response = await post(url, VALIDATE, { token });
    assert.equal(response.status, 403);
    assert.equal(response.headers.get("www-authenticate"), challenge("insufficient_scope", "Insufficient scope"));
  }
  assert.equal(api.requests.length, 0);
});

test("GET and DELETE on the MCP path get 405", async (t) => {
  const { url } = await setup(t, () => ({ body: {} }));
  const token = await signToken();

  for (const method of ["GET", "DELETE"]) {
    const response = await post(url, undefined, { token, method });
    assert.equal(response.status, 405);
  }
});

test("a request for another host is refused before the token is checked", async (t) => {
  const { app } = await setup(t, () => ({ body: {} }));

  const response = await app.fetch(new Request("http://127.0.0.1/v3/mcp", { method: "POST", headers: { host: "evil.example" }, body: "{}" }));

  assert.equal(response.status, 403);
});

test("the resource metadata and the health check describe this server", async (t) => {
  const { url } = await setup(t, () => ({ body: {} }));

  const metadata = await fetch(`${url}/.well-known/oauth-protected-resource/v3/mcp`);
  const health = await fetch(`${url}/v3/health`);
  const missing = await fetch(`${url}/health`);

  assert.deepEqual(await metadata.json(), {
    resource: `${BASE_URL}/v3/mcp`,
    authorization_servers: [BASE_URL],
    scopes_supported: ["api"],
    resource_name: "Enrich Layer v3 MCP Server",
    resource_documentation: "https://github.com/enrichlayer/mcp#readme",
  });
  const { status, version } = await health.json();
  assert.equal(status, "ok");
  assert.match(version, /^\d+\.\d+\.\d+$/);
  assert.equal(missing.status, 404);
});

test("a tool call through /mcp reaches the API as through /v3/mcp, and both paths list the same tools", async (t) => {
  const { api, url } = await setup(t, () => ({ body: { emailStatus: "valid" }, headers: headers(1, "req-5") }));
  const requestInit = { headers: { Authorization: `Bearer ${await signToken()}` } };
  const connect = async (path) => {
    const client = new Client({ name: "test-client", version: "0.0.0" });
    await client.connect(new StreamableHTTPClientTransport(new URL(`${url}${path}`), { requestInit }));
    t.after(() => client.close());
    return client;
  };
  const versioned = await connect("/v3/mcp");
  const root = await connect("/mcp");

  const result = await root.callTool({ name: "enrichlayer_contact_validate", arguments: { email: "jane@example.com" } });
  const rootTools = await root.listTools();
  const versionedTools = await versioned.listTools();

  assert.deepEqual(result.structuredContent, { data: { emailStatus: "valid" }, creditCost: 1, requestId: "req-5" });
  assert.equal(api.requests.length, 1);
  assert.equal(api.requests[0].headers.authorization, `Bearer ${API_KEY}`);
  assert.deepEqual(rootTools.tools, versionedTools.tools);
});

test("a refusal on /mcp names the metadata document of /mcp and never reaches the API", async (t) => {
  const { api, url } = await setup(t, () => ({ body: {} }));
  const metadataUrl = `${BASE_URL}/.well-known/oauth-protected-resource/mcp`;
  const cases = [
    ["not-a-jwt", 401, "invalid_token", "The access token is invalid or has expired"],
    [await signToken({ api_key: undefined }), 401, "invalid_token", "The access token does not carry a usable API key"],
    [await signToken({ scope: "read" }), 403, "insufficient_scope", "Insufficient scope"],
  ];

  for (const [token, status, error, description] of cases) {
    const response = await post(url, VALIDATE, { token, path: "/mcp" });
    assert.equal(response.status, status);
    assert.equal(response.headers.get("www-authenticate"), challenge(error, description, metadataUrl));
  }
  assert.equal(api.requests.length, 0);
});

test("GET and DELETE on /mcp get 405", async (t) => {
  const { url } = await setup(t, () => ({ body: {} }));
  const token = await signToken();

  for (const method of ["GET", "DELETE"]) {
    const response = await post(url, undefined, { token, method, path: "/mcp" });
    assert.equal(response.status, 405);
  }
});

test("a request to /mcp for another host is refused before the token is checked", async (t) => {
  const { app } = await setup(t, () => ({ body: {} }));

  const response = await app.fetch(new Request("http://127.0.0.1/mcp", { method: "POST", headers: { host: "evil.example" }, body: "{}" }));

  assert.equal(response.status, 403);
});

test("the resource metadata for /v3/mcp, for /mcp and at the root differs only in the resource, which is the URL each document describes", async (t) => {
  const { url } = await setup(t, () => ({ body: {} }));

  const documents = [];
  for (const path of ["/v3/mcp", "/mcp", ""]) {
    const response = await fetch(`${url}/.well-known/oauth-protected-resource${path}`);
    documents.push([path, response.status, await response.json()]);
  }

  for (const [path, status, document] of documents) {
    assert.equal(status, 200);
    assert.deepEqual(document, {
      resource: `${BASE_URL}${path}`,
      authorization_servers: [BASE_URL],
      scopes_supported: ["api"],
      resource_name: "Enrich Layer v3 MCP Server",
      resource_documentation: "https://github.com/enrichlayer/mcp#readme",
    });
  }
});

test("a slow call streams keep-alive comments before the result, and the HTTP User-Agent names a 2025 client", async (t) => {
  const { api, url } = await setup(t, () => ({ body: { emailStatus: "valid" }, headers: headers(1, "req-2"), delayMs: 400 }), {
    keepAliveMs: 50,
  });
  const token = await signToken();

  const response = await post(url, VALIDATE, { token, headers: { "user-agent": "TestAgent/1.0" } });
  const sse = await response.text();

  assert.equal(response.headers.get("content-type"), "text/event-stream");
  assert.ok(sse.indexOf(": keepalive") !== -1 && sse.indexOf(": keepalive") < sse.indexOf("data: "));
  assert.deepEqual(lastData(sse).result.structuredContent, { data: { emailStatus: "valid" }, creditCost: 1, requestId: "req-2" });
  assert.match(api.requests[0].headers["user-agent"], /^enrichlayer-mcp-v3\/\d+\.\d+\.\d+ \(TestAgent\/1\.0\)$/);
});

test("a slow call with a progress token gets rising progress notifications before the result", async (t) => {
  const { url } = await setup(t, () => ({ body: { emailStatus: "valid" }, headers: headers(1, "req-p1"), delayMs: 400 }), {
    keepAliveMs: 50,
  });
  const token = await signToken();
  const call = { ...VALIDATE, params: { ...VALIDATE.params, _meta: { progressToken: "call-1" } } };

  const messages = dataMessages(await (await post(url, call, { token })).text());

  const progress = messages.slice(0, -1);
  assert.ok(progress.length > 0);
  assert.deepEqual(
    progress,
    progress.map((_, i) => ({ jsonrpc: "2.0", method: "notifications/progress", params: { progressToken: "call-1", progress: i + 1 } })),
  );
  assert.deepEqual(messages.at(-1).result.structuredContent, { data: { emailStatus: "valid" }, creditCost: 1, requestId: "req-p1" });
});

test("a slow call without a progress token gets no progress notifications", async (t) => {
  const { url } = await setup(t, () => ({ body: { emailStatus: "valid" }, headers: headers(1, "req-p2"), delayMs: 400 }), {
    keepAliveMs: 50,
  });
  const token = await signToken();

  const sse = await (await post(url, VALIDATE, { token })).text();

  assert.ok(sse.includes(": keepalive"));
  const messages = dataMessages(sse);
  assert.equal(messages.length, 1);
  assert.deepEqual(messages[0].result.structuredContent, { data: { emailStatus: "valid" }, creditCost: 1, requestId: "req-p2" });
});

test("a failed call logs the API status, cost and request id", async (t) => {
  const errors = [];
  const { lines, url } = await setup(
    t,
    () => ({ status: 404, body: { code: 404, name: "Not Found", description: "Email not found" }, headers: headers(0, "req-3") }),
    { onError: (error) => errors.push(error) },
  );

  const response = await post(url, VALIDATE, { token: await signToken(), headers: { "user-agent": "TestAgent/1.0" } });
  assert.equal(lastData(await response.text()).result.isError, true);

  const { ms, ...line } = JSON.parse(lines[0]);
  assert.deepEqual(line, { tool: "enrichlayer_contact_validate", client: "TestAgent/1.0", status: 404, creditCost: 0, requestId: "req-3" });
  assert.equal(errors.length, 1);
});

test("a page read with enrichlayer_results_more logs one line as enrichlayer_results_more, without the cursor", async (t) => {
  const { lines, url } = await setup(t, (_, n) => ({ body: bigCompany(), headers: headers(1, `req-${n}`) }));
  const token = await signToken();
  const profile = { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "enrichlayer_company_enrich", arguments: { url: "https://www.linkedin.com/company/example-corp" } } };

  const agent = { "user-agent": "TestAgent/1.0" };

  const first = lastData(await (await post(url, profile, { token, headers: agent })).text()).result.structuredContent;
  const cursor = first.more.affiliatedCompanies.cursor;
  const more = { jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "enrichlayer_results_more", arguments: { cursor } } };
  const page = lastData(await (await post(url, more, { token, headers: agent })).text()).result.structuredContent;

  assert.equal(page.path, "affiliatedCompanies");
  assert.equal(lines.length, 2);
  const { ms, ...line } = JSON.parse(lines[1]);
  assert.deepEqual(line, { tool: "enrichlayer_results_more", client: "TestAgent/1.0", status: "ok", creditCost: 1, requestId: "req-2" });
  assert.equal(lines[1].includes(cursor), false);
});

test("a key the API rejects or limits tells a hosted user to sign in again, not to change the environment", async (t) => {
  const { url } = await setup(t, (request) => ({
    status: request.query.email === "rejected@example.com" ? 401 : 403,
    body: { description: request.query.email === "rejected@example.com" ? "Invalid API key" : "Account has been suspended" },
    headers: headers(0, "req-4"),
  }));
  const token = await signToken();
  const call = async (email) => {
    const response = await post(url, { ...VALIDATE, params: { ...VALIDATE.params, arguments: { email } } }, { token });
    return lastData(await response.text()).result.content[0].text;
  };

  assert.equal(
    await call("rejected@example.com"),
    "The API key was rejected: Invalid API key. Reconnect Enrich Layer in your MCP client and sign in again with a valid API key from https://enrichlayer.com/dashboard. (credits charged: 0, request id: req-4)",
  );
  assert.equal(
    await call("denied@example.com"),
    "Access denied for /v3/email/validate: Account has been suspended. This key or its account cannot use this endpoint; reconnect and sign in with a key that can, or contact support@enrichlayer.com. (credits charged: 0, request id: req-4)",
  );
});

test("the HTTP server needs MCP_BASE_URL and, without a sign-in service, AUTH_JWT_SECRET", () => {
  assert.throws(() => httpConfig({}), { message: "Set MCP_BASE_URL to start the HTTP server." });
  assert.throws(() => httpConfig({ MCP_BASE_URL: BASE_URL }), { message: "Set AUTH_JWT_SECRET, or all five AUTH_* settings of the sign-in service, to start the HTTP server." });
  assert.throws(() => httpConfig({ MCP_BASE_URL: "not a url", AUTH_JWT_SECRET: SECRET }), { message: "MCP_BASE_URL is not a URL: not a url" });
  assert.deepEqual(httpConfig({ MCP_BASE_URL: `${BASE_URL}/`, AUTH_JWT_SECRET: SECRET, PORT: "3002" }), {
    port: 3002,
    baseUrl: BASE_URL,
    jwtSecret: SECRET,
    allowedOrigins: [],
    sentryDsn: undefined,
    sentryEnvironment: undefined,
  });
});

test("a call of a missing tool on the hosted server gets the same answer on both protocols, writes no log line and never reaches the API", async (t) => {
  const { api, lines, url } = await setup(t, () => ({ body: {} }));
  const token = await signToken();
  const call = { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "enrich_credit_balance", arguments: {} } };
  const meta = {
    "io.modelcontextprotocol/protocolVersion": "2026-07-28",
    "io.modelcontextprotocol/clientInfo": { name: "modern-client", version: "1.0.0" },
    "io.modelcontextprotocol/clientCapabilities": {},
  };
  const modernHeaders = { "mcp-protocol-version": "2026-07-28", "mcp-method": "tools/call", "mcp-name": "enrich_credit_balance" };

  const legacy = lastData(await (await post(url, call, { token, path: "/mcp" })).text()).result;
  const modern = lastData(await (await post(url, { ...call, params: { ...call.params, _meta: meta } }, { token, path: "/mcp", headers: modernHeaders })).text()).result;

  assert.equal(legacy.isError, true);
  assert.equal(
    legacy.content[0].text,
    "`enrich_credit_balance` is a tool of the Enrich Layer v2 server. This is the v3 server: use enrichlayer_credits_check instead. If your tool list still has this tool, the list is out of date: ask the user to reconnect Enrich Layer in the MCP client. Nothing was looked up or charged.",
  );
  assert.deepEqual([modern.isError, modern.content], [legacy.isError, legacy.content]);
  assert.equal(lines.length, 0);
  assert.equal(api.requests.length, 0);
});

test("an old tool name works on the hosted server on both protocols, and the log has the name that was called", async (t) => {
  const { api, lines, url } = await setup(t, () => ({ body: { emailStatus: "valid" }, headers: headers(1, "req-1") }));
  const token = await signToken();
  const params = { name: "validate_email", arguments: { email: "jane@example.com" } };
  const meta = {
    "io.modelcontextprotocol/protocolVersion": "2026-07-28",
    "io.modelcontextprotocol/clientInfo": { name: "modern-client", version: "1.0.0" },
    "io.modelcontextprotocol/clientCapabilities": {},
  };
  const modernHeaders = { "mcp-protocol-version": "2026-07-28", "mcp-method": "tools/call", "mcp-name": "validate_email" };

  const renamed = lastData(await (await post(url, VALIDATE, { token })).text()).result;
  const legacy = lastData(await (await post(url, { ...VALIDATE, params }, { token })).text()).result;
  const modern = lastData(await (await post(url, { ...VALIDATE, params: { ...params, _meta: meta } }, { token, headers: modernHeaders })).text()).result;

  assert.deepEqual(renamed.structuredContent, { data: { emailStatus: "valid" }, creditCost: 1, requestId: "req-1" });
  assert.deepEqual(legacy, renamed);
  assert.deepEqual([modern.isError, modern.structuredContent], [undefined, renamed.structuredContent]);
  assert.equal(api.requests.length, 3);
  assert.deepEqual(lines.map((line) => JSON.parse(line).tool), ["enrichlayer_contact_validate", "validate_email", "validate_email"]);
});

test("a tools/call request without a tool name is still refused as an invalid request", async (t) => {
  const { url } = await setup(t, () => ({ body: {} }));

  const response = await post(url, { jsonrpc: "2.0", id: 1, method: "tools/call", params: { arguments: {} } }, { token: await signToken() });

  assert.equal(lastData(await response.text()).error.code, -32602);
});

const MCP_PATHS = ["/v3/mcp", "/mcp"];
const NO_TOKEN_CHALLENGE = (path) => `Bearer scope="api", resource_metadata="${BASE_URL}/.well-known/oauth-protected-resource${path}"`;
const PREFLIGHT = (origin, path = "/v3/mcp", url) =>
  fetch(`${url}${path}`, {
    method: "OPTIONS",
    headers: { origin, "access-control-request-method": "POST", "access-control-request-headers": "authorization,content-type,mcp-protocol-version" },
  });

test("a request without Authorization gets 401 with a challenge that has no error code, on both MCP paths", async (t) => {
  const { api, url } = await setup(t, () => ({ body: {} }));

  for (const path of MCP_PATHS) {
    const none = await post(url, VALIDATE, { path });
    const empty = await post(url, VALIDATE, { path, headers: { authorization: "" } });
    for (const response of [none, empty]) {
      assert.equal(response.status, 401);
      assert.equal(response.headers.get("www-authenticate"), NO_TOKEN_CHALLENGE(path));
    }
  }
  assert.equal(api.requests.length, 0);
});

test("an untrusted Origin gets 403 before the token is read, and the refused origin is logged", async (t) => {
  const { api, lines, url } = await setup(t, () => ({ body: {} }));
  const token = await signToken();

  for (const path of MCP_PATHS) {
    for (const origin of ["https://evil.example", "null", "not a url", "http://connector.example.com", "https://connector.example.com:8443"]) {
      const response = await post(url, VALIDATE, { token, path, headers: { origin } });
      assert.equal(response.status, 403);
      assert.equal(response.headers.get("access-control-allow-origin"), null);
      assert.deepEqual(await response.json(), { jsonrpc: "2.0", error: { code: -32000, message: "Forbidden: the Origin header is not allowed" }, id: null });
    }
  }
  const noToken = await post(url, VALIDATE, { headers: { origin: "https://evil.example" } });
  assert.equal(noToken.status, 403);
  assert.equal(api.requests.length, 0);
  assert.deepEqual(JSON.parse(lines[0]), { event: "origin_refused", origin: "https://evil.example" });
  assert.equal(lines.length, 11);
  assert.equal(lines.every((line) => !line.includes(token)), true);
});

test("the origin of the base URL, localhost and 127.0.0.1 on any port are trusted, and the answer carries the CORS headers", async (t) => {
  const { url } = await setup(t, () => ({ body: {}, headers: headers(1, "req-o") }));
  const token = await signToken();

  for (const origin of [BASE_URL, "http://localhost:6274", "http://127.0.0.1:3000", "https://localhost"]) {
    const response = await post(url, VALIDATE, { token, headers: { origin } });
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("access-control-allow-origin"), origin);
    assert.equal(response.headers.get("access-control-expose-headers"), "WWW-Authenticate, Mcp-Session-Id");
    assert.equal(response.headers.get("vary"), "Origin");
    await response.text();
  }
});

test("origins named in allowedOrigins are trusted and others are not", async (t) => {
  const { url } = await setup(t, () => ({ body: {} }), { allowedOrigins: ["https://inspector.example.org"] });
  const token = await signToken();

  const allowed = await post(url, VALIDATE, { token, headers: { origin: "https://inspector.example.org" } });
  const other = await post(url, VALIDATE, { token, headers: { origin: "https://inspector.example.org:444" } });

  assert.deepEqual([allowed.status, other.status], [200, 403]);
});

test("a preflight from a trusted origin gets 204 with the CORS headers and no token check, on both MCP paths", async (t) => {
  const { api, url } = await setup(t, () => ({ body: {} }));

  for (const path of MCP_PATHS) {
    const response = await PREFLIGHT("http://localhost:6274", path, url);
    assert.equal(response.status, 204);
    assert.deepEqual(Object.fromEntries(["access-control-allow-origin", "access-control-allow-methods", "access-control-allow-headers", "access-control-max-age", "vary"].map((name) => [name, response.headers.get(name)])), {
      "access-control-allow-origin": "http://localhost:6274",
      "access-control-allow-methods": "GET, POST, DELETE, OPTIONS",
      "access-control-allow-headers": "Authorization, Content-Type, Accept, MCP-Protocol-Version, Mcp-Session-Id, Last-Event-ID",
      "access-control-max-age": "600",
      vary: "Origin",
    });
  }
  assert.equal(api.requests.length, 0);
});

test("a preflight from an untrusted origin gets 403, and an OPTIONS without Origin is answered as before", async (t) => {
  const { url } = await setup(t, () => ({ body: {} }));

  const evil = await PREFLIGHT("https://evil.example", "/v3/mcp", url);
  const plain = await fetch(`${url}/v3/mcp`, { method: "OPTIONS" });

  assert.equal(evil.status, 403);
  assert.equal(evil.headers.get("access-control-allow-origin"), null);
  assert.equal(plain.status, 401);
  assert.equal(plain.headers.get("access-control-allow-origin"), null);
  assert.equal(plain.headers.get("www-authenticate"), NO_TOKEN_CHALLENGE("/v3/mcp"));
});

test("the 401 and 403 answers to a trusted origin carry the CORS headers, so a browser can read the challenge", async (t) => {
  const { url } = await setup(t, () => ({ body: {} }));
  const origin = "http://localhost:6274";

  const noToken = await post(url, VALIDATE, { headers: { origin } });
  const bad = await post(url, VALIDATE, { token: "not-a-jwt", headers: { origin } });
  const scope = await post(url, VALIDATE, { token: await signToken({ scope: "read" }), headers: { origin } });

  assert.deepEqual([noToken.status, bad.status, scope.status], [401, 401, 403]);
  for (const response of [noToken, bad, scope]) {
    assert.equal(response.headers.get("access-control-allow-origin"), origin);
    assert.equal(response.headers.get("access-control-expose-headers"), "WWW-Authenticate, Mcp-Session-Id");
  }
  assert.equal(bad.headers.get("www-authenticate"), challenge("invalid_token", "The access token is invalid or has expired"));
});

test("the discovery documents answer a trusted origin with CORS headers and its preflight with 204, and refuse an untrusted one", async (t) => {
  const { url } = await setup(t, () => ({ body: {} }));
  const origin = "http://localhost:6274";

  for (const path of ["/.well-known/oauth-protected-resource", "/.well-known/oauth-protected-resource/mcp", "/.well-known/oauth-protected-resource/v3/mcp"]) {
    const get = await fetch(`${url}${path}`, { headers: { origin } });
    const preflight = await PREFLIGHT(origin, path, url);
    const evil = await fetch(`${url}${path}`, { headers: { origin: "https://evil.example" } });
    const plain = await fetch(`${url}${path}`);
    assert.deepEqual([get.status, preflight.status, evil.status, plain.status], [200, 204, 403, 200]);
    assert.equal(get.headers.get("access-control-allow-origin"), origin);
    assert.equal(preflight.headers.get("access-control-allow-origin"), origin);
    assert.equal(plain.headers.get("access-control-allow-origin"), null);
  }
});

test("MCP_ALLOWED_ORIGINS is a comma-separated list of exact origins, and anything else stops the start-up", () => {
  const env = { MCP_BASE_URL: BASE_URL, AUTH_JWT_SECRET: SECRET };

  assert.deepEqual(httpConfig(env).allowedOrigins, []);
  assert.deepEqual(httpConfig({ ...env, MCP_ALLOWED_ORIGINS: " https://a.example , http://localhost:5173,," }).allowedOrigins, ["https://a.example", "http://localhost:5173"]);
  for (const value of ["a.example", "https://a.example/", "https://a.example/path", "*", "https://a.example,null"]) {
    assert.throws(() => httpConfig({ ...env, MCP_ALLOWED_ORIGINS: value }), { message: /MCP_ALLOWED_ORIGINS/ });
  }
});
