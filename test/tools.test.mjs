import { test } from "node:test";
import assert from "node:assert/strict";
import { apiKeyCredentials } from "../build/auth/api-key.js";
import { connectMcp, headers, startApi, testClient } from "./helpers.mjs";

const TOOL_NAMES = [
  "get_person_profile",
  "get_company_profile",
  "get_company_posts",
  "search_companies",
  "search_company_logos",
  "find_work_emails",
  "validate_email",
];
const PERSON = {
  fullName: "Jane Example",
  contactInformation: { emails: [{ email: "jane@example.com", validity: "valid", type: "work" }] },
};

async function setup(t, respond) {
  const api = await startApi(respond);
  const mcp = await connectMcp(testClient(api.url));
  t.after(async () => {
    await mcp.close();
    await api.close();
  });
  return { api, client: mcp.client };
}

test("lists the seven v3 tools and get_more as read-only, with input and output schemas", async (t) => {
  const { client } = await setup(t, () => ({ body: {} }));

  const { tools } = await client.listTools();

  assert.deepEqual(tools.map((tool) => tool.name).sort(), [...TOOL_NAMES, "get_more"].sort());
  for (const tool of tools) {
    assert.equal(tool.annotations.readOnlyHint, true);
    assert.equal(tool.inputSchema.type, "object");
    assert.doesNotMatch(tool.description, /\bcredits? (each|per)\b|\$\d/);
    const fields = Object.keys(tool.outputSchema.properties).sort();
    if (tool.name === "get_more") {
      assert.deepEqual(Object.keys(tool.inputSchema.properties), ["cursor"]);
      assert.deepEqual(fields, ["changed", "chars", "creditCost", "from", "items", "list", "more", "nextCursor", "note", "path", "requestId", "restartCursor", "text"]);
    } else {
      assert.deepEqual(fields, ["creditCost", "data", "more", "note", "requestId"]);
    }
  }
});

test("get_company_posts, whose pages are free, does not say that a page read with get_more is charged, as get_company_profile does", async (t) => {
  const { client } = await setup(t, () => ({ body: {} }));

  const { tools } = await client.listTools();

  const description = (name) => tools.find((tool) => tool.name === name).description;
  assert.deepEqual(
    [description("get_company_posts").includes("is charged"), description("get_company_profile").includes("is charged")],
    [false, true],
  );
});

test("fields with no value are left out of data, in the structured result and in the text", async (t) => {
  const { client } = await setup(t, () => ({
    body: { emailStatus: "valid", isDomainCatchall: null, mxRecords: [], company: { name: "Example", hq: { state: null } } },
    headers: headers(1, "req-16"),
  }));

  const result = await client.callTool({ name: "validate_email", arguments: { email: "jane@example.com" } });

  assert.deepEqual(result.structuredContent, { data: { emailStatus: "valid", company: { name: "Example" } }, creditCost: 1, requestId: "req-16" });
  assert.deepEqual(JSON.parse(result.content[0].text), result.structuredContent);
});

test("get_person_profile returns the answer, the cost and the request id, also as JSON text", async (t) => {
  const { api, client } = await setup(t, () => ({ body: PERSON, headers: headers(1, "req-10") }));

  const result = await client.callTool({
    name: "get_person_profile",
    arguments: { profile: "https://linkedin.com/in/jane/", workEmail: "include" },
  });

  assert.equal(result.isError, undefined);
  assert.deepEqual(result.structuredContent, { data: PERSON, creditCost: 1, requestId: "req-10" });
  assert.deepEqual(JSON.parse(result.content[0].text), result.structuredContent);
  assert.deepEqual(api.requests[0].query, { profile: "https://linkedin.com/in/jane/", workEmail: "include" });
});

test("get_person_profile asks for exactly one identifier before calling the API", async (t) => {
  const { api, client } = await setup(t, () => ({ body: PERSON }));

  const two = await client.callTool({ name: "get_person_profile", arguments: { profile: "jane", email: "jane@example.com" } });
  const none = await client.callTool({ name: "get_person_profile", arguments: { workEmail: "include" } });

  assert.equal(two.isError, true);
  assert.equal(two.content[0].text, "Pass exactly one of profile, email, twitter, facebook, github — got profile, email.");
  assert.equal(none.isError, true);
  assert.equal(none.content[0].text, "Pass exactly one of profile, email, twitter, facebook, github.");
  assert.equal(api.requests.length, 0);
});

test("find_work_emails asks for a name and a domain before calling the API", async (t) => {
  const { api, client } = await setup(t, () => ({ body: {} }));

  const result = await client.callTool({ name: "find_work_emails", arguments: { full_name: "Jane Example" } });

  assert.equal(result.isError, true);
  assert.equal(result.content[0].text, "Pass full_name, or first_name and/or last_name, together with domain.");
  assert.equal(api.requests.length, 0);
});

