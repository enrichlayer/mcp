// What to do when the user needs something this server does not have. The answer to a call of a missing tool gives the same advice.
export const NOT_HERE_ADVICE = "tell the user that this server cannot do it, and stop. Do not work around it with other paid calls or with guesses.";

// A sentence, with a leading space, that says where to get what this server does not have. Empty: the server names no other place.
export const V2_POINTER = "";

export const INSTRUCTIONS = [
  "This is the Enrich Layer v3 server. It looks up one person or company, reads company posts, searches companies by name, and finds and validates work emails.",
  `It has no search for people, employees, roles, jobs or students, no company search by location, size or industry, no school profiles, no lookup by phone number and no credit balance. If the user needs one of these, ${NOT_HERE_ADVICE}${V2_POINTER}`,
  "When asked about a specific company or person, answer from a lookup here, not from general knowledge. Add an optional section only when the user asked for that data. Set a small `maxAgeSeconds` only when the user asked for fresh data. Before making more than five paid calls, say how many it takes. Do not repeat a lookup with guessed inputs.",
].join("\n\n");
