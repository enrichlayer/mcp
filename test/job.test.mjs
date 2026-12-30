import { test } from "node:test";
import assert from "node:assert/strict";
import { MAX_INPUT_CHARS, PAGE_BYTES } from "../build/config.js";
import { readSpec } from "../scripts/spec-files.mjs";
import { connectMcp, headers, startApi, testClient } from "./helpers.mjs";

const JOB_TOOL = "enrichlayer_job_enrich";
const JOB_URL = "https://www.linkedin.com/jobs/view/4000000001";
const JOB_ID = "j1_example";
const spec = await readSpec();
const JOB = spec.paths["/v3/job"].get.responses["200"].content["application/json"].example;
const bytes = (value) => Buffer.byteLength(JSON.stringify(value));

async function setup(t, respond = () => ({ body: JOB, headers: headers(1, "req-j") })) {
  const api = await startApi(respond);
  const mcp = await connectMcp(testClient(api.url));
  t.after(async () => {
    await mcp.close();
    await api.close();
  });
  return { api, client: mcp.client };
}

test("a job is looked up by its URL and comes back with the cost, the request id and its recruiter", async (t) => {
  const { api, client } = await setup(t);

  const result = await client.callTool({ name: JOB_TOOL, arguments: { url: JOB_URL } });

  const { data, creditCost, requestId } = result.structuredContent;
  assert.deepEqual(api.requests.map(({ path, query }) => ({ path, query })), [{ path: "/v3/job", query: { url: JOB_URL } }]);
  assert.deepEqual([data.title, data.status, creditCost, requestId], [JOB.title, "open", 1, "req-j"]);
  assert.deepEqual(data.recruiter, JOB.recruiter);
  assert.equal("closedAt" in data, false);
});

test("a job is looked up by the jobId of an earlier answer", async (t) => {
  const { api, client } = await setup(t);

  await client.callTool({ name: JOB_TOOL, arguments: { jobId: JOB_ID } });

  assert.deepEqual(api.requests.map(({ path, query }) => ({ path, query })), [{ path: "/v3/job", query: { jobId: JOB_ID } }]);
});

test("a job asks for exactly one of url and jobId before calling the API", async (t) => {
  const { api, client } = await setup(t);

  const none = await client.callTool({ name: JOB_TOOL, arguments: {} });
  const both = await client.callTool({ name: JOB_TOOL, arguments: { url: JOB_URL, jobId: JOB_ID } });

  assert.deepEqual([none.isError, none.content[0].text], [true, "Pass exactly one of url, jobId."]);
  assert.deepEqual([both.isError, both.content[0].text], [true, "Pass exactly one of url, jobId — got url, jobId."]);
  assert.equal(api.requests.length, 0);
});

test("a job takes no maxAgeSeconds", async (t) => {
  const { api, client } = await setup(t);

  const result = await client.callTool({ name: JOB_TOOL, arguments: { url: JOB_URL, maxAgeSeconds: 60 } });

  assert.equal(result.isError, true);
  assert.equal(result.content[0].text, "`maxAgeSeconds` is not a parameter of enrichlayer_job_enrich. Nothing was looked up or charged.");
  assert.equal(api.requests.length, 0);
});

test("a job that is not found says to check the job URL or the jobId, and was not charged", async (t) => {
  const { client } = await setup(t, () => ({
    status: 404,
    body: { code: 404, name: "Not Found", description: "Job not found", reason: "job_not_found" },
    headers: headers(0, "req-404"),
  }));

  const result = await client.callTool({ name: JOB_TOOL, arguments: { url: JOB_URL } });

  assert.equal(result.isError, true);
  assert.equal(result.content[0].text, "Not found: Job not found. Check the job URL or the jobId. (credits charged: 0, request id: req-404)");
});

test("a url or a jobId longer than the limit is refused before the call", async (t) => {
  const { api, client } = await setup(t);
  const long = "x".repeat(MAX_INPUT_CHARS + 1);

  const url = await client.callTool({ name: JOB_TOOL, arguments: { url: long } });
  const jobId = await client.callTool({ name: JOB_TOOL, arguments: { jobId: long } });

  assert.equal(url.content[0].text, "`url` is longer than 512 characters; pass the page URL without tracking parameters.");
  assert.equal(jobId.content[0].text, "`jobId` is longer than 512 characters; pass the jobId exactly as enrichlayer_job_enrich returned it.");
  assert.equal(api.requests.length, 0);
});

async function readDescription(client, args) {
  const first = await client.callTool({ name: JOB_TOOL, arguments: args });
  assert.ok(bytes(first.structuredContent) <= PAGE_BYTES);
  let text = "";
  let pages = 0;
  for (let cursor = first.structuredContent.more.description.cursor; cursor; pages++) {
    const page = await client.callTool({ name: "enrichlayer_results_more", arguments: { cursor } });
    assert.equal(page.isError, undefined, page.content?.[0]?.text);
    assert.ok(bytes(page.structuredContent) <= PAGE_BYTES);
    text += page.structuredContent.text;
    cursor = page.structuredContent.nextCursor;
  }
  return { first: first.structuredContent, text, pages };
}

test("a description too long for one answer is left out alone, and its pages rebuild it from the same identifier", async (t) => {
  const description = "Строим данные 🚀 \"daily\".\n * ".repeat(1200).trim();
  const { api, client } = await setup(t, () => ({ body: { ...JOB, description }, headers: headers(1, "req-j") }));

  for (const args of [{ url: JOB_URL }, { jobId: JOB_ID }]) {
    api.requests.length = 0;
    const { first, text, pages } = await readDescription(client, args);

    assert.deepEqual(Object.keys(first.more), ["description"]);
    assert.equal(
      first.note,
      "Parts named in `more` are left out of `data` because of the answer's size. To read one, call enrichlayer_results_more with its `cursor`: every page is a new lookup and is charged, and it takes about `pages` pages.",
    );
    assert.equal(first.data.title, JOB.title);
    assert.equal("description" in first.data, false);
    assert.equal(text, description);
    assert.equal(pages, first.more.description.pages);
    assert.deepEqual(api.requests.map(({ path, query }) => ({ path, query })), Array.from({ length: pages + 1 }, () => ({ path: "/v3/job", query: args })));
  }
});

test("the tools say that a long text, such as a job description, is left out and read page by page like a list", async (t) => {
  const { client } = await setup(t);

  const { tools } = await client.listTools();

  const description = (name) => tools.find((tool) => tool.name === name).description;
  assert.ok(description(JOB_TOOL).includes("`more` names each list or text left out, with its size,"));
  const more = description("enrichlayer_results_more");
  assert.ok(more.includes("Read one page of a list or a long text that an earlier Enrich Layer answer left out because of its size."));
  assert.ok(more.includes("Every call is a new lookup of the same profile, job posting or other answer, and it is charged like that lookup: `creditCost` of the page is what was charged. A profile is read from the cached copy, asking only for the section that holds the list or text."));
  assert.ok(more.includes("A page holds whole items of a list in their original order (time series oldest first) in `list`, or the next part of a text in `text`, and is never longer than 24,000 bytes;"));
});

test("the job tool says that it does not search and names no price", async (t) => {
  const { client } = await setup(t);

  const { tools } = await client.listTools();

  const { description } = tools.find((tool) => tool.name === JOB_TOOL);
  assert.ok(description.includes("It looks up one known posting; it does not search or list jobs."));
  assert.doesNotMatch(description, /\d+ credit/);
});
