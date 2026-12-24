// The names the tools of this server had up to version 0.7.2. They are not listed, but a call with one runs the renamed tool.
export const RENAMED_TOOLS: Record<string, string> = {
  search_people: "enrichlayer_people_search",
  get_person_profile: "enrichlayer_people_profile_enrich",
  find_work_emails: "enrichlayer_work_contact_find",
  validate_email: "enrichlayer_contact_validate",
  search_companies: "enrichlayer_company_search",
  get_company_profile: "enrichlayer_company_enrich",
  get_company_posts: "enrichlayer_company_posts",
  search_company_logos: "enrichlayer_company_logo_search",
  get_credit_balance: "enrichlayer_credits_check",
  get_more: "enrichlayer_results_more",
};
