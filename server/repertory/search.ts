import { pool } from "../db";
import {
  CHAPTER_LINKS,
  expandSynonyms,
  flipDir,
  MODERN_REMEDY_ABBREVS,
  normalizeToken,
  oppositeFactor,
} from "./dictionaries";
import { embedTexts, EMBED_MODEL, queryText, VECTOR_MIN_COSINE, vectorLiteral } from "./embeddings";
import { pathHasPhrase, type ModalityDir, type RubricSide } from "./features";

export const REPERTORY_ABBREV = "publicum";

export type SymptomParse = {
  chapters: string[];
  headWords: string[];
  qualifiers: string[];
  modalities: Array<{ factor: string; dir: ModalityDir }>;
  side: RubricSide | null;
  time: string | null;
  altConcepts: string[];
  inverse: Array<{ factor: string; dir: ModalityDir }>;
};

export type MatchType = "exact" | "broader" | "semantic" | "inverse" | "cross_chapter";

export type RubricHit = {
  rubricId: number;
  path: string;
  chapter: string;
  headWord: string | null;
  matchType: MatchType;
  score: number;
  nRemedies: number;
  parentId: number | null;
  parentPath: string | null;
  modernOnly: boolean;
  modalityDir: ModalityDir | null;
  side: RubricSide | null;
  reason: string;
  foundBy?: CandidateSource[];
  mixedParent?: boolean;
  gloss?: string;
};

export type CandidateSource = "tree" | "text" | "vector" | "inverse" | "phrase";

export type SearchCoverage = {
  chapters: string[];
  queries: string[];
  branches: string[];
};

export type SymptomSearch = {
  hits: RubricHit[];
  inverse: RubricHit[];
  coverage: SearchCoverage;
  warnings: string[];
};

type Row = {
  rubric_id: number;
  path: string;
  chapter: string;
  head_word: string | null;
  parent_id: number | null;
  parent_path: string | null;
  n_remedies: number;
  modern_only: boolean;
  modality_dir: ModalityDir | null;
  modality_factor: string | null;
  side: RubricSide | null;
  time_of_day: string | null;
  segments: string[];
  gloss_ru: string;
};

let chapterNames: Set<string> | null = null;

export async function loadChapterNames(): Promise<Set<string>> {
  if (chapterNames) return chapterNames;
  const result = await pool.query<{ chapter: string }>(
    "SELECT DISTINCT chapter FROM search.rubric_ext WHERE abbrev = $1",
    [REPERTORY_ABBREV]
  );
  chapterNames = new Set(result.rows.map((row) => row.chapter));
  return chapterNames;
}

export function resetChapterCache(): void {
  chapterNames = null;
}

export async function searchSymptom(input: SymptomParse): Promise<SymptomSearch> {
  const known = await loadChapterNames();
  const warnings: string[] = [];
  const chapters = input.chapters.filter((chapter) => {
    if (known.has(chapter)) return true;
    warnings.push(`глава вне Publicum: ${chapter}`);
    return false;
  });
  const linked = linkedChapters(chapters.length ? chapters : input.chapters, input.headWords);
  const searchChapters = Array.from(new Set([...chapters, ...linked]));
  if (searchChapters.length === 0) {
    return {
      hits: [],
      inverse: [],
      coverage: { chapters: [], queries: [], branches: [] },
      warnings: [...warnings, "нет известной главы"],
    };
  }

  const heads = expandSynonyms(input.headWords);
  const tokens = unique([
    ...heads,
    ...expandSynonyms(input.qualifiers),
    ...input.modalities.flatMap((item) => expandSynonyms([item.factor])),
    ...input.altConcepts.flatMap((item) => expandSynonyms(item.split(/\s+/))),
  ]);
  const directRows = await fetchCandidates(searchChapters, heads, tokens);
  const branches = await inspectedBranches(searchChapters, heads);
  const direct = diversify(rank(directRows, input, searchChapters, chapters, false), input.qualifiers);
  const inverseParse = inverseOf(input);
  const inverseTokens = unique(
    inverseParse.modalities.flatMap((item) => expandSynonyms([item.factor, item.dir]))
  );
  const inverseRows = inverseTokens.length
    ? await fetchCandidates(searchChapters, heads, inverseTokens)
    : [];
  const inverse = rank(inverseRows, inverseParse, searchChapters, chapters, true).map((hit) => ({
    ...hit,
    matchType: "inverse" as const,
    reason: `обратная модальность: ${hit.path}`,
  }));

  return {
    hits: direct.slice(0, 15),
    inverse: inverse.slice(0, 5),
    coverage: {
      chapters: searchChapters,
      queries: tokens,
      branches,
    },
    warnings,
  };
}

