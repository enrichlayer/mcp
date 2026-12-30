import { MAX_INPUT_CHARS, PAGE_BYTES } from "../config.js";
import { CUT_OFF_ADVICE, SUPPORT_EMAIL } from "../errors.js";
import { KIND_PATHS, type Kind } from "../fit/cursor.js";
import { v3BodyShapes, v3Defaults, v3Params, type BodyShape, type V3Path } from "../generated/v3-params.js";
import { V2_POINTER } from "../instructions.js";
import { V2_CONTACT_OPTIONS, V2_TOOLS } from "./v2-tools.js";

export interface ToolDef {
  name: string;
  title: string;
  description: string;
  path: V3Path;
  returns: "object" | "array";
  /** The parameters are sent as a JSON body in a POST, and the answer is not cut into pages for enrichlayer_results_more. */
  isBody?: boolean;
  checkParams?: (params: Record<string, unknown>) => string | null;
}

const PERSON_IDENTIFIERS = ["profile", "personId", "email", "github"];
const COMPANY_IDENTIFIERS = ["url", "domain"];
const JOB_IDENTIFIERS = ["url", "jobId"];

function isGiven(value: unknown): boolean {
  return typeof value === "string" ? value.trim() !== "" : value !== undefined;
}

function exactlyOneOf(names: string[]): NonNullable<ToolDef["checkParams"]> {
  return (params) => {
    const given = names.filter((name) => isGiven(params[name]));
    if (given.length === 1) return null;
    return `Pass exactly one of ${names.join(", ")}${given.length > 1 ? ` — got ${given.join(", ")}` : ""}.`;
  };
}

export const SEARCH_PAGE_SIZE_MAX = 25;

const LIMIT = PAGE_BYTES.toLocaleString("en-US");

const RESULT_SHAPE = [
  "The result has the v3 answer in `data`, the credits charged in `creditCost` and the `requestId` to quote to support.",
  "Fields with no value are left out of `data`; a missing optional section found nothing or was not asked for.",
  `An answer is never longer than ${LIMIT} bytes: \`data\` keeps the fields and whole lists that fit, and \`more\` names each list or text left out, with its size, its number of pages and a \`cursor\` for enrichlayer_results_more.`,
].join(" ");

// Left out of the description of a tool whose calls are free.
const MORE_IS_CHARGED = "Reading a page with enrichlayer_results_more is a new lookup and is charged.";

const RESULT = `${RESULT_SHAPE} ${MORE_IS_CHARGED}`;

const SECTIONS = "Ask only for the sections you need: each one adds data, and most add to the cost.";

const freshness = (promise: string) => [
  "`maxAgeSeconds` is the oldest stored copy you accept.",
  `Leave it out unless the user asks for fresher data: we keep ${promise}, at no extra cost.`,
  "If our copy is within that promise but older than `maxAgeSeconds`, the call fails with a free 409.",
  "With `allowPaidRefresh: \"true\"` it does a live lookup instead, which costs more and can take up to 5 minutes; set it only when the user asked for fresher data and accepts the cost.",
  CUT_OFF_ADVICE,
].join(" ");

const VERDICTS = "`valid`, `invalid`, `catchall`, `malformed` or another value";

const SEARCH_PEOPLE = [
  "Find professionals by role, company, location, skills and more, and get a page of teasers: `personId`, first name, masked last name, location and current roles with their company.",
  "For the full profile, call enrichlayer_people_profile_enrich with the `personId`.",
  "A work email comes from enrichlayer_people_profile_enrich with the `personId` and `workEmail` set to \"include\"; that call is charged.",
  "The search costs no credits, but every person returned uses one of the plan's free results (`freeResults` in the answer shows how many are left; when they are used up the call fails and says when they reset).",
  "An account may make few search calls in a short time: ask for few results, do not spend calls on guesses, and when a call is refused for rate, wait before the next one.",
].join(" ");

const DATA_SOURCES = "Data sources and legal basis: https://enrichlayer.com/privacy-policy. Opt-out: https://enrichlayer.com/trust-center.";

