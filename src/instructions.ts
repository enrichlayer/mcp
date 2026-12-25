// A sentence, with a leading space, that says where to get what this server does not have. Empty: the server names no other place.
export const V2_POINTER = "";

export const INSTRUCTIONS = [
  "The Enrich Layer v3 server gets professional and company profiles for sales, recruiting and market research, finds professionals, reads company posts, searches companies by name, and finds and validates business emails.",
  `It has no jobs, school profiles, company search by location, size or industry, or lookup by phone number.${V2_POINTER}`,
  "People search costs no credits. Pass a teaser's `personId` to enrichlayer_people_profile_enrich only for people the user wants. Add an optional section only when asked for it. Set a small `maxAgeSeconds` only when asked for fresh data. Before more than five paid calls, say how many it takes. Do not repeat a lookup with guessed inputs.",
].join("\n\n");
