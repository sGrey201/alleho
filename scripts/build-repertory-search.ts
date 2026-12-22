/**
 * Builds schema `search` from the already loaded Publicum repertory (schema `oorep`).
 * Does not modify oorep tables and does not touch search.query_log or search.rubric_embedding.
 *
 * Usage: npm run repertory:build
 */
import "dotenv/config";
import pg from "pg";
import {
  CHAPTER_LINKS,
  MODERN_REMEDY_ABBREVS,
  OPPOSITES,
  SYNONYM_GROUPS,
} from "../server/repertory/dictionaries";
import { parseRubricPath } from "../server/repertory/features";
import { EMBEDDING_TABLE_SQL } from "../server/repertory/embeddings";
import { applyGlosses, ensureGlossColumns, rubricIndexText } from "../server/repertory/glosses";
import { GOLD_CASES } from "../server/repertory/goldCases";

const { Client } = pg;
const ABBREV = "publicum";
const BATCH = 400;

type RubricRow = { id: number; mother: number; fullpath: string };

async function main(): Promise<void> {
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error("DATABASE_URL is not set");
  const client = new Client({ connectionString: url });
  await client.connect();
  try {
    await client.query(SCHEMA_SQL);
    await ensureGlossColumns(client);
    await ensureEmbeddingTable(client);
    const rubrics = await client.query<RubricRow>(
      "SELECT id, mother, fullpath FROM oorep.rubric WHERE abbrev = $1 AND fullpath <> ''",
      [ABBREV]
    );
    if (rubrics.rows.length === 0) {
      throw new Error("В схеме oorep нет рубрик publicum. Сначала загрузите дамп репертория.");
    }
    const counts = await client.query<{ rubricid: number; n: number }>(
      "SELECT rubricid, count(*)::int AS n FROM oorep.rubricremedy WHERE abbrev = $1 GROUP BY rubricid",
      [ABBREV]
    );
    const modern = await client.query<{ rubricid: number }>(
      `SELECT rr.rubricid
       FROM oorep.rubricremedy rr
       JOIN oorep.remedy rem ON rem.id = rr.remedyid
       WHERE rr.abbrev = $1
       GROUP BY rr.rubricid
       HAVING count(*) > 0 AND bool_and(rem.nameabbrev = ANY($2::text[]))`,
      [ABBREV, MODERN_REMEDY_ABBREVS]
    );
    const children = await client.query<{ mother: number; n: number }>(
      "SELECT mother, count(*)::int AS n FROM oorep.rubric WHERE abbrev = $1 AND mother > 0 GROUP BY mother",
      [ABBREV]
    );

    const remedyCount = new Map(counts.rows.map((row) => [row.rubricid, row.n]));
    const modernIds = new Set(modern.rows.map((row) => row.rubricid));
    const childCount = new Map(children.rows.map((row) => [row.mother, row.n]));
    const pathOf = new Map(rubrics.rows.map((row) => [row.id, row.fullpath]));
    const depthOf = depths(rubrics.rows);

    await client.query("BEGIN");
    await client.query(
      "TRUNCATE search.rubric_ext, search.synonym, search.opposite, search.chapter_link, search.remedy_alias"
    );

    const records = rubrics.rows.map((row) => {
      const features = parseRubricPath(row.fullpath);
      const parentId = row.mother > 0 ? row.mother : null;
      const nRemedies = remedyCount.get(row.id) ?? 0;
      return {
        rubricId: row.id,
        chapter: features.chapter,
        headWord: features.headWord,
        parentId,
        parentPath: parentId != null ? pathOf.get(parentId) ?? null : null,
        depth: depthOf.get(row.id) ?? 0,
        nChildren: childCount.get(row.id) ?? 0,
        nRemedies,
        modernOnly: nRemedies > 0 && modernIds.has(row.id),
        side: features.side,
        timeOfDay: features.timeOfDay,
        modalityFactor: features.modalityFactor,
        modalityDir: features.modalityDir,
        kind: features.kind,
        segments: features.segments,
        path: row.fullpath,
        indexText: rubricIndexText(row.fullpath),
      };
    });

    for (let offset = 0; offset < records.length; offset += BATCH) {
      await insertBatch(client, records.slice(offset, offset + BATCH));
    }
    await client.query(
      "UPDATE search.rubric_ext SET fts = to_tsvector('english', index_text) WHERE abbrev = $1",
      [ABBREV]
    );
    await client.query(KENT_PARENT_DIRECTION_SQL, [ABBREV]);
    await insertDictionaries(client);
    await insertAliases(client);
    await insertGold(client);
    await client.query("COMMIT");

    await client.query(
      "CREATE INDEX IF NOT EXISTS rubric_ext_chapter_head_idx ON search.rubric_ext (abbrev, chapter, head_word)"
    );
    await client.query(
      "CREATE INDEX IF NOT EXISTS rubric_ext_parent_idx ON search.rubric_ext (abbrev, parent_id)"
    );
    await client.query("CREATE INDEX IF NOT EXISTS rubric_ext_fts_idx ON search.rubric_ext USING gin (fts)");
    await client.query(
      "CREATE INDEX IF NOT EXISTS rubric_ext_text_trgm_idx ON search.rubric_ext USING gin (index_text gin_trgm_ops)"
    );

    const summary = await client.query<{ n: string; modern_n: string }>(
      `SELECT count(*)::text AS n, count(*) FILTER (WHERE modern_only)::text AS modern_n
       FROM search.rubric_ext WHERE abbrev = $1`,
      [ABBREV]
    );
    console.log(
      `search.rubric_ext: ${summary.rows[0]?.n ?? "0"} рубрик publicum, из них modern-only ${summary.rows[0]?.modern_n ?? "0"}`
    );
    try {
      const loaded = await applyGlosses(client, ABBREV);
      console.log(`глоссы: записано ${loaded}`);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      console.warn(`глоссы не загружены: ${message}`);
    }
  } catch (error) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw error;
  } finally {
    await client.end();
  }
}