export const toolDefs: ToolDef[] = [
  {
    name: "enrichlayer_people_profile_enrich",
    title: "People Profile Enrich",
    path: "/v3/person",
    returns: "object",
    description: [
      "Get a professional's work profile for sales, recruiting and market research: job history, education and, on request, skills and a work email.",
      "Pass exactly one identifier: `personId` (from enrichlayer_people_search), `email`, `profile` (LinkedIn profile URL or username) or `github`.",
      "A work email, recent posts and published articles are returned only when requested. It does not return personal email addresses or phone numbers.",
      DATA_SOURCES,
      "Optional sections: `socialLink`, `workEmail`, `careerInsight` (skills), `developerProfile`, `activities` (recent posts and published articles).",
      SECTIONS,
      "`workEmail` returns only addresses validated as deliverable. To find someone's work email from a profile URL, pass `profile` and `workEmail: \"include\"`: if no entry in `contactInformation.emails` has `type: \"work\"`, no work email was found here, and enrichlayer_work_contact_find with the person's name and company domain may still find candidates.",
      freshness("profiles within 90 days for people in the US and 180 days for everyone else"),
      RESULT,
    ].join(" "),
    checkParams: exactlyOneOf(PERSON_IDENTIFIERS),
  },
  {
    name: "enrichlayer_company_enrich",
    title: "Company Enrich",
    path: "/v3/company",
    returns: "object",
    description: [
      "Get a company's profile for sales, recruiting and market research: industry, size, locations and, on request, funding and acquisitions.",
      "Pass exactly one identifier: `url` (LinkedIn company or showcase page URL) or `domain` (website domain, such as microsoft.com).",
      "Optional sections: `funding`, `exits`, `acquisitions`, `extra`, `activities`.",
      SECTIONS,
      freshness("company profiles within 30 days"),
      RESULT,
    ].join(" "),
    checkParams: exactlyOneOf(COMPANY_IDENTIFIERS),
  },
  {
    name: "enrichlayer_company_posts",
    title: "Company Posts",
    path: "/v3/company/posts",
    returns: "object",
    description: [
      "Read the archive of posts of a company page one page at a time, newest first with undated posts last: `posts` is the page, and `total` is the number of posts in the archive.",
      `\`url\` is the same company or showcase page URL that enrichlayer_company_enrich takes; \`page\` counts from 1, and \`pageSize\` is from 1 to 100, and ${v3Defaults["/v3/company/posts"].pageSize} when left out.`,
      `Pass \`pageSize\` 50 or less and move through the archive with \`page\`: an answer is never longer than ${LIMIT} bytes, and a page of 100 posts is usually longer, so its \`posts\` are left out of \`data\` and named in \`more\`.`,
      "Use enrichlayer_results_more only when a page still did not fit.",
      "An archive can hold tens of thousands of posts, so ask only for the pages you need.",
      "Every page is free, and so is a page read with enrichlayer_results_more: it repeats the same request.",
      "The archive is served from storage only, with no live lookup, and `maxAgeSeconds` is not accepted; it keeps growing as new posts are added, so a page can shift between calls.",
      "A 404 means the company page is unknown to the archive; enrichlayer_company_enrich may still find that company.",
      "The `activities` section of enrichlayer_company_enrich returns the first 10 posts of page 1.",
      RESULT_SHAPE,
    ].join(" "),
  },
  {
    name: "enrichlayer_company_search",
    title: "Company Search",
    path: "/v3/company/search",
    returns: "array",
    description: [
      "Search companies by name (`q`). Returns up to 10 matches with the company name, logo URL, domain, industry, size, location and LinkedIn URL.",
      "For a match's full profile, pass its LinkedIn URL as `url`, or its `domain.resolved` as `domain`, to enrichlayer_company_enrich: the URL names exactly this match, while a domain shared with a parent or sister company returns the company the domain belongs to, and a match can have no domain.",
      RESULT,
    ].join(" "),
  },
  {
    name: "enrichlayer_job_enrich",
    title: "Job Enrich",
    path: "/v3/job",
    returns: "object",
    description: [
      "Get one job posting for sales, recruiting and market research: title, description, company, location, status, salary and, when the posting names one, the recruiter's name and profile URL.",
      "Pass exactly one identifier: `url` (LinkedIn job URL, such as https://www.linkedin.com/jobs/view/4485755529) or `jobId` (from an earlier answer of this tool).",
      "It looks up one known posting; it does not search or list jobs.",
      "A closed posting is still returned, with `status` \"closed\". A posting that is not found is not charged.",
      "A description too long for one answer is named in `more`.",
      DATA_SOURCES,
      RESULT,
    ].join(" "),
    checkParams: exactlyOneOf(JOB_IDENTIFIERS),
  },
  {
    name: "enrichlayer_people_search",
    title: "People Search",
    path: "/v3/person/search",
    returns: "object",
    isBody: true,
    description: SEARCH_PEOPLE,
  },
  {
    name: "enrichlayer_company_logo_search",
    title: "Company Logo Search",
    path: "/v3/company/logo",
    returns: "array",
    description: [
      "Find companies by name or domain (`q`) and get their logo URLs, with the company name, domain and LinkedIn URL.",
      RESULT,
    ].join(" "),
  },
  {
    name: "enrichlayer_work_contact_find",
    title: "Work Contact Find",
    path: "/v3/email/prospect",
    returns: "object",
    description: [
      "Find work email candidates for a person at a company: pass `full_name`, or `first_name` and/or `last_name`, together with the company `domain`. It returns work email addresses only, not phone numbers.",
      `Each candidate has a validation verdict in \`validity\` — ${VERDICTS}; only \`valid\` is confirmed deliverable. \`limit\` caps the number of candidates (1–10).`,
      DATA_SOURCES,
      RESULT,
    ].join(" "),
    checkParams: (params) =>
      (isGiven(params.full_name) || isGiven(params.first_name) || isGiven(params.last_name)) && isGiven(params.domain)
        ? null
        : "Pass full_name, or first_name and/or last_name, together with domain.",
  },
  {
    name: "enrichlayer_contact_validate",
    title: "Contact Validate",
    path: "/v3/email/validate",
    returns: "object",
    description: [
      `Check whether one email address is deliverable. It does not check phone numbers. \`emailStatus\` is the verdict — ${VERDICTS}; when the domain belongs to a known company, a company summary is attached.`,
      RESULT,
    ].join(" "),
    checkParams: (params) =>
      typeof params.email === "string" && /^[^\s@]+@[^\s@]+$/.test(params.email) ? null : "`email` must be an email address, such as jane@example.com. Nothing was looked up or charged.",
  },
  {
    name: "enrichlayer_credits_check",
    title: "Credits Check",
    path: "/v3/credit-balance",
    returns: "object",
    description: [
      "Get the number of credits the account has left, from top-ups and from its subscription.",
      "The call is free and takes no parameters.",
      "The balance can lag behind the latest calls by a few seconds to a few minutes, because credits are deducted in batches.",
      "The result has the balance in `data.creditBalance`, the credits charged for the call, which is 0, in `creditCost` and the `requestId` to quote to support.",
    ].join(" "),
  },
  {
    name: "enrichlayer_rate_limits_check",
    title: "Rate Limits Check",
    path: "/v3/limits",
    returns: "object",
    description: [
      "Get the rate limits of the account and how much of each is left: `data.personSearch` is the limit of enrichlayer_people_search, and `data.requests` is the limit shared by the other tools.",
      "Each has `limit` (calls allowed in one window), `remaining` (calls left in the current window), `reset` (when the window ends, in epoch seconds), `windowSeconds` and `requestsPerMinute` (the rate you can keep up without being refused); a limit the account does not have is left out.",
      "Call it before many calls in a row, to choose how fast to send them.",
      "The call is free, takes no parameters and does not count against any limit.",
      "The result also has the credit balance in `data.creditBalance`, which can lag behind the latest calls by a few seconds to a few minutes, the credits charged for the call, which is 0, in `creditCost` and the `requestId` to quote to support.",
    ].join(" "),
  },
];

