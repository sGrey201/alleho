import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import type pg from "pg";
import { SYNONYM_GROUPS, normalizeToken } from "./dictionaries";

export const GLOSS_DIR = path.join(process.cwd(), "data", "glosses", "out");

export const GLOSS_COLUMNS_SQL = `
ALTER TABLE search.rubric_ext ADD COLUMN IF NOT EXISTS gloss_en text NOT NULL DEFAULT '';
ALTER TABLE search.rubric_ext ADD COLUMN IF NOT EXISTS gloss_ru text NOT NULL DEFAULT '';
`;

export type GlossRow = {
  rubricId: number;
  glossEn: string;
  glossRu: string;
};

export function rubricIndexText(rubricPath: string, glossEn = "", glossRu = ""): string {
  const flat = normalizeToken(rubricPath.replace(/,/g, " "));
  const words = new Set(flat.split(" ").filter(Boolean));
  const extra: string[] = [];
  for (const group of SYNONYM_GROUPS) {
    if (!group.some((term) => words.has(term))) continue;
    for (const term of group) {
      if (!words.has(term)) extra.push(term);
    }
  }
  const gloss = `${normalizeToken(glossEn)} ${glossRu.toLowerCase()}`.replace(/\s+/g, " ").trim();
  return `${flat} ${extra.join(" ")} ${gloss}`.replace(/\s+/g, " ").trim();
}

export function readGlossFiles(dir = GLOSS_DIR): GlossRow[] {
  const files = listJsonl(dir);
  if (files.length === 0) throw new Error(`нет файлов глосс в ${dir}`);
  const rows: GlossRow[] = [];
  const seen = new Set<number>();
  for (const file of files) {
    const lines = readFileSync(file, "utf8").split(/\n/);
    for (let index = 0; index < lines.length; index += 1) {
      const trimmed = lines[index].trim();
      if (!trimmed) continue;
      let parsed: { rubric_id?: unknown; gloss_en?: unknown; gloss_ru?: unknown };
      try {
        parsed = JSON.parse(trimmed) as { rubric_id?: unknown; gloss_en?: unknown; gloss_ru?: unknown };
      } catch {
        throw new Error(`${file}:${index + 1}: строка не JSON`);
      }
      const rubricId = parsed.rubric_id;
      const glossEn = typeof parsed.gloss_en === "string" ? parsed.gloss_en.trim() : "";
      const glossRu = typeof parsed.gloss_ru === "string" ? parsed.gloss_ru.trim() : "";
      if (typeof rubricId !== "number" || !Number.isInteger(rubricId)) {
        throw new Error(`${file}:${index + 1}: нет целого rubric_id`);
      }
      if (!glossEn || !glossRu) throw new Error(`${file}:${index + 1}: пустая глосса у ${rubricId}`);
      if (seen.has(rubricId)) throw new Error(`повтор rubric_id ${rubricId}`);
      seen.add(rubricId);
      rows.push({ rubricId, glossEn, glossRu });
    }
  }
  return rows;
}

export async function ensureGlossColumns(client: pg.Client): Promise<void> {
  await client.query(GLOSS_COLUMNS_SQL);
}

export async function applyGlosses(client: pg.Client, abbrev: string, dir = GLOSS_DIR): Promise<number> {
  await ensureGlossColumns(client);
  const glosses = readGlossFiles(dir);
  const existing = await client.query<{ rubric_id: number; path: string }>(
    "SELECT rubric_id, path FROM search.rubric_ext WHERE abbrev = $1",
    [abbrev]
  );
  if (existing.rows.length === 0) throw new Error("search.rubric_ext пуст. Сначала выполните npm run repertory:build.");
  const pathOf = new Map(existing.rows.map((row) => [row.rubric_id, row.path]));
  const missing = glosses.filter((row) => !pathOf.has(row.rubricId)).map((row) => row.rubricId);
  if (missing.length > 0) {
    throw new Error(`глоссы без рубрики в индексе: ${missing.slice(0, 8).join(", ")}`);
  }
  if (glosses.length !== pathOf.size) {
    throw new Error(`глосс ${glosses.length}, рубрик в индексе ${pathOf.size}`);
  }

  const batch = 400;
  for (let offset = 0; offset < glosses.length; offset += batch) {
    const slice = glosses.slice(offset, offset + batch);
    const ids: number[] = [];
    const ens: string[] = [];
    const rus: string[] = [];
    const texts: string[] = [];
    for (const row of slice) {
      ids.push(row.rubricId);
      ens.push(row.glossEn);
      rus.push(row.glossRu);
      texts.push(rubricIndexText(pathOf.get(row.rubricId) ?? "", row.glossEn, row.glossRu));
    }
    await client.query(
      `UPDATE search.rubric_ext AS e
       SET gloss_en = v.gloss_en,
           gloss_ru = v.gloss_ru,
           index_text = v.index_text,
           fts = to_tsvector('english', v.index_text)
       FROM unnest($2::int[], $3::text[], $4::text[], $5::text[]) AS v(rubric_id, gloss_en, gloss_ru, index_text)
       WHERE e.abbrev = $1 AND e.rubric_id = v.rubric_id`,
      [abbrev, ids, ens, rus, texts]
    );
  }
  return glosses.length;
}

function listJsonl(dir: string): string[] {
  const out: string[] = [];
  const walk = (current: string) => {
    for (const entry of readdirSync(current, { withFileTypes: true })) {
      const full = path.join(current, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.isFile() && entry.name.endsWith(".jsonl")) out.push(full);
    }
  };
  walk(dir);
  return out.sort();
}
