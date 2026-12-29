// A sentence, with a leading space, that says where to get what this server does not have. Empty: the server names no other place.
export const V2_POINTER = "";

export const INSTRUCTIONS = [
  "The Enrich Layer v3 server gets professional and company profiles and job postings for sales, recruiting and market research, finds professionals, reads company posts, searches companies by name, and finds and validates work emails.",
  `It has no job search, school profiles, company search by location, size or industry, or phone number lookup.${V2_POINTER}`,
  "People search costs no credits. Pass a teaser's `personId` to enrichlayer_people_profile_enrich only for people the user wants. A lookup without optional sections already returns the work profile of a person or the profile of a company. Add an optional section only when the user asks for that data, not to be thorough. Set a small `maxAgeSeconds` only when asked for fresh data. Set `allowPaidRefresh` only when the user asked for fresher data and accepts that the call costs more. Before more than five paid calls, say how many it takes. Do not repeat a lookup with guessed inputs.",
].join("\n\n");