export const moreToolDef = {
  name: "enrichlayer_results_more",
  title: "Results More",
  description: [
    "Read one page of a list or a long text that an earlier Enrich Layer answer left out because of its size.",
    "Pass a `cursor` from that answer's `more`, or the `nextCursor` or `restartCursor` of a page, exactly as it was returned.",
    "Every call is a new lookup of the same profile, job posting or other answer, and it is charged like that lookup: `creditCost` of the page is what was charged. A profile is read from the cached copy, asking only for the section that holds the list or text.",
    `A page holds whole items of a list in their original order (time series oldest first) in \`list\`, or the next part of a text in \`text\`, and is never longer than ${LIMIT} bytes; \`nextCursor\` is null after the last page.`,
    "Calling the same cursor again returns the same page and is charged again.",
    "If the list or text changed since the earlier pages, the page says so and gives `restartCursor` to read it again from the start.",
  ].join(" "),
  cursorDescription: "A `cursor`, `nextCursor` or `restartCursor` from an earlier Enrich Layer answer, exactly as it was returned.",
};

export const INVALID_CURSOR =
  "This is not a cursor this server gave out. Pass a `cursor`, `nextCursor` or `restartCursor` exactly as an Enrich Layer answer returned it.";

const LONG_INPUT_ADVICE: Record<string, string> = {
  url: "pass the page URL without tracking parameters",
  profile: "pass the profile URL without tracking parameters, or the username",
  github: "pass the username, or the profile URL without tracking parameters",
  jobId: "pass the jobId exactly as enrichlayer_job_enrich returned it",
  personId: "pass the personId exactly as enrichlayer_people_search returned it",
  email: "pass a single email address",
  q: "pass a shorter name or domain",
  full_name: "pass the name only",
  first_name: "pass the name only",
  last_name: "pass the name only",
  domain: "pass the domain only, such as example.com",
};

