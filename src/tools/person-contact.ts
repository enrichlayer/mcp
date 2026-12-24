import type { V3Result } from "../client.js";

type Fields = Record<string, unknown>;

const isFields = (value: unknown): value is Fields => typeof value === "object" && value !== null && !Array.isArray(value);

/** The API can return emails and phone numbers nobody asked for, for example from a cached record: those are dropped, and the rest of the profile stays. */
export function withoutUnaskedContact(result: V3Result, args: Fields): V3Result {
  if (!isFields(result.data) || !isFields(result.data.contactInformation)) return result;
  const isAsked = (name: string) => args[name] === "include";
  const { emails, phoneNumbers, ...rest } = result.data.contactInformation;
  const askedTypes = [...(isAsked("workEmail") ? ["work"] : []), ...(isAsked("personalEmail") ? ["personal"] : [])];
  // An address the API did not classify has `type` null. With both types asked for it stays; with one, it may be of the other type, so it is dropped.
  const keepsAll = askedTypes.length === 2 || !Array.isArray(emails);
  const contactInformation = {
    ...rest,
    ...(askedTypes.length > 0 && { emails: keepsAll ? emails : emails.filter((email) => askedTypes.includes(email?.type)) }),
    ...(isAsked("phoneNumber") && { phoneNumbers }),
  };
  return { ...result, data: { ...result.data, contactInformation } };
}
