import { test } from "node:test";
import assert from "node:assert/strict";
import { RENAMED_TOOLS } from "../build/tools/renamed-tools.js";
import { bigCompany } from "./big-answers.mjs";
import { connectMcp, headers, startApi, testClient } from "./helpers.mjs";

async function setup(t, body) {
  const api = await startApi(() => ({ body, headers: headers(1, "req-1") }));
  const mcp = await connectMcp(testClient(api.url));
  t.after(async () => {
    await mcp.close();
    await api.close();
  });
  return { api, client: mcp.client };
}

const COMPANY_URL = "https://www.linkedin.com/company/example-corp";
const include = (...names) => Object.fromEntries(names.map((name) => [name, "include"]));
const PERSON_SECTIONS = include("socialLink", "phoneNumber", "personalEmail", "workEmail", "careerInsight", "developerProfile", "activities");
const COMPANY_SECTIONS = include("funding", "exits", "acquisitions", "extra", "activities");
const SEARCH = { filters: { firstName: "jane" }, pageSize: 5 };

// The request each tool sent under its old name in version 0.7.2: [old name, arguments, method, path, query, body].
const REQUESTS = [
  ["search_people", SEARCH, "POST", "/v3/person/search", {}, SEARCH],
  ["get_person_profile", { profile: "jane" }, "GET", "/v3/person", { profile: "jane" }],
  ["get_person_profile", { email: "jane@example.com", ...PERSON_SECTIONS, maxAgeSeconds: 60 }, "GET", "/v3/person", { email: "jane@example.com", ...PERSON_SECTIONS, maxAgeSeconds: "60" }],
  ["get_person_profile", { profile: "jane", maxAgeSeconds: 60, allowPaidRefresh: "true" }, "GET", "/v3/person", { profile: "jane", maxAgeSeconds: "60", allowPaidRefresh: "true" }],
  ["find_work_emails", { full_name: "Jane Example", domain: "example.com" }, "GET", "/v3/email/prospect", { full_name: "Jane Example", domain: "example.com" }],
  ["validate_email", { email: "jane@example.com" }, "GET", "/v3/email/validate", { email: "jane@example.com" }],
  ["search_companies", { q: "example" }, "GET", "/v3/company/search", { q: "example" }],
  ["get_company_profile", { url: COMPANY_URL, ...COMPANY_SECTIONS, maxAgeSeconds: 60 }, "GET", "/v3/company", { url: COMPANY_URL, ...COMPANY_SECTIONS, maxAgeSeconds: "60" }],
  ["get_company_posts", { url: COMPANY_URL }, "GET", "/v3/company/posts", { url: COMPANY_URL, pageSize: "25" }],
  ["search_company_logos", { q: "example" }, "GET", "/v3/company/logo", { q: "example" }],
  ["get_credit_balance", {}, "GET", "/v3/credit-balance", {}],
];

for (const [oldName, args, method, path, query, body] of REQUESTS) {
  test(`${RENAMED_TOOLS[oldName]} and its old name ${oldName} send the same one request and give the same result for ${Object.keys(args).join(", ") || "no parameters"}`, async (t) => {
    const isList = method === "GET" && /\/(search|logo)$/.test(path);
    const { api, client } = await setup(t, isList ? [{ name: "Example" }] : { name: "Example" });

    const result = await client.callTool({ name: RENAMED_TOOLS[oldName], arguments: args });
    const old = await client.callTool({ name: oldName, arguments: args });

    assert.equal(result.isError, undefined, result.content?.[0]?.text);
    assert.deepEqual(old, result);
    assert.equal(api.requests.length, 2);
    for (const request of api.requests) {
      assert.deepEqual([request.method, request.path, request.query], [method, path, query]);
      if (body) assert.deepEqual(typeof request.body === "string" ? JSON.parse(request.body) : request.body, body);
    }
  });
}

test("every renamed tool except get_more, whose requests its own tests check, has its request checked here", () => {
  assert.deepEqual([...new Set(REQUESTS.map(([name]) => name)), "get_more"].sort(), Object.keys(RENAMED_TOOLS).sort());
});

test("the old names are not listed", async (t) => {
  const { client } = await setup(t, {});

  const { tools } = await client.listTools();

  const names = tools.map((tool) => tool.name);
  assert.deepEqual(names.filter((name) => Object.hasOwn(RENAMED_TOOLS, name)), []);
  for (const newName of Object.values(RENAMED_TOOLS)) assert.ok(names.includes(newName), newName);
});

test("an old name refuses an unknown parameter or a bad cursor as the new name does, before the API is called", async (t) => {
  const { api, client } = await setup(t, {});

  for (const [oldName, newName] of Object.entries(RENAMED_TOOLS)) {
    const args = oldName === "get_more" ? { cursor: "nonsense" } : { notAParameter: 1 };
    const result = await client.callTool({ name: newName, arguments: args });
    const old = await client.callTool({ name: oldName, arguments: args });

    assert.equal(result.isError, true, newName);
    assert.deepEqual(old, result);
  }
  assert.equal(api.requests.length, 0);
});

test("an old name reports an API error as the new name does", async (t) => {
  const api = await startApi(() => ({ status: 404, body: { code: 404, name: "Not Found", description: "Person not found" }, headers: headers(0, "req-1") }));
  const mcp = await connectMcp(testClient(api.url));
  t.after(async () => {
    await mcp.close();
    await api.close();
  });

  const result = await mcp.client.callTool({ name: "enrichlayer_people_profile_enrich", arguments: { profile: "jane" } });
  const old = await mcp.client.callTool({ name: "get_person_profile", arguments: { profile: "jane" } });

  assert.equal(result.isError, true);
  assert.deepEqual(old, result);
});

test("get_more reads a cursor as enrichlayer_results_more does", async (t) => {
  const { api, client } = await setup(t, bigCompany());
  const first = await client.callTool({ name: "get_company_profile", arguments: { url: COMPANY_URL } });
  const { cursor } = first.structuredContent.more.affiliatedCompanies;

  const page = await client.callTool({ name: "enrichlayer_results_more", arguments: { cursor } });
  const old = await client.callTool({ name: "get_more", arguments: { cursor } });

  assert.equal(page.structuredContent.path, "affiliatedCompanies");
  assert.deepEqual(old, page);
  assert.deepEqual(api.requests[2].query, api.requests[1].query);
});
