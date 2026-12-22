/**
 * Loads reviewed Publicum glosses from data/glosses/out into search.rubric_ext.
 * Does not rebuild the repertory index and does not touch embeddings.
 *
 * Usage: npm run repertory:glosses
 */
import "dotenv/config";
import pg from "pg";
import { applyGlosses } from "../server/repertory/glosses";

const { Client } = pg;
const ABBREV = "publicum";

async function main(): Promise<void> {
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error("DATABASE_URL is not set");
  const client = new Client({ connectionString: url });
  await client.connect();
  try {
    const loaded = await applyGlosses(client, ABBREV);
    const filled = await client.query<{ n: string }>(
      `SELECT count(*)::text AS n
       FROM search.rubric_ext
       WHERE abbrev = $1 AND gloss_ru <> '' AND gloss_en <> ''`,
      [ABBREV]
    );
    console.log(`глоссы: записано ${loaded}, в индексе с обеими глоссами ${filled.rows[0]?.n ?? "0"}`);
  } finally {
    await client.end();
  }
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
