// The 25 tools of the v2 server (@enrichlayer/mcp-server) and the tools of this server to use instead; an empty list means there is none.
export const V2_TOOLS: Record<string, string[]> = {
  enrich_company_profile: ["enrichlayer_company_enrich"],
  enrich_company_lookup: ["enrichlayer_company_search", "enrichlayer_company_logo_search"],
  enrich_company_id_lookup: [],
  enrich_company_picture: ["enrichlayer_company_enrich", "enrichlayer_company_logo_search"],
  enrich_employee_list: ["enrichlayer_people_search"],
  enrich_employee_count: ["enrichlayer_company_enrich", "enrichlayer_people_search"],
  enrich_employee_search: ["enrichlayer_people_search"],
  enrich_person_profile: ["enrichlayer_people_profile_enrich"],
  enrich_person_lookup: ["enrichlayer_people_search"],
  enrich_person_picture: ["enrichlayer_people_profile_enrich"],
  enrich_role_lookup: ["enrichlayer_people_search"],
  enrich_reverse_email: ["enrichlayer_people_profile_enrich"],
  enrich_reverse_phone: [],
  enrich_work_email: ["enrichlayer_people_profile_enrich"],
  enrich_personal_contact: ["enrichlayer_people_profile_enrich"],
  enrich_personal_email: ["enrichlayer_people_profile_enrich"],
  enrich_disposable_email: ["enrichlayer_contact_validate"],
  enrich_school_profile: [],
  enrich_student_list: ["enrichlayer_people_search"],
  enrich_job_profile: [],
  enrich_job_search: [],
  enrich_job_count: [],
  enrich_company_search: ["enrichlayer_company_search"],
  enrich_person_search: ["enrichlayer_people_search"],
  enrich_credit_balance: ["enrichlayer_credits_check"],
};

// The option of the person tool that answers what these v2 tools were for.
export const V2_CONTACT_OPTIONS: Record<string, string> = {
  enrich_work_email: "workEmail",
  enrich_personal_contact: "phoneNumber",
  enrich_personal_email: "personalEmail",
};
