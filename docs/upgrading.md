# Upgrading

How to move to the current tool names from an earlier version of this server or from the v2 server.

## Tool names up to version 0.7.2

The tools have new names and take the same parameters. The old names still work: a call with one runs the renamed tool and gives the same result. Use the new names in new setups, because the tool list shows only those. A `cursor` from before the change still works.

| Old name | New name |
| -- | -- |
| `search_people` | `enrichlayer_people_search` |
| `get_person_profile` | `enrichlayer_people_profile_enrich` |
| `find_work_emails` | `enrichlayer_work_contact_find` |
| `validate_email` | `enrichlayer_contact_validate` |
| `search_companies` | `enrichlayer_company_search` |
| `get_company_profile` | `enrichlayer_company_enrich` |
| `get_company_posts` | `enrichlayer_company_posts` |
| `search_company_logos` | `enrichlayer_company_logo_search` |
| `get_credit_balance` | `enrichlayer_credits_check` |
| `get_more` | `enrichlayer_results_more` |

## Coming from the v2 server

This server has other tools than the v2 server (`@enrichlayer/mcp-server`), and fewer of them. A call to a v2 tool comes back as a tool error that names the v3 tool to use, or says that v3 has none. A client that still shows the v2 tools has an old tool list: reconnect it.

A dash means that v3 has no tool for it.

| v2 tool | In v3 |
| -- | -- |
| `enrich_company_profile` | `enrichlayer_company_enrich` |
| `enrich_company_lookup` | `enrichlayer_company_search` by name, `enrichlayer_company_logo_search` by name or domain |
| `enrich_company_id_lookup` | — |
| `enrich_company_picture` | `enrichlayer_company_enrich` (`profileImageUrl`) or `enrichlayer_company_logo_search` (`logoUrl`) |
| `enrich_employee_list` | `enrichlayer_people_search` with `currentRole.company`; last names are masked |
| `enrich_employee_count` | `enrichlayer_company_enrich` (`companySize.employeeCount`), or `enrichlayer_people_search` with `pageSize: 0` to count by filter |
| `enrich_employee_search` | `enrichlayer_people_search` |
| `enrich_person_profile` | `enrichlayer_people_profile_enrich` |
| `enrich_person_lookup` | `enrichlayer_people_search` by `firstName`, `lastName` and company, then `enrichlayer_people_profile_enrich` with `personId` |
| `enrich_person_picture` | `enrichlayer_people_profile_enrich` (`profileImageUrl`) |
| `enrich_role_lookup` | `enrichlayer_people_search` with `currentRole.title` and `currentRole.company` |
| `enrich_reverse_email` | `enrichlayer_people_profile_enrich` with `email` |
| `enrich_reverse_phone` | — |
| `enrich_work_email` | `enrichlayer_people_profile_enrich` with `workEmail: "include"` |
| `enrich_personal_contact` | `enrichlayer_people_profile_enrich` with `phoneNumber: "include"` |
| `enrich_personal_email` | `enrichlayer_people_profile_enrich` with `personalEmail: "include"` |
| `enrich_disposable_email` | `enrichlayer_contact_validate` (`isDisposable`) |
| `enrich_school_profile` | — |
| `enrich_student_list` | `enrichlayer_people_search` with `education.school` |
| `enrich_job_profile` | — |
| `enrich_job_search` | — |
| `enrich_job_count` | — |
| `enrich_company_search` | `enrichlayer_company_search`, by name only |
| `enrich_person_search` | `enrichlayer_people_search` |
| `enrich_credit_balance` | `enrichlayer_credits_check` |
