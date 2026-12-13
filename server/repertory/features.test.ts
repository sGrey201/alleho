import assert from "node:assert/strict";
import test from "node:test";
import { parseRubricPath } from "./features";

test("warm weather aggravation stays on the specific rubric", () => {
  const parsed = parseRubricPath("Rectum, hemorrhoids, warmth, warm weather agg.");
  assert.equal(parsed.chapter, "Rectum");
  assert.equal(parsed.headWord, "hemorrhoids");
  assert.equal(parsed.modalityFactor, "warm weather");
  assert.equal(parsed.modalityDir, "agg");
});

test("a modality without amel or agg is aggravation", () => {
  const parsed = parseRubricPath("Rectum, hemorrhoids, warmth");
  assert.equal(parsed.modalityFactor, "warmth");
  assert.equal(parsed.modalityDir, "agg");
});

test("anxiety for others has no direction", () => {
  const parsed = parseRubricPath("Mind, anxiety, others, for");
  assert.equal(parsed.headWord, "anxiety");
  assert.equal(parsed.modalityFactor, null);
  assert.equal(parsed.modalityDir, null);
});

test("menses relief keeps amel and the time", () => {
  const parsed = parseRubricPath("Generalities, menses, amel.");
  assert.equal(parsed.headWord, "menses");
  assert.equal(parsed.modalityFactor, "menses");
  assert.equal(parsed.modalityDir, "amel");
  assert.equal(parsed.timeOfDay, "menses-amel");
});

test("wet weather without a word is aggravation, the child with amel is not", () => {
  assert.equal(parseRubricPath("Generalities, wet, weather").modalityDir, "agg");
  assert.equal(parseRubricPath("Generalities, wet, weather").modalityFactor, "wet weather");
  assert.equal(parseRubricPath("Generalities, wet, weather, amel.").modalityDir, "amel");
  assert.equal(parseRubricPath("Generalities, dry weather agg.").modalityFactor, "dry weather");
  assert.equal(parseRubricPath("Generalities, dry weather agg.").headWord, "dry");
});
