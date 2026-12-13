import { pool } from "../db";
import { expandSynonyms } from "./dictionaries";
import { fillPrompt, loadPrompt } from "./prompts";
import {
  childRubrics,
  findRemedyId,
  loadChapterNames,
  remediesForRubric,
  searchParsedSymptom,
  type RubricHit,
} from "./search";
import type { ModalityDir, RubricSide } from "./features";
import type { SymptomParse } from "./search";
import { countCase, type CountSymptom } from "./tally";

type Complete = (prompt: string) => Promise<string>;

type Prescription = {
  remedy: string;
  potency: string;
  schedule: string;
  started: string;
  source: string;
};

type ExtractedSymptom = {
  id: string;
  text: string;
  category: string;
  modalities: string;
  weight: number;
  isNew: boolean;
  newAfter: number | null;
  selected: boolean;
  sources: string[];
};

type ExtractedCase = {
  prescriptions: Prescription[];
  reaction: Record<string, unknown>;
  symptoms: ExtractedSymptom[];
  urgentFlags: unknown[];
  previousOpinions: unknown[];
  dataIssues: unknown[];
  raw: unknown;
};

type Concept = {
  parse: SymptomParse;
  unknownWords: string[];
};

type PreparedSymptom = {
  symptom: ExtractedSymptom;
  concepts: Concept[];
  parseNote: string | null;
};

type Choice = {
  symptomId: string;
  chosen: Array<{ rubricId: number; role: "main" | "parent" | "inverse"; match: string; reason: string }>;
  noRubricReason: string;
  needsNavigation: boolean;
  navigationHint: string;
  rejectedIds: number[];
};