export type ParsedSearch = {
  hits: RubricHit[];
  warnings: string[];
  coverage: SearchCoverage;
  sources: Record<CandidateSource, number>;
};

/** Step 3: merge the repertory sources for every concept of one symptom. */
export async function searchParsedSymptom(parses: SymptomParse[]): Promise<ParsedSearch> {
  const tagged: Array<{ hit: RubricHit; source: CandidateSource }> = [];
  const warnings: string[] = [];
  const coverage: SearchCoverage = { chapters: [], queries: [], branches: [] };
  for (const parse of parses) {
    const found = await searchSymptom(parse);
    warnings.push(...found.warnings);
    coverage.chapters.push(...found.coverage.chapters);
    coverage.queries.push(...found.coverage.queries);
    coverage.branches.push(...found.coverage.branches);
    for (const hit of found.hits) tagged.push({ hit, source: hit.matchType === "semantic" ? "text" : "tree" });
    for (const hit of found.inverse) tagged.push({ hit, source: "inverse" });
  }
  if (parses.length > 1) {
    const phrase = await searchSymptom(phraseParse(parses));
    for (const hit of phrase.hits) tagged.push({ hit, source: "phrase" });
  }
  const vector = await collectVectorHits(parses);
  if (vector.warning) warnings.push(vector.warning);
  for (const hit of vector.hits) tagged.push({ hit, source: "vector" });
  const hits = await annotateMixed(takeCandidates(mergeHits(tagged)));
  return {
    hits,
    warnings: uniq(warnings),
    coverage: {
      chapters: uniq(coverage.chapters),
      queries: uniq(coverage.queries),
      branches: uniq(coverage.branches).slice(0, 12),
    },
    sources: {
      tree: tagged.filter((item) => item.source === "tree").length,
      text: tagged.filter((item) => item.source === "text").length,
      vector: tagged.filter((item) => item.source === "vector").length,
      inverse: tagged.filter((item) => item.source === "inverse").length,
      phrase: tagged.filter((item) => item.source === "phrase").length,
    },
  };
}

function phraseParse(parses: SymptomParse[]): SymptomParse {
  return {
    chapters: parses.flatMap((item) => item.chapters),
    headWords: parses.flatMap((item) => item.headWords),
    qualifiers: parses.flatMap((item) => item.qualifiers),
    modalities: parses.flatMap((item) => item.modalities),
    side: parses.find((item) => item.side)?.side ?? null,
    time: parses.find((item) => item.time)?.time ?? null,
    altConcepts: parses.flatMap((item) => item.altConcepts),
    inverse: [],
  };
}

let vectorIndexReady: boolean | null = null;

async function embeddingsReady(): Promise<boolean> {
  if (vectorIndexReady === true) return true;
  const reg = await pool.query<{ name: string | null }>("SELECT to_regclass('search.rubric_embedding') AS name");
  if (!reg.rows[0]?.name) return false;
  const filled = await pool.query(
    "SELECT 1 FROM search.rubric_embedding WHERE abbrev = $1 AND model = $2 LIMIT 1",
    [REPERTORY_ABBREV, EMBED_MODEL]
  );
  vectorIndexReady = (filled.rowCount ?? 0) > 0 ? true : null;
  return vectorIndexReady === true;
}

