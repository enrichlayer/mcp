import { test } from "node:test";
import assert from "node:assert/strict";
import { CACHE_ONLY_MAX_AGE_SECONDS } from "../build/config.js";
import { readCursor } from "../build/fit/cursor.js";
import { bigCompany, bigPerson } from "./big-answers.mjs";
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

test("allowPaidRefresh is sent for a company when it is given, under the old tool name too", async (t) => {
  const { api, client } = await setup(t);

  for (const name of [COMPANY_TOOL, "get_company_profile"]) {
    const result = await client.callTool({ name, arguments: { url: COMPANY_URL, maxAgeSeconds: 60, allowPaidRefresh: "true" } });

    assert.equal(result.isError, undefined, name);
  }
  const request = { path: "/v3/company", query: { url: COMPANY_URL, maxAgeSeconds: "60", allowPaidRefresh: "true" } };
  assert.deepEqual(api.requests.map(({ path, query }) => ({ path, query })), [request, request]);
});

test("allowPaidRefresh is not sent for a company when it is left out, also with a small maxAgeSeconds", async (t) => {
  const { api, client } = await setup(t);

  await client.callTool({ name: COMPANY_TOOL, arguments: { url: COMPANY_URL, maxAgeSeconds: 0 } });

  assert.deepEqual(api.requests.map(({ query }) => query), [{ url: COMPANY_URL, maxAgeSeconds: "0" }]);
});

test("the parameter says to set it only when the user asked for fresher data and accepts the cost", async (t) => {
  const { tool } = await setup(t);

  for (const name of [PERSON_TOOL, COMPANY_TOOL]) {
    const { properties, required = [] } = tool(name).inputSchema;

    assert.equal(
      properties.allowPaidRefresh.description,
      'Allow a paid live refresh when maxAgeSeconds asks for fresher data than our freshness promise. Charged only when the refresh succeeds. Set it to "true" only when the user asked for fresher data and accepts that the call costs more. Default: false.',
      name,
    );
    assert.equal(required.includes("allowPaidRefresh"), false, name);
  }
});

test("the person and the company tool describe the free 409 and the paid lookup, each with its own promise", async (t) => {
  const { tool } = await setup(t);

  const person = tool(PERSON_TOOL).description;
  const company = tool(COMPANY_TOOL).description;

  assert.ok(person.includes(
    "`maxAgeSeconds` is the oldest stored copy you accept. Leave it out unless the user asks for fresher data: we keep profiles within 90 days for people in the US and 180 days for everyone else, at no extra cost. If our copy is within that promise but older than `maxAgeSeconds`, the call fails with a free 409. With `allowPaidRefresh: \"true\"` it does a live lookup instead, which costs more and can take up to 5 minutes; set it only when the user asked for fresher data and accepts the cost.",
  ));
  assert.equal(person.includes("default 30 days"), false);
  assert.ok(company.includes(
    "`maxAgeSeconds` is the oldest stored copy you accept. Leave it out unless the user asks for fresher data: we keep company profiles within 30 days, at no extra cost. If our copy is within that promise but older than `maxAgeSeconds`, the call fails with a free 409. With `allowPaidRefresh: \"true\"` it does a live lookup instead, which costs more and can take up to 5 minutes; set it only when the user asked for fresher data and accepts the cost.",
  ));
});

test("a page of a person's list never repeats allowPaidRefresh", async (t) => {
  const { api, client } = await setup(t, () => ({ body: bigPerson(), headers: headers(1, "req-p") }));

  const first = await client.callTool({ name: PERSON_TOOL, arguments: { profile: "jane-example", maxAgeSeconds: 0, allowPaidRefresh: "true" } });
  const { cursor } = first.structuredContent.more["experience"];
  await client.callTool({ name: "enrichlayer_results_more", arguments: { cursor } });

  assert.deepEqual(readCursor(cursor).a, { profile: "jane-example" });
  assert.deepEqual(api.requests.map(({ query }) => query), [
    { profile: "jane-example", maxAgeSeconds: "0", allowPaidRefresh: "true" },
    { profile: "jane-example", maxAgeSeconds: String(CACHE_ONLY_MAX_AGE_SECONDS) },
  ]);
});

