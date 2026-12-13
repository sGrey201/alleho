import assert from "node:assert/strict";
import test from "node:test";
import { pool } from "../db";
import { remediesForRubric } from "./search";

test.after(async () => {
  await pool.end();
});

test("a Publicum parent does not keep grades copied from the opposite child", async (t) => {
  if (!process.env.DATABASE_URL) {
    t.skip("DATABASE_URL is not set");
    return;
  }
  const cases = [
    { path: "Mind, consolation", absent: ["Puls."], present: ["Ign.", "Nat-m.", "Sep."] },
    { path: "Generalities, riding", absent: ["Nit-ac."], present: ["Sep."] },
    { path: "Generalities, wet, weather", absent: ["Falco-p.", "Herin.", "Posit."], present: ["Dulc.", "Nat-s."] },
  ];
  for (const item of cases) {
    const id = await rubricId(item.path);
    const remedies = await remediesForRubric(id);
    const counted = new Set(remedies.filter((remedy) => !remedy.oppositePath).map((remedy) => remedy.abbrev));
    const excluded = remedies.filter((remedy) => remedy.oppositePath);
    for (const abbrev of item.absent) {
      assert.equal(counted.has(abbrev), false, `${item.path} still counts ${abbrev}`);
      assert.ok(excluded.some((remedy) => remedy.abbrev === abbrev), `${item.path} does not show ${abbrev} as rolled up`);
    }
    for (const abbrev of item.present) {
      assert.equal(counted.has(abbrev), true, `${item.path} lost ${abbrev}`);
    }
  }

  const amel = await remediesForRubric(await rubricId("Generalities, wet, weather, amel."));
  assert.deepEqual(
    amel.map((remedy) => remedy.abbrev).sort(),
    ["Falco-p.", "Herin.", "Posit."]
  );
  assert.equal(amel.every((remedy) => !remedy.oppositePath), true);
});

async function rubricId(path: string): Promise<number> {
  const result = await pool.query<{ rubric_id: number }>(
    "SELECT rubric_id FROM search.rubric_ext WHERE abbrev = 'publicum' AND path = $1",
    [path]
  );
  const id = result.rows[0]?.rubric_id;
  assert.ok(id, path);
  return id;
}