export async function runRepertoryConsilium(input: {
  markdown: string;
  conversationId: string;
  complete: Complete;
}): Promise<{ text: string; prompt: string }> {
  const chapters = await loadChapterNames().catch((error: unknown) => {
    if (isUndefinedTable(error)) {
      throw new Error("Индекс репертория не собран. На этой базе нужно выполнить npm run repertory:build.");
    }
    throw error;
  });
  if (chapters.size === 0) {
    throw new Error("Индекс репертория пуст. На этой базе нужно выполнить npm run repertory:build.");
  }

  const extractPrompt = `${fillPrompt(loadPrompt("extract"), { CASE_MATERIALS: input.markdown })}\n\n${EXTRACT_SCHEMA}`;
  const extracted = parseExtract(await input.complete(extractPrompt));
  const symptoms = selectedSymptoms(extracted);
  if (symptoms.length === 0) {
    throw new Error("Модель не отобрала ни одного симптома.");
  }

  const prepared: PreparedSymptom[] = [];
  for (const symptom of symptoms) {
    prepared.push(await prepareSymptom(symptom, chapters, input.complete));
  }

  const packs: Array<{ item: PreparedSymptom; hits: RubricHit[]; warnings: string[] }> = [];
  for (const item of prepared) {
    const parses = item.concepts.map((concept) => concept.parse);
    if (parses.length === 0) {
      packs.push({ item, hits: [], warnings: item.parseNote ? [item.parseNote] : [] });
      continue;
    }
    const found = await searchParsedSymptom(parses);
    packs.push({ item, hits: found.hits, warnings: found.warnings });
  }

  let choices = parseChoices(await input.complete(selectPrompt(packs)));
  for (let round = 0; round < 2; round += 1) {
    const pending = choices.filter((choice) => choice.needsNavigation && choice.navigationHint);
    if (pending.length === 0) break;
    for (const choice of pending) {
      const pack = packs.find((item) => item.item.symptom.id === choice.symptomId);
      if (!pack) continue;
      const extra = await childRubrics(choice.navigationHint);
      const known = new Set(pack.hits.map((hit) => hit.rubricId));
      for (const hit of extra) {
        if (!known.has(hit.rubricId)) pack.hits.push(hit);
      }
    }
    choices = parseChoices(await input.complete(selectPrompt(packs)));
  }

  const filled = await fillRemedies(packs, choices);
  for (let index = 0; index < packs.length; index += 1) {
    const pack = packs[index];
    const choice = choices.find((item) => item.symptomId === pack?.item.symptom.id);
    if (!pack) continue;
    await logSearch(input.conversationId, pack.item, pack.hits, pack.warnings, choice).catch((error: unknown) => {
      console.error("[Repertory] query log failed", error);
    });
  }
  const proving = await provingRows(extracted, filled);
  const counted = filled.map((symptom) => ({
    ...symptom,
    proving: proving.some((row) => row.symptom_id === symptom.id && row.remedy_in_rubric),
  }));
  const totals = countCase(counted);
  const repertorization = JSON.stringify(
    {
      repertorization: counted.map((symptom) => ({
        symptom_id: symptom.id,
        text: symptom.text,
        weight: symptom.weight,
        is_new: packs.find((pack) => pack.item.symptom.id === symptom.id)?.item.symptom.isNew ?? false,
        excluded: symptom.proving,
        rubrics: symptom.rubrics.map((rubric) => ({
          path: rubric.path,
          role: rubric.role,
          match: rubric.match,
          modern_only: rubric.modernOnly,
          remedies: rubric.remedies
            .filter((remedy) => !remedy.oppositePath)
            .map((remedy) => [remedy.abbrev, remedy.grade]),
        })),
      })),
      totals: totals.totals,
      totals_with_provings: totals.totalsWithProvings,
      not_found: choices
        .filter((choice) => choice.chosen.length === 0)
        .map((choice) => ({ symptom_id: choice.symptomId, reason: choice.noRubricReason })),
    },
    null,
    2
  );
  const conclusionPrompt = fillPrompt(loadPrompt("conclusion"), {
    EXTRACT_JSON: JSON.stringify(extracted.raw, null, 2),
    REPERTORIZATION: repertorization,
    PROVING_CHECK: JSON.stringify(proving, null, 2),
    MATERIA_MEDICA_NOTES: "нет",
  });
  const conclusion = (await input.complete(conclusionPrompt)).trim();
  const failed = prepared.filter((item) => item.parseNote).map((item) => `${item.symptom.id}: ${item.parseNote}`);
  const text = failed.length > 0 ? `${conclusion}\n\nРазбор не принят:\n${failed.map((line) => `- ${line}`).join("\n")}` : conclusion;
  return {
    text,
    prompt: [extractPrompt, ...prepared.map((item) => item.symptom.text), selectPrompt(packs), conclusionPrompt].join("\n\n---\n\n"),
  };
}

async function prepareSymptom(symptom: ExtractedSymptom, chapters: Set<string>, complete: Complete): Promise<PreparedSymptom> {
  let note: string | null = null;
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const prompt = `${fillPrompt(loadPrompt("parse"), { PHRASES_WITH_IDS: phraseBlock(symptom) })}\n\n${PARSE_SCHEMA}${note ? `\nПрошлая попытка не прошла проверку: ${note}` : ""}`;
    const concepts = parseConcepts(await complete(prompt), symptom.id, chapters);
    if (concepts.ok.length > 0 && concepts.errors.length === 0) {
      await rememberUnknown(concepts.ok);
      return { symptom, concepts: concepts.ok, parseNote: null };
    }
    note = concepts.errors.join("; ") || "нет ни одного понятия с главой и главным словом";
    if (concepts.ok.length > 0 && attempt === 1) return { symptom, concepts: concepts.ok, parseNote: note };
  }
  return { symptom, concepts: [], parseNote: note };
}

function phraseBlock(symptom: ExtractedSymptom): string {
  return `${symptom.id}. ${symptom.text}\nкатегория: ${symptom.category}\nмодальности: ${symptom.modalities || "не названы"}`;
}

