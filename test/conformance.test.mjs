import { test } from "node:test";
import assert from "node:assert/strict";
import { SEARCH_PAGE_SIZE_MAX, toolDefs } from "../build/tools/definitions.js";
import { readSpec } from "../scripts/spec-files.mjs";
import { connectMcp, testClient } from "./helpers.mjs";

const spec = await readSpec();

function specParams(path) {
  const item = spec.paths[path];
  const params = [...(item.parameters ?? []), ...(item.get?.parameters ?? [])];
  for (const param of params) assert.equal(param.$ref, undefined, `${path}: $ref params are not handled by this check`);
  return params.filter((param) => param.in === "query");
}

function specBody(path) {
  const schema = spec.paths[path].post?.requestBody.content["application/json"].schema;
  return { properties: schema?.properties ?? {}, required: schema?.required ?? [] };
}

const LEFT_OUT_OF_THE_BODY = { "/v3/person/search": ["enrich"] };
const BODY_MAXIMUMS = { "/v3/person/search": { pageSize: SEARCH_PAGE_SIZE_MAX } };

const CONTACT_OPTIONS = ["phoneNumber", "personalEmail", "workEmail"];
const IDENTIFIERS_AND_AGE = ["email", "facebook", "github", "maxAgeSeconds", "personId", "profile", "twitter"];
const IS_TAKEN = {
  enrichlayer_people_profile_enrich: (name) => !CONTACT_OPTIONS.includes(name),
  enrichlayer_people_contact_enrich: (name) => CONTACT_OPTIONS.includes(name) || IDENTIFIERS_AND_AGE.includes(name),
};

function withoutSafeIntegerBound(value) {
  return Math.abs(value) === Number.MAX_SAFE_INTEGER ? undefined : value;
}

test("every path of the v3 spec has a tool, two for a person, and no tool for a path it does not have", () => {
  assert.deepEqual(toolDefs.map((def) => def.path).sort(), [...Object.keys(spec.paths), "/v3/person"].sort());
});

test("tool input schemas, as MCP clients get them, match the v3 spec", async (t) => {
  const mcp = await connectMcp(testClient("http://127.0.0.1:1"));
  t.after(mcp.close);
  const { tools } = await mcp.client.listTools();

  for (const def of toolDefs) {
    const tool = tools.find((candidate) => candidate.name === def.name);
    const params = specParams(def.path).filter((param) => IS_TAKEN[def.name]?.(param.name) ?? true);
    const body = specBody(def.path);
    const bodyNames = Object.keys(body.properties).filter((name) => !LEFT_OUT_OF_THE_BODY[def.path]?.includes(name));
    const properties = tool.inputSchema.properties;

    assert.deepEqual(Object.keys(properties).sort(), [...params.map((param) => param.name), ...bodyNames].sort(), `${def.name}: param names`);
    assert.deepEqual(
      [...(tool.inputSchema.required ?? [])].sort(),
      [...params.filter((param) => param.required).map((param) => param.name), ...body.required].sort(),
      `${def.name}: required params`,
    );
    for (const name of bodyNames) {
      const property = properties[name];
      const expected = body.properties[name];
      assert.equal(property.type, expected.type, `${def.name}.${name}: type`);
      assert.equal(property.maximum, BODY_MAXIMUMS[def.path]?.[name] ?? expected.maximum, `${def.name}.${name}: maximum`);
    }
    for (const param of params) {
      const property = properties[param.name];
      assert.equal(property.type, param.schema.type, `${def.name}.${param.name}: type`);
      assert.deepEqual(property.enum, param.schema.enum, `${def.name}.${param.name}: allowed values`);
      assert.equal(withoutSafeIntegerBound(property.minimum), param.schema.minimum, `${def.name}.${param.name}: minimum`);
      assert.equal(withoutSafeIntegerBound(property.maximum), param.schema.maximum, `${def.name}.${param.name}: maximum`);
    }
  }
});

test("the page size cap of enrichlayer_people_search is not above what the spec allows", () => {
  const pageSize = specBody("/v3/person/search").properties.pageSize;

  assert.ok(SEARCH_PAGE_SIZE_MAX <= pageSize.maximum);
});

test("every path of the spec with a body has its body in application/json", () => {
  const withBody = Object.entries(spec.paths).filter(([, item]) => item.post);

  assert.deepEqual(withBody.map(([path, item]) => [path, Object.keys(item.post.requestBody.content)]), [["/v3/person/search", ["application/json"]]]);
});
