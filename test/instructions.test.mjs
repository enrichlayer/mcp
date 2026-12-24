import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { fileURLToPath } from "node:url";
import { toNodeHandler } from "@modelcontextprotocol/node";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import { SignJWT } from "jose";
import { createHttpApp } from "../build/http-app.js";
import { connectMcp, testClient } from "./helpers.mjs";

const SECRET = "test-secret-for-the-hosted-connector";
const BASE_URL = "https://connector.example.com";
const STDIO_ENTRY = fileURLToPath(new URL("../build/index.js", import.meta.url));
const NO_API = "http://127.0.0.1:1";

const INSTRUCTIONS = [
  "The Enrich Layer v3 server gets professional and company profiles for sales, recruiting and market research, finds professionals and their contact details (work and personal email, phone numbers), reads company posts, searches companies by name, and validates emails.",
  "It has no jobs, school profiles, company search by location, size or industry, or reverse phone lookup. If asked for one, tell the user that this server cannot do it, and stop. Do not work around it with other paid calls or with guesses.",
  "Answer about a specific company or person from a lookup here, not from general knowledge. People search costs no credits. Pass a teaser's `personId` to enrichlayer_people_profile_enrich or enrichlayer_people_contact_enrich only for people the user wants. Add options only when asked. Set a small `maxAgeSeconds` only when asked for fresh data. Before more than five paid calls, say how many it takes. Do not repeat a lookup with guessed inputs.",
].join("\n\n");

async function hosted(t) {
  const app = createHttpApp({ baseUrl: BASE_URL, jwtSecret: SECRET, apiBaseUrl: NO_API, write: () => {} });
  const server = createServer(toNodeHandler(app));
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(async () => {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
    await app.close();
  });
  const token = await new SignJWT({ api_key: "test-key-from-token", scope: "api" })
    .setProtectedHeader({ alg: "HS256" })
    .setSubject("client-1")
    .setIssuer(BASE_URL)
    .setAudience(BASE_URL)
    .setIssuedAt()
    .setExpirationTime("1h")
    .sign(new TextEncoder().encode(SECRET));
  return async (path, clientOptions) => {
    const client = new Client({ name: "test-client", version: "0.0.0" }, clientOptions);
    const requestInit = { headers: { Authorization: `Bearer ${token}` } };
    await client.connect(new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${server.address().port}${path}`), { requestInit }));
    t.after(() => client.close());
    return client;
  };
}

test("the stdio server gives its instructions when a client connects", async (t) => {
  const client = new Client({ name: "test-client", version: "0.0.0" });
  const env = { PATH: process.env.PATH, ENRICHLAYER_API_KEY: "test-key", ENRICHLAYER_API_BASE_URL: NO_API };
  await client.connect(new StdioClientTransport({ command: process.execPath, args: [STDIO_ENTRY], env }));
  t.after(() => client.close());

  assert.equal(client.getInstructions(), INSTRUCTIONS);
});

test("the hosted server gives the same instructions on /v3/mcp and on /mcp", async (t) => {
  const connect = await hosted(t);

  const versioned = await connect("/v3/mcp");
  const root = await connect("/mcp");

  assert.equal(versioned.getInstructions(), INSTRUCTIONS);
  assert.equal(root.getInstructions(), INSTRUCTIONS);
});

test("a client of the 2026-07-28 protocol, which never sends initialize, gets the instructions from server/discover", async (t) => {
  const connect = await hosted(t);

  const client = await connect("/mcp", { versionNegotiation: { mode: "auto" } });

  assert.equal(client.getNegotiatedProtocolVersion(), "2026-07-28");
  assert.equal(client.getInstructions(), INSTRUCTIONS);
});

test("the instructions are no longer than 150 words", async (t) => {
  const mcp = await connectMcp(testClient(NO_API));
  t.after(mcp.close);

  const words = mcp.client.getInstructions().split(/\s+/).length;

  assert.ok(words <= 150, `the instructions are ${words} words`);
});

test("no sentence of the instructions is repeated in a tool description", async (t) => {
  const mcp = await connectMcp(testClient(NO_API));
  t.after(mcp.close);

  const { tools } = await mcp.client.listTools();

  const sentences = mcp.client.getInstructions().split(/(?<=\.)\s+/);
  assert.deepEqual(
    sentences.filter((sentence) => tools.some((tool) => tool.description.includes(sentence))),
    [],
  );
});