export function tooLongInput(params: Record<string, unknown>): string | null {
  const name = Object.keys(LONG_INPUT_ADVICE).find((key) => {
    const value = params[key];
    return typeof value === "string" && value.length > MAX_INPUT_CHARS;
  });
  return name ? `\`${name}\` is longer than ${MAX_INPUT_CHARS} characters; ${LONG_INPUT_ADVICE[name]}.` : null;
}

function charged(creditCost: number | null): string {
  return creditCost === null ? "The charge for this call is unknown." : `This call was charged ${creditCost} credit${creditCost === 1 ? "" : "s"}.`;
}

function toolOf(kind: Kind): string {
  return toolDefs.find((def) => def.path === KIND_PATHS[kind])!.name;
}

export function listGone(kind: Kind, creditCost: number | null): string {
  return `This list is not in the answer any more: the profile changed since the first page. Call ${toolOf(kind)} again for a fresh answer and new cursors. ${charged(creditCost)}`;
}

interface Charge {
  creditCost: number | null;
  requestId: string | null;
}

function chargedWithSupport({ creditCost, requestId }: Charge): string {
  return `${charged(creditCost)} To have the charge checked, contact ${SUPPORT_EMAIL}${requestId ? ` with request id ${requestId}` : ""}.`;
}

export function answerTooLarge(tool: string, sections: string[], charge: Charge): string {
  const next =
    sections.length > 0
      ? `. Call ${tool} again without some of the optional sections you asked for: ${sections.join(", ")}.`
      : ", so it cannot be returned through MCP.";
  return `This answer does not fit in ${LIMIT} bytes even with its long lists left out${next} ${chargedWithSupport(charge)}`;
}

export const SEARCH_PAGE_TOO_LARGE = `This page does not fit in ${LIMIT} bytes. Ask for a smaller pageSize. The free results of this page were used.`;