async function collectVectorHits(parses: SymptomParse[]): Promise<{ hits: RubricHit[]; warning: string | null }> {
  let ready = false;
  try {
    ready = await embeddingsReady();
  } catch (error) {
    return { hits: [], warning: vectorWarning(error) };
  }
  if (!ready) {
    return { hits: [], warning: "векторный источник пуст: эмбеддинги репертория ещё не построены" };
  }
  const jobs: SymptomParse[] = parses.slice();
  if (parses.length > 1) jobs.push(phraseParse(parses));
  const texts: string[] = [];
  const usable: SymptomParse[] = [];
  for (const parse of jobs) {
    const text = symptomQuery(parse);
    if (!text) continue;
    texts.push(queryText(text));
    usable.push(parse);
  }
  if (texts.length === 0) return { hits: [], warning: null };
  try {
    const vectors = await embedTexts(texts);
    const hits: RubricHit[] = [];
    for (let index = 0; index < vectors.length; index += 1) {
      hits.push(...(await nearestRubrics(vectors[index], usable[index])));
    }
    return { hits, warning: null };
  } catch (error) {
    return { hits: [], warning: vectorWarning(error) };
  }
}

function symptomQuery(parse: SymptomParse): string {
  const parts = [
    ...parse.chapters,
    ...parse.headWords,
    ...parse.qualifiers,
    ...parse.altConcepts,
    parse.side ?? "",
    parse.time ?? "",
    ...parse.modalities.map((item) => `${item.factor} ${item.dir}`),
  ];
  return uniq(parts.map((part) => part.trim()).filter((part) => part.length > 0)).join(", ");
}

async function nearestRubrics(vector: number[], parse: SymptomParse): Promise<RubricHit[]> {
  const client = await pool.connect();
  let result: { rows: Array<Row & { cosine: string | number }> };
  try {
    await client.query("SELECT '[0]'::vector");
    await client.query("SELECT set_config('hnsw.ef_search', '400', false)");
    result = await client.query<Row & { cosine: string | number }>(
      `SELECT ${CANDIDATE_COLUMNS}, 1 - (emb.emb <=> $3::vector) AS cosine
       FROM search.rubric_embedding emb
       JOIN search.rubric_ext e ON e.abbrev = emb.abbrev AND e.rubric_id = emb.rubric_id
       WHERE emb.abbrev = $1 AND emb.model = $2 AND e.n_remedies > 0
       ORDER BY emb.emb <=> $3::vector
       LIMIT 30`,
      [REPERTORY_ABBREV, EMBED_MODEL, vectorLiteral(vector)]
    );
  } finally {
    client.release();
  }
  const hits: RubricHit[] = [];
  for (const row of result.rows) {
    const cosine = Number(row.cosine);
    if (!Number.isFinite(cosine) || cosine < VECTOR_MIN_COSINE) continue;
    if (conflicts(row, parse)) continue;
    hits.push({
      rubricId: row.rubric_id,
      path: row.path,
      chapter: row.chapter,
      headWord: row.head_word,
      matchType: "semantic",
      score: Math.round(cosine * 30),
      nRemedies: row.n_remedies,
      parentId: row.parent_id,
      parentPath: row.parent_path,
      modernOnly: row.modern_only,
      modalityDir: row.modality_dir,
      side: row.side,
      reason: `векторное сходство ${cosine.toFixed(2)}`,
      foundBy: ["vector"],
      gloss: row.gloss_ru ?? "",
    });
  }
  return hits;
}

function vectorWarning(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  return `векторный источник недоступен: ${message.slice(0, 200)}`;
}

function takeCandidates(merged: RubricHit[]): RubricHit[] {
  const vectorOnly: RubricHit[] = [];
  const rest: RubricHit[] = [];
  for (const hit of merged) {
    const sources = hit.foundBy ?? [];
    if (sources.length === 1 && sources[0] === "vector") vectorOnly.push(hit);
    else rest.push(hit);
  }
  const chosen = rest.slice(0, 10);
  for (const hit of vectorOnly) {
    if (chosen.length >= 15) break;
    chosen.push(hit);
  }
  for (const hit of rest.slice(10)) {
    if (chosen.length >= 15) break;
    chosen.push(hit);
  }
  chosen.sort((left, right) => right.score - left.score || left.path.length - right.path.length);
  return chosen;
}

