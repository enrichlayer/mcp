import { MAX_INPUT_CHARS, PAGE_BYTES } from "../config.js";
import { CUT_OFF_ADVICE, SUPPORT_EMAIL } from "../errors.js";
import type { V3Result } from "../client.js";
import { KIND_PATHS, type Cursor } from "../fit/cursor.js";
import { v3BodyShapes, v3Defaults, v3Params, type BodyShape, type V3Path } from "../generated/v3-params.js";
import { NOT_HERE_ADVICE, V2_POINTER } from "../instructions.js";
import { onlyContact, withoutContact } from "./person-contact.js";
import { RENAMED_TOOLS } from "./renamed-tools.js";
import { V2_TOOLS } from "./v2-tools.js";

export interface ToolDef {
  name: string;
  title: string;
  description: string;
  path: V3Path;
  returns: "object" | "array";
  /** The parameters are sent as a JSON body in a POST, and the answer is not cut into pages for enrichlayer_results_more. */
  isBody?: boolean;
  /** The parameters of the endpoint that this tool takes; all of them when left out. */
  params?: string[];
  checkParams?: (params: Record<string, unknown>) => string | null;
  /** The part of the API's answer that this tool returns; all of it when left out. */
  select?: (result: V3Result, args: Record<string, unknown>) => V3Result;
}

const PERSON_IDENTIFIERS = ["profile", "personId", "email", "twitter", "facebook", "github"];

const CONTACT_TOOL = "enrichlayer_people_contact_enrich";
const CONTACT_OPTIONS = ["workEmail", "personalEmail", "phoneNumber"];

function isGiven(value: unknown): boolean {
  return typeof value === "string" ? value.trim() !== "" : value !== undefined;
}

function checkPersonIdentifier(params: Record<string, unknown>): string | null {
  const given = PERSON_IDENTIFIERS.filter((name) => isGiven(params[name]));
  if (given.length === 1) return null;
  return `Pass exactly one of ${PERSON_IDENTIFIERS.join(", ")}${given.length > 1 ? ` — got ${given.join(", ")}` : ""}.`;
}

export function paramsOf(def: ToolDef): (typeof v3Params)[V3Path] {
  const all = v3Params[def.path];
  return def.params ? (Object.fromEntries(Object.entries(all).filter(([name]) => def.params!.includes(name))) as typeof all) : all;
}

export const SEARCH_PAGE_SIZE_MAX = 25;

const LIMIT = PAGE_BYTES.toLocaleString("en-US");

const RESULT_SHAPE = [
  "The result has the v3 answer in `data`, the credits charged in `creditCost` and the `requestId` to quote to support.",
  "Fields with no value are left out of `data`; a missing optional section found nothing or was not asked for.",
  `An answer is never longer than ${LIMIT} bytes: \`data\` keeps the fields and whole lists that fit, and \`more\` names each list left out, with its size, its number of pages and a \`cursor\` for enrichlayer_results_more.`,
].join(" ");

// Left out of the description of a tool whose calls are free.
const MORE_IS_CHARGED = "Reading a page with enrichlayer_results_more is a new lookup and is charged.";

const RESULT = `${RESULT_SHAPE} ${MORE_IS_CHARGED}`;

const SECTIONS = "Ask only for the sections you need: each one adds data, and most add to the cost.";

const FRESHNESS = [
  "`maxAgeSeconds` is the oldest cached copy you accept (default 30 days, usually answered in seconds).",
  "A small value starts a live lookup, which is slower and costs more: it can take up to 5 minutes and run past the time limit of the MCP client.",
  CUT_OFF_ADVICE,
].join(" ");

const VERDICTS = "`valid`, `invalid`, `catchall`, `malformed` or another value";

const SEARCH_PEOPLE = [
  "Find professionals by role, company, location, skills and more, and get a page of teasers: `personId`, first name, masked last name, location and current roles with their company.",
  "A teaser is not a profile: to get the full profile, call enrichlayer_people_profile_enrich with the `personId`.",
  "For a work email, personal email or phone number, call enrichlayer_people_contact_enrich with the `personId`; that call is charged.",
  "The search costs no credits, but every person returned uses one of the plan's free results (`freeResults` in the answer shows how many are left; when they are used up the call fails and says when they reset).",
  "An account may make few search calls in a short time: ask for few results, do not spend calls on guesses, and when a call is refused for rate, wait before the next one.",
  "This search is in beta and may change.",
].join(" ");