test("search_companies returns the list of matches in data", async (t) => {
  const matches = [{ companyName: "Example Inc", linkedinUrl: "https://linkedin.com/company/example/" }];
  const { api, client } = await setup(t, () => ({ body: matches, headers: headers(1, "req-11") }));

  const result = await client.callTool({ name: "search_companies", arguments: { q: "example" } });

  assert.deepEqual(result.structuredContent.data, matches);
  assert.equal(api.requests[0].path, "/v3/company/search");
});

test("get_company_posts asks /v3/company/posts for the page that was asked for and returns it", async (t) => {
  const url = "https://www.linkedin.com/company/example-corp";
  const page = {
    posts: [{ title: "Example Corp is hiring", url: "https://www.linkedin.com/feed/update/urn:li:activity:7000000000000000051", publishedDate: "2026-12-01", likes: 12, comments: 3 }],
    page: 2,
    pageSize: 50,
    total: 51,
  };
  const { api, client } = await setup(t, () => ({ body: page, headers: headers(0, "req-17") }));

  const result = await client.callTool({ name: "get_company_posts", arguments: { url, page: 2, pageSize: 50 } });

  assert.equal(result.isError, undefined);
  assert.deepEqual(result.structuredContent, { data: page, creditCost: 0, requestId: "req-17" });
  assert.equal(api.requests.length, 1);
  assert.equal(api.requests[0].path, "/v3/company/posts");
  assert.deepEqual(api.requests[0].query, { url, page: "2", pageSize: "50" });
});

test("a company page the posts archive does not know comes back as the usual not-found error", async (t) => {
  const { client } = await setup(t, () => ({
    status: 404,
    body: { code: 404, name: "Not Found", description: "Company not found" },
    headers: headers(0, "req-18"),
  }));

  const result = await client.callTool({ name: "get_company_posts", arguments: { url: "https://www.linkedin.com/company/unknown-corp" } });

  assert.equal(result.isError, true);
  assert.equal(
    result.content[0].text,
    "Not found: Company not found. Check the identifier (URL, username, email or domain), or look it up by another identifier. (credits charged: 0, request id: req-18)",
  );
});

test("get_company_posts refuses maxAgeSeconds before the API is called", async (t) => {
  const { api, client } = await setup(t, () => ({ body: {} }));

  const result = await client.callTool({
    name: "get_company_posts",
    arguments: { url: "https://www.linkedin.com/company/example-corp", maxAgeSeconds: 0 },
  });

  assert.equal(result.isError, true);
  assert.equal(result.content[0].text, "`maxAgeSeconds` is not a parameter of get_company_posts. Nothing was looked up or charged.");
  assert.equal(api.requests.length, 0);
});

test("a rejected key comes back as a tool error that names ENRICHLAYER_API_KEY", async (t) => {
  const { client } = await setup(t, () => ({
    status: 401,
    body: { code: 401, name: "Unauthorized", description: "Invalid API key" },
    headers: headers(0, "req-12"),
  }));

  const result = await client.callTool({ name: "validate_email", arguments: { email: "jane@example.com" } });

  assert.equal(result.isError, true);
  assert.equal(
    result.content[0].text,
    "The API key was rejected: Invalid API key. Set ENRICHLAYER_API_KEY to a valid key from https://enrichlayer.com/dashboard and restart the MCP server. (credits charged: 0, request id: req-12)",
  );
});

test("a key with a line break inside never reaches the tool result or the network", async (t) => {
  const api = await startApi(() => ({ body: {} }));
  const credentials = apiKeyCredentials({ ENRICHLAYER_API_KEY: "FAKE_REVIEW_KEY\nSECOND_LINE" });
  const mcp = await connectMcp(testClient(api.url, { credentials }));
  t.after(async () => {
    await mcp.close();
    await api.close();
  });

  const result = await mcp.client.callTool({ name: "validate_email", arguments: { email: "jane@example.com" } });

  assert.equal(result.isError, true);
  assert.equal(
    result.content[0].text,
    "ENRICHLAYER_API_KEY contains a space, a line break or another character an API key cannot have. Paste the key again from https://enrichlayer.com/dashboard into the env of this MCP server and restart the server.",
  );
  assert.doesNotMatch(JSON.stringify([result.content, result.structuredContent]), /FAKE_REVIEW_KEY|SECOND_LINE/);
  assert.equal(api.requests.length, 0);
});

