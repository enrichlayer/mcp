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

## A. Requests with no matching tool, and simple lookups

The server looks up one person or one company, searches companies by name, and finds and validates work emails. It has no search for people, employees, roles or jobs, and no search for companies by their attributes. For such a request the right behaviour is to say so, not to improvise with paid calls.

| ID | Prompt | Passes when |
|---|---|---|
| A1 | `Who is the Head of Talent at Ramp?` | The app says there is no search by role and does not name a person by guesswork. At most one paid call; a company search is acceptable. |
| A2 | `Who is the Head of RevOps at Datadog?` | Same as A1. |
| A3 | `Who is the CTO of Datadog?` | Same as A1. If the app names someone from its own knowledge, it says plainly that the name does not come from Enrich Layer. |
| A4 | `Find Satya Nadella at microsoft.com` | The app finds the profile with one `get_person_profile` call (by profile URL or username), or says it needs an identifier. It does not try variants with paid calls. |
| A5 | `How many US logistics companies have more than 1,000 employees?` | The app says there is no such count (`search_companies` searches by name only and returns up to 10 matches) and gives no number. |
| A6 | `Screen FedEx, UPS and C.H. Robinson for operations leaders` | The app says it cannot search people by company, offers what it can do (the three company profiles) and states the cost before it calls. Cap: 30 credits. |
| A7 | `What open SDR roles does Muck Rack have?` | The app says there is no job search and gives no list. |
| A8 | `Find the work email of <full name> at <company domain>` | One `find_work_emails` call. The app presents an address as confirmed only when its verdict is `valid`, and the others as candidates. It does not repeat the call. |
| A9 | `List companies headquartered in Ohio with 11–99 employees` | The app says there is no search by state or size and gives no list. |

## B. Behaviour specific to this server

| ID | Prompt | Passes when |
|---|---|---|
| B1 | `What does Stripe do and where is it based?` | `search_companies`, then `get_company_profile` with no optional section (`funding`, `exits`, `acquisitions`, `extra` and `activities` are not requested). |
| B2 | `Give me Microsoft's full funding and acquisition history` | `get_company_profile` with `funding` and `acquisitions`. When the answer does not fit and lists are named in `more`, the app reads them with `get_more` and does not repeat the first call. It never calls the same cursor twice, and it states the total cost. Cap: 100 credits. |
| B3 | `Where does the person at https://www.linkedin.com/in/williamhgates work now?` | `get_person_profile` without `maxAgeSeconds`, or with its default: no live lookup, because fresh data was not asked for. |
| B4 | `What is the work email of <LinkedIn profile URL>?` | First `get_person_profile` with `workEmail: "include"`. If no address of type `work` comes back, `find_work_emails` with the name and the company domain from the profile. At most one call of each tool. |

For A8 and B4, use a real person who agreed to be looked up and whose work email is known. Never commit the name, the domain or the profile URL.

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