const PERSON_IDENTIFIER =
  "Pass exactly one identifier: `personId` (from enrichlayer_people_search), `email`, `profile` (LinkedIn profile URL or username), `github`, `twitter` or `facebook`.";

const DATA_SOURCES = "Data sources and legal basis: https://enrichlayer.com/privacy-policy. Opt-out: https://enrichlayer.com/trust-center.";

export const toolDefs: ToolDef[] = [
  {
    name: "enrichlayer_people_profile_enrich",
    title: "People Profile Enrich",
    path: "/v3/person",
    returns: "object",
    description: [
      "Get a professional's work profile for sales, recruiting and market research: job history, education and, on request, skills and recent posts.",
      PERSON_IDENTIFIER,
      `Emails and phone numbers are not in the answer: ${CONTACT_TOOL} gets them in a separate lookup, and each lookup is charged, so call only the one you need.`,
      DATA_SOURCES,
      "Optional sections add data to the answer and to the cost of the call: `socialLink`, `careerInsight` (skills), `developerProfile`, `activities` (recent posts).",
      SECTIONS,
      FRESHNESS,
      RESULT,
    ].join(" "),
    params: Object.keys(v3Params["/v3/person"]).filter((name) => !CONTACT_OPTIONS.includes(name)),
    checkParams: checkPersonIdentifier,
    select: withoutContact,
  },
  {
    name: CONTACT_TOOL,
    title: "People Contact Enrich",
    path: "/v3/person",
    returns: "object",
    description: [
      "Get a professional's contact details for sales and recruiting: work email, personal email and phone numbers (which can include mobile numbers), each only when requested.",
      "Set at least one of `workEmail`, `personalEmail` and `phoneNumber` to \"include\", and only those the user asked for: most add to the cost.",
      PERSON_IDENTIFIER,
      DATA_SOURCES,
      "The answer has the person's name, headline, job title and current companies, but not the profile. enrichlayer_people_profile_enrich gets that in a separate lookup, and each lookup is charged: call only the one you need.",
      "Emails, in `contactInformation.emails` with their `type`, are only addresses validated as deliverable. If there is no work email, enrichlayer_work_contact_find with the person's name and company domain may still find candidates.",
      FRESHNESS,
      "The result has the answer in `data`, the credits charged in `creditCost`, the `requestId` to quote to support and a `note` that names what was requested and not found. A list too long for one answer is named in `more`, for enrichlayer_results_more.",
    ].join(" "),
    params: [...PERSON_IDENTIFIERS, ...CONTACT_OPTIONS, "maxAgeSeconds"],
    checkParams: (params) =>
      checkPersonIdentifier(params) ??
      (CONTACT_OPTIONS.some((name) => params[name] === "include")
        ? null
        : 'Pass at least one of `workEmail`, `personalEmail` and `phoneNumber` as "include". Nothing was looked up or charged.'),
    select: onlyContact,
  },
  {
    name: "enrichlayer_company_enrich",
    title: "Company Enrich",
    path: "/v3/company",
    returns: "object",
    description: [
      "Get a company's profile for sales, recruiting and market research: industry, size, locations and, on request, funding and acquisitions.",
      "`url` must be its LinkedIn company or showcase page URL.",
      "Optional sections add data to the answer and to the cost of the call: `funding`, `exits`, `acquisitions`, `extra`, `activities`.",
      SECTIONS,
      FRESHNESS,
      RESULT,
    ].join(" "),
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
      "Search companies by name (`q`). Returns up to 10 matches with the company name, logo URL, domain, industry, size, location and LinkedIn URL; pass the LinkedIn URL to enrichlayer_company_enrich for the full profile.",
      RESULT,
    ].join(" "),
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
      "Find work email candidates for a person at a company: pass `full_name`, or `first_name` and/or `last_name`, together with the company `domain`.",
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
];

export const moreToolDef = {
  name: "enrichlayer_results_more",
  title: "Results More",
  description: [
    "Read one page of a list that an earlier Enrich Layer answer left out because of its size.",
    "Pass a `cursor` from that answer's `more`, or the `nextCursor` or `restartCursor` of a page, exactly as it was returned.",
    "Every call is a new lookup of the same profile, read from the cached copy and asking only for the section that holds the list, and it is charged like that lookup: `creditCost` of the page is what was charged.",
    "For the few profiles the source can serve only live, a page costs more.",
    `A page holds whole items in their original order (time series oldest first) and is never longer than ${LIMIT} bytes; \`nextCursor\` is null after the last page.`,
    "Calling the same cursor again returns the same page and is charged again.",
    "If the list changed since the earlier pages, the page says so and gives `restartCursor` to read it again from the start.",
  ].join(" "),
  cursorDescription: "A `cursor`, `nextCursor` or `restartCursor` from an earlier Enrich Layer answer, exactly as it was returned.",
};