test("a page of a company's list never repeats allowPaidRefresh", async (t) => {
  const { api, client } = await setup(t, () => ({ body: bigCompany(), headers: headers(1, "req-c") }));

  const first = await client.callTool({ name: COMPANY_TOOL, arguments: { url: COMPANY_URL, maxAgeSeconds: 0, allowPaidRefresh: "true" } });
  await client.callTool({ name: "enrichlayer_results_more", arguments: { cursor: first.structuredContent.more.affiliatedCompanies.cursor } });

  assert.deepEqual(api.requests.map(({ query }) => query), [
    { url: COMPANY_URL, maxAgeSeconds: "0", allowPaidRefresh: "true" },
    { url: COMPANY_URL, maxAgeSeconds: String(CACHE_ONLY_MAX_AGE_SECONDS) },
  ]);
});

const DAY = 86_400;
const conflict = (cachedProfileAgeSeconds) => () => ({
  status: 409,
  body: { code: 409, name: "Conflict", description: "A fresh profile could not be fetched", reason: "freshness_conflict", cachedProfileAgeSeconds },
  headers: headers(0, "req-409c"),
});

test("a 409 of a company whose copy is within 30 days tells how to accept it and when to allow the paid lookup", async (t) => {
  const { client } = await setup(t, conflict(30 * DAY));

  const result = await client.callTool({ name: COMPANY_TOOL, arguments: { url: COMPANY_URL, maxAgeSeconds: 60 } });

  assert.equal(result.isError, true);
  assert.equal(
    result.content[0].text,
    'No stored copy is as fresh as you asked. The newest is 30 days old (2592000 s). To accept it, set maxAgeSeconds to 2678400. If the user wants fresher data and accepts that it costs more, set allowPaidRefresh to "true". If it was already "true", the live lookup did not succeed: try again later. (credits charged: 0, request id: req-409c)',
  );
});

test("a 409 of a company whose copy is older than 30 days says that the live lookup did not succeed and offers no paid one", async (t) => {
  const { client } = await setup(t, conflict(40 * DAY));

  const result = await client.callTool({ name: COMPANY_TOOL, arguments: { url: COMPANY_URL } });

  assert.equal(result.isError, true);
  assert.equal(
    result.content[0].text,
    "The newest stored copy is 40 days old (3456000 s), and a live lookup did not succeed. Try again later, or set maxAgeSeconds to 3542400 to accept the stored copy. (credits charged: 0, request id: req-409c)",
  );
});

test("a 409 of a company without the age asks to raise maxAgeSeconds", async (t) => {
  const { client } = await setup(t, conflict(undefined));

  const result = await client.callTool({ name: COMPANY_TOOL, arguments: { url: COMPANY_URL, maxAgeSeconds: 60 } });

  assert.equal(
    result.content[0].text,
    'No stored copy is as fresh as you asked. To accept an older copy, raise maxAgeSeconds. If the user wants fresher data and accepts that it costs more, set allowPaidRefresh to "true". If it was already "true", the live lookup did not succeed: try again later. (credits charged: 0, request id: req-409c)',
  );
});

test("a 409 of a person whose copy is older than 30 days still tells when to allow the paid lookup", async (t) => {
  const { client } = await setup(t, conflict(40 * DAY));

  const result = await client.callTool({ name: PERSON_TOOL, arguments: { profile: "jane", maxAgeSeconds: 60 } });

  assert.ok(result.content[0].text.includes('set allowPaidRefresh to "true"'));
});

test("a 409 of a person whose copy is within 180 days still tells when to allow the paid lookup, since the server does not know the country", async (t) => {
  const { client } = await setup(t, conflict(180 * DAY));

  const result = await client.callTool({ name: PERSON_TOOL, arguments: { profile: "jane", maxAgeSeconds: 60 } });

  assert.equal(
    result.content[0].text,
    'No stored copy is as fresh as you asked. The newest is 180 days old (15552000 s). To accept it, set maxAgeSeconds to 15638400. If the user wants fresher data and accepts that it costs more, set allowPaidRefresh to "true". If it was already "true", the live lookup did not succeed: try again later. (credits charged: 0, request id: req-409c)',
  );
});

test("a 409 of a person whose copy is older than 180 days says that the live lookup did not succeed and offers no paid one", async (t) => {
  const { client } = await setup(t, conflict(181 * DAY));

  const result = await client.callTool({ name: PERSON_TOOL, arguments: { profile: "jane" } });

  assert.equal(result.isError, true);
  assert.equal(
    result.content[0].text,
    "The newest stored copy is 181 days old (15638400 s), and a live lookup did not succeed. Try again later, or set maxAgeSeconds to 15724800 to accept the stored copy. (credits charged: 0, request id: req-409c)",
  );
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
