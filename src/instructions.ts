// A sentence, with a leading space, that says where to get what this server does not have. Empty: the server names no other place.
export const V2_POINTER = "";

export const INSTRUCTIONS = [
  "The Enrich Layer v3 server gets professional and company profiles for sales, recruiting and market research, finds professionals, reads company posts, searches companies by name, and finds and validates work emails.",
  `It has no jobs, school profiles, company search by location, size or industry, or lookup by phone number.${V2_POINTER}`,
  "People search costs no credits and returns teasers; each person returned uses one of the plan's free results. A profile lookup is charged and takes a teaser's `personId`. Each optional section adds data, and most add to the cost. By default a lookup can answer from a cached copy up to 30 days old; a small `maxAgeSeconds` starts a live lookup, which is slower and costs more. A long answer names the lists it leaves out in `more`, and enrichlayer_results_more reads them. Each result shows the credits charged in `creditCost`; enrichlayer_credits_check shows the credits left.",
].join("\n\n");
