import assert from "node:assert/strict";
import test from "node:test";
import { pool } from "../db";
import { GOLD_CASES } from "./goldCases";
import { pathHasPhrase } from "./features";
import { searchSymptom } from "./search";

test.after(async () => {
  await pool.end();
});

test("six repertory cases from the brief", async (t) => {
  if (!process.env.DATABASE_URL) {
    t.skip("DATABASE_URL is not set");
    return;
  }
  for (const item of GOLD_CASES) {
    const started = Date.now();
    const result = await searchSymptom(item.parse);
    const elapsed = Date.now() - started;
    const top = result.hits.slice(0, item.topN).map((hit) => hit.path);
    for (const path of item.expectPaths) {
      assert.ok(top.includes(path), `${item.symptom}: в топ-${item.topN} нет «${path}»\n${top.join("\n")}`);
    }
    if (item.forbidDirect) {
      const forbidden = result.hits.slice(0, item.forbidDirect.topN).filter(
        (hit) => pathHasPhrase(hit.path, item.forbidDirect!.factor) && hit.modalityDir === item.forbidDirect!.dir
      );
      assert.deepEqual(
        forbidden.map((hit) => hit.path),
        [],
        `${item.symptom}: в прямом топе противоположная модальность`
      );
    }
    if (item.expectInverse) {
      assert.ok(
        result.inverse.some((hit) => hit.path === item.expectInverse),
        `${item.symptom}: нет обратной рубрики «${item.expectInverse}»\n${result.inverse.map((hit) => hit.path).join("\n")}`
      );
    }
    assert.ok(elapsed < 3000, `${item.symptom}: поиск занял ${elapsed} мс`);
    assert.ok(result.coverage.chapters.length > 0);
  }
});
