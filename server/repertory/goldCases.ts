import type { SymptomParse } from "./search";

export type GoldCase = {
  symptom: string;
  parse: SymptomParse;
  /** Paths that must appear in the direct hits, in this order of expectation. */
  expectPaths: string[];
  topN: number;
  /** An opposite direction of this factor must not sit in the direct top. */
  forbidDirect?: { topN: number; factor: string; dir: "agg" | "amel" };
  /** A path that must appear on the inverse list. */
  expectInverse?: string;
};

export const GOLD_CASES: GoldCase[] = [
  {
    symptom: "геморрой усиливается в жару",
    parse: {
      chapters: ["Rectum"],
      headWords: ["hemorrhoids"],
      qualifiers: ["warmth"],
      modalities: [{ factor: "warm weather", dir: "agg" }],
      side: null,
      time: null,
      altConcepts: [],
      inverse: [],
    },
    expectPaths: ["Rectum, hemorrhoids, warmth, warm weather agg."],
    topN: 3,
    forbidDirect: { topN: 3, factor: "warm", dir: "amel" },
  },
  {
    symptom: "не может плакать, слёзы только от музыки",
    parse: {
      chapters: ["Mind"],
      headWords: ["sadness", "weeping"],
      qualifiers: ["cannot", "music"],
      modalities: [],
      side: null,
      time: null,
      altConcepts: [],
      inverse: [],
    },
    expectPaths: ["Mind, sadness, weep, cannot", "Mind, weeping, music, from"],
    topN: 10,
  },
  {
    symptom: "лучше под дождём и в прохладе",
    parse: {
      chapters: ["Generalities"],
      headWords: ["wet", "weather"],
      qualifiers: [],
      modalities: [{ factor: "wet weather", dir: "amel" }],
      side: null,
      time: null,
      altConcepts: ["cold"],
      inverse: [],
    },
    expectPaths: ["Generalities, wet, weather, amel."],
    topN: 3,
    forbidDirect: { topN: 3, factor: "wet", dir: "agg" },
    expectInverse: "Generalities, dry weather agg.",
  },
  {
    symptom: "тянет на сладкое",
    parse: {
      chapters: ["Stomach"],
      headWords: ["desires"],
      qualifiers: ["sweets"],
      modalities: [],
      side: null,
      time: null,
      altConcepts: [],
      inverse: [],
    },
    expectPaths: ["Appetite, desires, sweets"],
    topN: 3,
  },
  {
    symptom: "облегчение в начале менструации",
    parse: {
      chapters: ["Generalities"],
      headWords: ["menses"],
      qualifiers: [],
      modalities: [{ factor: "menses", dir: "amel" }],
      side: null,
      time: "menses-amel",
      altConcepts: [],
      inverse: [],
    },
    expectPaths: ["Generalities, menses, amel."],
    topN: 3,
  },
  {
    symptom: "тревога за мужа и сына",
    parse: {
      chapters: ["Mind"],
      headWords: ["anxiety"],
      qualifiers: ["others"],
      modalities: [],
      side: null,
      time: null,
      altConcepts: ["fear"],
      inverse: [],
    },
    expectPaths: ["Mind, anxiety, others, for"],
    topN: 3,
  },
];
