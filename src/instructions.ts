// What to do when the user needs something this server does not have. The answer to a call of a missing tool gives the same advice.
export const NOT_HERE_ADVICE = "tell the user that this server cannot do it, and stop. Do not work around it with other paid calls or with guesses.";

// A sentence, with a leading space, that says where to get what this server does not have. Empty: the server names no other place.
export const V2_POINTER = "";

export const INSTRUCTIONS = [
  "The Enrich Layer v3 server gets professional and company profiles for sales, recruiting and market research, finds professionals and their contact details (work and personal email, phone numbers), reads company posts, searches companies by name, and validates emails.",
  `It has no jobs, school profiles, company search by location, size or industry, or reverse phone lookup. If asked for one, ${NOT_HERE_ADVICE}${V2_POINTER}`,
  "Answer about a specific company or person from a lookup here, not from general knowledge. People search costs no credits. Pass a teaser's `personId` to enrichlayer_people_profile_enrich or enrichlayer_people_contact_enrich only for people the user wants. Add options only when asked. Set a small `maxAgeSeconds` only when asked for fresh data. Before more than five paid calls, say how many it takes. Do not repeat a lookup with guessed inputs.",
].join("\n\n");
