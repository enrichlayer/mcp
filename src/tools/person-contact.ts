import type { V3Result } from "../client.js";

type Fields = Record<string, unknown>;

const isFields = (value: unknown): value is Fields => typeof value === "object" && value !== null && !Array.isArray(value);

const isAsked = (args: Fields, name: string) => args[name] === "include";

function askedEmails(emails: unknown, args: Fields): unknown {
  if (!Array.isArray(emails)) return undefined;
  return emails.filter(
    (email) => (email?.type === "work" && isAsked(args, "workEmail")) || (email?.type === "personal" && isAsked(args, "personalEmail")),
  );
}

// The API can return contact details nobody asked for, for example from a cached record, so each tool keeps only its own part of the answer.

/** Who the person is and the contact details that were asked for. The API does not return the personId, so it is there only when it was the identifier. */
export function onlyContact(result: V3Result, args: Fields): V3Result {
  if (!isFields(result.data)) return result;
  const { fullName, headline, jobTitle, currentCompanies, contactInformation } = result.data;
  const contact = isFields(contactInformation) ? contactInformation : {};
  const data = {
    fullName,
    headline,
    jobTitle,
    currentCompanies,
    personId: args.personId,
    contactInformation: {
      emails: askedEmails(contact.emails, args),
      phoneNumbers: isAsked(args, "phoneNumber") ? contact.phoneNumbers : undefined,
    },
  };
  return { ...result, data };
}

export function withoutContact(result: V3Result): V3Result {
  if (!isFields(result.data) || !isFields(result.data.contactInformation)) return result;
  const { emails: _emails, phoneNumbers: _phoneNumbers, ...contactInformation } = result.data.contactInformation;
  return { ...result, data: { ...result.data, contactInformation } };
}

/** For a page of a person's emails: the types its cursor asks for. */
export function onlyAskedEmails(result: V3Result, args: Fields): V3Result {
  if (!isFields(result.data) || !isFields(result.data.contactInformation)) return result;
  const { contactInformation } = result.data;
  return { ...result, data: { ...result.data, contactInformation: { ...contactInformation, emails: askedEmails(contactInformation.emails, args) } } };
}