function mergeHits(tagged: Array<{ hit: RubricHit; source: CandidateSource }>): RubricHit[] {
  const byId = new Map<number, RubricHit>();
  for (const item of tagged) {
    const current = byId.get(item.hit.rubricId);
    if (!current) {
      byId.set(item.hit.rubricId, { ...item.hit, foundBy: [item.source], gloss: item.hit.gloss ?? "" });
      continue;
    }
    const foundBy = uniq([...(current.foundBy ?? []), item.source]);
    const better = item.hit.score > current.score ? item.hit : current;
    const direct = [current, item.hit].find((hit) => hit.matchType !== "inverse");
    byId.set(item.hit.rubricId, {
      ...better,
      score: Math.max(current.score, item.hit.score),
      foundBy,
      matchType: foundBy.some((source) => source !== "inverse") && direct ? direct.matchType : "inverse",
      gloss: better.gloss || current.gloss || item.hit.gloss || "",
    });
  }
  return Array.from(byId.values()).sort((left, right) => right.score - left.score || left.path.length - right.path.length);
}

async function annotateMixed(hits: RubricHit[]): Promise<RubricHit[]> {
  if (hits.length === 0) return hits;
  const result = await pool.query<{ rubric_id: number; mixed: boolean }>(
    `SELECT e.rubric_id,
            EXISTS (
              SELECT 1 FROM search.rubric_ext child
              WHERE child.abbrev = e.abbrev AND child.parent_id = e.rubric_id
                AND child.modality_dir IS NOT NULL
                AND (e.modality_dir IS NULL OR child.modality_dir <> e.modality_dir)
            ) AS mixed
     FROM search.rubric_ext e
     WHERE e.abbrev = $1 AND e.rubric_id = ANY($2::int[])`,
    [REPERTORY_ABBREV, hits.map((hit) => hit.rubricId)]
  );
  const mixed = new Set(result.rows.filter((row) => row.mixed).map((row) => row.rubric_id));
  return hits.map((hit) => ({ ...hit, mixedParent: mixed.has(hit.rubricId), gloss: hit.gloss ?? "" }));
}

export type RubricRemedy = {
  id: number;
  abbrev: string;
  name: string;
  weight: number;
  /** Set when Publicum copied this grade up from a child of the opposite direction. */
  oppositePath: string | null;
};

export async function remediesForRubric(rubricId: number): Promise<RubricRemedy[]> {
  const result = await pool.query<{
    id: number;
    nameabbrev: string;
    namelong: string;
    weight: number;
    opposite_path: string | null;
  }>(
    `WITH RECURSIVE self AS (
       SELECT modality_dir,
              CASE modality_dir WHEN 'agg' THEN 'amel' WHEN 'amel' THEN 'agg' ELSE NULL END AS opposite_dir
       FROM search.rubric_ext
       WHERE abbrev = $1 AND rubric_id = $2
     ),
     down AS (
       SELECT child.rubric_id, child.path, child.modality_dir
       FROM search.rubric_ext child
       WHERE child.abbrev = $1 AND child.parent_id = $2
       UNION ALL
       SELECT next.rubric_id, next.path, next.modality_dir
       FROM search.rubric_ext next
       JOIN down ON next.parent_id = down.rubric_id AND next.abbrev = $1
     ),
     opposite AS (
       SELECT DISTINCT ON (link.remedyid) link.remedyid, down.path
       FROM down
       JOIN oorep.rubricremedy link ON link.abbrev = $1 AND link.rubricid = down.rubric_id
       WHERE down.modality_dir = (SELECT opposite_dir FROM self)
         AND (SELECT opposite_dir FROM self) IS NOT NULL
       ORDER BY link.remedyid, length(down.path)
     )
     SELECT rem.id, rem.nameabbrev, rem.namelong, rr.weight, opposite.path AS opposite_path
     FROM oorep.rubricremedy rr
     JOIN oorep.remedy rem ON rem.id = rr.remedyid
     LEFT JOIN opposite ON opposite.remedyid = rr.remedyid
     WHERE rr.abbrev = $1 AND rr.rubricid = $2
     ORDER BY (opposite.path IS NOT NULL), rr.weight DESC, rem.nameabbrev`,
    [REPERTORY_ABBREV, rubricId]
  );
  return result.rows.map((row) => ({
    id: row.id,
    abbrev: row.nameabbrev,
    name: row.namelong,
    weight: row.weight,
    oppositePath: row.opposite_path,
  }));
}

