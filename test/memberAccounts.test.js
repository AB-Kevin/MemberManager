"use strict";

// Member accounts: who is covered under whose Member ID, and who is past
// their plan's age for it (lib/memberAccounts.js, through the model and Lists).

const test = require("node:test");
const assert = require("node:assert/strict");
const A = require("../lib/memberAccounts");
const { buildModel } = require("../lib/memberModel");
const lists = require("../lib/lists");

const TODAY = new Date(2026, 11, 16); // 12/16/2026

test("each plan's age for a Member ID of one's own", () => {
  assert.deepEqual(A.planAge("Medical Aid & Alms Plan"), { short: "MAAP", age: 19 });
  assert.deepEqual(A.planAge("MAAP"), { short: "MAAP", age: 19 });
  assert.deepEqual(A.planAge("AMISH MENNONITE CHURCH AID"), { short: "AMCA", age: 18 });
  assert.deepEqual(A.planAge("amca"), { short: "AMCA", age: 18 });
  assert.equal(A.planAge("Workers' Aid Plan"), null);
  assert.equal(A.planAge(""), null);
});

test("who should have a Member ID of their own", () => {
  const maap = { inAccount: true, memberId: "", role: "Child", plan: "Medical Aid & Alms Plan" };
  const amca = { ...maap, plan: "AMISH MENNONITE CHURCH AID" };
  assert.equal(A.ownIdReason({ ...maap, age: 18 }), "", "18 is still covered on MAAP");
  assert.match(A.ownIdReason({ ...maap, age: 19 }), /^19 years old: on MAAP, everyone 19 and older/);
  assert.match(A.ownIdReason({ ...amca, age: 18 }), /on AMCA, everyone 18 and older/);
  assert.equal(A.ownIdReason({ ...amca, age: 17 }), "");
  assert.equal(A.ownIdReason({ ...maap, age: 45, role: "Spouse" }), "", "a spouse is covered at any age");
  assert.equal(A.ownIdReason({ ...maap, age: 45, memberId: "X1" }), "", "a head has their own");
  assert.equal(A.ownIdReason({ ...maap, age: 45, inAccount: false }), "", "a newsletter signup isn't in an account");
  assert.equal(A.ownIdReason({ ...maap, age: null }), "", "no birth date, no flag");
  assert.equal(A.ownIdReason({ ...maap, age: 30, plan: "Workers' Aid Plan" }), "", "a plan with no age set");
});

const F = (id, label, appliesTo, type) => ({ id, label, appliesTo, type });
const fields = [F("plan", "Plan", "contact", "choice"), F("birth", "Birth date", "contact", "date"), F("role", "Role", "contact", "choice")];
const person = (id, name, group, role, birth, extra = {}) => ({ id, name, householdId: "farm", fundTrackGroupId: group, memberStatus: "Active", fields: { role, birth, ...(extra.plan ? { plan: extra.plan } : {}) }, ...extra });
function list() {
  return {
    publications: [],
    fields,
    orgs: [],
    households: [{ id: "farm", addressLine1: "1 Farm Ln", city: "Kidron", state: "OH", zip: "44636", subs: {}, fields: {} }],
    contacts: [
      // Two MAAP accounts and an AMCA one at one farm.
      person("dad", "Amos Byler", "G1", "Head of Household", "1960-01-01", { memberId: "A1", plan: "Medical Aid & Alms Plan" }),
      person("mom", "Ruth Byler", "G1", "Spouse", "1962-01-01"),
      person("eli", "Eli Byler", "G1", "Child", "2007-12-16"), // 19 today
      person("sara", "Sara Byler", "G1", "Child", "2008-12-17"), // 17, 18 tomorrow
      person("john", "John Byler", "G2", "Head of Household", "1985-01-01", { memberId: "J2", plan: "Medical Aid & Alms Plan" }),
      person("mose", "Mose Miller", "G3", "Head of Household", "1950-01-01", { memberId: "M3", plan: "AMISH MENNONITE CHURCH AID" }),
      person("anna", "Anna Miller", "G3", "Child", "2008-06-01"), // 18
    ],
  };
}

test("the model marks who is covered under whom, and who needs their own Member ID", () => {
  const m = buildModel(list(), TODAY);
  const p = (id) => m.byPerson.get(id);
  assert.equal(p("dad").coveredUnder, "", "a head isn't covered under anyone");
  assert.equal(p("mom").coveredUnder, "A1");
  assert.equal(p("eli").coveredUnder, "A1");
  assert.deepEqual(
    m.people.filter((x) => x.needsOwnId).map((x) => x.id),
    ["eli", "anna"]
  );
  assert.equal(m.byHousehold.get("ft:G1").needOwnId, 1);
  assert.equal(m.byHousehold.get("ft:G2").needOwnId, 0);
  assert.equal(m.byHousehold.get("ft:G1").mailHouseholdId, m.byHousehold.get("ft:G2").mailHouseholdId, "the accounts still share the address");
});

test("Lists offers it as a field and a ready-made list", () => {
  const m = buildModel(list(), TODAY);
  const cat = lists.catalog(m, "people");
  const preset = lists.presets(TODAY).find((x) => x.name === "Need their own Member ID");
  assert.ok(preset);
  const found = lists.runList(cat, preset.state.conds, "all").map((r) => r.p.id);
  assert.deepEqual(found, ["eli", "anna"]);
  assert.ok(preset.state.cols.every((k) => cat.byKey.has(k)), "every column of the ready-made list is offered");
  assert.equal(cat.byKey.get("p.cover").get({ p: m.byPerson.get("anna") }), "M3");
  const households = lists.catalog(m, "households");
  assert.deepEqual(lists.runList(households, [{ k: "h.needid", op: "ge", v: "1" }]).map((r) => r.h.key), ["ft:G1", "ft:G3"]);
});