export const INVALID_CURSOR =
  "This is not a cursor this server gave out. Pass a `cursor`, `nextCursor` or `restartCursor` exactly as an Enrich Layer answer returned it.";

const LONG_INPUT_ADVICE: Record<string, string> = {
  url: "pass the page URL without tracking parameters",
  profile: "pass the profile URL without tracking parameters, or the username",
  twitter: "pass the username, or the profile URL without tracking parameters",
  facebook: "pass the username, or the profile URL without tracking parameters",
  github: "pass the username, or the profile URL without tracking parameters",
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

function toolOf({ t: kind, p: path }: Pick<Cursor, "t" | "p">): string {
  if (kind === "p" && /^contactInformation\.(emails|phoneNumbers)(\.|$)/.test(path)) return CONTACT_TOOL;
  return toolDefs.find((def) => def.path === KIND_PATHS[kind])!.name;
}

export function listGone(cursor: Pick<Cursor, "t" | "p">, creditCost: number | null): string {
  return `This list is not in the answer any more: the profile changed since the first page. Call ${toolOf(cursor)} again for a fresh answer and new cursors. ${charged(creditCost)}`;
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

export function pageTooLarge(cursor: Pick<Cursor, "t" | "p">, nextCursor: string | null, charge: Charge): string {
  const skip = nextCursor ? ` To skip this item and read the rest of the list, call enrichlayer_results_more with the cursor ${nextCursor}.` : "";
  return `This page does not fit in ${LIMIT} bytes, so it cannot be read through MCP, and calling ${toolOf(cursor)} again leads to the same page.${skip} ${chargedWithSupport(charge)}`;
}

export const OUTDATED_CURSOR =
  "This cursor comes from an earlier version of this server, whose answers had a different shape, so it cannot be read. Call the tool that gave it again for a fresh answer and new cursors. Nothing was looked up or charged.";

// Parameters the v3 0.3.0 contract renamed; a client that still sends the old name is told the new one.
const RENAMED_PARAMS: Record<string, string> = { fundingData: "funding", exitData: "exits" };

export function unknownParams(def: ToolDef, params: Record<string, unknown>): string | null {
  const taken = paramsOf(def);
  const unknown = Object.keys(params).filter((name) => !Object.hasOwn(taken, name));
  if (unknown.length === 0) return null;
  const renamed = unknown.filter((name) => Object.hasOwn(RENAMED_PARAMS, name));
  const rename = renamed.length > 0 ? `; ${renamed.map((name) => `\`${name}\` is now \`${RENAMED_PARAMS[name]}\``).join(" and ")}` : "";
  const moved = def.path === "/v3/person" ? unknown.filter((name) => CONTACT_OPTIONS.includes(name)) : [];
  const contact = moved.length > 0 ? ` For ${names(moved)}, call ${CONTACT_TOOL}.` : "";
  return `${names(unknown)} ${unknown.length === 1 ? "is not a parameter" : "are not parameters"} of ${def.name}${rename}.${contact} Nothing was looked up or charged.`;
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
  if (Object.hasOwn(RENAMED_TOOLS, name)) {
    const contact = name === "get_person_profile" ? ` For work email, personal email or phone numbers, use ${CONTACT_TOOL}.` : "";
    return `\`${name}\` is now \`${RENAMED_TOOLS[name]}\`: use that tool instead.${contact} ${STALE_TOOL_LIST} Nothing was looked up or charged.`;
  }
  if (!Object.hasOwn(V2_TOOLS, name))
    return `This server has no tool with that name. Its tools are ${TOOL_NAMES.slice(0, -1).join(", ")} and ${TOOL_NAMES.at(-1)}. If none of them does what the user needs, ${NOT_HERE_ADVICE} Nothing was looked up or charged.`;
  const replacements = V2_TOOLS[name];
  const advice = replacements.length > 0 ? `: use ${replacements.join(" or ")} instead.` : `, and it has no tool that does the same: ${NOT_HERE_ADVICE}${V2_POINTER}`;
  return `\`${name}\` is a tool of the Enrich Layer v2 server. This is the v3 server${advice} ${STALE_TOOL_LIST} Nothing was looked up or charged.`;
}
