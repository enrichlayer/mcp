// Pure: OpenAPI document → TypeScript source of the v3 tool input schemas (src/generated/v3-params.ts).

// Paths of the API this server has no tool for. They may be missing from the spec.
export const NOT_OFFERED_PATHS = ["/v3/person/async", "/v3/company/async", "/v3/requests/{requestId}"];

const offeredPaths = (spec) => Object.keys(spec.paths).filter((path) => !NOT_OFFERED_PATHS.includes(path));

function resolveRef(spec, node) {
  let current = node;
  while (current && typeof current === "object" && typeof current.$ref === "string") {
    current = current.$ref
      .replace(/^#\//, "")
      .split("/")
      .reduce((value, key) => value?.[key], spec);
  }
  return current;
}

export function queryParams(spec, path) {
  const item = spec.paths[path];
  return [...(item.parameters ?? []), ...(item.get?.parameters ?? [])]
    .map((param) => resolveRef(spec, param))
    .filter((param) => param.in === "query")
    .map((param) => {
      const schema = resolveRef(spec, param.schema ?? {});
      return {
        name: param.name,
        required: param.required === true,
        type: schema.type,
        enum: schema.enum,
        minimum: schema.minimum,
        maximum: schema.maximum,
        default: schema.default,
        description: param.description ?? schema.description,
      };
    });
}

// Body properties the tools do not offer, and caps a tool puts below what the API allows.
const BODY_LEFT_OUT = { "/v3/person/search": ["enrich"] };
const BODY_MAXIMUMS = { "/v3/person/search": { pageSize: 25 } };

// What a model needs at the top of the request, written for a tool that does not offer `enrich`. The nested fields stay without text: their
// names say what they are, and what a parent takes is named here and in the refusal of an unknown field.
export const BODY_DESCRIPTIONS = {
  "/v3/person/search": {
    filters:
      'At least one field. Fields are ANDed; a list matches any of its values. Text fields (`firstName`, `lastName`, `headline`, `about`, `skills`, `industries`, `interests`, and `title`, `description`, `name` inside `currentRole`, `pastRole`, `education`) take a Boolean expression: words, "quoted phrases" (a quoted phrase matches the whole value), parentheses, `OR`, `AND` (implied between words), `NOT` or `-` right before a word, for example `data engineer -intern`; operators need a space on each side. All fields inside `currentRole`, `pastRole` or `education` must hold for the same position or school. Dates are `YYYY`, `YYYY-MM` or `YYYY-MM-DD`. `currentRole.company` takes `name`, `domain`, `profileUrl` and more; `pastRole.company` takes only `name` and `profileUrl`. To find who holds a role at a company, set `currentRole` with `title` and `company.name`, or `company.domain` when other companies share the name. If a domain finds few people, try the name.',
    exclude:
      "Leaves people out; each list works on its own. Allowed: `personId` (teasers already seen), `location`, `languages`, `education.school.profileUrl`, `currentRole.company` (`profileUrl`, `domain`, `companyType`, `location`; no `title`, no `name`), `pastRole.company.profileUrl`. Not allowed here: `profileUrl`.",
    pageSize: "Results per page: default 10, at most 25. 0 returns only `totalCount`, the number of people who match.",
    nextToken: "From the previous answer. Send it with the same `filters` and `exclude`; a changed `filters` or `exclude` ends the search.",
  },
};

const KEPT_KEYWORDS = ["type", "enum", "minimum", "maximum", "required"];

// Keeps what a model needs to build the request: types, allowed values, integer bounds, required fields and the nesting.
// Descriptions (except the few in BODY_DESCRIPTIONS) and text limits are left to the API, which refuses a bad request with the path of the field, free of charge.
function strippedSchema(schema) {
  const kept = {};
  for (const keyword of KEPT_KEYWORDS) if (schema[keyword] !== undefined) kept[keyword] = schema[keyword];
  if (schema.properties) kept.properties = Object.fromEntries(Object.entries(schema.properties).map(([name, child]) => [name, strippedSchema(child)]));
  if (schema.items) kept.items = strippedSchema(schema.items);
  return kept;
}

export function bodyParams(spec, path) {
  const schema = resolveRef(spec, spec.paths[path].post?.requestBody?.content?.["application/json"]?.schema ?? {});
  const left = BODY_LEFT_OUT[path] ?? [];
  return Object.entries(schema.properties ?? {})
    .filter(([name]) => !left.includes(name))
    .map(([name, child]) => {
      const kept = strippedSchema(resolveRef(spec, child));
      const description = BODY_DESCRIPTIONS[path]?.[name];
      if (description) kept.description = description;
      const maximum = BODY_MAXIMUMS[path]?.[name];
      if (maximum !== undefined) kept.maximum = Math.min(kept.maximum ?? maximum, maximum);
      return { name, required: (schema.required ?? []).includes(name), schema: kept };
    });
}

// The names a request body may use, nested as the body is: an object is its property names, an array is its items, a value is null.
function shapeOf(schema) {
  if (schema.properties) return Object.fromEntries(Object.entries(schema.properties).map(([name, child]) => [name, shapeOf(child)]));
  if (schema.items) return shapeOf(schema.items);
  return null;
}

export function bodyShapes(spec) {
  const shapes = {};
  for (const path of offeredPaths(spec)) {
    const params = bodyParams(spec, path);
    if (params.length > 0) shapes[path] = Object.fromEntries(params.map((param) => [param.name, shapeOf(param.schema)]));
  }
  return shapes;
}

// Query parameters of the API the tools do not offer: a person's phone numbers and personal email, and lookup by X or Facebook profile.
export const QUERY_LEFT_OUT = { "/v3/person": ["phoneNumber", "personalEmail", "twitter", "facebook"] };

// Where a tool sends its own default in place of the API's: a page of 100 posts, the API's default, does not fit in one answer.
export const QUERY_DEFAULTS = { "/v3/company/posts": { pageSize: 25 } };

// A sentence a tool adds to what the API says about a parameter.
const PAID_REFRESH_NOTE = 'Set it to "true" only when the user asked for fresher data and accepts that the call costs more.';
const QUERY_NOTES = {
  "/v3/person": { activities: "The articles the person published come with them.", allowPaidRefresh: PAID_REFRESH_NOTE },
  "/v3/company": { allowPaidRefresh: PAID_REFRESH_NOTE },
};

const SEVERAL_IDENTIFIERS_SENTENCE = /\s*If several identifiers are given[^.]*(?:\.|$)\s*/g;

function zodFor(path, param) {
  let code;
  if (param.enum) {
    code = `z.enum(${JSON.stringify(param.enum)})`;
  } else if (param.type === "string") {
    code = "z.string()";
  } else if (param.type === "integer") {
    code = "z.number().int()";
  } else if (param.type === "number") {
    code = "z.number()";
  } else if (param.type === "boolean") {
    code = "z.boolean()";
  } else {
    throw new Error(`${path} ${param.name}: unsupported schema type ${JSON.stringify(param.type)} — extend scripts/params-source.mjs`);
  }
  if (param.minimum !== undefined) code += `.min(${param.minimum})`;
  if (param.maximum !== undefined) code += `.max(${param.maximum})`;
  if (!param.required) code += ".optional()";
  const text = param.description?.replace(SEVERAL_IDENTIFIERS_SENTENCE, " ").trim();
  const sentence = text && !/[.!?]$/.test(text) ? `${text}.` : text;
  const fallback = QUERY_DEFAULTS[path]?.[param.name] ?? param.default;
  const description = [sentence, QUERY_NOTES[path]?.[param.name], fallback !== undefined ? `Default: ${fallback}.` : undefined]
    .filter(Boolean)
    .join(" ");
  if (description) code += `.describe(${JSON.stringify(description)})`;
  return code;
}

export function renderParams(spec) {
  const blocks = offeredPaths(spec).map((path) => {
    const lines = [
      ...queryParams(spec, path)
        .filter((param) => !QUERY_LEFT_OUT[path]?.includes(param.name))
        .map((param) => `    ${JSON.stringify(param.name)}: ${zodFor(path, param)},`),
      ...bodyParams(spec, path).map(
        (param) => `    ${JSON.stringify(param.name)}: z.fromJSONSchema(${JSON.stringify(param.schema)})${param.required ? "" : ".optional()"},`,
      ),
    ];
    return `  ${JSON.stringify(path)}: {\n${lines.join("\n")}\n  },`;
  });
  return [
    `// Generated by scripts/generate-params.mjs from spec/v3-openapi.json (v3 API ${spec.info.version}) — do not edit; run \`npm run gen:params\`.`,
    `import { z } from "zod";`,
    ``,
    `export interface BodyShape {`,
    `  [name: string]: BodyShape | null;`,
    `}`,
    ``,
    `export const v3Params = {`,
    ...blocks,
    `} satisfies Record<string, z.ZodRawShape>;`,
    ``,
    `export type V3Path = keyof typeof v3Params;`,
    ``,
    `// The names a request body may use, for refusing an unknown nested field before a call.`,
    `export const v3BodyShapes: Record<string, BodyShape> = ${JSON.stringify(bodyShapes(spec))};`,
    ``,
    `// What a tool sends for a parameter that was left out, where that is not the default of the API.`,
    `export const v3Defaults: Record<string, Record<string, number>> = ${JSON.stringify(QUERY_DEFAULTS)};`,
    ``,
  ].join("\n");
}
