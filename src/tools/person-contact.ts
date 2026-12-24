import type { V3Result } from "../client.js";

type Fields = Record<string, unknown>;

const isFields = (value: unknown): value is Fields => typeof value === "object" && value !== null && !Array.isArray(value);

/** The API can return emails and phone numbers nobody asked for, for example from a cached record: those are dropped, and the rest of the profile stays. */
export function withoutUnaskedContact(result: V3Result, args: Fields): V3Result {
  if (!isFields(result.data) || !isFields(result.data.contactInformation)) return result;
  const isAsked = (name: string) => args[name] === "include";
  const { emails, phoneNumbers, ...rest } = result.data.contactInformation;
  const askedTypes = [...(isAsked("workEmail") ? ["work"] : []), ...(isAsked("personalEmail") ? ["personal"] : [])];
  const contactInformation = {
    ...rest,
    ...(askedTypes.length > 0 && { emails: Array.isArray(emails) ? emails.filter((email) => askedTypes.includes(email?.type)) : emails }),
    ...(isAsked("phoneNumber") && { phoneNumbers }),
  };
  return { ...result, data: { ...result.data, contactInformation } };
}
