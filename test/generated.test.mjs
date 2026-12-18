import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { renderParams } from "../scripts/params-source.mjs";
import { GENERATED_PATH, readSpec } from "../scripts/spec-files.mjs";

test("src/generated/v3-params.ts is generated from the current spec/v3-openapi.json", async () => {
  const committed = await readFile(GENERATED_PATH, "utf8");
  assert.equal(committed, renderParams(await readSpec()), "run `npm run gen:params` and commit the result");
});

test("renderParams leaves out the API's rule for several identifiers", () => {
  const rule = "If several identifiers are given, only the first in the order github, email, profile, facebook, twitter is used";
  const spec = {
    info: { version: "0" },
    paths: {
      "/v3/person": {
        get: {
          parameters: [
            { name: "email", in: "query", schema: { type: "string" }, description: `Email address. ${rule}` },
            { name: "profile", in: "query", schema: { type: "string" }, description: `LinkedIn username or profile URL. ${rule}.` },
          ],
        },
      },
    },
  };
  const described = renderParams(spec).split("\n").filter((line) => line.includes(".describe("));
  assert.deepEqual(described, [
    '    "email": z.string().optional().describe("Email address."),',
    '    "profile": z.string().optional().describe("LinkedIn username or profile URL."),',
  ]);
});

test("renderParams writes the properties of a JSON request body, without descriptions and text limits, and leaves out the ones a tool does not offer", () => {
  const spec = {
    info: { version: "0" },
    paths: {
      "/v3/person/search": {
        post: {
          requestBody: {
            content: {
              "application/json": {
                schema: {
                  type: "object",
                  required: ["filters"],
                  properties: {
                    filters: {
                      type: "object",
                      description: "At least one filter.",
                      minProperties: 1,
                      properties: { firstName: { type: "string", maxLength: 2000, description: "A name." }, tags: { type: "array", items: { type: "string" }, maxItems: 5 } },
                    },
                    pageSize: { type: "integer", minimum: 0, maximum: 100, default: 10 },
                    enrich: { type: "object", properties: { workEmail: { type: "string" } } },
                  },
                },
              },
            },
          },
        },
      },
    },
  };
  const lines = renderParams(spec).split("\n").filter((line) => line.startsWith("    "));
  assert.deepEqual(lines, [
    '    "filters": z.fromJSONSchema({"type":"object","properties":{"firstName":{"type":"string"},"tags":{"type":"array","items":{"type":"string"}}}}),',
    '    "pageSize": z.fromJSONSchema({"type":"integer","minimum":0,"maximum":25}).optional(),',
  ]);
});
