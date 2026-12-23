import { test } from "node:test";
import assert from "node:assert/strict";
import { V2_TOOLS } from "../build/tools/v2-tools.js";
import { connectMcp, startApi, testClient } from "./helpers.mjs";

async function setup(t) {
  const api = await startApi(() => ({ body: {} }));
  const mcp = await connectMcp(testClient(api.url));
  t.after(async () => {
    await mcp.close();
    await api.close();
  });
  return { api, client: mcp.client };
}

test("a call of a v2 tool that v3 has no tool for is answered with the advice of the instructions, before the API is called", async (t) => {
  const { api, client } = await setup(t);

  const result = await client.callTool({ name: "enrich_job_search", arguments: { keyword: "CEO" } });

  assert.equal(result.isError, true);
  assert.equal(
    result.content[0].text,
    "`enrich_job_search` is a tool of the Enrich Layer v2 server. This is the v3 server, and it has no tool that does the same: tell the user that this server cannot do it, and stop. Do not work around it with other paid calls or with guesses. If your tool list still has this tool, the list is out of date: ask the user to reconnect Enrich Layer in the MCP client. Nothing was looked up or charged.",
  );
  assert.equal(api.requests.length, 0);
});

test("a call of a v2 tool that a v3 tool replaces names that tool", async (t) => {
  const { api, client } = await setup(t);

  const result = await client.callTool({ name: "enrich_work_email", arguments: { profile_url: "https://linkedin.com/in/jane/" } });

  assert.equal(result.isError, true);
  assert.equal(
    result.content[0].text,
    "`enrich_work_email` is a tool of the Enrich Layer v2 server. This is the v3 server: use get_person_profile instead. If your tool list still has this tool, the list is out of date: ask the user to reconnect Enrich Layer in the MCP client. Nothing was looked up or charged.",
  );
  assert.equal(api.requests.length, 0);
});

test("a call of a v2 tool that search_people replaces names that tool", async (t) => {
  const { api, client } = await setup(t);

  const result = await client.callTool({ name: "enrich_role_lookup", arguments: { company_name: "Example", role: "CEO" } });

  assert.equal(result.isError, true);
  assert.equal(
    result.content[0].text,
    "`enrich_role_lookup` is a tool of the Enrich Layer v2 server. This is the v3 server: use search_people instead. If your tool list still has this tool, the list is out of date: ask the user to reconnect Enrich Layer in the MCP client. Nothing was looked up or charged.",
  );
  assert.equal(api.requests.length, 0);
});

test("a call of a v2 tool that two v3 tools replace names both", async (t) => {
  const { client } = await setup(t);

  const result = await client.callTool({ name: "enrich_company_lookup", arguments: { company_domain: "example.com" } });

  assert.equal(
    result.content[0].text,
    "`enrich_company_lookup` is a tool of the Enrich Layer v2 server. This is the v3 server: use search_companies or search_company_logos instead. If your tool list still has this tool, the list is out of date: ask the user to reconnect Enrich Layer in the MCP client. Nothing was looked up or charged.",
  );
});

test("a call of a name that was never a tool lists the tools of this server", async (t) => {
  const { api, client } = await setup(t);

  const result = await client.callTool({ name: "get_person", arguments: { profile: "jane" } });

  assert.equal(result.isError, true);
  assert.equal(
    result.content[0].text,
    "This server has no tool with that name. Its tools are get_person_profile, get_company_profile, get_company_posts, search_companies, search_people, search_company_logos, find_work_emails, validate_email, get_credit_balance and get_more. If none of them does what the user needs, tell the user that this server cannot do it, and stop. Do not work around it with other paid calls or with guesses. Nothing was looked up or charged.",
  );
  assert.equal(api.requests.length, 0);
});

test("a name that is an Object.prototype key is answered like any other unknown name", async (t) => {
  const { client } = await setup(t);

  const result = await client.callTool({ name: "toString", arguments: {} });

  assert.equal(result.isError, true);
  assert.equal(
    result.content[0].text,
    "This server has no tool with that name. Its tools are get_person_profile, get_company_profile, get_company_posts, search_companies, search_people, search_company_logos, find_work_emails, validate_email, get_credit_balance and get_more. If none of them does what the user needs, tell the user that this server cannot do it, and stop. Do not work around it with other paid calls or with guesses. Nothing was looked up or charged.",
  );
});

test("the list of v2 tools holds the 25 tools of the v2 server and the v3 tools that replace them", () => {
  assert.deepEqual(V2_TOOLS, {
    enrich_company_profile: ["get_company_profile"],
    enrich_company_lookup: ["search_companies", "search_company_logos"],
    enrich_company_id_lookup: [],
    enrich_company_picture: ["get_company_profile", "search_company_logos"],
    enrich_employee_list: ["search_people"],
    enrich_employee_count: ["get_company_profile", "search_people"],
    enrich_employee_search: ["search_people"],
    enrich_person_profile: ["get_person_profile"],
    enrich_person_lookup: ["search_people"],
    enrich_person_picture: ["get_person_profile"],
    enrich_role_lookup: ["search_people"],
    enrich_reverse_email: ["get_person_profile"],
    enrich_reverse_phone: [],
    enrich_work_email: ["get_person_profile"],
    enrich_personal_contact: ["get_person_profile"],
    enrich_personal_email: ["get_person_profile"],
    enrich_disposable_email: ["validate_email"],
    enrich_school_profile: [],
    enrich_student_list: ["search_people"],
    enrich_job_profile: [],
    enrich_job_search: [],
    enrich_job_count: [],
    enrich_company_search: ["search_companies"],
    enrich_person_search: ["search_people"],
    enrich_credit_balance: ["get_credit_balance"],
  });
});

test("every v3 tool that replaces a v2 tool is a tool of this server", async (t) => {
  const { client } = await setup(t);

  const { tools } = await client.listTools();

  const names = tools.map((tool) => tool.name);
  assert.deepEqual(
    Object.values(V2_TOOLS)
      .flat()
      .filter((name) => !names.includes(name)),
    [],
  );
});

test("no v2 tool name is the name of a tool of this server", async (t) => {
  const { client } = await setup(t);

  const { tools } = await client.listTools();

  assert.deepEqual(
    tools.map((tool) => tool.name).filter((name) => Object.hasOwn(V2_TOOLS, name)),
    [],
  );
});