type RecordRow = {
  rubricId: number;
  chapter: string;
  headWord: string | null;
  parentId: number | null;
  parentPath: string | null;
  depth: number;
  nChildren: number;
  nRemedies: number;
  modernOnly: boolean;
  side: string | null;
  timeOfDay: string | null;
  modalityFactor: string | null;
  modalityDir: string | null;
  kind: string | null;
  segments: string[];
  path: string;
  indexText: string;
};

async function insertBatch(client: pg.Client, rows: RecordRow[]): Promise<void> {
  const values: unknown[] = [];
  const tuples: string[] = [];
  let slot = 1;
  for (const row of rows) {
    const placeholders = Array.from({ length: 18 }, () => `$${slot++}`);
    tuples.push(`(${placeholders.join(", ")})`);
    values.push(
      ABBREV,
      row.rubricId,
      row.chapter,
      row.headWord,
      row.parentId,
      row.parentPath,
      row.depth,
      row.nChildren,
      row.nRemedies,
      row.modernOnly,
      row.side,
      row.timeOfDay,
      row.modalityFactor,
      row.modalityDir,
      row.kind,
      row.segments,
      row.path,
      row.indexText
    );
  }
  await client.query(
    `INSERT INTO search.rubric_ext (
      abbrev, rubric_id, chapter, head_word, parent_id, parent_path, depth, n_children, n_remedies,
      modern_only, side, time_of_day, modality_factor, modality_dir, kind, segments, path, index_text
    ) VALUES ${tuples.join(", ")}`,
    values
  );
}

async function insertDictionaries(client: pg.Client): Promise<void> {
  let groupId = 1;
  for (const group of SYNONYM_GROUPS) {
    for (const term of group) {
      await client.query("INSERT INTO search.synonym (group_id, term) VALUES ($1, $2)", [groupId, term]);
    }
    groupId += 1;
  }
  for (const pair of OPPOSITES) {
    await client.query("INSERT INTO search.opposite (a, b, axis) VALUES ($1, $2, $3)", [pair.a, pair.b, pair.axis]);
  }
  for (const link of CHAPTER_LINKS) {
    await client.query(
      "INSERT INTO search.chapter_link (from_chapter, to_chapter, head_word) VALUES ($1, $2, $3)",
      [link.from, link.to, link.headWord]
    );
  }
}

async function insertAliases(client: pg.Client): Promise<void> {
  await client.query(
    `INSERT INTO search.remedy_alias (alias, remedy_id)
     SELECT DISTINCT lower(nameabbrev), id FROM oorep.remedy WHERE btrim(nameabbrev) <> ''
     ON CONFLICT (alias) DO NOTHING`
  );
  await client.query(
    `INSERT INTO search.remedy_alias (alias, remedy_id)
     SELECT DISTINCT lower(namelong), id FROM oorep.remedy WHERE btrim(namelong) <> ''
     ON CONFLICT (alias) DO NOTHING`
  );
  await client.query(
    `INSERT INTO search.remedy_alias (alias, remedy_id)
     SELECT DISTINCT lower(alt), remedy.id
     FROM oorep.remedy AS remedy
     CROSS JOIN LATERAL unnest(remedy.namealt) AS alt
     WHERE btrim(alt) <> ''
     ON CONFLICT (alias) DO NOTHING`
  );
}