function selectPrompt(packs: Array<{ item: PreparedSymptom; hits: RubricHit[] }>): string {
  const body = packs
    .map((pack) => {
      const lines = pack.hits.map((hit) =>
        JSON.stringify({
          rubric_id: hit.rubricId,
          path: hit.path,
          gloss: hit.gloss ?? "",
          match_type: hit.matchType,
          n_remedies: hit.nRemedies,
          parent_id: hit.parentId,
          parent_path: hit.parentPath,
          modern_only: hit.modernOnly,
          mixed_parent: hit.mixedParent === true,
        })
      );
      return JSON.stringify({
        symptom_id: pack.item.symptom.id,
        text: pack.item.symptom.text,
        category: pack.item.symptom.category,
        modalities: pack.item.symptom.modalities,
        candidates: lines.length > 0 ? pack.hits.map((hit) => hit.rubricId) : [],
      }) + "\n" + (lines.length > 0 ? lines.join("\n") : "кандидатов нет");
    })
    .join("\n\n");
  return `${fillPrompt(loadPrompt("select"), { SYMPTOMS_WITH_CANDIDATES: body })}\n\n${SELECT_SCHEMA}`;
}

type FilledSymptom = CountSymptom & { isNew: boolean; newAfter: number | null };

type ProvingRow = {
  symptom_id: string;
  text: string;
  after_prescription: string;
  remedy_in_rubric: boolean;
  grade: number | null;
  rubric: string | null;
};

async function provingRows(extracted: ExtractedCase, symptoms: FilledSymptom[]): Promise<ProvingRow[]> {
  const rows: ProvingRow[] = [];
  for (const symptom of symptoms) {
    if (!symptom.isNew) continue;
    const prescription = prescriptionAt(extracted.prescriptions, symptom.newAfter);
    const label = prescription ? [prescription.remedy, prescription.potency].filter(Boolean).join(" ") : "";
    const remedy = label ? await findRemedyId(label) : null;
    let grade: number | null = null;
    let rubric: string | null = null;
    if (remedy) {
      for (const item of symptom.rubrics) {
        const found = item.remedies.find((entry) => entry.id === remedy.id && !entry.oppositePath);
        if (found) {
          grade = found.grade;
          rubric = item.path;
          break;
        }
      }
    }
    rows.push({
      symptom_id: symptom.id,
      text: symptom.text,
      after_prescription: label,
      remedy_in_rubric: grade != null,
      grade,
      rubric,
    });
  }
  return rows;
}

async function fillRemedies(
  packs: Array<{ item: PreparedSymptom; hits: RubricHit[] }>,
  choices: Choice[]
): Promise<FilledSymptom[]> {
  const out: FilledSymptom[] = [];
  for (const pack of packs) {
    const choice = choices.find((item) => item.symptomId === pack.item.symptom.id);
    const allowed = new Map(pack.hits.map((hit) => [hit.rubricId, hit]));
    const rubrics: FilledSymptom["rubrics"] = [];
    const rejected: number[] = [];
    for (const item of choice?.chosen ?? []) {
      const hit = allowed.get(item.rubricId);
      if (!hit) {
        rejected.push(item.rubricId);
        continue;
      }
      const loaded = await remediesForRubric(hit.rubricId);
      rubrics.push({
        path: hit.path,
        role: item.role,
        match: item.match,
        modernOnly: hit.modernOnly,
        remedies: loaded.map((remedy) => ({
          id: remedy.id,
          abbrev: remedy.abbrev,
          name: remedy.name,
          grade: remedy.weight,
          oppositePath: remedy.oppositePath,
        })),
      });
    }
    if (choice) choice.rejectedIds = rejected;
    out.push({
      id: pack.item.symptom.id,
      text: pack.item.symptom.text,
      weight: pack.item.symptom.weight,
      proving: false,
      isNew: pack.item.symptom.isNew,
      newAfter: pack.item.symptom.newAfter,
      rubrics,
    });
  }
  return out;
}

function selectedSymptoms(extracted: ExtractedCase): ExtractedSymptom[] {
  const chosen = extracted.symptoms.filter((symptom) => symptom.selected && symptom.text);
  const source = chosen.length > 0 ? chosen : extracted.symptoms.filter((symptom) => symptom.text);
  return source.slice(0, 12);
}

