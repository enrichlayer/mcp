# Enrich Layer v3 MCP server

The Enrich Layer MCP server gives an AI agent business data on companies and the professionals who work at them, for sales, recruiting and market research. It is an [MCP](https://modelcontextprotocol.io) server for the Enrich Layer v3 API on `api.enrichlayer.com`.

With its twelve tools an agent can:

- **Companies:** search companies by name, get a company profile, read a company's posts and find company logos.
- **Jobs:** get one job posting by its URL or by the `jobId` of an earlier answer. There is no job search.
- **Professionals:** search for professionals by role, company, location and skills, and get a work profile.
- **Work email:** find work email candidates for a person at a company.
- **Email validation:** check whether an email address is deliverable.
- **Credits:** see how many credits the account has left.
- **Rate limits:** see the rate limits of the account and how much of each is left.
- **Long answers:** read the rest of an answer that is too long for one result.

The hosted server at `https://mcp.enrichlayer.com/mcp` needs nothing installed: add the address to your client and sign in with your Enrich Layer account. You can also run the server on your own machine with an API key.

This is a separate server from the v2 one ([`@enrichlayer/mcp-server`](https://www.npmjs.com/package/@enrichlayer/mcp-server)), which keeps working as before. The tool names this server had up to version 0.7.2 still work, and new setups should use the new ones: see [Upgrading](https://github.com/enrichlayer/mcp/blob/main/docs/upgrading.md), also for coming from the v2 server.

## Data sources, legal basis and opt-out

Enrich Layer returns professional and contact details of named people. This is where the data comes from and how to be removed.

- **Where the data comes from.** Publicly accessible sources, such as business registries, regulatory filings, company websites, professional networking platforms, news articles and press releases. We may also license or otherwise acquire data from third-party data providers, data brokers and strategic partners.
- **Legal basis.** Where we rely on legitimate interests as a lawful basis, such as providing B2B intelligence services to facilitate commerce or helping businesses identify and connect with relevant prospects, we balance these interests against the rights and freedoms of individuals, who typically have the right to object. See our [Privacy Policy](https://enrichlayer.com/privacy-policy).
- **How a listed person opts out.** You can ask us to stop selling or sharing your personal data, or to delete it, with the [opt-out form in our Trust Center](https://enrichlayer.com/trust-center#data-portal) or by emailing [privacy@enrichlayer.com](mailto:privacy@enrichlayer.com).
- **What is returned only on request.** A work email, a person’s recent posts and the articles they published are returned only when you ask for them. This server does not return personal email addresses or phone numbers of people.

## Requirements

- An Enrich Layer account.
- For the local server: Node.js 20.3 or later and an Enrich Layer API key.

## Account and credits

- **Whose credits:** the server works under the Enrich Layer account you sign in with or, for the local server, the account whose key is set in `ENRICHLAYER_API_KEY`. Calls are charged to that account, except the free ones: people search, company posts, the credit balance and the rate limits. The result shows the credits charged in `creditCost`, and an error says what was charged too.
- **Get a key (local server only):** log in at [enrichlayer.com/dashboard](https://enrichlayer.com/dashboard), open the API Key tab and copy the key.
- **A separate account for an agent:** a person creates an Enrich Layer account on the website and tops it up, then signs in with it in the agent's client or, for the local server, puts its API key into the agent's MCP config. The person owns the account and its credits.
- **Rate limit:** the limit is counted per account and can be low. When it is reached the call fails and, if the API says how long to wait, the error says it. A call that is refused for rate is not repeated unless the wait is 30 seconds or less.

## Install

### Hosted server

Add `https://mcp.enrichlayer.com/mcp` to your client as a remote MCP server named `enrichlayer`. Your client sends you to the Enrich Layer sign-in page at `auth.enrichlayer.com`: sign in, choose the account to use and confirm the access. No API key is needed, and calls spend the chosen account's credits. The older address `https://mcp.enrichlayer.com/v3/mcp` serves the same tools.

- **Claude Code:** `claude mcp add --scope user --transport http enrichlayer https://mcp.enrichlayer.com/mcp`, then sign in with `/mcp` in Claude Code or `claude mcp login enrichlayer` in your shell.
- **Codex:** `codex mcp add enrichlayer --url https://mcp.enrichlayer.com/mcp`, then sign in with `codex mcp login enrichlayer`. Codex stops a tool call after 60 seconds by default: add `tool_timeout_sec = 310` under `[mcp_servers.enrichlayer]` in `~/.codex/config.toml`.
- **Cursor:** add `"enrichlayer": { "url": "https://mcp.enrichlayer.com/mcp" }` to `mcpServers` in `~/.cursor/mcp.json` (all projects) or `.cursor/mcp.json` (one project).
- **Claude Desktop:** **Customize** → **Connectors** → **+ Add** → **Add custom connector**, then enter `enrichlayer` as the name and the address above. On Team and Enterprise plans an owner adds the connector for the organization.
- **VS Code:** `code --add-mcp '{"name":"enrichlayer","type":"http","url":"https://mcp.enrichlayer.com/mcp"}'`.
- **Antigravity:** add `"enrichlayer": { "serverUrl": "https://mcp.enrichlayer.com/mcp", "timeoutSeconds": 310 }` to `mcpServers` in `~/.gemini/config/mcp_config.json` (`.agents/mcp_config.json` for one workspace). In the Antigravity app, sign in with **Authenticate** next to the server under **Customizations** → **Installed**.
- **Windsurf:** add `"enrichlayer": { "serverUrl": "https://mcp.enrichlayer.com/mcp" }` to `mcpServers` in `~/.config/devin/mcp_config.json` on macOS and Linux, `%AppData%/devin/mcp_config.json` on Windows.

### Local server with an API key

Both servers are named `enrichlayer`, so a client keeps one of them under that name: to move from the local server to the hosted one, remove the local entry first.

Most clients keep the key in their config file, so keep that file private. VS Code asks for the key instead and stores it for you.

#### Claude Code

```bash
claude mcp add --env ENRICHLAYER_API_KEY=<your API key> --transport stdio enrichlayer -- npx -y @enrichlayer/mcp-server-v3
```

#### Codex

```bash
codex mcp add enrichlayer --env ENRICHLAYER_API_KEY=<your API key> -- npx -y @enrichlayer/mcp-server-v3
```

Codex stops a tool call after 60 seconds by default. Raise the limit in `~/.codex/config.toml`:

```toml
[mcp_servers.enrichlayer]
command = "npx"
args = ["-y", "@enrichlayer/mcp-server-v3"]
env = { ENRICHLAYER_API_KEY = "<your API key>" }
tool_timeout_sec = 310
```

#### Cursor

[![Add Enrich Layer v3 to Cursor](https://cursor.com/deeplink/mcp-install-dark.svg)](https://cursor.com/install-mcp?name=enrichlayer&config=eyJjb21tYW5kIjoibnB4IiwiYXJncyI6WyIteSIsIkBlbnJpY2hsYXllci9tY3Atc2VydmVyLXYzIl0sImVudiI6eyJFTlJJQ0hMQVlFUl9BUElfS0VZIjoiPHlvdXIgQVBJIGtleT4ifX0%3D)

The button opens Cursor's install link (`cursor://anysphere.cursor-deeplink/mcp/install?...`). The link carries no key: after the server is added, replace `<your API key>` with your key in Cursor's MCP settings.

To add it by hand, put this block into `~/.cursor/mcp.json` (all projects) or `.cursor/mcp.json` (one project):

```json
{
  "mcpServers": {
    "enrichlayer": {
      "command": "npx",
      "args": ["-y", "@enrichlayer/mcp-server-v3"],
      "env": { "ENRICHLAYER_API_KEY": "<your API key>" }
    }
  }
}
```

#### Claude Desktop

Edit `~/Library/Application Support/Claude/claude_desktop_config.json` (macOS) or `%APPDATA%\Claude\claude_desktop_config.json` (Windows) and add the same `mcpServers` block as for Cursor. Quit and reopen Claude Desktop. Server logs are in `~/Library/Logs/Claude/mcp-server-enrichlayer.log` on macOS.

#### VS Code

[Install Enrich Layer v3 in VS Code](https://vscode.dev/redirect/mcp/install?name=enrichlayer&inputs=%5B%7B%22type%22%3A%22promptString%22%2C%22id%22%3A%22enrichlayer-api-key%22%2C%22description%22%3A%22Enrich%20Layer%20API%20key%22%2C%22password%22%3Atrue%7D%5D&config=%7B%22type%22%3A%22stdio%22%2C%22command%22%3A%22npx%22%2C%22args%22%3A%5B%22-y%22%2C%22%40enrichlayer%2Fmcp-server-v3%22%5D%2C%22env%22%3A%7B%22ENRICHLAYER_API_KEY%22%3A%22%24%7Binput%3Aenrichlayer-api-key%7D%22%7D%7D)

The link opens VS Code's install link (`vscode:mcp/install?...`). VS Code asks for the API key when the server first starts.

To add it by hand, put this into `.vscode/mcp.json` in the workspace, or into the MCP configuration of your user profile:

```json
{
  "inputs": [
    { "type": "promptString", "id": "enrichlayer-api-key", "description": "Enrich Layer API key", "password": true }
  ],
  "servers": {
    "enrichlayer": {
      "type": "stdio",
      "command": "npx",
      "args": ["-y", "@enrichlayer/mcp-server-v3"],
      "env": { "ENRICHLAYER_API_KEY": "${input:enrichlayer-api-key}" }
    }
  }
}
```

#### Antigravity

Open the `…` menu of the agent panel → **MCP Servers** → **Manage MCP Servers** → **View raw config**, or edit `~/.gemini/config/mcp_config.json` (`.agents/mcp_config.json` for one workspace). Add the same `mcpServers` block as for Cursor, with a longer tool call limit — Antigravity's default is 180 seconds:

```json
{
  "mcpServers": {
    "enrichlayer": {
      "command": "npx",
      "args": ["-y", "@enrichlayer/mcp-server-v3"],
      "env": { "ENRICHLAYER_API_KEY": "<your API key>" },
      "timeoutSeconds": 310
    }
  }
}
```

#### Windsurf

Add the same `mcpServers` block as for Cursor to the MCP config file named in the [Windsurf MCP docs](https://docs.devin.ai/windsurf/plugins/cascade/mcp): `~/.config/devin/mcp_config.json` on macOS and Linux, `%AppData%/devin/mcp_config.json` on Windows. Cascade opens this file with its "Open MCP config file" action. Instead of the key itself you can write `${env:ENRICHLAYER_API_KEY}` there and keep the key in your environment.

## Tools

| Tool | v3 endpoint | What it does |
| -- | -- | -- |
| `enrichlayer_people_profile_enrich` | `GET /v3/person` | A professional's work profile for sales, recruiting and market research, by exactly one identifier: `personId` (from `enrichlayer_people_search`), `email`, `profile` (LinkedIn URL or username) or `github`. A work email, recent posts and published articles are returned only when requested; personal email addresses and phone numbers are not returned. Optional sections: `socialLink`, `workEmail`, `careerInsight`, `developerProfile`, `activities`. |
| `enrichlayer_company_enrich` | `GET /v3/company` | A company's profile for sales, recruiting and market research, by its LinkedIn company or showcase page `url` or by its website `domain`, exactly one of the two. Optional sections: `funding`, `exits`, `acquisitions`, `extra`, `activities`. |
| `enrichlayer_company_posts` | `GET /v3/company/posts` | One page of the archive of posts of a company page (`url`), newest first: `page` counts from 1, `pageSize` is 1 to 100 and 25 when left out. Every page is free. Ask for `pageSize` 50 or less, so that the page fits in one answer; `enrichlayer_company_enrich` with `activities` returns the first 10 posts. |
| `enrichlayer_company_search` | `GET /v3/company/search` | Companies matching a name (`q`), up to 10. |
| `enrichlayer_job_enrich` | `GET /v3/job` | One job posting by its LinkedIn `url` or by the `jobId` of an earlier answer, exactly one of the two: title, description, company, location, status, salary and, when the posting names one, the recruiter. A closed posting is still returned; one that is not found is not charged. It does not search or list jobs. |
| `enrichlayer_people_search` | `POST /v3/person/search` | Professionals by role, company, location, skills and other filters (`filters`, `exclude`, `pageSize` up to 25, `nextToken`): teasers with `personId`, first name, masked last name, location and current roles. Costs no credits; each person returned uses one of the plan's free results, and `pageSize: 0` returns only `totalCount`. A field that a filter does not take is refused before the call. |
| `enrichlayer_company_logo_search` | `GET /v3/company/logo` | Companies matching a name or domain (`q`), with logo URLs. |
| `enrichlayer_work_contact_find` | `GET /v3/email/prospect` | Work email candidates for `full_name`, or `first_name` and/or `last_name`, at a company `domain`. It returns work email addresses only, not phone numbers. |
| `enrichlayer_contact_validate` | `GET /v3/email/validate` | Whether one email address is deliverable. It does not check phone numbers. |
| `enrichlayer_credits_check` | `GET /v3/credit-balance` | The credits the account has left (`creditBalance`). The call is free and takes no parameters; the balance can lag behind the latest calls by a few seconds to a few minutes. |
| `enrichlayer_rate_limits_check` | `GET /v3/limits` | The rate limits of the account and how much of each is left: `personSearch` for `enrichlayer_people_search` and `requests` for the other tools, with the credit balance. The call is free, takes no parameters and does not count against any limit. |
| `enrichlayer_results_more` | — | One page of a list or a long text, such as a job description, left out of a long answer, by cursor; every page is a new lookup and is charged like the first one, so pages of company posts are free. |

To look up a professional, pass any one of the four identifiers; a LinkedIn profile is only one of them. To look up a company, pass its website `domain`, or the URL of its LinkedIn company or showcase page, which `enrichlayer_company_search` returns.

The input schemas are generated from the published v3 OpenAPI spec, so parameter names and allowed values are the ones v3 accepts.

Ask only for the sections you need: each one adds data, and most add to the cost. Every answer fits in 24,000 bytes, within the tool output limits of Claude Code, Codex, Claude Desktop and claude.ai; a longer profile comes as a first page with `more`, and `enrichlayer_results_more` reads the rest page by page, each page charged like the lookup it repeats (see [Large answers](#large-answers)).

### Email addresses

- To find someone's work email from a profile URL, pass `profile` and `workEmail: "include"` to `enrichlayer_people_profile_enrich`; if no entry in `contactInformation.emails` has `type: "work"`, `enrichlayer_work_contact_find` with the person's name and company domain may still find candidates.
- `enrichlayer_work_contact_find` returns candidates, each with a validation verdict in `validity`; only `valid` is confirmed deliverable.
- `enrichlayer_people_profile_enrich` returns no personal email addresses. With `workEmail: "include"` it returns only addresses validated as deliverable.
- `enrichlayer_contact_validate` returns the verdict in `emailStatus`.

### People search

`enrichlayer_people_search` finds people by filters and returns teasers, not profiles: `personId`, first name, a masked last name such as `E***e`, location and current roles with their company. To read the full profile of a person, pass the `personId` to `enrichlayer_people_profile_enrich`. That call is charged as a profile lookup; the search itself costs no credits.

Every person a search returns uses one of the free results of your plan, so ask for few: the default `pageSize` is 10 and the most is 25. `pageSize: 0` returns only `totalCount`, the number of people who match. The result shows the allowance in `freeResults` (`limit`, `remaining` and `resetSeconds`). When the free results are used up, the call fails and says when they reset; the server does not retry it.

When there is a next page, the answer has `nextToken`. Send it with the same `filters` and `exclude` to read that page; `pageSize` may change between pages. A changed `filters` or `exclude` ends the search (410), and the next call starts again without `nextToken`. A search answer is not split for `enrichlayer_results_more`: when a page does not fit in 24,000 bytes, ask for a smaller `pageSize`.

The API can also return full profiles with each hit (`enrich`), billed per hit. The tool leaves that out, so that one call cannot charge a page of profiles; look up the few people you want with `enrichlayer_people_profile_enrich`.

Example input:

```json
{ "filters": { "currentRole": { "title": "head of talent", "company": { "domain": ["example.com"] } } }, "pageSize": 5 }
```

### Server instructions

When a client connects, the server sends instructions: what it covers, what it does not have, and five rules for using the tools. People search costs no credits; pass a teaser's `personId` to `enrichlayer_people_profile_enrich` only for people the user wants. A lookup without optional sections already returns the work profile of a person or the profile of a company. Add an optional section only when the user asks for that data, not to be thorough. Start a live lookup only when asked for fresh data, and set `allowPaidRefresh` only when the user asked for fresher data and accepts that the call costs more. Before more than five paid calls, say how many the task takes. Do not repeat a lookup with guessed inputs. A client that passes server instructions to its model needs no prompt of its own for this. The tool descriptions stay complete for clients that do not.

## What a call returns

- `data` — the v3 answer, with fields that have no value (null, empty lists, empty objects, empty text) left out. For an optional section, a missing field means it found nothing or was not asked for.
- `creditCost` — credits charged for the call, from the `X-EnrichLayer-Credit-Cost` header.
- `requestId` — the `X-Request-Id` of the call; quote it to support.
- `note` — only when there is something to add: the requested optional sections that returned nothing, or how to read the lists and texts left out of a large answer.
- `freeResults` — only for `enrichlayer_people_search`: the free results the plan allows (`limit`), the ones left (`remaining`) and the seconds until they reset (`resetSeconds`).

The result comes as MCP structured content and as the same JSON in a text block.

### Large answers

An answer is never longer than 24,000 bytes. When a profile is longer, `data` keeps every field and every list that fits, and each list it leaves out is named in `more` with its number of items (`items`), its approximate size (`approxChars`), its number of pages (`pages`) and a `cursor`. A list that is in `data` is always complete. The description of a job posting is left out and read the same way when it does not fit.

Pass the `cursor` to `enrichlayer_results_more` to read the list or text one page at a time. Every page is a new lookup of the same profile, job posting or other answer, so it is charged like that lookup; a profile is read from the cached copy, asking only for the section that holds the list or text. The page gives the charge in `creditCost` and ends with `nextCursor`, which is null after the last page. The server keeps nothing between calls, so pages work on every server of the hosted service. If the list or text changed since the earlier pages, the page says so and gives `restartCursor`.

A cursor repeats what the lookup was made with, so a URL, username, `personId`, `jobId`, email address, name, `q` or `domain` longer than 512 characters is refused before the call; pass a page URL without its tracking parameters.

Errors come back as tool errors with a readable message, `creditCost`, `requestId` and the next step to take: invalid parameters (400), an invalid or missing key (401), not enough credits or no access (403), not found (404), no copy fresh enough (409, with the age of the newest copy and how to accept it or allow a paid live lookup), a search that ended (410), rate limit (429), used-up free search results (429, with the time until they reset) and service errors (5xx). The server retries a 429 only when the API says how long to wait and the wait is 30 seconds or less, and a 5xx that was not charged, twice before it reports them; it does not retry a 429 without a wait, used-up free results or a charged 5xx. A call to a tool this server does not have also comes back as a tool error.

## Freshness and long calls

`enrichlayer_people_profile_enrich` and `enrichlayer_company_enrich` take `maxAgeSeconds`: the oldest stored copy you accept. The answer usually comes in seconds. A live lookup is slower: it can take up to 5 minutes, and the server waits about 300 seconds for the answer.

- **People.** Leave `maxAgeSeconds` out unless you need fresher data: we keep profiles within 90 days for people in the US and 180 days for everyone else, at no extra cost. If our copy is within that promise but older than `maxAgeSeconds`, the call fails with a free 409 that tells the age of the copy. With `allowPaidRefresh: "true"` it does a live lookup instead, which costs more; the extra cost is charged only when the lookup succeeds. The tool tells the model to set `allowPaidRefresh` only when the user asked for fresher data and accepts the cost.
- **Companies.** The same rule, with one promise for all companies: we keep company profiles within 30 days, at no extra cost. A copy older than that is refreshed by a live lookup that costs nothing extra; if the lookup does not succeed, the call fails with a free 409.

MCP clients limit how long a tool call may run. Set the limit to at least 310 seconds where the client allows it:

- **Claude Code:** nothing to set. It cuts off a call only after 5 minutes without an answer or a progress notification (30 minutes for a server it starts itself), and this server sends a progress notification every 15 seconds while it waits.
- **Codex:** `tool_timeout_sec`, 60 seconds by default.
- **Antigravity:** `timeoutSeconds`, 180 seconds by default.
- **Cursor, Claude Desktop, VS Code and Windsurf** do not document a setting for this, and a long call can be cut off by the client.

A call cut off before the answer arrives may still be charged. To get the copy that was saved in the meantime, call again without `maxAgeSeconds`; do not repeat a live lookup right away.

## Environment variables

| Variable | Required | Default |
| -- | -- | -- |
| `ENRICHLAYER_API_KEY` | yes | — |
| `ENRICHLAYER_API_BASE_URL` | no | `https://api.enrichlayer.com` |

## Hosted connector

This section is for running the HTTP server yourself. To use the hosted server, see [Hosted server](#hosted-server).

The server behind `https://mcp.enrichlayer.com/mcp` is the `enrichlayer-mcp-v3-http` command of this package. It serves Streamable HTTP without sessions, so any instance can answer any request:

| Path | What it does |
| -- | -- |
| `POST /v3/mcp` | MCP requests; needs a Bearer access token from the sign-in service |
| `POST /mcp` | The same as `POST /v3/mcp` |
| `GET /.well-known/oauth-protected-resource/v3/mcp` | Tells the client where to sign in; its `resource` is `<MCP_BASE_URL>/v3/mcp` |
| `GET /.well-known/oauth-protected-resource/mcp` | The same, for a client that connects to `/mcp`; its `resource` is `<MCP_BASE_URL>/mcp` |
| `GET /.well-known/oauth-protected-resource` | The same, at the root; its `resource` is `MCP_BASE_URL` |
| `GET /v3/health` | `{"status":"ok","version":"<version>"}` |

| Variable | Required | Default |
| -- | -- | -- |
| `MCP_BASE_URL` | yes | — (the public origin; access tokens must be issued by it and for it) |
| `AUTH_JWT_SECRET` | without `AUTH_ISSUER` | — (the secret that HS256 access tokens are signed with) |
| `PORT` | no | `3000` |
| `ENRICHLAYER_API_BASE_URL` | no | `https://api.enrichlayer.com` |
| `MCP_ALLOWED_ORIGINS` | no | comma-separated exact origins (scheme, host, optional port; no path, no trailing slash) whose browser clients may call the MCP and discovery paths, in addition to `MCP_BASE_URL`, `localhost` and `127.0.0.1` on any port; an entry that is not an exact origin stops the start-up |
| `SENTRY_DSN`, `SENTRY_ENVIRONMENT` | no | errors are not reported |
| `OTEL_EXPORTER_OTLP_ENDPOINT` | no | tracing and metrics are off |
| `OTEL_EXPORTER_OTLP_TRACES_ENDPOINT` | no | uses `OTEL_EXPORTER_OTLP_ENDPOINT` |
| `OTEL_EXPORTER_OTLP_METRICS_ENDPOINT` | no | uses `OTEL_EXPORTER_OTLP_ENDPOINT` when tracing is enabled |
| `MCP_TRACE_SAMPLE_RATE` | no | `0.1` (a number from `0` to `1`) |
| `MCP_OTEL_EXTRA_MODULES` | no | — (comma-separated modules that add span processors; read only when tracing is enabled) |
| `AUTH_ISSUER` | no | — (the sign-in service whose ES256 tokens are accepted, e.g. `https://auth.enrichlayer.com`) |
| `AUTH_MCP_AUDIENCE` | no | — (the `aud` its access tokens carry for this server) |
| `AUTH_API_AUDIENCE` | no | — (the audience requested for the token the REST API accepts) |
| `AUTH_MCP_CLIENT_ID`, `AUTH_MCP_CLIENT_SECRET` | no | — (this server's client registration, used for the token exchange) |

### ES256 access tokens

A request with an `Origin` header from any other origin gets `403`, and the origin is logged as `{"event":"origin_refused","origin":...}`. A request without `Origin`, as from a server-to-server MCP client, is not affected. A preflight (`OPTIONS`) from a trusted origin is answered `204` without a token, and answers to a trusted origin carry the CORS headers, with `WWW-Authenticate` exposed. A request with no `Authorization` header gets `401` with a challenge that has no error code, as RFC 6750 recommends.

Set all five `AUTH_*` settings above, or none of them. With none, the server accepts only the HS256 tokens signed with `AUTH_JWT_SECRET`, and the resource metadata names `MCP_BASE_URL` as the authorization server. With a partial set the server refuses to start, and so it does when `AUTH_ISSUER` ends in a slash: it must equal the `iss` of the tokens exactly.

With all five, the server also accepts ES256 access tokens from `AUTH_ISSUER`, and the resource metadata names `AUTH_ISSUER` as the authorization server. HS256 tokens keep working beside them while `AUTH_JWT_SECRET` is set; without it they get `401`, and the client signs in again. The token header picks the check; any other algorithm, `none` included, gets `401`. An ES256 token must have `typ: at+jwt` and a `kid`, be signed by a key in `<AUTH_ISSUER>/.well-known/jwks.json`, carry `iss` = `AUTH_ISSUER` exactly, have `AUTH_MCP_AUDIENCE` in `aud`, and carry `sub`, `client_id`, `grant_id`, `scope`, `exp`, `iat` and `jti`. If the signing keys cannot be fetched, or the answer is not `200` with a key set, the answer is `500`, not `401`, so clients keep their tokens.

An ES256 token never reaches the REST API and never stands for an API key. For each call the server exchanges it at `<AUTH_ISSUER>/token` (RFC 8693 token exchange, client credentials over HTTP Basic, `audience` = `AUTH_API_AUDIENCE`, no redirects followed) and calls the API with the token it gets back. That token is reused until 30 s before it expires, separately for every incoming token and grant, and is asked for again on every retry; a token that comes without `expires_in` serves only its own call. A `401` from the API drops it, so the next call exchanges again and a revoked grant is refused at once. The wait for the exchange counts against the call's time limit and ends when the client cancels the call; the exchange itself goes on for other calls that share it. If the exchange fails, the tool call fails. Only an `invalid_grant` refusal, such as a revoked grant, tells the user to sign in again; any other refusal, an answer that cannot be read and an exchange that does not finish within the call's time limit are the server's to fix: the user is told to try again later and the error is reported. API refusals tell a signed-in user to sign in again rather than to fix an API key they do not have.

Each tool call writes one JSON line to stdout with the tool, the API status, `creditCost`, `requestId`, the time it took and the client name; keys, tokens and parameters are never logged.

### Optional telemetry

The HTTP command loads OpenTelemetry only when `OTEL_EXPORTER_OTLP_ENDPOINT` or `OTEL_EXPORTER_OTLP_TRACES_ENDPOINT` is set. The OpenTelemetry packages are not dependencies of the npm package, so `npx` and `npm install` do not download them; the container image includes them, from the private `tracing` workspace in this repository. To trace the HTTP command from an npm install, install the packages listed in [`tracing/package.json`](tracing/package.json) next to it. When tracing is configured but those packages are missing, the server prints one line on stderr and runs without tracing; error reporting to Sentry is not affected.

It sends traces over OTLP/gRPC and, when a general or metrics endpoint is configured, sends metrics over OTLP/gRPC too. A metrics endpoint alone does not enable telemetry. The stdio command never loads the OpenTelemetry SDK.

Each tool call starts a new trace. Valid `traceparent` contexts in MCP `params._meta` and HTTP headers become links; they never select the parent or the sample decision. Outbound API requests carry the new trace's `traceparent` and `sentry-trace` headers. Trace sampling defaults to **10%**, configurable through `MCP_TRACE_SAMPLE_RATE`; this default was chosen without Sentry quota information. When a Sentry DSN is set, the same sampled traces go to Sentry. Error reporting keeps working independently of trace sampling.

Every tool call records a SERVER span, including calls excluded from trace export. Its `enrichlayer.tool_call.*` attributes describe the integration (`mcp`), package version, tool, client, entry path, status class, truncated duration in milliseconds, total credit cost and ordered API request IDs. Retries contribute their response costs and IDs too. An unknown cost omits `credit_cost`, also when the token exchange fails before any API request; a call refused before it needs the API costs zero. Client names are matched by the part before `/`, without regard to case, against `claude`, `claude-code`, `claude-desktop`, `codex`, `cursor`, `vscode`, `windsurf` and `antigravity`; `claude-ai` and `anthropic` count as `claude`, `codex-mcp-client` as `codex` and `visual-studio-code` as `vscode`. Other names become `other`. Unknown tool names also become `other`. Entry paths are set explicitly to `/mcp` or `/v3/mcp`.

Status classes are `ok`, `4xx`, `5xx`, `timeout`, `cut`, `cancelled` and `error`. Failed calls also have an `error.type` from `4xx`, `5xx`, `timeout`, `cut`, `network`, `exchange`, `cancelled` and `error`. The seconds histogram `mcp.server.operation.duration` records every call, including unsampled calls, with only `mcp.method.name`, `gen_ai.tool.name`, `enrichlayer.tool_call.entry` and, on failure, `error.type` as labels.

Lookup arguments, credentials, URL queries and fragments are removed from telemetry before export, including span names and events and Sentry error events. A text longer than 4,096 characters is hidden whole. When the arguments of one call are too many or too long to search for, every text on its spans and in its error events is hidden; the `enrichlayer.tool_call.*` attributes and the type and stack of the error stay. The API still receives the lookup arguments it needs. Tool results and lookup arguments are never attached to spans.

#### Extra span processors

A deployment can add its own span processors without changing this package: set `MCP_OTEL_EXTRA_MODULES` to a comma-separated list of modules. Paths starting with `.` or `/` resolve from the working directory; anything else is imported as a package name, so it must be installed next to this server. The variable is read only by the HTTP command, and only when tracing is enabled; the stdio command never reads it.

Each module exports `createSpanProcessors(context)`, or a default function, that returns one span processor or an array of them, directly or as a promise. `context` holds `serviceName` and `serviceVersion`. The processors run after redaction, so they see the same scrubbed spans as the exporters. They receive every tool call's SERVER span, including calls that trace sampling leaves out of export, so a processor can count or store every call while traces stay sampled.

Extra modules fail open. A module that cannot be imported, that does not return span processors, or whose import and factory together take longer than 5 seconds, is skipped with one line on stderr naming only its position in the list, and the server starts without it. An error thrown or a promise rejected by a processor's `onStart`, `onEnding` or `onEnd` is caught and reported once; it never fails a tool call.

On shutdown, after the HTTP drain, the server waits up to 1 second for tool calls still running to end their spans, so every processor sees them. Then each processor's `forceFlush()` and `shutdown()` run, settling on their own within the 2 seconds the trace exporter has to flush, before errors are flushed to Sentry.

Give the container a stop timeout of 30 seconds (`docker run --stop-timeout 30`); the default of 10 seconds cuts off requests in flight. On SIGTERM or SIGINT the server stops accepting connections, gives requests in flight up to 15 seconds, flushes traces and metrics for up to 2 seconds and errors for up to 1 second, then exits with code 0. If anything is still pending 22 seconds after the signal, or a second signal arrives, it exits with code 1.

A tag `v<version>` also builds the image `ghcr.io/enrichlayer/mcp:<version>`. To build and run it locally:

```bash
docker build -t enrichlayer-mcp-v3 .
docker run --rm --stop-timeout 30 -p 3000:3000 -e MCP_BASE_URL=http://localhost:3000 -e AUTH_JWT_SECRET=<secret> enrichlayer-mcp-v3
curl http://localhost:3000/v3/health
```

## Development

```bash
npm ci
npm test            # build, then unit and conformance tests
npm run update-spec # refresh spec/v3-openapi.json from the published spec
npm run gen:params  # regenerate src/generated/v3-params.ts from the spec copy
```

CI checks the types and runs the tests on Node 20, 22, 24 and 26, and fails when the published v3 spec differs from `spec/v3-openapi.json`.

`server.json` describes the server for the official MCP registry. Its name, version and package must match `package.json`; a test checks this.

To release, set the version in `package.json` and `server.json` and push the tag `v<version>`. The tag runs the same checks and stages the version on npm; the package owner publishes it from Staged Packages on npmjs.com. Then run the Registry workflow by hand from the Actions tab to publish `server.json` to the MCP registry. The registry takes each version only once, so running the workflow again for the same version fails.

## License

MIT
