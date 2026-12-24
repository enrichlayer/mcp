import { test } from "node:test";
import assert from "node:assert/strict";
import { RENAMED_TOOLS } from "../build/tools/renamed-tools.js";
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
  ["find_work_emails", { full_name: "Jane Example", domain: "example.com" }, "GET", "/v3/email/prospect", { full_name: "Jane Example", domain: "example.com" }],
  ["validate_email", { email: "jane@example.com" }, "GET", "/v3/email/validate", { email: "jane@example.com" }],
  ["search_companies", { q: "example" }, "GET", "/v3/company/search", { q: "example" }],
  ["get_company_profile", { url: COMPANY_URL, ...COMPANY_SECTIONS, maxAgeSeconds: 60 }, "GET", "/v3/company", { url: COMPANY_URL, ...COMPANY_SECTIONS, maxAgeSeconds: "60" }],
  ["get_company_posts", { url: COMPANY_URL }, "GET", "/v3/company/posts", { url: COMPANY_URL, pageSize: "25" }],
  ["search_company_logos", { q: "example" }, "GET", "/v3/company/logo", { q: "example" }],
  ["get_credit_balance", {}, "GET", "/v3/credit-balance", {}],
];

for (const [oldName, args, method, path, query, body] of REQUESTS) {
  test(`${RENAMED_TOOLS[oldName]} sends the one request that ${oldName} sent for ${Object.keys(args).join(", ") || "no parameters"}`, async (t) => {
    const { api, client } = await setup(t, path.endsWith("/search") && method === "GET" || path.endsWith("/logo") ? [] : {});

    const result = await client.callTool({ name: RENAMED_TOOLS[oldName], arguments: args });

    assert.equal(result.isError, undefined, result.content?.[0]?.text);
    assert.equal(api.requests.length, 1);
    const [request] = api.requests;
    assert.deepEqual([request.method, request.path, request.query], [method, path, query]);
    if (body) assert.deepEqual(typeof request.body === "string" ? JSON.parse(request.body) : request.body, body);
  });
}

test("every renamed tool except get_more, whose requests its own tests check, has its request checked here", () => {
  assert.deepEqual([...new Set(REQUESTS.map(([name]) => name)), "get_more"].sort(), Object.keys(RENAMED_TOOLS).sort());
});

const WORK = { email: "jane@example.com", type: "work" };
const PERSONAL = { email: "jane@gmail.example", type: "personal" };
const PHONES = ["+1 555 0100"];

for (const [options, contactInformation] of [
  [[], undefined],
  [["workEmail"], { emails: [WORK] }],
  [["personalEmail"], { emails: [PERSONAL] }],
  [["phoneNumber"], { phoneNumbers: PHONES }],
  [["workEmail", "personalEmail", "phoneNumber"], { emails: [WORK, PERSONAL], phoneNumbers: PHONES }],
]) {
  test(`a person asked for with ${options.join(", ") || "no contact option"} has only those contact details when the API returns all of them`, async (t) => {
    const { client } = await setup(t, { fullName: "Jane Example", contactInformation: { emails: [WORK, PERSONAL], phoneNumbers: PHONES } });

    const result = await client.callTool({ name: "enrichlayer_people_profile_enrich", arguments: { profile: "jane", ...include(...options) } });

    assert.deepEqual(result.structuredContent.data, { fullName: "Jane Example", ...(contactInformation && { contactInformation }) });
  });
}

for (const [options, expected] of [
  [["workEmail", "personalEmail"], ["jane@example.com", "jane@gmail.example", "jane@unclassified.example"]],
  [["workEmail"], ["jane@example.com"]],
  [["personalEmail"], ["jane@gmail.example"]],
]) {
  const isBoth = options.length === 2;
  test(`an email the API did not classify is ${isBoth ? "kept" : "dropped"} when ${options.join(" and ")} ${isBoth ? "are" : "is"} asked for`, async (t) => {
    const emails = [WORK, PERSONAL, { email: "jane@unclassified.example", type: null }];
    const { client } = await setup(t, { fullName: "Jane Example", contactInformation: { emails } });

    const result = await client.callTool({ name: "enrichlayer_people_profile_enrich", arguments: { profile: "jane", ...include(...options) } });

    assert.deepEqual(result.structuredContent.data.contactInformation.emails.map(({ email }) => email), expected);
  });
}