export function parseExtract(raw: string): ExtractedCase {
  const parsed = readJson(raw);
  const record = parsed && typeof parsed === "object" ? (parsed as Record<string, unknown>) : {};
  const prescriptions = asList(record.prescriptions).map((item) => ({
    remedy: textOf(item, "remedy") || textOf(item, "drug") || textOf(item, "препарат"),
    potency: textOf(item, "potency"),
    schedule: textOf(item, "schedule"),
    started: textOf(item, "started") || textOf(item, "date"),
    source: textOf(item, "source"),
  }));
  const symptoms = asList(record.symptoms).map((item, index) => ({
    id: textOf(item, "id") || `s${index + 1}`,
    text: textOf(item, "text"),
    category: textOf(item, "category") || "local",
    modalities: modalitiesText(item),
    weight: clampWeight(field(item, "weight")),
    isNew: field(item, "is_new") === true,
    newAfter: numberOrNull(field(item, "new_after")),
    selected: field(item, "selected") === true,
    sources: asList(field(item, "sources")).map((source) => (typeof source === "string" ? source : "")).filter(Boolean),
  }));
  return {
    prescriptions,
    reaction: record.reaction && typeof record.reaction === "object" ? (record.reaction as Record<string, unknown>) : {},
    symptoms,
    urgentFlags: asList(record.urgent_flags),
    previousOpinions: asList(record.previous_opinions),
    dataIssues: asList(record.data_issues),
    raw: parsed,
  };
}

export function parseConcepts(
  raw: string,
  symptomId: string,
  chapters: Set<string>
): { ok: Concept[]; errors: string[] } {
  const parsed = readJson(raw);
  const list = conceptsOf(parsed, symptomId);
  const ok: Concept[] = [];
  const errors: string[] = [];
  for (const item of list) {
    const concept = conceptFrom(item, chapters);
    if (typeof concept === "string") errors.push(concept);
    else ok.push(concept);
  }
  if (list.length === 0) errors.push("ответ не содержит concepts");
  return { ok, errors };
}

function conceptFrom(item: unknown, chapters: Set<string>): Concept | string {
  if (!item || typeof item !== "object") return "понятие не объект";
  const record = item as Record<string, unknown>;
  const known = asStrings(record.chapters)
    .map((chapter) => canonicalChapter(chapter, chapters))
    .filter((chapter): chapter is string => chapter != null)
    .slice(0, 3);
  const headWords = asStrings(record.head_words).map(cleanWord).filter(Boolean);
  if (known.length === 0 || headWords.length === 0) return "нужны глава из Publicum и главное слово";
  const modalities = asList(record.modalities)
    .map((entry) => {
      const factor = textOf(entry, "factor");
      const dir = textOf(entry, "dir");
      if (!factor || dir === "none" || (dir !== "agg" && dir !== "amel")) return null;
      return { factor, dir: dir as ModalityDir };
    })
    .filter((entry): entry is { factor: string; dir: ModalityDir } => entry != null);
  const side = sideOf(record.side);
  const phase = cleanWord(textOfRecord(record, "menses_phase"));
  const time = timeOf(record.time, phase);
  const qualifiers = asStrings(record.qualifiers).map(cleanWord).filter(Boolean);
  const alt = asStrings(record.alt_concepts).map(cleanWord).filter(Boolean);
  return {
    unknownWords: [],
    parse: {
      chapters: known,
      headWords,
      qualifiers,
      modalities,
      side,
      time,
      altConcepts: alt,
      inverse: [],
    },
  };
}

function conceptsOf(parsed: unknown, symptomId: string): unknown[] {
  if (Array.isArray(parsed)) return parsed.flatMap((item) => conceptsOf(item, symptomId));
  if (!parsed || typeof parsed !== "object") return [];
  const record = parsed as Record<string, unknown>;
  if (Array.isArray(record.concepts) && (record.id == null || record.id === symptomId)) return record.concepts;
  if (Array.isArray(record.phrases)) return record.phrases.flatMap((item) => conceptsOf(item, symptomId));
  return [];
}

