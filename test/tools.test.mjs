import { test } from "node:test";
import assert from "node:assert/strict";
import { apiKeyCredentials } from "../build/auth/api-key.js";
import { readSpec } from "../scripts/spec-files.mjs";
import { postsPage } from "./big-answers.mjs";
import { connectMcp, headers, startApi, testClient } from "./helpers.mjs";

const TOOL_NAMES = [
  "enrichlayer_people_profile_enrich",
  "enrichlayer_company_enrich",
  "enrichlayer_company_posts",
  "enrichlayer_company_search",
  "enrichlayer_job_enrich",
  "enrichlayer_people_search",
  "enrichlayer_company_logo_search",
  "enrichlayer_work_contact_find",
  "enrichlayer_contact_validate",
  "enrichlayer_credits_check",
  "enrichlayer_rate_limits_check",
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

test("lists the eleven v3 tools and enrichlayer_results_more as read-only, with input and output schemas", async (t) => {
  const { client } = await setup(t, () => ({ body: {} }));

  const { tools } = await client.listTools();

  assert.deepEqual(tools.map((tool) => tool.name).sort(), [...TOOL_NAMES, "enrichlayer_results_more"].sort());
  for (const tool of tools) {
    assert.equal(tool.annotations.readOnlyHint, true);
    assert.equal(tool.inputSchema.type, "object");
    assert.doesNotMatch(tool.description, /\bcredits? (each|per)\b|\$\d/);
    const fields = Object.keys(tool.outputSchema.properties).sort();
    if (tool.name === "enrichlayer_results_more") {
      assert.deepEqual(Object.keys(tool.inputSchema.properties), ["cursor"]);
      assert.deepEqual(fields, ["changed", "chars", "creditCost", "from", "items", "list", "more", "nextCursor", "note", "path", "requestId", "restartCursor", "text"]);
    } else {
      assert.deepEqual(fields, tool.name === "enrichlayer_people_search" ? ["creditCost", "data", "freeResults", "more", "note", "requestId"] : ["creditCost", "data", "more", "note", "requestId"]);
    }
  }
});

test("the person tools say where to read about data sources, legal basis and opt-out, and what is left out by default", async (t) => {
  const { client, close } = await connectMcp(async () => assert.fail("no call expected"));
  t.after(close);
  const { tools } = await client.listTools();
  const description = (name) => tools.find((tool) => tool.name === name).description;
  const links = "Data sources and legal basis: https://enrichlayer.com/privacy-policy. Opt-out: https://enrichlayer.com/trust-center.";
  for (const name of ["enrichlayer_people_profile_enrich", "enrichlayer_work_contact_find", "enrichlayer_job_enrich"]) assert.ok(description(name).includes(links), name);
  assert.match(description("enrichlayer_work_contact_find"), /It returns work email addresses only, not phone numbers\./);
  assert.match(description("enrichlayer_contact_validate"), /It does not check phone numbers\./);
  assert.ok(description("enrichlayer_people_profile_enrich").includes(
    "A work email, recent posts and published articles are returned only when requested. It does not return personal email addresses or phone numbers.",
  ));
  assert.match(description("enrichlayer_people_profile_enrich"), /`activities` \(recent posts and published articles\)\./);
  const person = tools.find((tool) => tool.name === "enrichlayer_people_profile_enrich");
  assert.equal(
    person.inputSchema.properties.activities.description,
    "Include up to 100 of the most recent posts from the person page, newest first with undated posts last, returned in the `activities` section. The articles the person published come with them. Default: exclude.",
  );
});

test("enrichlayer_company_posts, whose pages are free, does not say that a page read with enrichlayer_results_more is charged, as enrichlayer_company_enrich does", async (t) => {
  const { client } = await setup(t, () => ({ body: {} }));

  const { tools } = await client.listTools();

  const description = (name) => tools.find((tool) => tool.name === name).description;
  assert.deepEqual(
    [description("enrichlayer_company_posts").includes("is charged"), description("enrichlayer_company_enrich").includes("is charged")],
    [false, true],
  );
});

test("fields with no value are left out of data, in the structured result and in the text", async (t) => {
  const { client } = await setup(t, () => ({
    body: { emailStatus: "valid", isDomainCatchall: null, mxRecords: [], company: { name: "Example", hq: { state: null } } },
    headers: headers(1, "req-16"),
  }));

  const result = await client.callTool({ name: "enrichlayer_contact_validate", arguments: { email: "jane@example.com" } });

  assert.deepEqual(result.structuredContent, { data: { emailStatus: "valid", company: { name: "Example" } }, creditCost: 1, requestId: "req-16" });
  assert.deepEqual(JSON.parse(result.content[0].text), result.structuredContent);
});

test("enrichlayer_contact_validate refuses text that is not something@something before the API is called", async (t) => {
  const { api, client } = await setup(t, () => ({ body: {} }));

  for (const email of ["not-an-email", "@", "jane@", "@example.com", "not an @ email"]) {
    const result = await client.callTool({ name: "enrichlayer_contact_validate", arguments: { email } });

    assert.equal(result.isError, true, email);
    assert.equal(result.content[0].text, "`email` must be an email address, such as jane@example.com. Nothing was looked up or charged.");
  }
  assert.equal(api.requests.length, 0);
});

test("a profile names in `note` the requested sections that returned nothing, and only those", async (t) => {
  const person = { fullName: "Jane Example", contactInformation: { emails: [{ email: "jane@gmail.example", type: "personal" }] }, careerInsight: { seniority: null, skills: [] }, activities: { posts: [{ title: "An example post" }] } };
  const { client } = await setup(t, () => ({ body: person, headers: headers(1, "req-20") }));

  const result = await client.callTool({
    name: "enrichlayer_people_profile_enrich",
    arguments: { profile: "jane-example", workEmail: "include", careerInsight: "include", activities: "include" },
  });

  assert.deepEqual(result.structuredContent, {
    data: { fullName: "Jane Example", contactInformation: { emails: [{ email: "jane@gmail.example", type: "personal" }] }, activities: { posts: [{ title: "An example post" }] } },
    creditCost: 1,
    requestId: "req-20",
    note: "These requested sections returned nothing: `workEmail`, `careerInsight`.",
  });
});

const ARTICLES = [{ title: "An example article", url: "https://www.linkedin.com/pulse/example", publishedDate: "2026-01-02", author: null, imageUrl: null }];
const PUBLISHED = [{ title: "An example article", url: "https://www.linkedin.com/pulse/example", publishedDate: "2026-01-02" }];

for (const name of ["enrichlayer_people_profile_enrich", "get_person_profile"]) {
  for (const args of [{}, { activities: "exclude" }]) {
    test(`${name} leaves out the articles the API returns unasked, and nothing else, with ${JSON.stringify(args)}`, async (t) => {
      const { client } = await setup(t, () => ({ body: { fullName: "Jane Example", activities: { posts: [], articles: ARTICLES }, groups: [{ name: "A group" }] }, headers: headers(1, "req-30") }));

      const result = await client.callTool({ name, arguments: { profile: "jane-example", ...args } });

      assert.deepEqual(result.structuredContent, { data: { fullName: "Jane Example", groups: [{ name: "A group" }] }, creditCost: 1, requestId: "req-30" });
      assert.deepEqual(JSON.parse(result.content[0].text), result.structuredContent);
    });
  }

  test(`${name} returns posts and articles when activities was asked for`, async (t) => {
    const { client } = await setup(t, () => ({ body: { fullName: "Jane Example", activities: { posts: [{ title: "A post" }], articles: ARTICLES } }, headers: headers(1, "req-31") }));

    const result = await client.callTool({ name, arguments: { profile: "jane-example", activities: "include" } });

    assert.deepEqual(result.structuredContent, { data: { fullName: "Jane Example", activities: { posts: [{ title: "A post" }], articles: PUBLISHED } }, creditCost: 1, requestId: "req-31" });
  });
}

test("only the articles are left out of `activities`: posts the API returns unasked stay", async (t) => {
  const { client } = await setup(t, () => ({ body: { activities: { posts: [{ title: "A post" }], articles: ARTICLES } }, headers: headers(1, "req-32") }));

  const result = await client.callTool({ name: "enrichlayer_people_profile_enrich", arguments: { profile: "jane-example" } });

  assert.deepEqual(result.structuredContent.data, { activities: { posts: [{ title: "A post" }] } });
});

test("the articles are left out of a person's answer only", async (t) => {
  const { client } = await setup(t, () => ({ body: { name: "Example Corp", activities: { articles: ARTICLES } }, headers: headers(1, "req-33") }));

  const result = await client.callTool({ name: "enrichlayer_company_enrich", arguments: { domain: "example.com" } });

  assert.deepEqual(result.structuredContent.data, { name: "Example Corp", activities: { articles: PUBLISHED } });
});

test("a long list of articles is named in `more` and read with enrichlayer_results_more when activities was asked for, and is not named otherwise", async (t) => {
  const articles = Array.from({ length: 58 }, (_, i) => ({ title: `Article ${i}: ${"an example thought ".repeat(25)}`, url: `https://www.linkedin.com/pulse/example-${i}` }));
  const { api, client } = await setup(t, () => ({ body: { fullName: "Jane Example", slug: { linkedin: "jane-example" }, activities: { posts: [], articles } }, headers: headers(1, "req-34") }));
  const call = (args) => client.callTool({ name: "enrichlayer_people_profile_enrich", arguments: { profile: "jane-example", ...args } });

  const unasked = await call({});
  const asked = await call({ activities: "include" });
  const read = [];
  for (let cursor = asked.structuredContent.more["activities.articles"].cursor; cursor; ) {
    const page = await client.callTool({ name: "enrichlayer_results_more", arguments: { cursor } });
    read.push(...page.structuredContent.list);
    cursor = page.structuredContent.nextCursor;
  }

  assert.deepEqual(unasked.structuredContent, { data: { fullName: "Jane Example", slug: { linkedin: "jane-example" } }, creditCost: 1, requestId: "req-34" });
  assert.deepEqual(read, articles);
  assert.equal(api.requests.at(-1).query.activities, "include");
});

test("a company names in `note` a requested section that returned nothing", async (t) => {
  const { client } = await setup(t, () => ({ body: { name: "Example Corp", funding: { rounds: [] }, exits: [{ name: "Exit" }] }, headers: headers(1, "req-21") }));

  const result = await client.callTool({
    name: "enrichlayer_company_enrich",
    arguments: { url: "https://www.linkedin.com/company/example-corp", funding: "include", exits: "include" },
  });

  assert.equal(result.structuredContent.note, "These requested sections returned nothing: `funding`.");
});

test("`socialLink` that found only the profile's own URL, which every such answer has, is named in `note` as returning nothing", async (t) => {
  const socialLinks = { linkedinUrl: "https://www.linkedin.com/in/jane-example", githubUrl: null, facebookUrl: null, twitterUrl: null };
  const person = { fullName: "Jane Example", slug: { linkedin: "jane-example", github: null }, websiteUrl: null, contactInformation: { socialLinks } };
  const { client } = await setup(t, (_, n) => ({
    body: n === 1 ? person : { ...person, contactInformation: { socialLinks: { ...socialLinks, githubUrl: "github.com/jane-example" } } },
    headers: headers(1, `req-${n}`),
  }));
  const args = { profile: "jane-example", socialLink: "include" };

  const none = await client.callTool({ name: "enrichlayer_people_profile_enrich", arguments: args });
  const found = await client.callTool({ name: "enrichlayer_people_profile_enrich", arguments: args });

  assert.equal(none.structuredContent.note, "These requested sections returned nothing: `socialLink`.");
  assert.equal(found.structuredContent.note, undefined);
});

test("`funding` with only the summary counts that `extra` adds is named in `note` as returning nothing, and `extra` is not", async (t) => {
  const company = { name: "Example Corp", funding: { summary: { roundsCount: 2, investorsCount: 5, lastRoundDate: null }, rounds: [], roundsCountOverTime: [] } };
  const { client } = await setup(t, (_, n) => ({
    body: n === 1 ? company : { name: "Example Corp", funding: { summary: { lastRoundDate: "2026-01-01" } } },
    headers: headers(1, `req-${n}`),
  }));
  const args = { url: "https://www.linkedin.com/company/example-corp", funding: "include", extra: "include" };

  const counts = await client.callTool({ name: "enrichlayer_company_enrich", arguments: args });
  const lastRound = await client.callTool({ name: "enrichlayer_company_enrich", arguments: args });

  assert.equal(counts.structuredContent.note, "These requested sections returned nothing: `funding`.");
  assert.equal(lastRound.structuredContent.note, "These requested sections returned nothing: `extra`.");
});

test("the person tool offers no phone numbers, no personal email and no lookup by X or Facebook profile, and refuses them before a call", async (t) => {
  const { api, client } = await setup(t, () => ({ body: PERSON }));
  const leftOut = ["phoneNumber", "personalEmail", "twitter", "facebook"];

  const { tools } = await client.listTools();
  const person = tools.find((tool) => tool.name === "enrichlayer_people_profile_enrich");
  const sections = await client.callTool({ name: "enrichlayer_people_profile_enrich", arguments: { profile: "jane", personalEmail: "include", phoneNumber: "include" } });
  const byX = await client.callTool({ name: "enrichlayer_people_profile_enrich", arguments: { twitter: "jane_example" } });

  assert.deepEqual(leftOut.filter((name) => name in person.inputSchema.properties), []);
  assert.deepEqual(leftOut.filter((name) => person.description.includes(`\`${name}\``)), []);
  assert.equal(sections.isError, true);
  assert.equal(sections.content[0].text, "`personalEmail` and `phoneNumber` are not parameters of enrichlayer_people_profile_enrich. Nothing was looked up or charged.");
  assert.equal(byX.isError, true);
  assert.equal(byX.content[0].text, "`twitter` is not a parameter of enrichlayer_people_profile_enrich. Nothing was looked up or charged.");
  assert.equal(api.requests.length, 0);
});

test("enrichlayer_people_profile_enrich returns the answer, the cost and the request id, also as JSON text", async (t) => {
  const { api, client } = await setup(t, () => ({ body: PERSON, headers: headers(1, "req-10") }));

  const result = await client.callTool({
    name: "enrichlayer_people_profile_enrich",
    arguments: { profile: "https://linkedin.com/in/jane/", workEmail: "include" },
  });

  assert.equal(result.isError, undefined);
  assert.deepEqual(result.structuredContent, { data: PERSON, creditCost: 1, requestId: "req-10" });
  assert.deepEqual(JSON.parse(result.content[0].text), result.structuredContent);
  assert.deepEqual(api.requests[0].query, { profile: "https://linkedin.com/in/jane/", workEmail: "include" });
});

test("enrichlayer_people_profile_enrich asks for exactly one identifier before calling the API", async (t) => {
  const { api, client } = await setup(t, () => ({ body: PERSON }));

  const two = await client.callTool({ name: "enrichlayer_people_profile_enrich", arguments: { profile: "jane", email: "jane@example.com" } });
  const none = await client.callTool({ name: "enrichlayer_people_profile_enrich", arguments: { workEmail: "include" } });

  assert.equal(two.isError, true);
  assert.equal(two.content[0].text, "Pass exactly one of profile, personId, email, github — got profile, email.");
  assert.equal(none.isError, true);
  assert.equal(none.content[0].text, "Pass exactly one of profile, personId, email, github.");
  assert.equal(api.requests.length, 0);
});

test("enrichlayer_company_enrich looks a company up by its domain", async (t) => {
  const { api, client } = await setup(t, () => ({ body: { name: "Example Corp" }, headers: headers(1, "req-d1") }));

  const result = await client.callTool({ name: "enrichlayer_company_enrich", arguments: { domain: "example.com" } });

  assert.equal(result.isError, undefined);
  assert.deepEqual(result.structuredContent, { data: { name: "Example Corp" }, creditCost: 1, requestId: "req-d1" });
  assert.deepEqual([api.requests[0].path, api.requests[0].query], ["/v3/company", { domain: "example.com" }]);
});

test("enrichlayer_company_enrich asks for exactly one of url and domain before calling the API", async (t) => {
  const { api, client } = await setup(t, () => ({ body: {} }));

  const two = await client.callTool({ name: "enrichlayer_company_enrich", arguments: { url: "https://www.linkedin.com/company/example-corp", domain: "example.com" } });
  const none = await client.callTool({ name: "enrichlayer_company_enrich", arguments: { funding: "include" } });

  assert.equal(two.isError, true);
  assert.equal(two.content[0].text, "Pass exactly one of url, domain — got url, domain.");
  assert.equal(none.isError, true);
  assert.equal(none.content[0].text, "Pass exactly one of url, domain.");
  assert.equal(api.requests.length, 0);
});

test("enrichlayer_work_contact_find asks for a name and a domain before calling the API", async (t) => {
  const { api, client } = await setup(t, () => ({ body: {} }));

  const result = await client.callTool({ name: "enrichlayer_work_contact_find", arguments: { full_name: "Jane Example" } });

  assert.equal(result.isError, true);
  assert.equal(result.content[0].text, "Pass full_name, or first_name and/or last_name, together with domain.");
  assert.equal(api.requests.length, 0);
});

test("enrichlayer_company_search returns the list of matches in data", async (t) => {
  const matches = [{ companyName: "Example Inc", linkedinUrl: "https://linkedin.com/company/example/" }];
  const { api, client } = await setup(t, () => ({ body: matches, headers: headers(1, "req-11") }));

  const result = await client.callTool({ name: "enrichlayer_company_search", arguments: { q: "example" } });

  assert.deepEqual(result.structuredContent.data, matches);
  assert.equal(api.requests[0].path, "/v3/company/search");
});

test("enrichlayer_company_search says that a match's profile is reached by its LinkedIn URL or by its domain, and what the domain can miss", async (t) => {
  const { client } = await setup(t, () => ({ body: {} }));

  const { tools } = await client.listTools();
  const { description } = tools.find((tool) => tool.name === "enrichlayer_company_search");

  assert.ok(description.includes("pass its LinkedIn URL as `url`, or its `domain.resolved` as `domain`, to enrichlayer_company_enrich"));
  assert.ok(description.includes("a domain shared with a parent or sister company returns the company the domain belongs to, and a match can have no domain"));
});

test("enrichlayer_credits_check asks /v3/credit-balance with no parameters and returns the balance and the cost of 0", async (t) => {
  const { api, client } = await setup(t, () => ({ body: { creditBalance: 1200 }, headers: headers(0, "req-30") }));

  const result = await client.callTool({ name: "enrichlayer_credits_check", arguments: {} });

  assert.equal(result.isError, undefined);
  assert.deepEqual(result.structuredContent, { data: { creditBalance: 1200 }, creditCost: 0, requestId: "req-30" });
  assert.deepEqual(JSON.parse(result.content[0].text), result.structuredContent);
  assert.deepEqual([api.requests[0].method, api.requests[0].path, api.requests[0].query], ["GET", "/v3/credit-balance", {}]);
});

test("enrichlayer_credits_check returns a balance of 0", async (t) => {
  const { client } = await setup(t, () => ({ body: { creditBalance: 0 }, headers: headers(0, "req-31") }));

  const result = await client.callTool({ name: "enrichlayer_credits_check", arguments: {} });

  assert.deepEqual(result.structuredContent.data, { creditBalance: 0 });
});

test("enrichlayer_credits_check says that it is free and that the balance can lag, and takes no parameters", async (t) => {
  const { client } = await setup(t, () => ({ body: {} }));

  const { tools } = await client.listTools();

  const tool = tools.find((candidate) => candidate.name === "enrichlayer_credits_check");
  assert.ok(tool.description.includes("The call is free"));
  assert.ok(tool.description.includes("can lag behind the latest calls by a few seconds to a few minutes"));
  assert.equal(tool.description.includes("is charged"), false);
  assert.deepEqual(tool.inputSchema.properties, {});
});

test("enrichlayer_rate_limits_check asks /v3/limits with no parameters and returns the limits, the balance and the cost of 0", async (t) => {
  const limits = {
    requests: { requestsPerMinute: 300, limit: 1500, remaining: 1487, reset: 1798000200, windowSeconds: 300 },
    personSearch: { requestsPerMinute: 20, limit: 20, remaining: 20, reset: 1798000020, windowSeconds: 60 },
    creditBalance: 1200,
  };
  const { api, client } = await setup(t, () => ({ body: limits, headers: headers(0, "req-40") }));

  const result = await client.callTool({ name: "enrichlayer_rate_limits_check", arguments: {} });

  assert.equal(result.isError, undefined);
  assert.deepEqual(result.structuredContent, { data: limits, creditCost: 0, requestId: "req-40" });
  assert.deepEqual(JSON.parse(result.content[0].text), result.structuredContent);
  assert.deepEqual([api.requests[0].method, api.requests[0].path, api.requests[0].query], ["GET", "/v3/limits", {}]);
});

test("enrichlayer_rate_limits_check leaves out a limit the account does not have and keeps a count of 0", async (t) => {
  const personSearch = { requestsPerMinute: 20, limit: 20, remaining: 0, reset: 1798000020, windowSeconds: 60 };
  const { client } = await setup(t, () => ({ body: { requests: null, personSearch, creditBalance: 0 }, headers: headers(0, "req-41") }));

  const result = await client.callTool({ name: "enrichlayer_rate_limits_check", arguments: {} });

  assert.deepEqual(result.structuredContent.data, { personSearch, creditBalance: 0 });
});

test("enrichlayer_rate_limits_check says that it is free, that a limit the account does not have is left out, and takes no parameters", async (t) => {
  const { client } = await setup(t, () => ({ body: {} }));

  const { tools } = await client.listTools();

  const tool = tools.find((candidate) => candidate.name === "enrichlayer_rate_limits_check");
  assert.ok(tool.description.includes("The call is free"));
  assert.ok(tool.description.includes("does not count against any limit"));
  assert.ok(tool.description.includes("a limit the account does not have is left out"));
  assert.equal(tool.description.includes("is charged"), false);
  assert.deepEqual(tool.inputSchema.properties, {});
});

test("enrichlayer_company_posts asks /v3/company/posts for the page that was asked for and returns it", async (t) => {
  const url = "https://www.linkedin.com/company/example-corp";
  const page = {
    posts: [{ title: "Example Corp is hiring", url: "https://www.linkedin.com/feed/update/urn:li:activity:7000000000000000051", publishedDate: "2026-12-01", likes: 12, comments: 3 }],
    page: 2,
    pageSize: 50,
    total: 51,
  };
  const { api, client } = await setup(t, () => ({ body: page, headers: headers(0, "req-17") }));

  const result = await client.callTool({ name: "enrichlayer_company_posts", arguments: { url, page: 2, pageSize: 50 } });

  assert.equal(result.isError, undefined);
  assert.deepEqual(result.structuredContent, { data: page, creditCost: 0, requestId: "req-17" });
  assert.equal(api.requests.length, 1);
  assert.equal(api.requests[0].path, "/v3/company/posts");
  assert.deepEqual(api.requests[0].query, { url, page: "2", pageSize: "50" });
});

test("enrichlayer_company_posts with only `url` asks for a page of 25 posts, which fits in one answer, and its `pageSize` says so", async (t) => {
  const url = "https://www.linkedin.com/company/example-corp";
  const page = postsPage({ posts: 25 });
  const { api, client } = await setup(t, () => ({ body: page, headers: headers(0, "req-19") }));

  const result = await client.callTool({ name: "enrichlayer_company_posts", arguments: { url } });
  const { tools } = await client.listTools();

  assert.deepEqual(api.requests[0].query, { url, pageSize: "25" });
  assert.deepEqual(result.structuredContent, { data: page, creditCost: 0, requestId: "req-19" });
  const tool = tools.find((one) => one.name === "enrichlayer_company_posts");
  assert.equal(tool.inputSchema.properties.pageSize.description, "Posts per page, from 1 to 100. Default: 25.");
  assert.ok(tool.description.includes("`pageSize` is from 1 to 100, and 25 when left out"));
});

test("a company page the posts archive does not know comes back as the usual not-found error", async (t) => {
  const { client } = await setup(t, () => ({
    status: 404,
    body: { code: 404, name: "Not Found", description: "Company not found" },
    headers: headers(0, "req-18"),
  }));

  const result = await client.callTool({ name: "enrichlayer_company_posts", arguments: { url: "https://www.linkedin.com/company/unknown-corp" } });

  assert.equal(result.isError, true);
  assert.equal(
    result.content[0].text,
    "Not found: Company not found. Check the identifier (URL, username, email or domain), or look it up by another identifier. (credits charged: 0, request id: req-18)",
  );
});

test("enrichlayer_company_posts refuses maxAgeSeconds before the API is called", async (t) => {
  const { api, client } = await setup(t, () => ({ body: {} }));

  const result = await client.callTool({
    name: "enrichlayer_company_posts",
    arguments: { url: "https://www.linkedin.com/company/example-corp", maxAgeSeconds: 0 },
  });

  assert.equal(result.isError, true);
  assert.equal(result.content[0].text, "`maxAgeSeconds` is not a parameter of enrichlayer_company_posts. Nothing was looked up or charged.");
  assert.equal(api.requests.length, 0);
});

test("a rejected key comes back as a tool error that names ENRICHLAYER_API_KEY", async (t) => {
  const { client } = await setup(t, () => ({
    status: 401,
    body: { code: 401, name: "Unauthorized", description: "Invalid API key" },
    headers: headers(0, "req-12"),
  }));

  const result = await client.callTool({ name: "enrichlayer_contact_validate", arguments: { email: "jane@example.com" } });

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

  const result = await mcp.client.callTool({ name: "enrichlayer_contact_validate", arguments: { email: "jane@example.com" } });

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

  const result = await client.callTool({ name: "enrichlayer_contact_validate", arguments: { email: "jane@example.com" } });

  assert.equal(result.isError, true);
  assert.equal(
    result.content[0].text,
    "The connection broke while the answer was arriving (HTTP 200). A call cut off before the answer arrives may still be charged. To get the copy that was saved in the meantime, call again without maxAgeSeconds; do not repeat a live lookup right away. (credits charged: 1, request id: req-15)",
  );
  assert.equal(api.requests.length, 1);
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

  const credits = await client.callTool({ name: "enrichlayer_contact_validate", arguments: { email: "credits@example.com" } });
  const suspended = await client.callTool({ name: "enrichlayer_contact_validate", arguments: { email: "jane@example.com" } });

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

  await client.callTool({ name: "enrichlayer_contact_validate", arguments: { email: "jane@example.com" } });

  assert.match(api.requests[0].headers["user-agent"], /^enrichlayer-mcp-v3\/\d+\.\d+\.\d+ \(test-client\)$/);
});

test("a parameter the 0.3.0 contract renamed is refused before the API is called, naming the new one", async (t) => {
  const { api, client } = await setup(t, () => ({ body: {} }));

  const result = await client.callTool({
    name: "enrichlayer_company_enrich",
    arguments: { url: "https://www.linkedin.com/company/example-corp", fundingData: "include", exitData: "include" },
  });

  assert.equal(result.isError, true);
  assert.equal(
    result.content[0].text,
    "`fundingData` and `exitData` are not parameters of enrichlayer_company_enrich; `fundingData` is now `funding` and `exitData` is now `exits`. Nothing was looked up or charged.",
  );
  assert.equal(api.requests.length, 0);
});

test("an unknown parameter is refused before the API is called", async (t) => {
  const { api, client } = await setup(t, () => ({ body: PERSON }));

  const result = await client.callTool({ name: "enrichlayer_people_profile_enrich", arguments: { profile: "jane", summary: "include" } });

  assert.equal(result.isError, true);
  assert.equal(result.content[0].text, "`summary` is not a parameter of enrichlayer_people_profile_enrich. Nothing was looked up or charged.");
  assert.equal(api.requests.length, 0);
});

test("a parameter named like an Object.prototype key is refused before the API is called", async (t) => {
  const { api, client } = await setup(t, () => ({ body: {} }));

  const result = await client.callTool({
    name: "enrichlayer_company_enrich",
    arguments: { url: "https://www.linkedin.com/company/example-corp", toString: "include" },
  });

  assert.equal(result.isError, true);
  assert.equal(result.content[0].text, "`toString` is not a parameter of enrichlayer_company_enrich. Nothing was looked up or charged.");
  assert.equal(api.requests.length, 0);
});

const TEASER = {
  personId: "p-1",
  firstName: "Jane",
  lastNameMasked: "E***e",
  location: { country: "US", state: null, city: "Austin" },
  currentRoles: [{ title: "Head of Talent", company: { name: "Example", domain: "example.com", employeeCount: 120 } }],
  indexedAt: "2026-11-01T00:00:00",
};
const FREE_RESULTS_HEADERS = {
  "X-EnrichLayer-Free-Results-Limit": "1000",
  "X-EnrichLayer-Free-Results-Remaining": "997",
  "X-EnrichLayer-Free-Results-Reset": "1000000",
};

test("enrichlayer_people_search sends a POST with its arguments as the JSON body and returns the compacted answer with the free results", async (t) => {
  const { api, client } = await setup(t, () => ({
    body: { results: [TEASER], totalCount: 41, totalCountRelation: "eq", nextToken: "tok-2" },
    headers: { ...headers(0, "req-s1"), ...FREE_RESULTS_HEADERS },
  }));

  const result = await client.callTool({
    name: "enrichlayer_people_search",
    arguments: { filters: { currentRole: { title: "head of talent", company: { domain: ["example.com"] } } }, pageSize: 1 },
  });

  assert.equal(result.isError, undefined);
  assert.deepEqual(result.structuredContent, {
    data: {
      results: [
        {
          personId: "p-1",
          firstName: "Jane",
          lastNameMasked: "E***e",
          location: { country: "US", city: "Austin" },
          currentRoles: [{ title: "Head of Talent", company: { name: "Example", domain: "example.com", employeeCount: 120 } }],
          indexedAt: "2026-11-01T00:00:00",
        },
      ],
      totalCount: 41,
      totalCountRelation: "eq",
      nextToken: "tok-2",
    },
    creditCost: 0,
    requestId: "req-s1",
    freeResults: { limit: 1000, remaining: 997, resetSeconds: 1_000_000 },
  });
  assert.deepEqual(JSON.parse(result.content[0].text), result.structuredContent);
  const [request] = api.requests;
  assert.deepEqual([request.method, request.path, request.query], ["POST", "/v3/person/search", {}]);
  assert.equal(request.body, '{"filters":{"currentRole":{"title":"head of talent","company":{"domain":["example.com"]}}},"pageSize":1}');
});

test("enrichlayer_people_search with pageSize 0 returns the count and leaves out the empty results", async (t) => {
  const { client } = await setup(t, () => ({
    body: { results: [], totalCount: 7, totalCountRelation: "gte", nextToken: null },
    headers: headers(0, "req-s2"),
  }));

  const result = await client.callTool({ name: "enrichlayer_people_search", arguments: { filters: { firstName: "jane" }, pageSize: 0 } });

  assert.deepEqual(result.structuredContent, { data: { totalCount: 7, totalCountRelation: "gte" }, creditCost: 0, requestId: "req-s2" });
});

test("enrichlayer_people_search refuses enrich by name before the API is called", async (t) => {
  const { api, client } = await setup(t, () => ({ body: {} }));

  const result = await client.callTool({ name: "enrichlayer_people_search", arguments: { filters: { firstName: "jane" }, enrich: { workEmail: "include" } } });

  assert.equal(result.isError, true);
  assert.equal(result.content[0].text, "`enrich` is not a parameter of enrichlayer_people_search. Nothing was looked up or charged.");
  assert.equal(api.requests.length, 0);
});

test("enrichlayer_people_search refuses a pageSize above 25 before the API is called", async (t) => {
  const { api, client } = await setup(t, () => ({ body: {} }));

  const result = await client.callTool({ name: "enrichlayer_people_search", arguments: { filters: { firstName: "jane" }, pageSize: 26 } });

  assert.equal(result.isError, true);
  assert.deepEqual(api.requests, []);
});

test("enrichlayer_people_search refuses a field that a nested object does not take, before any call, with the path and what the object takes", async (t) => {
  const { api, client } = await setup(t, () => ({ body: {} }));

  const result = await client.callTool({ name: "enrichlayer_people_search", arguments: { filters: { pastRole: { company: { domain: ["acme.com"] } } } } });

  assert.equal(result.isError, true);
  assert.equal(
    result.content[0].text,
    "`filters.pastRole.company.domain` is not a field. `filters.pastRole.company` takes `name` and `profileUrl`. Nothing was looked up or charged.",
  );
  assert.deepEqual(api.requests, []);
});

test("enrichlayer_people_search refuses every unknown nested field at once, in exclude and in filters", async (t) => {
  const { api, client } = await setup(t, () => ({ body: {} }));

  const result = await client.callTool({
    name: "enrichlayer_people_search",
    arguments: { filters: { currentRole: { titel: "ceo", company: { name: "acme" } } }, exclude: { currentRole: { title: "intern", company: { domain: ["a.com"] } } } },
  });

  assert.equal(result.isError, true);
  assert.equal(
    result.content[0].text,
    "`filters.currentRole.titel` is not a field. `filters.currentRole` takes `title`, `description`, `startDate`, `company`. `exclude.currentRole.title` is not a field. `exclude.currentRole` takes `company`. Nothing was looked up or charged.",
  );
  assert.deepEqual(api.requests, []);
});

test("enrichlayer_people_search sends a request whose nested fields are all known, and passes the 400 of the API on", async (t) => {
  const { api, client } = await setup(t, () => ({
    status: 400,
    body: { code: 400, name: "Bad Request", description: "filters.firstName: a lone operator is not allowed" },
    headers: headers(0, "req-s3"),
  }));

  const result = await client.callTool({ name: "enrichlayer_people_search", arguments: { filters: { firstName: "OR" }, exclude: { location: { countryCode: ["GB"] } } } });

  assert.equal(api.requests.length, 1);
  assert.equal(
    result.content[0].text,
    "The request was rejected as invalid: filters.firstName: a lone operator is not allowed. Fix the parameters and call again. (credits charged: 0, request id: req-s3)",
  );
});

test("enrichlayer_people_search never offers a cursor for enrichlayer_results_more", async (t) => {
  const { client } = await setup(t, () => ({
    body: { results: Array.from({ length: 20 }, (_, index) => ({ ...TEASER, personId: `p-${index}` })), totalCount: 20, totalCountRelation: "eq" },
    headers: headers(0, "req-s4"),
  }));

  const result = await client.callTool({ name: "enrichlayer_people_search", arguments: { filters: { firstName: "jane" }, pageSize: 20 } });

  assert.equal(result.structuredContent.more, undefined);
  assert.equal(result.structuredContent.data.results.length, 20);
});

test("enrichlayer_people_search says to ask for fewer people when a page does not fit, and that its free results were used", async (t) => {
  const roles = Array.from({ length: 40 }, (_, index) => ({ title: `Role ${index} ${"x".repeat(60)}`, company: { name: `Company ${index}` } }));
  const { client } = await setup(t, () => ({
    body: { results: Array.from({ length: 25 }, (_, index) => ({ ...TEASER, personId: `p-${index}`, currentRoles: roles })), totalCount: 99 },
    headers: headers(0, "req-s5"),
  }));

  const result = await client.callTool({ name: "enrichlayer_people_search", arguments: { filters: { firstName: "jane" }, pageSize: 25 } });

  assert.equal(result.isError, true);
  assert.equal(result.content[0].text, "This page does not fit in 24,000 bytes. Ask for a smaller pageSize. The free results of this page were used.");
});

test("enrichlayer_people_search with used-up free results fails once, with the reset in days, and is not repeated", async (t) => {
  const { api, client } = await setup(t, () => ({
    status: 429,
    body: { code: 429, name: "Too Many Requests", description: "Free search results used up. They reset in 1209600 seconds." },
    headers: { ...headers(0, "req-s6"), "Retry-After": "1209600" },
  }));

  const result = await client.callTool({ name: "enrichlayer_people_search", arguments: { filters: { firstName: "jane" } } });

  assert.equal(api.requests.length, 1);
  assert.equal(result.isError, true);
  assert.match(result.content[0].text, /^The plan's free search results are used up\. They reset in about 14 days \(1209600 s\)\./);
});

test("enrichlayer_people_profile_enrich takes a personId as its one identifier", async (t) => {
  const { api, client } = await setup(t, () => ({ body: PERSON, headers: headers(1, "req-s7") }));

  const result = await client.callTool({ name: "enrichlayer_people_profile_enrich", arguments: { personId: "p-1" } });

  assert.equal(result.isError, undefined);
  assert.deepEqual(api.requests[0].query, { personId: "p-1" });
});

test("enrichlayer_people_profile_enrich refuses a personId together with another identifier", async (t) => {
  const { api, client } = await setup(t, () => ({ body: PERSON }));

  const result = await client.callTool({ name: "enrichlayer_people_profile_enrich", arguments: { personId: "p-1", profile: "jane" } });

  assert.equal(result.isError, true);
  assert.equal(result.content[0].text, "Pass exactly one of profile, personId, email, github — got profile, personId.");
  assert.deepEqual(api.requests, []);
});

test("schema and description of enrichlayer_people_search stay within 7,500 bytes, and the tool list within 38,000", async (t) => {
  const { client } = await setup(t, () => ({ body: {} }));

  const { tools } = await client.listTools();

  const search = tools.find((tool) => tool.name === "enrichlayer_people_search");
  const bytes = (value) => Buffer.byteLength(typeof value === "string" ? value : JSON.stringify(value));
  assert.ok(bytes(search.inputSchema) + bytes(search.description) <= 7_500, `${bytes(search.inputSchema)} + ${bytes(search.description)} bytes`);
  assert.ok(bytes(tools) <= 38_000, `${bytes(tools)} bytes`);
});

test("the output schemas carry no safe-integer bounds, which say nothing and take room in the tool list", async (t) => {
  const { client } = await setup(t, () => ({ body: {} }));

  const { tools } = await client.listTools();

  assert.deepEqual(tools.filter((tool) => JSON.stringify(tool.outputSchema).includes(String(Number.MAX_SAFE_INTEGER))).map((tool) => tool.name), []);
});

test("the four top-level fields of enrichlayer_people_search have a description, and no other field of its schema has", async (t) => {
  const { client } = await setup(t, () => ({ body: {} }));

  const { tools } = await client.listTools();

  const { properties } = tools.find((tool) => tool.name === "enrichlayer_people_search").inputSchema;
  const described = [];
  const walk = (schema, path) => {
    if (schema.description) described.push(path);
    for (const [name, child] of Object.entries(schema.properties ?? {})) walk(child, `${path}.${name}`);
    if (schema.items) walk(schema.items, `${path}[]`);
  };
  for (const [name, schema] of Object.entries(properties)) walk(schema, name);
  assert.deepEqual(described, ["filters", "exclude", "pageSize", "nextToken"]);
});

test("the description of enrichlayer_people_search does not say what a count costs in free results or how often a search may be called", async (t) => {
  const { client } = await setup(t, () => ({ body: {} }));

  const { tools } = await client.listTools();

  const { description, inputSchema } = tools.find((tool) => tool.name === "enrichlayer_people_search");
  const text = [description, ...Object.values(inputSchema.properties).map((schema) => schema.description)].join(" ");
  assert.doesNotMatch(text, /uses no free|uses none|per minute|a minute|\d+ (calls|requests)/i);
});

test("every field name in the description of enrichlayer_people_search is a field of the request body in the spec", async (t) => {
  const { client } = await setup(t, () => ({ body: {} }));
  const spec = await readSpec();
  const body = spec.paths["/v3/person/search"].post.requestBody.content["application/json"].schema.properties;
  const names = new Set();
  const collect = (schema) => {
    for (const [name, child] of Object.entries(schema.properties ?? {})) {
      names.add(name);
      collect(child);
    }
  };
  collect({ properties: body });

  const { tools } = await client.listTools();

  const search = tools.find((tool) => tool.name === "enrichlayer_people_search");
  const description = [search.description, ...Object.values(search.inputSchema.properties).map((schema) => schema.description)].join(" ");
  const words = [...description.matchAll(/`([a-z][A-Za-z.]*)`/g)].flatMap((match) => match[1].split("."));
  const fromTheAnswer = ["totalCount", "results", "freeResults"];
  assert.deepEqual([...new Set(words)].filter((name) => !names.has(name) && !fromTheAnswer.includes(name)), []);
});

test("the description of enrichlayer_people_search says where a work email comes from", async (t) => {
  const { client } = await setup(t, () => ({ body: {} }));

  const { tools } = await client.listTools();

  const { description } = tools.find((tool) => tool.name === "enrichlayer_people_search");
  assert.ok(description.includes('A work email comes from enrichlayer_people_profile_enrich with the `personId` and `workEmail` set to "include"; that call is charged.'));
});

test("the filters of enrichlayer_people_search say to find who holds a role at a company by name, or by domain when the name is shared", async (t) => {
  const { client } = await setup(t, () => ({ body: {} }));

  const { tools } = await client.listTools();

  const { filters } = tools.find((tool) => tool.name === "enrichlayer_people_search").inputSchema.properties;
  assert.ok(filters.description.includes("set `currentRole` with `title` and `company.name`, or `company.domain` when other companies share the name. If a domain finds few people, try the name."));
});
