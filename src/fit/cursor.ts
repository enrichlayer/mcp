import { createHash } from "node:crypto";
import { z } from "zod";
import { MAX_INPUT_CHARS } from "../config.js";
import { v3Params, type V3Path } from "../generated/v3-params.js";

export const KIND_PATHS = {
  p: "/v3/person",
  c: "/v3/company",
  a: "/v3/company/posts",
  s: "/v3/company/search",
  l: "/v3/company/logo",
  e: "/v3/email/prospect",
  v: "/v3/email/validate",
  b: "/v3/credit-balance",
  r: "/v3/limits",
} as const satisfies Record<string, V3Path>;

export type Kind = keyof typeof KIND_PATHS;
export type CursorArgs = Record<string, string | number>;

export const CURSOR_VERSION = 2;

export interface Cursor {
  v: typeof CURSOR_VERSION;
  t: Kind;
  a: CursorArgs;
  p: string;
  o: number;
  h?: string;
  i?: string[];
}

const PERSON_IDENTIFIERS = ["profile", "personId", "email", "twitter", "facebook", "github"];

export const SECTIONS: Partial<Record<Kind, [string, string][]>> = {
  p: [
    ["activities", "activities"],
    ["contactInformation.phoneNumbers", "phoneNumber"],
    ["contactInformation.emails", "personalEmail"],
    ["contactInformation.emails", "workEmail"],
    ["contactInformation.socialLinks", "socialLink"],
    ["websiteUrl", "socialLink"],
    ["slug.github", "socialLink"],
    ["slug.facebook", "socialLink"],
    ["slug.twitter", "socialLink"],
    ["careerInsight", "careerInsight"],
    ["developerProfile", "developerProfile"],
  ],
  c: [
    ["funding.summary.roundsCount", "extra"],
    ["funding.summary.totalFundingAmountUsd", "extra"],
    ["funding.summary.investorsCount", "extra"],
    ["funding", "funding"],
    ["exits", "exits"],
    ["acquisitions", "acquisitions"],
    ["contactInformation.emails", "extra"],
    ["contactInformation.phoneNumbers", "extra"],
    ["contactInformation.socialLinks.crunchbaseUrl", "extra"],
    ["slug.crunchbase", "extra"],
    ["stock", "extra"],
    ["activities", "activities"],
  ],
};

const IDENTIFIERS: Record<Kind, string[]> = { p: PERSON_IDENTIFIERS, c: ["url", "domain"], a: ["url"], s: ["q"], l: ["q"], e: [], v: [], b: [], r: [] };
const LONE_SURROGATE = /\p{Surrogate}/u;

export function kindOf(path: V3Path): Kind {
  return (Object.keys(KIND_PATHS) as Kind[]).find((kind) => KIND_PATHS[kind] === path)!;
}

// The first prefix that covers the path names the field; every parameter listed under that prefix reveals it
// (personalEmail and workEmail both fill contactInformation.emails).
export function sectionsOf(kind: Kind, path: string): string[] {
  const prefix = SECTIONS[kind]?.find(([candidate]) => path === candidate || path.startsWith(`${candidate}.`))?.[0];
  return prefix === undefined ? [] : SECTIONS[kind]!.filter(([candidate]) => candidate === prefix).map(([, section]) => section);
}

function isGiven(value: unknown): value is string | number {
  return typeof value === "number" || (typeof value === "string" && value.trim() !== "");
}

export function sectionsLeft(kind: Kind, params: Record<string, unknown>, data: unknown): string[] {
  const left = new Set<string>();
  const walk = (value: unknown, path: string) => {
    if (value === null || typeof value !== "object" || Array.isArray(value)) {
      for (const section of sectionsOf(kind, path)) left.add(section);
      return;
    }
    for (const [key, child] of Object.entries(value)) walk(child, path ? `${path}.${key}` : key);
  };
  walk(data, "");
  return Object.keys(params).filter((name) => left.has(name) && params[name] === "include");
}

// Of a person's addresses, the type the other parameter asks for: an address of that type alone does not answer this one.
const OTHER_EMAIL_TYPE: Record<string, string> = { workEmail: "personal", personalEmail: "work" };

// A person's own profile URL comes with every answer that asked for `socialLink`, so it does not show that the section found anything.
const ALWAYS_FILLED = "contactInformation.socialLinks.linkedinUrl";

// The requested optional sections that have nothing in the answer. `data` has no empty fields, so every value left in it fills the sections
// that reveal its path: `funding.summary.roundsCount` fills `extra` and not `funding`.
export function emptySections(kind: Kind, params: Record<string, unknown>, data: unknown): string[] {
  const filled = new Set<string>();
  const walk = (value: unknown, path: string): void => {
    if (value !== null && typeof value === "object" && !Array.isArray(value)) {
      for (const [key, child] of Object.entries(value)) walk(child, path ? `${path}.${key}` : key);
      return;
    }
    if (path === ALWAYS_FILLED) return;
    for (const section of sectionsOf(kind, path)) {
      const other = OTHER_EMAIL_TYPE[section];
      if (!other || !Array.isArray(value) || value.some((email) => email?.type !== other)) filled.add(section);
    }
  };
  walk(data, "");
  const sections = new Set(SECTIONS[kind]?.map(([, section]) => section));
  return Object.keys(params).filter((name) => params[name] === "include" && sections.has(name) && !filled.has(name));
}