export async function childRubrics(hint: string): Promise<RubricHit[]> {
  const parent = await pool.query<{ rubric_id: number }>(
    `SELECT rubric_id FROM search.rubric_ext
     WHERE abbrev = $1 AND path ILIKE '%' || $2 || '%'
     ORDER BY length(path)
     LIMIT 1`,
    [REPERTORY_ABBREV, hint.slice(0, 120)]
  );
  const parentId = parent.rows[0]?.rubric_id;
  if (parentId == null) return [];
  const result = await pool.query<Row>(
    `SELECT ${CANDIDATE_COLUMNS}
     FROM search.rubric_ext e
     WHERE e.abbrev = $1 AND e.parent_id = $2 AND e.n_remedies > 0
     ORDER BY e.path
     LIMIT 30`,
    [REPERTORY_ABBREV, parentId]
  );
  return result.rows.map((row) => ({
    rubricId: row.rubric_id,
    path: row.path,
    chapter: row.chapter,
    headWord: row.head_word,
    matchType: "broader" as const,
    score: 0,
    nRemedies: row.n_remedies,
    parentId: row.parent_id,
    parentPath: row.parent_path,
    modernOnly: row.modern_only,
    modalityDir: row.modality_dir,
    side: row.side,
    reason: "подрубрика запрошенной ветки",
    foundBy: ["tree" as const],
    gloss: row.gloss_ru ?? "",
  }));
}

export async function remedyDegree(rubricId: number, remedyId: number): Promise<number | null> {
  const result = await pool.query<{ weight: number }>(
    `SELECT weight FROM oorep.rubricremedy
     WHERE abbrev = $1 AND rubricid = $2 AND remedyid = $3
     LIMIT 1`,
    [REPERTORY_ABBREV, rubricId, remedyId]
  );
  return result.rows[0]?.weight ?? null;
}

export async function findRemedyId(prescription: string): Promise<{ id: number; abbrev: string; name: string } | null> {
  const byName = await pool.query<{ id: number; nameabbrev: string; namelong: string }>(
    `SELECT id, nameabbrev, namelong FROM oorep.remedy
     WHERE length(namelong) > 3 AND position(lower(namelong) in lower($1)) > 0
     ORDER BY length(namelong) DESC
     LIMIT 1`,
    [prescription]
  );
  if (byName.rows[0]) {
    const found = byName.rows[0];
    return { id: found.id, abbrev: found.nameabbrev, name: found.namelong };
  }
  const aliases = prescription
    .split(/[^A-Za-z0-9.-]+/)
    .map((token) => token.toLowerCase())
    .filter((token) => token.length >= 3);
  if (aliases.length === 0) return null;
  const byAlias = await pool.query<{ id: number; nameabbrev: string; namelong: string }>(
    `SELECT remedy.id, remedy.nameabbrev, remedy.namelong
     FROM search.remedy_alias alias
     JOIN oorep.remedy remedy ON remedy.id = alias.remedy_id
     WHERE alias.alias = ANY($1::text[])
     ORDER BY length(alias.alias) DESC
     LIMIT 1`,
    [aliases]
  );
  const found = byAlias.rows[0];
  if (!found) return null;
  return { id: found.id, abbrev: found.nameabbrev, name: found.namelong };
}

