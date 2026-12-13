import assert from "node:assert/strict";
import test from "node:test";
import { countCase, renderRepertorization, sumRemedies, type TallyRow } from "./tally";

const sulph = { id: 1, abbrev: "Sulph.", name: "Sulphur", grade: 3 };
const ars = { id: 2, abbrev: "Ars.", name: "Arsenicum album", grade: 2 };

function row(patch: Partial<TallyRow> & Pick<TallyRow, "matchType">): TallyRow {
  return {
    symptom: "геморрой в жару",
    weight: 2,
    isNew: false,
    path: "Rectum, hemorrhoids, warmth, warm weather agg.",
    reason: "",
    remedies: [sulph, ars],
    provingRemedyId: null,
    lookedAt: [],
    branches: [],
    queries: [],
    ...patch,
  };
}

test("exact grade is multiplied by the symptom weight", () => {
  const totals = sumRemedies([row({ matchType: "exact" })]);
  assert.deepEqual(
    totals.map((item) => [item.abbrev, item.total]),
    [
      ["Sulph.", 6],
      ["Ars.", 4],
    ]
  );
});

test("a new symptom does not add the prescribed remedy", () => {
  const totals = sumRemedies([row({ matchType: "exact", isNew: true, provingRemedyId: 1 })]);
  assert.deepEqual(
    totals.map((item) => item.abbrev),
    ["Ars."]
  );
  const text = renderRepertorization([row({ matchType: "exact", isNew: true, provingRemedyId: 1 })], totals);
  assert.match(text, /Sulph\. 3 \(возможный прувинг/);
  assert.match(text, /Ars\. 4/);
});

test("an inverse rubric weighs less than the direct one", () => {
  const totals = sumRemedies([
    row({ matchType: "exact", weight: 1, remedies: [sulph] }),
    row({ matchType: "inverse", weight: 1, path: "Generalities, dry weather agg.", remedies: [{ ...sulph, grade: 1 }] }),
  ]);
  const sulphTotal = totals.find((item) => item.abbrev === "Sulph.");
  assert.equal(sulphTotal?.total, 3.3);
});

test("a grade copied up from the opposite child is left out of the sum", () => {
  const totals = sumRemedies([
    row({
      matchType: "exact",
      path: "Mind, consolation",
      remedies: [
        { id: 3, abbrev: "Ign.", name: "Ignatia", grade: 3 },
        { id: 4, abbrev: "Puls.", name: "Pulsatilla", grade: 2, oppositePath: "Mind, consolation, amel." },
      ],
    }),
  ]);
  assert.deepEqual(totals.map((item) => item.abbrev), ["Ign."]);
  const text = renderRepertorization(
    [
      row({
        matchType: "exact",
        path: "Mind, consolation",
        remedies: [
          { id: 3, abbrev: "Ign.", name: "Ignatia", grade: 3 },
          { id: 4, abbrev: "Puls.", name: "Pulsatilla", grade: 2, oppositePath: "Mind, consolation, amel." },
        ],
      }),
    ],
    totals
  );
  assert.match(text, /Ign\. 3/);
  assert.match(text, /Puls\. 2 \(Mind, consolation, amel\.\)/);
  assert.match(text, /в сумму не входят/);
});

test("one symptom keeps the highest grade and a proving stays out of the main total", () => {
  const symptom = {
    id: "s1",
    text: "жара",
    weight: 2,
    proving: false,
    rubrics: [
      {
        path: "Rectum, hemorrhoids, warmth",
        role: "parent" as const,
        match: "broader",
        modernOnly: false,
        remedies: [
          { id: 1, abbrev: "Sulph.", name: "Sulphur", grade: 1 },
          { id: 2, abbrev: "Puls.", name: "Pulsatilla", grade: 2, oppositePath: "amel" },
        ],
      },
      {
        path: "Rectum, hemorrhoids, warmth, warm weather agg.",
        role: "main" as const,
        match: "exact",
        modernOnly: false,
        remedies: [{ id: 1, abbrev: "Sulph.", name: "Sulphur", grade: 3 }],
      },
    ],
  };
  const counted = countCase([
    symptom,
    { id: "s2", text: "острое", weight: 3, proving: true, rubrics: [{ path: "Appetite, desires, pungent", role: "main", match: "exact", modernOnly: false, remedies: [{ id: 3, abbrev: "Ars.", name: "Arsenicum", grade: 1 }] }] },
  ]);
  assert.deepEqual(counted.totals.map((item) => [item.remedy, item.covered, item.sum, item.weighted]), [["Sulph.", 1, 3, 6]]);
  assert.equal(counted.totalsWithProvings.length, 2);
});

test("a missing rubric keeps the branches that were inspected", () => {
  const text = renderRepertorization(
    [
      row({
        matchType: "none",
        path: null,
        remedies: [],
        branches: ["Mind, anxiety"],
        queries: ["anxiety"],
      }),
    ],
    []
  );
  assert.match(text, /Рубрика не выбрана/);
  assert.match(text, /Mind, anxiety/);
});
