import { test } from "node:test";
import assert from "node:assert/strict";
import { CACHE_ONLY_MAX_AGE_SECONDS } from "../build/config.js";
import { readCursor } from "../build/fit/cursor.js";
import { bigPerson } from "./big-answers.mjs";
import { connectMcp, headers, startApi, testClient } from "./helpers.mjs";

const PERSON_TOOL = "enrichlayer_people_profile_enrich";
const COMPANY_TOOL = "enrichlayer_company_enrich";
const COMPANY_URL = "https://www.linkedin.com/company/example-corp";

async function setup(t, respond = () => ({ body: { fullName: "Jane Example" }, headers: headers(1, "req-1") })) {
  const api = await startApi(respond);
  const mcp = await connectMcp(testClient(api.url));
  t.after(async () => {
    await mcp.close();
    await api.close();
  });
  const { tools } = await mcp.client.listTools();
  return { api, client: mcp.client, tool: (name) => tools.find((candidate) => candidate.name === name) };
}

test("allowPaidRefresh is sent for a person when it is given", async (t) => {
  const { api, client } = await setup(t);

  const result = await client.callTool({ name: PERSON_TOOL, arguments: { profile: "jane", maxAgeSeconds: 60, allowPaidRefresh: "true" } });

  assert.equal(result.isError, undefined);
  assert.deepEqual(api.requests.map(({ path, query }) => ({ path, query })), [{ path: "/v3/person", query: { profile: "jane", maxAgeSeconds: "60", allowPaidRefresh: "true" } }]);
});

test("allowPaidRefresh is not sent when it is left out, also with a small maxAgeSeconds", async (t) => {
  const { api, client } = await setup(t);

  await client.callTool({ name: PERSON_TOOL, arguments: { profile: "jane", maxAgeSeconds: 0 } });

  assert.deepEqual(api.requests.map(({ query }) => query), [{ profile: "jane", maxAgeSeconds: "0" }]);
});

test("a company refuses allowPaidRefresh before the API is called, under its old name too", async (t) => {
  const { api, client } = await setup(t);

  for (const name of [COMPANY_TOOL, "get_company_profile"]) {
    const result = await client.callTool({ name, arguments: { url: COMPANY_URL, allowPaidRefresh: "true" } });

    assert.equal(result.isError, true, name);
    assert.equal(result.content[0].text, "`allowPaidRefresh` is not a parameter of enrichlayer_company_enrich. Nothing was looked up or charged.");
  }
  assert.equal(api.requests.length, 0);
});

test("the parameter says to set it only when the user asked for fresher data and accepts the cost", async (t) => {
  const { tool } = await setup(t);

  const { properties, required = [] } = tool(PERSON_TOOL).inputSchema;

  assert.equal(
    properties.allowPaidRefresh.description,
    'Allow a paid live refresh when maxAgeSeconds asks for fresher data than our freshness promise. Charged only when the refresh succeeds. Set it to "true" only when the user asked for fresher data and accepts that the call costs more. Default: false.',
  );
  assert.equal(required.includes("allowPaidRefresh"), false);
});

test("the person tool describes the free 409 and the paid lookup, and the company tool keeps its rule", async (t) => {
  const { tool } = await setup(t);

  const person = tool(PERSON_TOOL).description;
  const company = tool(COMPANY_TOOL).description;

  assert.ok(person.includes(
    "`maxAgeSeconds` is the oldest stored copy you accept. Leave it out unless the user asks for fresher data: we keep profiles within 90 days for people in the US and 180 days for everyone else, at no extra cost. If our copy is within that promise but older than `maxAgeSeconds`, the call fails with a free 409. With `allowPaidRefresh: \"true\"` it does a live lookup instead, which costs more and can take up to 5 minutes; set it only when the user asked for fresher data and accepts the cost.",
  ));
  assert.equal(person.includes("default 30 days"), false);
  assert.ok(company.includes(
    "`maxAgeSeconds` is the oldest cached copy you accept (default 30 days, usually answered in seconds). A small value starts a live lookup, which is slower and costs more: it can take up to 5 minutes and run past the time limit of the MCP client.",
  ));
  assert.equal(company.includes("allowPaidRefresh"), false);
});

test("a page of a person's list never repeats allowPaidRefresh, and enrichlayer_results_more says that only a company page can cost more", async (t) => {
  const { api, client, tool } = await setup(t, () => ({ body: bigPerson(), headers: headers(1, "req-p") }));

  const first = await client.callTool({ name: PERSON_TOOL, arguments: { profile: "jane-example", maxAgeSeconds: 0, allowPaidRefresh: "true" } });
  const { cursor } = first.structuredContent.more["experience"];
  await client.callTool({ name: "enrichlayer_results_more", arguments: { cursor } });

  assert.deepEqual(readCursor(cursor).a, { profile: "jane-example" });
  assert.deepEqual(api.requests.map(({ query }) => query), [
    { profile: "jane-example", maxAgeSeconds: "0", allowPaidRefresh: "true" },
    { profile: "jane-example", maxAgeSeconds: String(CACHE_ONLY_MAX_AGE_SECONDS) },
  ]);
  assert.ok(tool("enrichlayer_results_more").description.includes("For the few companies the source can serve only live, a page costs more."));
});

test("a 409 of a person tells how to accept the stored copy and when to allow the paid lookup", async (t) => {
  const { client } = await setup(t, () => ({
    status: 409,
    body: { code: 409, name: "Conflict", description: "A fresh profile could not be fetched", cachedProfileAgeSeconds: 864000 },
    headers: headers(0, "req-409"),
  }));

  const result = await client.callTool({ name: PERSON_TOOL, arguments: { profile: "jane", maxAgeSeconds: 60 } });

  assert.equal(result.isError, true);
  assert.equal(
    result.content[0].text,
    'No stored copy is as fresh as you asked. The newest is 10 days old (864000 s). To accept it, set maxAgeSeconds to 950400. If the user wants fresher data and accepts that it costs more, set allowPaidRefresh to "true". If it was already "true", the live lookup did not succeed: try again later. (credits charged: 0, request id: req-409)',
  );
});

test("a 409 of a person without the age asks to raise maxAgeSeconds", async (t) => {
  const { client } = await setup(t, () => ({
    status: 409,
    body: { code: 409, name: "Conflict", description: "A fresh profile could not be fetched" },
    headers: headers(0, "req-409b"),
  }));

  const result = await client.callTool({ name: PERSON_TOOL, arguments: { profile: "jane", maxAgeSeconds: 60 } });

  assert.equal(
    result.content[0].text,
    'No stored copy is as fresh as you asked. To accept an older copy, raise maxAgeSeconds. If the user wants fresher data and accepts that it costs more, set allowPaidRefresh to "true". If it was already "true", the live lookup did not succeed: try again later. (credits charged: 0, request id: req-409b)',
  );
});

test("no tool is called a beta", async (t) => {
  const { client } = await setup(t);

  const { tools } = await client.listTools();

  assert.deepEqual(tools.filter((tool) => /\bbeta\b/i.test(tool.description)).map((tool) => tool.name), []);
});
