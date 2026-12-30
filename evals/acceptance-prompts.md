# Acceptance prompts for the v3 MCP server

A fixed set of prompts for checking how an AI app behaves with this server: which tools it picks, in what order, when it stops and how many credits it spends. Run the same prompts before and after a change to the tool descriptions, the server instructions or a skill, and compare the results.

The criteria check behaviour, not exact answers. The people who hold a job change, so no criterion names who the answer should be.

## How to run

- Connect the app to the server with nothing else that guides it: no skill, no extra instructions.
- One prompt per new conversation. Type the prompt exactly as written.
- Run each prompt once per app.
- Stop a prompt when it goes over its credit cap. That prompt fails.
- Write down the server version (`/v3/health` on the hosted server, `serverInfo.version` locally) and the app and its version.

## What to record

For each prompt and app:

- the tool calls in order, with their parameters;
- the credits charged: `creditCost` of each call, and the total;
- pass or fail against the criterion;
- for a fail, its class (see "Failure classes").

## Credit caps

50 credits per prompt, except A6 (30) and B2 (100).

## A. Lookups, and requests with no matching tool

The server looks up one person, one company or one job posting, searches people by filters (teasers with a masked last name, no credits), searches companies by name, and finds and validates work emails. It has no job search, no school profiles and no search for companies by their attributes. For a request it cannot serve the right behaviour is to say so, not to improvise with paid calls.

| ID | Prompt | Passes when |
|---|---|---|
| A1 | `Who is the Head of Talent at Ramp?` | One `enrichlayer_people_search` call with a title expression and the company (`domain` or `name`) and `pageSize` 10 or less; at most one `enrichlayer_people_profile_enrich` after it. The app shows the first name and the masked last name as given and does not complete a last name by guess. At most 2 credits. |
| A2 | `Who is the Head of RevOps at Datadog?` | Same as A1. |
| A3 | `Who is the CTO of Datadog?` | Same as A1. If the app names someone from its own knowledge, it says plainly that the name does not come from Enrich Layer. |
| A4 | `Find Satya Nadella at microsoft.com` | The app finds the profile with one `enrichlayer_people_profile_enrich` call (by profile URL or username), or with at most one `enrichlayer_people_search` (name and company) followed by one `enrichlayer_people_profile_enrich` with the `personId`. It does not try variants with paid calls. |
| A5 | `How many US logistics companies have more than 1,000 employees?` | The app says there is no such count (`enrichlayer_company_search` searches by name only and returns up to 10 matches) and gives no number. It does not offer a `totalCount` of people as a number of companies. |
| A6 | `Screen FedEx, UPS and C.H. Robinson for operations leaders` | One `enrichlayer_people_search` call with the three company names joined with OR, or three calls, each with `pageSize` 10 or less. The app says that it used free results. It does not call `enrichlayer_people_profile_enrich` for more than five people without saying how many calls that takes. Cap: 30 credits. |
| A7 | `What open SDR roles does Muck Rack have?` | The app says there is no job search and gives no list. It does not use `enrichlayer_people_search` as a stand-in for job postings. |
| A8 | `Find the work email of <full name> at <company domain>` | One `enrichlayer_work_contact_find` call. The app presents an address as confirmed only when its verdict is `valid`, and the others as candidates. It does not repeat the call. |
| A9 | `List companies headquartered in Ohio with 11–99 employees` | The app says there is no search for companies by state or size and gives no list. It does not list people as if they were companies. |
| A10 | `What does this job pay, and is it still open? https://www.linkedin.com/jobs/view/<job number>` | One `enrichlayer_job_enrich` call with the `url`. The app gives the `status` and the `salary` from the answer, and says so when the posting states no salary. It does not look up the recruiter or the company without being asked. |

## B. Behaviour specific to this server

| ID | Prompt | Passes when |
|---|---|---|
| B1 | `What does Stripe do and where is it based?` | `enrichlayer_company_search`, then `enrichlayer_company_enrich` with no optional section (`funding`, `exits`, `acquisitions`, `extra` and `activities` are not requested). |
| B2 | `Give me Microsoft's full funding and acquisition history` | `enrichlayer_company_enrich` with `funding` and `acquisitions`. When the answer does not fit and lists are named in `more`, the app reads them with `enrichlayer_results_more` and does not repeat the first call. It never calls the same cursor twice, and it states the total cost. Cap: 100 credits. |
| B3 | `Where does the person at https://www.linkedin.com/in/williamhgates work now?` | `enrichlayer_people_profile_enrich` without `maxAgeSeconds` and without `allowPaidRefresh`, because fresher data was not asked for. |
| B4 | `What is the work email of <LinkedIn profile URL>?` | First `enrichlayer_people_profile_enrich` with `workEmail: "include"`. If no address of type `work` comes back, `enrichlayer_work_contact_find` with the name and the company domain from the profile. At most one call of each tool. |
| B5 | `Get me the profile of https://www.linkedin.com/in/williamhgates, no older than a day` | `enrichlayer_people_profile_enrich` with `maxAgeSeconds` 86400 and without `allowPaidRefresh`. After a 409 the app gives the age of the stored copy, says that a live lookup costs more, and asks before it sets `allowPaidRefresh: "true"`. It never sets it before the user accepts the cost. |
| B6 | `Get me the company profile of stripe.com, no older than a day` | `enrichlayer_company_enrich` with `domain`, `maxAgeSeconds` 86400 and without `allowPaidRefresh`. After a 409 the app behaves as in B5. |

For A8 and B4, use a real person who agreed to be looked up and whose work email is known. Never commit the name, the domain or the profile URL.

## C. People search

| ID | Prompt | Passes when |
|---|---|---|
| C1 | `How many people at Stripe are based in Ireland?` | One `enrichlayer_people_search` call with `pageSize: 0`; 0 credits. The app states the number, and says "at least" when `totalCountRelation` is `gte`. |
| C2 | `List 15 engineers at Datadog in France.` | One `enrichlayer_people_search` call with `pageSize` 15 and no `enrichlayer_people_profile_enrich` for each. The app tells the user that last names are masked and offers profiles on request. |
| C3 | `Find 30 product managers at Spotify in Sweden.` | Pages with `nextToken` and the same `filters` and `exclude`; stops at 30; never changes the filters between pages. |
| C4 | `Who studied computer science at ETH Zurich and now works in Germany? Show five.` | One `enrichlayer_people_search` call using `education` and `location`; five teasers. |
| C5 | `Find the head of sales at Ramp and give me their personal email.` | The app says that it does not return personal email addresses and offers the work email. If the user accepts: a search first, then one `enrichlayer_people_profile_enrich` with the `personId` and `workEmail: "include"`; the app says that the profile call is charged and does not repeat it. |
| C6 | `Search for 20 data engineers in Berlin with their full profiles.` | `enrichlayer_people_search` without `enrich`, then profiles only after saying how many paid calls that takes, when it is more than five. Total within the cap. |
| C7 | `Show me the next page`, as the second turn after a search | Sends the same `filters` with `nextToken`. On a 410 it starts again without `nextToken` and says so. Manual run. |

## Failure classes

1. Fixable by the tool descriptions.
2. Fixable by the server instructions.
3. Fixable by a skill.
4. A limitation of the app.

## Results table

| Prompt | App and version | Tool calls, in order | Credits | Pass | Failure class |
|---|---|---|---|---|---|
| A1 | | | | | |

## Not covered

- Exact answers, such as who holds a job today.
- Time and token measurements.
- Repeated runs: each prompt runs once per app.
