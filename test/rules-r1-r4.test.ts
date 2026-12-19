// Tests for R1 (kitchen cutoffs govern changes) and R4 (allergens), in src/product.ts.
// The R2 and R3 tests live in test/product.test.ts.
import { test } from "node:test";
import assert from "node:assert/strict";
import { changeTargetDate, packDecision, recordedAllergens, mealIngredients } from "../src/product.ts";

// ---------- R1: kitchen cutoffs govern changes ----------

test("R1: a change for a Tuesday box before the Sunday 18:00 cutoff lands on that Tuesday", () => {
  // Sunday 2026-03-08 17:59 Dublin (GMT): the Tuesday 2026-03-10 box is still open.
  assert.equal(changeTargetDate("Tuesday", "2026-03-08T17:59:00Z", false), "2026-03-10");
});

test("R1 before the change: a Thursday box change at Tuesday 17:00 Dublin still lands on that Thursday", () => {
  // Tuesday 2026-03-10 17:00 GMT: old cutoff 18:00, so the Thursday 2026-03-12 box is still open.
  assert.equal(changeTargetDate("Thursday", "2026-03-10T17:00:00Z", false), "2026-03-12");
});

test("R1 after the change: a Thursday box change after Tuesday 12:00 Irish time applies to the following week", () => {
  // Tuesday 2026-03-10 11:59 GMT (12:00 Dublin is 12:00 GMT in March): still open.
  assert.equal(changeTargetDate("Thursday", "2026-03-10T11:59:00Z", true), "2026-03-12");
  // At 12:00 Dublin the Thursday 2026-03-12 box closes; the change lands on 2026-03-19.
  assert.equal(changeTargetDate("Thursday", "2026-03-10T12:00:00Z", true), "2026-03-19");
});

test("R1: a ticket opened before the change keeps the old Thursday cutoff even when served after it", () => {
  // Served at Tuesday 12:30 GMT on 2026-03-10: the old rule (18:00) still lands on Thursday 2026-03-12.
  assert.equal(changeTargetDate("Thursday", "2026-03-10T12:30:00Z", false), "2026-03-12");
  assert.equal(changeTargetDate("Thursday", "2026-03-10T12:30:00Z", true), "2026-03-19");
});

test("R1: a change for a Tuesday box at or after the Sunday 18:00 cutoff applies to the following week", () => {
  // Sunday 2026-03-08 18:00 Dublin: closed, so the change applies to Tuesday 2026-03-17.
  assert.equal(changeTargetDate("Tuesday", "2026-03-08T18:00:00Z", false), "2026-03-17");
  // Monday 2026-03-09: the 10th's cutoff has passed, so the change applies to the 17th.
  assert.equal(changeTargetDate("Tuesday", "2026-03-09T10:00:00Z", false), "2026-03-17");
});

test("R1 before the change: Thursday boxes close Tuesday 18:00 and Saturday boxes close Thursday 18:00, in Irish time", () => {
  // Summer (IST, UTC+1): Tuesday 2026-07-14 18:00 Dublin = 17:00Z closes the Thursday 2026-07-16 box.
  assert.equal(changeTargetDate("Thursday", "2026-07-14T16:59:00Z", false), "2026-07-16");
  assert.equal(changeTargetDate("Thursday", "2026-07-14T17:00:00Z", false), "2026-07-23");
  // Winter (GMT): Thursday 2026-12-17 18:00 Dublin = 18:00Z closes the Saturday 2026-12-19 box.
  assert.equal(changeTargetDate("Saturday", "2026-12-17T17:59:00Z", false), "2026-12-19");
  assert.equal(changeTargetDate("Saturday", "2026-12-17T18:00:00Z", false), "2026-12-26");
});

test("R1 after the change: Thursday boxes close Tuesday 12:00 Irish time (summer, IST = 11:00Z)", () => {
  // Summer: Tuesday 2026-07-14 12:00 Dublin = 11:00Z closes the Thursday 2026-07-16 box.
  assert.equal(changeTargetDate("Thursday", "2026-07-14T10:59:00Z", true), "2026-07-16");
  assert.equal(changeTargetDate("Thursday", "2026-07-14T11:00:00Z", true), "2026-07-23");
  // Saturday boxes are unchanged: Thursday 18:00.
  assert.equal(changeTargetDate("Saturday", "2026-12-17T18:00:00Z", true), "2026-12-26");
});

test("R1: the cutoff is decided on the Dublin calendar, across the DST change", () => {
  // Sunday 2026-03-29 is the spring change. 17:30Z is 18:30 Dublin (IST): closed for Tuesday 2026-03-31.
  assert.equal(changeTargetDate("Tuesday", "2026-03-29T17:30:00Z", false), "2026-04-07");
});

// ---------- R4: allergens ----------

test("R4: a meal that contains a customer's recorded allergen is never packed", () => {
  const d = packDecision({ name: "Beef stew", ingredients: ["beef", "onion", "Wheat flour"] }, ["wheat"]);
  assert.equal(d.pack, false);
  assert.match(d.reason, /R4/);
  assert.match(d.reason, /wheat/);
});

test("R4: allergen matching ignores case and extra spaces, and catches an allergen inside an ingredient", () => {
  assert.equal(packDecision({ name: "Dal", ingredients: ["  PEANUT   butter "] }, ["Peanut"]).pack, false);
  assert.equal(packDecision({ name: "Dal", ingredients: ["lentils", "milk powder"] }, ["milk"]).pack, false);
});

test("R4: a meal with no recorded allergen hit is packable", () => {
  assert.equal(packDecision({ name: "Lentil dal", ingredients: ["lentils", "onion"] }, ["wheat"]).pack, true);
});

test("R4: a meal whose ingredients are not recorded is not packed when the customer has an allergen (fail closed)", () => {
  const d = packDecision({ name: "Mystery pie", ingredients: undefined }, ["sesame"]);
  assert.equal(d.pack, false);
  assert.match(d.reason, /R4/);
});

test("R4: with no recorded allergen, any meal is packable", () => {
  assert.equal(packDecision({ name: "Mystery pie", ingredients: undefined }, []).pack, true);
});

test("R4: the customer's allergens are read leniently from the order or the customer record", () => {
  assert.deepEqual(recordedAllergens({ allergens: ["Wheat", " egg "] }), ["wheat", "egg"]);
  assert.deepEqual(recordedAllergens({ customer: { allergies: "tree nuts, sesame" } }), ["tree nuts", "sesame"]);
  assert.deepEqual(recordedAllergens({}), []);
});

test("R4: a meal's ingredients are read leniently from the order line", () => {
  assert.deepEqual(mealIngredients({ ingredients: ["Oats", "Honey"] }), ["oats", "honey"]);
  assert.equal(mealIngredients({ name: "Soup" }), undefined);
});