function parseChoices(raw: string): Choice[] {
  const parsed = readJson(raw);
  const record = parsed && typeof parsed === "object" ? (parsed as Record<string, unknown>) : {};
  const list = Array.isArray(record.symptoms) ? record.symptoms : Array.isArray(record.choices) ? record.choices : [];
  return list.map((item) => {
    const chosen = asList(field(item, "chosen"))
      .map((entry) => {
        const rubricId = field(entry, "rubric_id");
        if (typeof rubricId !== "number") return null;
        const roleName = textOf(entry, "role");
        const role = roleName === "parent" || roleName === "inverse" ? roleName : "main";
        return {
          rubricId,
          role,
          match: textOf(entry, "match") || "broader",
          reason: textOf(entry, "reason"),
        };
      })
      .filter((entry): entry is Choice["chosen"][number] => entry != null)
      .slice(0, 3);
    return {
      symptomId: textOf(item, "symptom_id") || textOf(item, "id"),
      chosen,
      noRubricReason: textOf(item, "no_rubric_reason"),
      needsNavigation: field(item, "needs_navigation") === true,
      navigationHint: textOf(item, "navigation_hint"),
      rejectedIds: [],
    };
  });
}

function prescriptionAt(prescriptions: Prescription[], index: number | null): Prescription | null {
  if (prescriptions.length === 0) return null;
  if (index != null && index >= 1 && index <= prescriptions.length) return prescriptions[index - 1] ?? null;
  return prescriptions[prescriptions.length - 1] ?? null;
}

async function logSearch(
  conversationId: string,
  item: PreparedSymptom,
  hits: RubricHit[],
  warnings: string[],
  choice: Choice | undefined
): Promise<void> {
  await pool.query(
    `INSERT INTO search.query_log (conversation_id, symptom, parsed, candidates, chosen, coverage)
     VALUES ($1, $2, $3::jsonb, $4::jsonb, $5::jsonb, $6::jsonb)`,
    [
      conversationId,
      item.symptom.text,
      JSON.stringify({
        id: item.symptom.id,
        concepts: item.concepts.map((concept) => concept.parse),
        unknown_words: item.concepts.flatMap((concept) => concept.unknownWords),
      }),
      JSON.stringify(hits.map((hit) => ({ id: hit.rubricId, path: hit.path, match: hit.matchType, found_by: hit.foundBy ?? [], mixed_parent: hit.mixedParent === true }))),
      JSON.stringify({ chosen: choice?.chosen ?? [], rejected: choice?.rejectedIds ?? [], no_rubric_reason: choice?.noRubricReason ?? "" }),
      JSON.stringify({ warnings, parse: item.parseNote }),
    ]
  );
}

async function rememberUnknown(concepts: Concept[]): Promise<void> {
  const expanded: string[] = [];
  for (const concept of concepts) {
    for (const word of concept.parse.headWords) {
      for (const form of expandSynonyms([word])) expanded.push(form);
    }
  }
  if (expanded.length === 0) return;
  const result = await pool.query<{ head_word: string }>(
    `SELECT DISTINCT lower(head_word) AS head_word
     FROM search.rubric_ext
     WHERE abbrev = 'publicum' AND lower(head_word) = ANY($1::text[])`,
    [expanded]
  );
  const known = new Set(result.rows.map((row) => row.head_word));
  for (const concept of concepts) {
    concept.unknownWords = concept.parse.headWords.filter(
      (word) => !expandSynonyms([word]).some((form) => known.has(form))
    );
  }
}

function canonicalChapter(raw: string, chapters: Set<string>): string | null {
  if (chapters.has(raw)) return raw;
  const wanted = raw.toLowerCase();
  let found: string | null = null;
  chapters.forEach((name) => {
    if (name.toLowerCase() === wanted) found = name;
  });
  return found;
}