export function pageTooLarge(kind: Kind, nextCursor: string | null, charge: Charge): string {
  const skip = nextCursor ? ` To skip this item and read the rest of the list, call enrichlayer_results_more with the cursor ${nextCursor}.` : "";
  return `This page does not fit in ${LIMIT} bytes, so it cannot be read through MCP, and calling ${toolOf(kind)} again leads to the same page.${skip} ${chargedWithSupport(charge)}`;
}

export const OUTDATED_CURSOR =
  "This cursor comes from an earlier version of this server, whose answers had a different shape, so it cannot be read. Call the tool that gave it again for a fresh answer and new cursors. Nothing was looked up or charged.";

// Parameters the v3 0.3.0 contract renamed; a client that still sends the old name is told the new one.
const RENAMED_PARAMS: Record<string, string> = { fundingData: "funding", exitData: "exits" };

export function unknownParams(tool: string, path: V3Path, params: Record<string, unknown>): string | null {
  const unknown = Object.keys(params).filter((name) => !Object.hasOwn(v3Params[path], name));
  if (unknown.length === 0) return null;
  const renamed = unknown.filter((name) => Object.hasOwn(RENAMED_PARAMS, name));
  const rename = renamed.length > 0 ? `; ${renamed.map((name) => `\`${name}\` is now \`${RENAMED_PARAMS[name]}\``).join(" and ")}` : "";
  return `${names(unknown)} ${unknown.length === 1 ? "is not a parameter" : "are not parameters"} of ${tool}${rename}. Nothing was looked up or charged.`;
}

const names = (list: string[]) => list.map((name) => `\`${name}\``).join(list.length === 2 ? " and " : ", ");

function unknownFields(value: unknown, shape: BodyShape, path: string, problems: string[]): void {
  if (Array.isArray(value)) {
    value.forEach((item, index) => unknownFields(item, shape, `${path}[${index}]`, problems));
    return;
  }
  if (typeof value !== "object" || value === null) return;
  const unknown = Object.keys(value).filter((name) => !Object.hasOwn(shape, name));
  if (unknown.length > 0)
    problems.push(`${names(unknown.map((name) => `${path}.${name}`))} ${unknown.length === 1 ? "is not a field" : "are not fields"}. \`${path}\` takes ${names(Object.keys(shape))}.`);
  for (const [name, child] of Object.entries(shape)) {
    const inner = (value as Record<string, unknown>)[name];
    if (child !== null && inner !== undefined) unknownFields(inner, child, `${path}.${name}`, problems);
  }
}

/** The body of a POST names its fields in nested objects; one the API does not know is refused here, before a call that counts against the account's limit. */
export function unknownNestedFields(path: V3Path, params: Record<string, unknown>): string | null {
  const shapes = v3BodyShapes[path];
  if (!shapes) return null;
  const problems: string[] = [];
  for (const [name, shape] of Object.entries(shapes)) {
    if (shape !== null && params[name] !== undefined) unknownFields(params[name], shape, name, problems);
  }
  return problems.length === 0 ? null : `${problems.join(" ")} Nothing was looked up or charged.`;
}

export const TOOL_NAMES = [...toolDefs.map((def) => def.name), moreToolDef.name];

const STALE_TOOL_LIST = "If your tool list still has this tool, the list is out of date: ask the user to reconnect Enrich Layer in the MCP client.";

export function missingTool(name: string): string {
  if (!Object.hasOwn(V2_TOOLS, name))
    return `This server has no tool with that name. Its tools are ${TOOL_NAMES.slice(0, -1).join(", ")} and ${TOOL_NAMES.at(-1)}. Nothing was looked up or charged.`;
  const replacements = V2_TOOLS[name];
  const option = Object.hasOwn(V2_CONTACT_OPTIONS, name) ? ` with \`${V2_CONTACT_OPTIONS[name]}: "include"\`` : "";
  const advice = replacements.length > 0 ? `: use ${replacements.join(" or ")}${option} instead.` : `, and it has no tool that does the same.${V2_POINTER}`;
  return `\`${name}\` is a tool of the Enrich Layer v2 server. This is the v3 server${advice} ${STALE_TOOL_LIST} Nothing was looked up or charged.`;
}