const isUsable = (value: unknown): value is string => typeof value === "string" && value.trim() !== "" && !LONE_SURROGATE.test(value);

function returnedIdentifiers(kind: "p" | "c", data: unknown): CursorArgs[] {
  const answer = data as { slug?: { linkedin?: unknown }; contactInformation?: { socialLinks?: { linkedinUrl?: unknown } } } | null;
  const slug = answer?.slug?.linkedin;
  const linkedinUrl = answer?.contactInformation?.socialLinks?.linkedinUrl;
  if (kind === "p") return isUsable(slug) ? [{ profile: slug }] : [];
  return [
    ...(isUsable(linkedinUrl) ? [{ url: linkedinUrl }] : []),
    ...(isUsable(slug) ? [{ url: `https://www.linkedin.com/company/${encodeURIComponent(slug)}` }] : []),
  ];
}

export function repeatArgs(kind: Kind, firstArgs: Record<string, unknown>, data: unknown, path: string): CursorArgs {
  const pick = (names: string[]) => Object.fromEntries(names.filter((name) => isGiven(firstArgs[name])).map((name) => [name, firstArgs[name] as string | number]));
  if (kind !== "p" && kind !== "c") return pick(Object.keys(v3Params[KIND_PATHS[kind]]));
  const sections = sectionsOf(kind, path);
  const asked = sections.filter((name) => firstArgs[name] === "include");
  // When the first call asked for none of them (the API returned the field unasked, for example from a cached
  // record), a page repeats the call with one section, not with every section that could reveal the field.
  const include = Object.fromEntries((asked.length > 0 ? asked : sections.slice(0, 1)).map((name) => [name, "include"]));
  const withSection = (identifier: CursorArgs): CursorArgs => ({ ...identifier, ...include });
  const given = withSection(pick(IDENTIFIERS[kind]));
  return returnedIdentifiers(kind, data).map(withSection).find((args) => hasValidArgs({ t: kind, a: args, p: path })) ?? given;
}

export function encodeCursor(cursor: Cursor): string {
  return Buffer.from(JSON.stringify(cursor)).toString("base64url");
}

const cursorSchema = z
  .object({
    v: z.literal(CURSOR_VERSION),
    t: z.enum(Object.keys(KIND_PATHS) as [Kind, ...Kind[]]),
    a: z.record(z.string(), z.union([z.string(), z.number()])),
    p: z.string().max(500),
    o: z.number().int().min(0),
    h: z.string().regex(/^[A-Za-z0-9_-]{8}$/).optional(),
    i: z.array(z.string().regex(/^[A-Za-z0-9_-]{8}$/)).min(1).max(16).optional(),
  })
  .strict();

function hasValidArgs({ t, a, p }: Pick<Cursor, "t" | "a" | "p">): boolean {
  if ("maxAgeSeconds" in a) return false;
  if (Object.values(a).some((value) => typeof value === "string" && value.length > MAX_INPUT_CHARS)) return false;
  if (!z.object(v3Params[KIND_PATHS[t]]).strict().safeParse(a).success) return false;
  const identifiers = IDENTIFIERS[t].filter((name) => isGiven(a[name]));
  const sections = Object.keys(a).filter((name) => !IDENTIFIERS[t].includes(name));
  if (t !== "p" && t !== "c") return true;
  if (!sections.every((name) => a[name] === "include")) return false;
  // One section per page, except the parameters that together reveal the paged field.
  const revealing = sectionsOf(t, p);
  return identifiers.length === 1 && (sections.length <= 1 || sections.every((name) => revealing.includes(name)));
}

function decodeCursor(text: string): unknown {
  if (!/^[A-Za-z0-9_-]+$/.test(text)) return undefined;
  try {
    return JSON.parse(Buffer.from(text, "base64url").toString("utf8"));
  } catch {
    return undefined;
  }
}

// A cursor from the server that spoke the v3 0.2.0 contract: its paths and arguments name fields that no longer exist.
export function isOutdatedCursor(text: string): boolean {
  const parsed = decodeCursor(text);
  return typeof parsed === "object" && parsed !== null && (parsed as { v?: unknown }).v === 1;
}

export function readCursor(text: string): Cursor | null {
  const parsed = decodeCursor(text);
  if (parsed === undefined) return null;
  const result = cursorSchema.safeParse(parsed);
  if (!result.success) return null;
  const cursor = result.data as Cursor;
  return hasValidArgs(cursor) ? cursor : null;
}

export function fingerprint(value: unknown): string {
  return createHash("sha256").update(JSON.stringify(value)).digest("base64url").slice(0, 8);
}
