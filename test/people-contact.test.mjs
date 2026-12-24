import { test } from "node:test";
import assert from "node:assert/strict";
import { connectMcp, headers, startApi, testClient } from "./helpers.mjs";

const TOOL = "enrichlayer_people_contact_enrich";
const WORK = { email: "jane@example.com", type: "work" };
const PERSONAL = { email: "jane@gmail.example", type: "personal" };
const PHONES = ["+1 555 0100"];
const IDENTITY = { fullName: "Jane Example", headline: "Head of Examples", jobTitle: "Head", currentCompanies: ["Example Corp"] };
// Every contact detail is in the answer, asked for or not, as it can be for a cached record.
const PERSON = {
  ...IDENTITY,
  slug: { linkedin: "jane-example" },
  experience: [{ title: "Head", company: { name: "Example Corp" } }],
  education: [{ school: { name: "Example University" } }],
  contactInformation: { emails: [WORK, PERSONAL], phoneNumbers: PHONES, socialLinks: { linkedinUrl: "https://www.linkedin.com/in/jane-example" } },
};

async function setup(t, body = PERSON) {
  const api = await startApi(() => ({ body, headers: headers(2, "req-1") }));
  const mcp = await connectMcp(testClient(api.url));
  t.after(async () => {
    await mcp.close();
    await api.close();
  });
  return { api, call: (name, args) => mcp.client.callTool({ name, arguments: args }) };
}

for (const [options, contactInformation] of [
  [["workEmail"], { emails: [WORK] }],
  [["personalEmail"], { emails: [PERSONAL] }],
  [["phoneNumber"], { phoneNumbers: PHONES }],
  [["workEmail", "personalEmail", "phoneNumber"], { emails: [WORK, PERSONAL], phoneNumbers: PHONES }],
]) {
  test(`the contact tool with ${options.join(", ")} asks for and returns that, who the person is, and nothing else`, async (t) => {
    const { api, call } = await setup(t);
    const args = { profile: "jane-example", ...Object.fromEntries(options.map((name) => [name, "include"])) };

    const result = await call(TOOL, args);

    assert.deepEqual(result.structuredContent, { data: { ...IDENTITY, contactInformation }, creditCost: 2, requestId: "req-1" });
    assert.deepEqual(api.requests.map(({ path, query }) => [path, query]), [["/v3/person", args]]);
  });
}

test("the contact tool returns the personId it was called with", async (t) => {
  const { call } = await setup(t);

  const result = await call(TOOL, { personId: "person-1", phoneNumber: "include" });

  assert.equal(result.structuredContent.data.personId, "person-1");
});

test("the contact tool names in `note` what was asked for and not found, also when the answer has the other type of email", async (t) => {
  const { call } = await setup(t, { ...IDENTITY, contactInformation: { emails: [PERSONAL], phoneNumbers: [] } });

  const result = await call(TOOL, { profile: "jane-example", workEmail: "include", phoneNumber: "include" });

  assert.deepEqual(result.structuredContent, {
    data: IDENTITY,
    creditCost: 2,
    requestId: "req-1",
    note: "These requested sections returned nothing: `phoneNumber`, `workEmail`.",
  });
});

test("the contact tool refuses a call that asks for no contact detail, or not for one identifier, before the API is called", async (t) => {
  const { api, call } = await setup(t);
  const none = 'Pass at least one of `workEmail`, `personalEmail` and `phoneNumber` as "include". Nothing was looked up or charged.';

  for (const [args, message] of [
    [{ profile: "jane" }, none],
    [{ profile: "jane", workEmail: "exclude" }, none],
    [{ workEmail: "include" }, "Pass exactly one of profile, personId, email, twitter, facebook, github."],
    [{ profile: "jane", github: "jane", workEmail: "include" }, "Pass exactly one of profile, personId, email, twitter, facebook, github — got profile, github."],
  ]) {
    const result = await call(TOOL, args);

    assert.equal(result.isError, true);
    assert.equal(result.content[0].text, message);
  }
  assert.equal(api.requests.length, 0);
});

test("the profile tool refuses each contact option and names the contact tool, before the API is called", async (t) => {
  const { api, call } = await setup(t);

  for (const name of ["workEmail", "personalEmail", "phoneNumber"]) {
    const result = await call("enrichlayer_people_profile_enrich", { profile: "jane", [name]: "include" });

    assert.equal(result.isError, true);
    assert.equal(
      result.content[0].text,
      `\`${name}\` is not a parameter of enrichlayer_people_profile_enrich. For \`${name}\`, call enrichlayer_people_contact_enrich. Nothing was looked up or charged.`,
    );
  }
  assert.equal(api.requests.length, 0);
});

test("the profile tool leaves out emails and phone numbers that the API returns unasked", async (t) => {
  const { call } = await setup(t);

  const result = await call("enrichlayer_people_profile_enrich", { profile: "jane-example" });

  const { contactInformation } = PERSON;
  assert.deepEqual(result.structuredContent.data, { ...PERSON, contactInformation: { socialLinks: contactInformation.socialLinks } });
});