test("an answer cut off after the headers keeps the cost, the request id and the advice", async (t) => {
  const { api, client } = await setup(t, () => ({
    body: '{"data": {"emailStatus": "va',
    headers: headers(1, "req-15"),
    dropAfterBody: true,
  }));

  const result = await client.callTool({ name: "validate_email", arguments: { email: "jane@example.com" } });

  assert.equal(result.isError, true);
  assert.equal(
    result.content[0].text,
    "The connection broke while the answer was arriving (HTTP 200). A call cut off before the answer arrives may still be charged. To get the copy that was saved in the meantime, call again without maxAgeSeconds; do not repeat a live lookup right away. (credits charged: 1, request id: req-15)",
  );
  assert.equal(api.requests.length, 1);
});

test("a 409 tells how old the cached copy is and how to accept it", async (t) => {
  const { client } = await setup(t, () => ({
    status: 409,
    body: { code: 409, name: "Conflict", description: "Freshness conflict", cachedProfileAgeSeconds: 864000 },
    headers: headers(0, "req-13"),
  }));

  const result = await client.callTool({ name: "get_company_profile", arguments: { url: "https://linkedin.com/company/example/", maxAgeSeconds: 60 } });

  assert.equal(result.isError, true);
  assert.equal(
    result.content[0].text,
    "No copy is fresh enough and a live lookup did not succeed: Freshness conflict. The newest cached copy is 10 days old (864000 s). Call again later, or set maxAgeSeconds to at least 864000 to accept it. (credits charged: 0, request id: req-13)",
  );
});

test("a 403 for missing credits says to top up, other 403s say the key cannot use the endpoint", async (t) => {
  const { client } = await setup(t, (request) => ({
    status: 403,
    body: {
      code: 403,
      name: "Forbidden",
      description:
        request.query.email === "credits@example.com"
          ? "Insufficient credits. You need 1 credits for this request. Please top-up your credits or modify your request."
          : "Account has been suspended. Please email support@enrichlayer.com for more information.",
    },
    headers: headers(0, "req-14"),
  }));

  const credits = await client.callTool({ name: "validate_email", arguments: { email: "credits@example.com" } });
  const suspended = await client.callTool({ name: "validate_email", arguments: { email: "jane@example.com" } });

  assert.equal(
    credits.content[0].text,
    "Not enough credits: Insufficient credits. You need 1 credits for this request. Please top-up your credits or modify your request. Top up the account at https://enrichlayer.com/dashboard, then call again. (credits charged: 0, request id: req-14)",
  );
  assert.equal(
    suspended.content[0].text,
    "Access denied for /v3/email/validate: Account has been suspended. Please email support@enrichlayer.com for more information. This key or its account cannot use this endpoint; use a key that can, or contact support@enrichlayer.com. (credits charged: 0, request id: req-14)",
  );
});

test("calls through MCP name the client in the user agent", async (t) => {
  const { api, client } = await setup(t, () => ({ body: {} }));

  await client.callTool({ name: "validate_email", arguments: { email: "jane@example.com" } });

  assert.match(api.requests[0].headers["user-agent"], /^enrichlayer-mcp-v3\/\d+\.\d+\.\d+ \(test-client\)$/);
});

test("a parameter the 0.3.0 contract renamed is refused before the API is called, naming the new one", async (t) => {
  const { api, client } = await setup(t, () => ({ body: {} }));

  const result = await client.callTool({
    name: "get_company_profile",
    arguments: { url: "https://www.linkedin.com/company/example-corp", fundingData: "include", exitData: "include" },
  });

  assert.equal(result.isError, true);
  assert.equal(
    result.content[0].text,
    "`fundingData` and `exitData` are not parameters of get_company_profile; `fundingData` is now `funding` and `exitData` is now `exits`. Nothing was looked up or charged.",
  );
  assert.equal(api.requests.length, 0);
});

test("an unknown parameter is refused before the API is called", async (t) => {
  const { api, client } = await setup(t, () => ({ body: PERSON }));

  const result = await client.callTool({ name: "get_person_profile", arguments: { profile: "jane", summary: "include" } });

  assert.equal(result.isError, true);
  assert.equal(result.content[0].text, "`summary` is not a parameter of get_person_profile. Nothing was looked up or charged.");
  assert.equal(api.requests.length, 0);
});

test("a parameter named like an Object.prototype key is refused before the API is called", async (t) => {
  const { api, client } = await setup(t, () => ({ body: {} }));

  const result = await client.callTool({
    name: "get_company_profile",
    arguments: { url: "https://www.linkedin.com/company/example-corp", toString: "include" },
  });

  assert.equal(result.isError, true);
  assert.equal(result.content[0].text, "`toString` is not a parameter of get_company_profile. Nothing was looked up or charged.");
  assert.equal(api.requests.length, 0);
});
