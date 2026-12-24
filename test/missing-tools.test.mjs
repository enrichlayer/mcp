import { test } from "node:test";
import assert from "node:assert/strict";
import { RENAMED_TOOLS } from "../build/tools/renamed-tools.js";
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
    "`enrich_work_email` is a tool of the Enrich Layer v2 server. This is the v3 server: use enrichlayer_people_profile_enrich with `workEmail: \"include\"` instead. If your tool list still has this tool, the list is out of date: ask the user to reconnect Enrich Layer in the MCP client. Nothing was looked up or charged.",
  );
  assert.equal(api.requests.length, 0);
});

test("a call of a v2 tool that enrichlayer_people_search replaces names that tool", async (t) => {
  const { api, client } = await setup(t);

  const result = await client.callTool({ name: "enrich_role_lookup", arguments: { company_name: "Example", role: "CEO" } });

  assert.equal(result.isError, true);
  assert.equal(
    result.content[0].text,
    "`enrich_role_lookup` is a tool of the Enrich Layer v2 server. This is the v3 server: use enrichlayer_people_search instead. If your tool list still has this tool, the list is out of date: ask the user to reconnect Enrich Layer in the MCP client. Nothing was looked up or charged.",
  );
  assert.equal(api.requests.length, 0);
});

test("a call of a v2 tool that two v3 tools replace names both", async (t) => {
  const { client } = await setup(t);

  const result = await client.callTool({ name: "enrich_company_lookup", arguments: { company_domain: "example.com" } });

  assert.equal(
    result.content[0].text,
    "`enrich_company_lookup` is a tool of the Enrich Layer v2 server. This is the v3 server: use enrichlayer_company_search or enrichlayer_company_logo_search instead. If your tool list still has this tool, the list is out of date: ask the user to reconnect Enrich Layer in the MCP client. Nothing was looked up or charged.",
  );
});

test("a call of a name that was never a tool lists the tools of this server", async (t) => {
  const { api, client } = await setup(t);

  const result = await client.callTool({ name: "get_person", arguments: { profile: "jane" } });

  assert.equal(result.isError, true);
  assert.equal(
    result.content[0].text,
    "This server has no tool with that name. Its tools are enrichlayer_people_profile_enrich, enrichlayer_company_enrich, enrichlayer_company_posts, enrichlayer_company_search, enrichlayer_people_search, enrichlayer_company_logo_search, enrichlayer_work_contact_find, enrichlayer_contact_validate, enrichlayer_credits_check and enrichlayer_results_more. If none of them does what the user needs, tell the user that this server cannot do it, and stop. Do not work around it with other paid calls or with guesses. Nothing was looked up or charged.",
  );
  assert.equal(api.requests.length, 0);
});

test("a name that is an Object.prototype key is answered like any other unknown name", async (t) => {
  const { client } = await setup(t);

  const result = await client.callTool({ name: "toString", arguments: {} });

  assert.equal(result.isError, true);
  assert.equal(
    result.content[0].text,
    "This server has no tool with that name. Its tools are enrichlayer_people_profile_enrich, enrichlayer_company_enrich, enrichlayer_company_posts, enrichlayer_company_search, enrichlayer_people_search, enrichlayer_company_logo_search, enrichlayer_work_contact_find, enrichlayer_contact_validate, enrichlayer_credits_check and enrichlayer_results_more. If none of them does what the user needs, tell the user that this server cannot do it, and stop. Do not work around it with other paid calls or with guesses. Nothing was looked up or charged.",
  );
});

test("the list of v2 tools holds the 25 tools of the v2 server and the v3 tools that replace them", () => {
  assert.deepEqual(V2_TOOLS, {
    enrich_company_profile: ["enrichlayer_company_enrich"],
    enrich_company_lookup: ["enrichlayer_company_search", "enrichlayer_company_logo_search"],
    enrich_company_id_lookup: [],
    enrich_company_picture: ["enrichlayer_company_enrich", "enrichlayer_company_logo_search"],
    enrich_employee_list: ["enrichlayer_people_search"],
    enrich_employee_count: ["enrichlayer_company_enrich", "enrichlayer_people_search"],
    enrich_employee_search: ["enrichlayer_people_search"],
    enrich_person_profile: ["enrichlayer_people_profile_enrich"],
    enrich_person_lookup: ["enrichlayer_people_search"],
    enrich_person_picture: ["enrichlayer_people_profile_enrich"],
    enrich_role_lookup: ["enrichlayer_people_search"],
    enrich_reverse_email: ["enrichlayer_people_profile_enrich"],
    enrich_reverse_phone: [],
    enrich_work_email: ["enrichlayer_people_profile_enrich"],
    enrich_personal_contact: ["enrichlayer_people_profile_enrich"],
    enrich_personal_email: ["enrichlayer_people_profile_enrich"],
    enrich_disposable_email: ["enrichlayer_contact_validate"],
    enrich_school_profile: [],
    enrich_student_list: ["enrichlayer_people_search"],
    enrich_job_profile: [],
    enrich_job_search: [],
    enrich_job_count: [],
    enrich_company_search: ["enrichlayer_company_search"],
    enrich_person_search: ["enrichlayer_people_search"],
    enrich_credit_balance: ["enrichlayer_credits_check"],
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

test("a call with an old name of a tool names the new one, before the API is called, and the old names are not listed", async (t) => {
  const { api, client } = await setup(t);
  const { tools } = await client.listTools();
  const names = tools.map((tool) => tool.name);

  assert.deepEqual(RENAMED_TOOLS, {
    search_people: "enrichlayer_people_search",
    get_person_profile: "enrichlayer_people_profile_enrich",
    find_work_emails: "enrichlayer_work_contact_find",
    validate_email: "enrichlayer_contact_validate",
    search_companies: "enrichlayer_company_search",
    get_company_profile: "enrichlayer_company_enrich",
    get_company_posts: "enrichlayer_company_posts",
    search_company_logos: "enrichlayer_company_logo_search",
    get_credit_balance: "enrichlayer_credits_check",
    get_more: "enrichlayer_results_more",
  });
  for (const [oldName, newName] of Object.entries(RENAMED_TOOLS)) {
    const result = await client.callTool({ name: oldName, arguments: {} });

    assert.equal(result.isError, true);
    assert.equal(
      result.content[0].text,
      `\`${oldName}\` is now \`${newName}\`: use that tool instead, with the same parameters. If your tool list still has this tool, the list is out of date: ask the user to reconnect Enrich Layer in the MCP client. Nothing was looked up or charged.`,
    );
    assert.ok(names.includes(newName), newName);
    assert.ok(!names.includes(oldName), oldName);
  }
  assert.equal(api.requests.length, 0);
});

test("a call of a v2 tool for one kind of contact detail names the option to ask for", async (t) => {
  const { client } = await setup(t);

  for (const [name, option] of [["enrich_work_email", "workEmail"], ["enrich_personal_email", "personalEmail"], ["enrich_personal_contact", "phoneNumber"]]) {
    const result = await client.callTool({ name, arguments: {} });

    assert.ok(result.content[0].text.includes(`use enrichlayer_people_profile_enrich with \`${option}: "include"\` instead.`), name);
  }
});
