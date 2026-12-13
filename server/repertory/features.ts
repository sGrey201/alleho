import { MODALITY_FACTORS, normalizeToken } from "./dictionaries";

export type ModalityDir = "agg" | "amel";
export type RubricSide = "right" | "left" | "alternating";

export type RubricFeatures = {
  chapter: string;
  headWord: string | null;
  segments: string[];
  side: RubricSide | null;
  timeOfDay: string | null;
  modalityFactor: string | null;
  modalityDir: ModalityDir | null;
  kind: string | null;
};

const SIDE_WORDS = new Set(["right", "left", "alternating"]);

export function parseRubricPath(fullpath: string): RubricFeatures {
  const segments = fullpath
    .split(",")
    .map((part) => part.trim())
    .filter(Boolean);
  const chapter = segments[0] ?? "";
  const rest = segments.slice(1);
  const headWord = rest[0] ? headOf(rest[0]) : null;
  const joined = rest.join(", ");
  const flat = normalizeToken(joined.replace(/,/g, " "));
  const explicitDir = explicitDirection(joined);
  const modalityFactor = matchFactor(flat);
  // Kent: a modality with no agg./amel. word means aggravation. Publicum copies every
  // child's remedies onto the parent, so this direction describes the meaning only.
  // Opposite grades are removed when the rubric is counted.
  const modalityDir = explicitDir ?? (modalityFactor ? "agg" : null);
  return {
    chapter,
    headWord,
    segments,
    side: matchSide(rest),
    timeOfDay: matchTime(flat),
    modalityFactor,
    modalityDir,
    kind: matchKind(flat),
  };
}

function headOf(segment: string): string | null {
  const stripped = segment.replace(/\b(agg|amel)\.?\s*$/i, "").trim();
  const word = normalizeToken(stripped).split(" ")[0] ?? "";
  return word || null;
}

function explicitDirection(text: string): ModalityDir | null {
  if (/\bamel\.?\b/i.test(text)) return "amel";
  if (/\bagg\.?\b/i.test(text)) return "agg";
  return null;
}

function matchFactor(flat: string): string | null {
  for (const factor of MODALITY_FACTORS) {
    if (includesPhrase(flat, factor)) return factor;
  }
  return null;
}

function matchSide(segments: string[]): RubricSide | null {
  for (const segment of segments) {
    const word = normalizeToken(segment.replace(/\b(agg|amel)\.?\s*$/i, "")).split(" ")[0] ?? "";
    if (SIDE_WORDS.has(word)) return word as RubricSide;
  }
  return null;
}

function matchTime(flat: string): string | null {
  if (includesPhrase(flat, "menses")) {
    if (includesPhrase(flat, "before")) return "menses-before";
    if (includesPhrase(flat, "during")) return "menses-during";
    if (includesPhrase(flat, "after")) return "menses-after";
    if (includesPhrase(flat, "beginning")) return "menses-beginning";
    if (/\bamel\b/.test(flat)) return "menses-amel";
    return "menses";
  }
  for (const name of ["morning", "forenoon", "noon", "afternoon", "evening", "night"]) {
    if (includesPhrase(flat, name)) return name;
  }
  return null;
}

function matchKind(flat: string): string | null {
  if (includesPhrase(flat, "as if")) return "sensation";
  if (includesPhrase(flat, "delusion") || includesPhrase(flat, "delusions")) return "delusion";
  if (includesPhrase(flat, "dream") || includesPhrase(flat, "dreams")) return "dream";
  if (includesPhrase(flat, "ailments from")) return "etiology";
  if (includesPhrase(flat, "desires") || includesPhrase(flat, "desire")) return "desire";
  if (includesPhrase(flat, "aversion")) return "aversion";
  return null;
}

function includesPhrase(text: string, phrase: string): boolean {
  const needle = normalizeToken(phrase);
  if (!needle) return false;
  return ` ${text} `.includes(` ${needle} `);
}

export function pathHasPhrase(fullpath: string, phrase: string): boolean {
  const flat = normalizeToken(fullpath.replace(/,/g, " "));
  return includesPhrase(flat, phrase);
}