async function insertGold(client: pg.Client): Promise<void> {
  for (const item of GOLD_CASES) {
    const paths = [...item.expectPaths, ...(item.expectInverse ? [item.expectInverse] : [])];
    await client.query(
      `INSERT INTO search.gold (symptom, expected_paths, note)
       VALUES ($1, $2, 'tz-seed')
       ON CONFLICT (symptom) DO UPDATE SET expected_paths = EXCLUDED.expected_paths, note = EXCLUDED.note`,
      [item.symptom, paths]
    );
  }
}

const KENT_PARENT_DIRECTION_SQL = `
UPDATE search.rubric_ext AS parent
SET modality_dir = 'agg'
WHERE parent.abbrev = $1
  AND parent.modality_dir IS NULL
  AND EXISTS (
    SELECT 1 FROM search.rubric_ext AS child
    WHERE child.abbrev = parent.abbrev
      AND child.parent_id = parent.rubric_id
      AND child.path LIKE parent.path || ', amel.'
  );
`;

function depths(rows: RubricRow[]): Map<number, number> {
  const motherOf = new Map(rows.map((row) => [row.id, row.mother]));
  const memo = new Map<number, number>();
  const visiting = new Set<number>();
  const depth = (id: number): number => {
    const cached = memo.get(id);
    if (cached != null) return cached;
    if (visiting.has(id)) return 0;
    visiting.add(id);
    const mother = motherOf.get(id);
    const value = mother == null || mother < 0 || !motherOf.has(mother) ? 0 : depth(mother) + 1;
    visiting.delete(id);
    memo.set(id, value);
    return value;
  };
  for (const row of rows) depth(row.id);
  return memo;
}

async function ensureEmbeddingTable(client: pg.Client): Promise<void> {
  try {
    await client.query("CREATE EXTENSION IF NOT EXISTS vector");
    await client.query(EMBEDDING_TABLE_SQL);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.warn(`таблица эмбеддингов не создана: ${message}`);
  }
}

const SCHEMA_SQL = `
CREATE SCHEMA IF NOT EXISTS search;

CREATE TABLE IF NOT EXISTS search.rubric_ext (
  abbrev text NOT NULL,
  rubric_id integer NOT NULL,
  chapter text NOT NULL,
  head_word text,
  parent_id integer,
  parent_path text,
  depth integer NOT NULL,
  n_children integer NOT NULL,
  n_remedies integer NOT NULL,
  modern_only boolean NOT NULL,
  side text,
  time_of_day text,
  modality_factor text,
  modality_dir text,
  kind text,
  segments text[] NOT NULL,
  path text NOT NULL,
  index_text text NOT NULL,
  fts tsvector,
  gloss_en text NOT NULL DEFAULT '',
  gloss_ru text NOT NULL DEFAULT '',
  PRIMARY KEY (abbrev, rubric_id)
);

CREATE TABLE IF NOT EXISTS search.synonym (
  id integer GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY,
  group_id integer NOT NULL,
  term text NOT NULL
);

CREATE TABLE IF NOT EXISTS search.opposite (
  id integer GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY,
  a text NOT NULL,
  b text NOT NULL,
  axis text NOT NULL
);

CREATE TABLE IF NOT EXISTS search.chapter_link (
  id integer GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY,
  from_chapter text NOT NULL,
  to_chapter text NOT NULL,
  head_word text
);

CREATE TABLE IF NOT EXISTS search.remedy_alias (
  alias text PRIMARY KEY,
  remedy_id integer NOT NULL
);

CREATE TABLE IF NOT EXISTS search.query_log (
  id bigint GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY,
  conversation_id text,
  created_at timestamptz NOT NULL DEFAULT now(),
  symptom text NOT NULL,
  parsed jsonb NOT NULL,
  candidates jsonb NOT NULL,
  chosen jsonb NOT NULL,
  coverage jsonb NOT NULL
);

CREATE TABLE IF NOT EXISTS search.gold (
  id integer GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY,
  symptom text NOT NULL UNIQUE,
  expected_paths text[] NOT NULL,
  note text
);
`;

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
