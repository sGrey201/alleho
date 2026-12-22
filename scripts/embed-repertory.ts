/**
 * Fills search.rubric_embedding for Publicum paths and glosses.
 * Resumes after an interrupt. Pass --rebuild to replace vectors of the current model.
 * Vectors whose text_source is not path+gloss are rebuilt automatically.
 *
 * Usage: npm run repertory:embed
 */
import "dotenv/config";
import pg from "pg";
import {
  EMBED_DIMS,
  EMBED_MODEL,
  EMBED_TEXT_SOURCE,
  EMBEDDING_TABLE_SQL,
  embedTexts,
  passageText,
  queryText,
  vectorLiteral,
} from "../server/repertory/embeddings";
import { ensureGlossColumns } from "../server/repertory/glosses";

const { Client } = pg;
const ABBREV = "publicum";
const BATCH = 32;

const PROBES = [
  "Rectum, hemorrhoids, warm weather agg",
  "Mind, sadness, weep, cannot",
  "геморрой хуже в тёплую погоду",
];

async function main(): Promise<void> {
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error("DATABASE_URL is not set");
  const client = new Client({ connectionString: url });
  await client.connect();
  try {
    await client.query("CREATE EXTENSION IF NOT EXISTS vector");
    await client.query(EMBEDDING_TABLE_SQL);
    await ensureGlossColumns(client);
    if (process.argv.includes("--rebuild")) {
      await client.query("DELETE FROM search.rubric_embedding WHERE abbrev = $1 AND model = $2", [ABBREV, EMBED_MODEL]);
    } else {
      await client.query(
        `DELETE FROM search.rubric_embedding
         WHERE abbrev = $1 AND model = $2 AND text_source <> $3`,
        [ABBREV, EMBED_MODEL, EMBED_TEXT_SOURCE]
      );
    }
    await client.query(
      `DELETE FROM search.rubric_embedding emb
       WHERE emb.abbrev = $1 AND emb.model = $2
         AND NOT EXISTS (
           SELECT 1 FROM search.rubric_ext e
           WHERE e.abbrev = emb.abbrev AND e.rubric_id = emb.rubric_id
         )`,
      [ABBREV, EMBED_MODEL]
    );

    const pending = await client.query<{ rubric_id: number; path: string; gloss_en: string; gloss_ru: string }>(
      `SELECT e.rubric_id, e.path, e.gloss_en, e.gloss_ru
       FROM search.rubric_ext e
       WHERE e.abbrev = $1 AND e.n_remedies > 0
         AND NOT EXISTS (
           SELECT 1 FROM search.rubric_embedding emb
           WHERE emb.abbrev = e.abbrev AND emb.rubric_id = e.rubric_id AND emb.model = $2
         )
       ORDER BY e.rubric_id`,
      [ABBREV, EMBED_MODEL]
    );
    const missingGloss = pending.rows.filter((row) => !row.gloss_en || !row.gloss_ru).length;
    if (missingGloss > 0) {
      throw new Error(`у ${missingGloss} рубрик нет глоссы. Сначала выполните npm run repertory:glosses.`);
    }
    console.log(`модель ${EMBED_MODEL}, осталось рубрик: ${pending.rows.length}`);

    const started = Date.now();
    for (let offset = 0; offset < pending.rows.length; offset += BATCH) {
      const slice = pending.rows.slice(offset, offset + BATCH);
      const vectors = await embedTexts(slice.map((row) => passageText(row.path, row.gloss_en, row.gloss_ru)));
      await insertBatch(
        client,
        slice.map((row, index) => ({ id: row.rubric_id, emb: vectors[index] }))
      );
      const done = Math.min(offset + BATCH, pending.rows.length);
      if (done === BATCH || done === pending.rows.length || done % 8000 === 0) {
        const seconds = (Date.now() - started) / 1000;
        const rate = seconds > 0 ? (done / seconds).toFixed(1) : "0";
        console.log(`${done}/${pending.rows.length}, ${rate} рубрик/с`);
      }
    }

    await client.query(
      "CREATE INDEX IF NOT EXISTS rubric_embedding_hnsw_idx ON search.rubric_embedding USING hnsw (emb vector_cosine_ops)"
    );
    const stored = await client.query<{ n: string }>(
      "SELECT count(*)::text AS n FROM search.rubric_embedding WHERE abbrev = $1 AND model = $2",
      [ABBREV, EMBED_MODEL]
    );
    console.log(`search.rubric_embedding: ${stored.rows[0]?.n ?? "0"} векторов, ${EMBED_DIMS} измерений, текст «${EMBED_TEXT_SOURCE}»`);
    await probe(client);
  } finally {
    await client.end();
  }
}

async function insertBatch(client: pg.Client, rows: Array<{ id: number; emb: number[] }>): Promise<void> {
  const ids: number[] = [];
  const vectors: string[] = [];
  for (const row of rows) {
    ids.push(row.id);
    vectors.push(vectorLiteral(row.emb));
  }
  await client.query(
    `INSERT INTO search.rubric_embedding (abbrev, rubric_id, model, dims, text_source, emb)
     SELECT $1, id, $2, $3, $4, vec::vector
     FROM unnest($5::int[], $6::text[]) AS t(id, vec)
     ON CONFLICT (abbrev, rubric_id, model) DO UPDATE
       SET emb = EXCLUDED.emb, dims = EXCLUDED.dims, text_source = EXCLUDED.text_source`,
    [ABBREV, EMBED_MODEL, EMBED_DIMS, EMBED_TEXT_SOURCE, ids, vectors]
  );
}

async function probe(client: pg.Client): Promise<void> {
  const vectors = await embedTexts(PROBES.map((text) => queryText(text)));
  await client.query("SELECT '[0]'::vector");
  await client.query("SELECT set_config('hnsw.ef_search', '400', false)");
  for (let index = 0; index < PROBES.length; index += 1) {
    const result = await client.query<{ path: string; gloss_ru: string; cosine: string }>(
      `SELECT e.path, e.gloss_ru, (1 - (emb.emb <=> $3::vector))::text AS cosine
       FROM search.rubric_embedding emb
       JOIN search.rubric_ext e ON e.abbrev = emb.abbrev AND e.rubric_id = emb.rubric_id
       WHERE emb.abbrev = $1 AND emb.model = $2
       ORDER BY emb.emb <=> $3::vector
       LIMIT 5`,
      [ABBREV, EMBED_MODEL, vectorLiteral(vectors[index])]
    );
    console.log(`запрос: ${PROBES[index]}`);
    for (const row of result.rows) {
      console.log(`  ${Number(row.cosine).toFixed(3)}  ${row.path} | ${row.gloss_ru}`);
    }
  }
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
