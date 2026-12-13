/** Manual repertory dictionaries. They grow from search misses; the build script copies them into schema `search`. */

export const SYNONYM_GROUPS: string[][] = [
  ["hemorrhoids", "haemorrhoids", "piles"],
  ["diarrhea", "diarrhoea"],
  ["edema", "oedema"],
  ["leukorrhea", "leucorrhoea"],
  ["anemia", "anaemia"],
  ["tumor", "tumour"],
  ["fetid", "foetid"],
  ["warm", "warmth", "heat", "hot"],
  ["weep", "weeping", "cry", "crying"],
];

export const OPPOSITES: Array<{ a: string; b: string; axis: string }> = [
  { a: "agg", b: "amel", axis: "direction" },
  { a: "wet", b: "dry", axis: "weather" },
  { a: "warm", b: "cold", axis: "temperature" },
  { a: "motion", b: "rest", axis: "motion" },
  { a: "right", b: "left", axis: "side" },
  { a: "morning", b: "evening", axis: "time" },
];

/** Same idea living under another chapter in Publicum. */
export const CHAPTER_LINKS: Array<{ from: string; to: string; headWord: string | null }> = [
  { from: "Stomach", to: "Appetite", headWord: "desires" },
  { from: "Stomach", to: "Appetite", headWord: "aversion" },
  { from: "Appetite", to: "Stomach", headWord: "desires" },
  { from: "Appetite", to: "Stomach", headWord: "aversion" },
  { from: "Mind", to: "Generalities", headWord: "heat" },
  { from: "Mind", to: "Generalities", headWord: "cold" },
  { from: "Generalities", to: "Mind", headWord: "anxiety" },
  { from: "Generalities", to: "Mind", headWord: "fear" },
];

/** Provings added in Publicum and absent from classic Kent. A rubric is modern-only when every remedy is in this set. */
export const MODERN_REMEDY_ABBREVS = [
  "Falco-p.",
  "Falco-ch.",
  "Posit.",
  "LSD.",
  "Lava-f.",
  "Lava-h.",
  "Dream.",
  "Herin.",
];

export const MODALITY_FACTORS = [
  "warm weather",
  "cold weather",
  "wet weather",
  "dry weather",
  "open air",
  "warm room",
  "change of weather",
  "warmth",
  "cold",
  "wet",
  "dry",
  "touch",
  "motion",
  "rest",
  "consolation",
  "pressure",
  "eating",
  "lying",
  "walking",
  "summer",
  "heat",
  "menses",
];

export function expandSynonyms(words: string[]): string[] {
  const out = new Set<string>();
  for (const word of words) {
    const key = normalizeToken(word);
    if (!key) continue;
    out.add(key);
    for (const group of SYNONYM_GROUPS) {
      if (group.includes(key)) {
        for (const item of group) out.add(item);
      }
    }
  }
  return Array.from(out);
}

export function normalizeToken(value: string): string {
  return value
    .toLowerCase()
    .replace(/\./g, "")
    .replace(/[^a-z0-9\s-]/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

export function oppositeFactor(factor: string): string | null {
  const token = normalizeToken(factor).split(" ")[0] ?? "";
  const pair = OPPOSITES.find((item) => item.a === token || item.b === token);
  if (!pair || pair.axis === "direction" || pair.axis === "side" || pair.axis === "time") return null;
  const flipped = pair.a === token ? pair.b : pair.a;
  const rest = normalizeToken(factor).split(" ").slice(1).join(" ");
  return rest ? `${flipped} ${rest}` : flipped;
}

export function flipDir(dir: "agg" | "amel"): "agg" | "amel" {
  return dir === "agg" ? "amel" : "agg";
}
