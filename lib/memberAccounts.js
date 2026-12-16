"use strict";

// Member accounts, as FundTrack has them: a Member ID and everyone it covers
// (its head, the spouse, and the children under the plan's age). Shared by
// the main process (Find and Lists, through lib/memberModel.js) and the
// Members page, so the two can't disagree. Loaded with require() in main and
// as a plain <script> in the renderer, where it's window.MemberAccounts.
//
// A person is in an account when they have a `fundTrackGroupId`; its head is
// the one with the `memberId`. The list's own households are mailing
// addresses, which two accounts can share.
//
// Each plan covers children up to an age: at that age a child should have
// an account and Member ID of their own. A spouse is covered at any age.
(function (root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory();
  else root.MemberAccounts = factory();
})(typeof self !== "undefined" ? self : this, function () {
  // The age at which someone needs a Member ID of their own, by plan.
  const PLAN_AGES = [
    { test: /medical aid\s*(&|and)\s*alms|^\s*maap\s*$/i, short: "MAAP", age: 19 },
    { test: /amish mennonite church aid|^\s*amca\s*$/i, short: "AMCA", age: 18 },
  ];

  /** { short, age } for a plan's name, or null for a plan with no age set (or none). */
  function planAge(plan) {
    const found = PLAN_AGES.find((p) => p.test.test(String(plan || "")));
    return found ? { short: found.short, age: found.age } : null;
  }

  /** Years from an ISO birth date to `today`, or null when there's none or it can't be right (a typo like 1011 or 7200). */
  function ageOn(birthDate, today = new Date()) {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(birthDate || "");
    if (!m) return null;
    const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
    let age = today.getFullYear() - y;
    if (today.getMonth() + 1 < mo || (today.getMonth() + 1 === mo && today.getDate() < d)) age--;
    return age >= 0 && age <= 120 ? age : null;
  }

  const isSpouse = (role) => /spouse|wife|husband/i.test(String(role || ""));

  /**
   * Why a person should have a Member ID of their own, or "" when they
   * shouldn't: someone covered under another's Member ID (in an account, not
   * its head) who isn't the spouse and is at or over the plan's age.
   * `person` is { inAccount, memberId, role, age, plan } -- `plan` is the
   * account's (its head's).
   */
  function ownIdReason({ inAccount, memberId, role, age, plan }) {
    if (!inAccount || memberId || isSpouse(role) || age === null || age === undefined) return "";
    const rule = planAge(plan);
    if (!rule || age < rule.age) return "";
    return `${age} years old: on ${rule.short}, everyone ${rule.age} and older who isn't the spouse has a Member ID of their own`;
  }

  return { PLAN_AGES, planAge, ageOn, isSpouse, ownIdReason };
});
