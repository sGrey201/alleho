import assert from "node:assert/strict";
import test from "node:test";
import { parseConcepts, parseExtract } from "./pipeline";

const chapters = new Set(["Mind", "Rectum", "Generalities", "Stomach", "Appetite", "Extremities"]);

test("extract keeps the selected symptoms and the prescriptions", () => {
  const raw = JSON.stringify({
    prescriptions: [{ remedy: "Sulphur", potency: "30", schedule: "сухо", started: "01.01.2026", source: "чат" }],
    symptoms: [
      { text: "геморрой в жару", category: "local", modalities: "хуже в жару", weight: 3, selected: true, is_new: false },
      { text: "спит хорошо", selected: false, weight: 1 },
    ],
    urgent_flags: [],
    data_issues: ["даты расходятся"],
  });
  const parsed = parseExtract(raw);
  assert.equal(parsed.prescriptions[0]?.remedy, "Sulphur");
  assert.equal(parsed.symptoms.filter((symptom) => symptom.selected).length, 1);
  assert.equal(parsed.symptoms[0]?.id, "s1");
  assert.deepEqual(parsed.dataIssues, ["даты расходятся"]);
});

test("parse turns none into an empty field and keeps a repertory chapter", () => {
  const raw = JSON.stringify({
    phrases: [
      {
        id: "s1",
        concepts: [
          {
            chapters: ["rectum", "Несуществующая"],
            head_words: ["hemorrhoids"],
            qualifiers: ["none"],
            modalities: [{ factor: "warm weather", dir: "agg" }, { factor: "rain", dir: "none" }],
            side: "none",
            time: "none",
            menses_phase: "none",
          },
        ],
      },
    ],
  });
  const parsed = parseConcepts(raw, "s1", chapters);
  assert.deepEqual(parsed.errors, []);
  assert.deepEqual(parsed.ok[0]?.parse.chapters, ["Rectum"]);
  assert.deepEqual(parsed.ok[0]?.parse.qualifiers, []);
  assert.equal(parsed.ok[0]?.parse.side, null);
  assert.equal(parsed.ok[0]?.parse.time, null);
  assert.deepEqual(parsed.ok[0]?.parse.modalities, [{ factor: "warm weather", dir: "agg" }]);
});

test("a concept without a chapter is rejected", () => {
  const raw = JSON.stringify({ phrases: [{ id: "s1", concepts: [{ chapters: [], head_words: ["pain"] }] }] });
  const parsed = parseConcepts(raw, "s1", chapters);
  assert.equal(parsed.ok.length, 0);
  assert.equal(parsed.errors.length, 1);
});