function timeOf(value: unknown, phase: string): string | null {
  if (phase === "before" || phase === "during" || phase === "after") return `menses-${phase}`;
  const time = cleanWord(typeof value === "string" ? value : "");
  return time && time !== "none" ? time : null;
}

function sideOf(value: unknown): RubricSide | null {
  const side = cleanWord(typeof value === "string" ? value : "");
  return side === "right" || side === "left" || side === "alternating" ? side : null;
}

function modalitiesText(item: unknown): string {
  const value = field(item, "modalities");
  if (typeof value === "string") return value;
  if (Array.isArray(value)) return value.map((entry) => (typeof entry === "string" ? entry : JSON.stringify(entry))).join("; ");
  return "";
}

function cleanWord(value: string): string {
  const trimmed = value.trim();
  return !trimmed || trimmed.toLowerCase() === "none" ? "" : trimmed;
}

function textOf(item: unknown, key: string): string {
  const value = field(item, key);
  return typeof value === "string" ? value.trim() : "";
}

function textOfRecord(record: Record<string, unknown>, key: string): string {
  const value = record[key];
  return typeof value === "string" ? value.trim() : "";
}

function field(item: unknown, key: string): unknown {
  if (!item || typeof item !== "object") return undefined;
  return (item as Record<string, unknown>)[key];
}

function asList(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

function asStrings(value: unknown): string[] {
  return asList(value).filter((item): item is string => typeof item === "string");
}

function numberOrNull(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function clampWeight(value: unknown): number {
  const number = typeof value === "number" && Number.isFinite(value) ? Math.round(value) : 2;
  return Math.min(3, Math.max(1, number));
}

function readJson(raw: string): unknown {
  const fenced = raw.match(/```(?:json)?\s*([\s\S]*?)```/);
  const body = fenced?.[1] ?? raw;
  const start = body.indexOf("{");
  const arrayStart = body.indexOf("[");
  const fromArray = arrayStart >= 0 && (start < 0 || arrayStart < start);
  const open = fromArray ? arrayStart : start;
  const end = fromArray ? body.lastIndexOf("]") : body.lastIndexOf("}");
  if (open < 0 || end < open) throw new Error("Модель не вернула JSON.");
  return JSON.parse(body.slice(open, end + 1)) as unknown;
}

function isUndefinedTable(error: unknown): boolean {
  return typeof error === "object" && error != null && "code" in error && (error as { code?: string }).code === "42P01";
}

const EXTRACT_SCHEMA = `Верни только JSON этой формы:
{"prescriptions":[{"remedy":"","potency":"","schedule":"","started":"","source":"","differs_from_recommendation":false}],"reaction":{"days_since_last_prescription":null,"first_changes":"","initial_aggravation":"","improved":[],"worsened":[],"unchanged":[],"returned_old":[],"new":[],"general_state":"","mental_state":"","order_of_change":"","other_factors":"","missing_info":[]},"symptoms":[{"text":"","category":"mind","modalities":"","weight":2,"status":"current","is_new":false,"new_after":null,"is_returned_old":false,"selected":false,"sources":[],"is_interpretation":false,"possible_medical_cause":""}],"urgent_flags":[],"previous_opinions":[],"data_issues":[]}`;

const PARSE_SCHEMA = `Верни только JSON: {"phrases":[{"id":"s1","concepts":[{"chapters":["Rectum"],"kind":"complaint","head_words":["hemorrhoids"],"qualifiers":[],"modalities":[{"factor":"warm weather","dir":"agg"}],"side":"none","time":"none","hour":"","menses_phase":"none","alt_concepts":[]}]}]}`;

const SELECT_SCHEMA = `Верни только JSON: {"symptoms":[{"symptom_id":"s1","chosen":[{"rubric_id":1,"role":"main","match":"exact","reason":""}],"no_rubric_reason":"","needs_navigation":false,"navigation_hint":""}]}`;