function linkedChapters(chapters: string[], headWords: string[]): string[] {
  const heads = new Set(expandSynonyms(headWords));
  const extra: string[] = [];
  for (const link of CHAPTER_LINKS) {
    if (!chapters.includes(link.from)) continue;
    if (link.headWord && !heads.has(link.headWord)) continue;
    extra.push(link.to);
  }
  return extra;
}

const CANDIDATE_COLUMNS = `e.rubric_id, e.path, e.chapter, e.head_word, e.parent_id,
            e.parent_path, e.n_remedies, e.modern_only,
            e.modality_dir, e.modality_factor, e.side, e.time_of_day, e.segments, e.gloss_ru`;

async function fetchCandidates(chapters: string[], heads: string[], tokens: string[]): Promise<Row[]> {
  const patterns = tokens.filter((token) => token.length >= 3 && !SEARCH_NOISE.has(token)).slice(0, 12);
  const byHead = heads.length
    ? await pool.query<Row>(
        `SELECT ${CANDIDATE_COLUMNS}
         FROM search.rubric_ext e
         WHERE e.abbrev = $1 AND e.n_remedies > 0 AND e.chapter = ANY($2::text[]) AND e.head_word = ANY($3::text[])
         ORDER BY e.depth, e.n_remedies DESC
         LIMIT 80`,
        [REPERTORY_ABBREV, chapters, heads]
      )
    : { rows: [] as Row[] };
  const byText: Row[] = [];
  for (const token of patterns) {
    const result = await pool.query<Row>(
      `SELECT ${CANDIDATE_COLUMNS}
       FROM search.rubric_ext e
       WHERE e.abbrev = $1 AND e.n_remedies > 0 AND e.chapter = ANY($2::text[])
         AND (e.fts @@ plainto_tsquery('english', $3) OR e.index_text ILIKE '%' || $3 || '%')
       ORDER BY length(e.path)
       LIMIT 25`,
      [REPERTORY_ABBREV, chapters, token]
    );
    byText.push(...result.rows);
  }
  return [...byHead.rows, ...byText];
}

const SEARCH_NOISE = new Set(["for", "the", "and", "from", "with", "that", "this", "agg", "amel"]);

async function inspectedBranches(chapters: string[], heads: string[]): Promise<string[]> {
  if (heads.length === 0) return [];
  const result = await pool.query<{ path: string }>(
    `SELECT e.path
     FROM search.rubric_ext e
     WHERE e.abbrev = $1 AND e.chapter = ANY($2::text[]) AND e.head_word = ANY($3::text[]) AND e.depth <= 2
     ORDER BY e.depth, e.path
     LIMIT 12`,
    [REPERTORY_ABBREV, chapters, heads]
  );
  return result.rows.map((row) => row.path);
}

function diversify(hits: RubricHit[], qualifiers: string[]): RubricHit[] {
  const pinned: RubricHit[] = [];
  for (const qualifier of qualifiers) {
    const best = hits.find((hit) => qualifierCovered(hit.path, qualifier));
    if (best && !pinned.includes(best)) pinned.push(best);
  }
  return [...pinned, ...hits.filter((hit) => !pinned.includes(hit))];
}

function inverseOf(input: SymptomParse): SymptomParse {
  const fromField = input.inverse.length
    ? input.inverse
    : input.modalities.flatMap((item) => {
        const factor = oppositeFactor(item.factor);
        if (!factor) return [];
        return [{ factor, dir: flipDir(item.dir) }];
      });
  return { ...input, modalities: fromField, inverse: [] };
}

function rank(
  rows: Row[],
  input: SymptomParse,
  searchChapters: string[],
  requestedChapters: string[],
  inverse: boolean
): RubricHit[] {
  const heads = new Set(expandSynonyms(input.headWords));
  const hits: RubricHit[] = [];
  const seen = new Set<number>();
  for (const row of rows) {
    if (seen.has(row.rubric_id)) continue;
    if (conflicts(row, input)) continue;
    if (inverse && input.modalities.length > 0 && !input.modalities.some((item) => pathHasPhrase(row.path, item.factor))) {
      continue;
    }
    seen.add(row.rubric_id);
    const headHit = row.head_word != null && heads.has(row.head_word);
    const qualifierHits = input.qualifiers.filter((token) => qualifierCovered(row.path, token));
    const factorHit = input.modalities.some((item) => pathHasPhrase(row.path, item.factor));
    const dirHit = input.modalities.some((item) => row.modality_dir === item.dir);
    const sideHit = input.side != null && row.side === input.side;
    const timeHit = input.time != null && row.time_of_day === input.time;
    const requestedChapter = requestedChapters.includes(row.chapter);
    let score = 0;
    if (requestedChapter) score += 8;
    else if (searchChapters.includes(row.chapter)) score += 4;
    if (headHit) score += 12;
    score += qualifierHits.length * 6;
    if (factorHit) score += 8;
    if (dirHit) score += 6;
    if (sideHit) score += 6;
    if (timeHit) score += 4;
    if (row.modern_only) score -= 5;
    if (score <= 0) continue;

    const exact =
      requestedChapter &&
      headHit &&
      (input.modalities.length === 0 || (factorHit && dirHit)) &&
      (input.side == null || sideHit) &&
      (input.time == null || timeHit) &&
      input.qualifiers.every((token) => qualifierCovered(row.path, token));
    const cross = !requestedChapter && searchChapters.includes(row.chapter) && headHit;
    const matchType: MatchType = inverse
      ? "inverse"
      : exact
        ? "exact"
        : cross
          ? "cross_chapter"
          : headHit
            ? "broader"
            : "semantic";
    if (matchType === "exact") score += 20;
    if (matchType === "semantic") score -= 4;
    hits.push({
      rubricId: row.rubric_id,
      path: row.path,
      chapter: row.chapter,
      headWord: row.head_word,
      matchType,
      score,
      nRemedies: row.n_remedies,
      parentId: row.parent_id,
      parentPath: row.parent_path,
      modernOnly: row.modern_only,
      modalityDir: row.modality_dir,
      side: row.side,
      reason: reasonFor(matchType, qualifierHits, factorHit),
      gloss: row.gloss_ru ?? "",
    });
  }
  hits.sort((left, right) => right.score - left.score || left.path.length - right.path.length);
  return hits;
}

function qualifierCovered(path: string, qualifier: string): boolean {
  return expandSynonyms([qualifier]).some((token) => pathHasPhrase(path, token));
}

function conflicts(row: Row, input: SymptomParse): boolean {
  if (input.side && row.side && row.side !== input.side) return true;
  if (input.time && row.time_of_day && row.time_of_day !== input.time && !sameMenses(input.time, row.time_of_day)) {
    return true;
  }
  if (input.modalities.length && row.modality_dir) {
    const wanted = new Set(input.modalities.map((item) => item.dir));
    if (!wanted.has(row.modality_dir)) return true;
  }
  return false;
}

function sameMenses(wanted: string, found: string): boolean {
  return wanted.startsWith("menses") && found.startsWith("menses") && (wanted === "menses" || found === "menses");
}

function reasonFor(matchType: MatchType, qualifiers: string[], factorHit: boolean): string {
  if (matchType === "exact") return "совпали глава, главное слово и уточнения";
  if (matchType === "cross_chapter") return "то же главное слово в соседней главе";
  if (matchType === "inverse") return "противоположная модальность";
  if (matchType === "broader") return factorHit ? "та же ветка, без части уточнений" : "более общая рубрика той же ветки";
  return qualifiers.length ? `смысл по словам: ${qualifiers.join(", ")}` : "смысловое совпадение по тексту рубрики";
}

function unique(values: string[]): string[] {
  return uniq(values.map((value) => normalizeToken(value)).filter(Boolean));
}

function uniq<T extends string>(values: T[]): T[] {
  const seen = new Set<string>();
  const out: T[] = [];
  for (const value of values) {
    if (seen.has(value)) continue;
    seen.add(value);
    out.push(value);
  }
  return out;
}

export const MODERN_REMEDIES = MODERN_REMEDY_ABBREVS;
