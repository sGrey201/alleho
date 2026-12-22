import { mkdirSync } from "node:fs";
import path from "node:path";

/** Multilingual e5-small: Russian queries and rubric text share one space. 384 dimensions. */
export const EMBED_MODEL = process.env.REPERTORY_EMBED_MODEL?.trim() || "Xenova/multilingual-e5-small";
export const EMBED_DIMS = 384;
/** Path plus English and Russian glosses. Old path-only vectors are rebuilt when this value changes. */
export const EMBED_TEXT_SOURCE = "path+gloss";
export const VECTOR_MIN_COSINE = 0.72;

export const EMBEDDING_TABLE_SQL = `
CREATE TABLE IF NOT EXISTS search.rubric_embedding (
  abbrev text NOT NULL,
  rubric_id integer NOT NULL,
  model text NOT NULL,
  dims integer NOT NULL,
  text_source text NOT NULL,
  emb vector(${EMBED_DIMS}) NOT NULL,
  PRIMARY KEY (abbrev, rubric_id, model)
);
`;

export function passageText(rubricPath: string, glossEn = "", glossRu = ""): string {
  const parts = [rubricPath, glossEn.trim(), glossRu.trim()].filter((part) => part.length > 0);
  return `passage: ${parts.join("\n")}`;
}

export function queryText(text: string): string {
  return `query: ${text}`;
}

export function vectorLiteral(values: number[]): string {
  if (values.length !== EMBED_DIMS) {
    throw new Error(`эмбеддинг имеет размер ${values.length}, ожидается ${EMBED_DIMS}`);
  }
  const parts: string[] = [];
  for (const value of values) {
    if (!Number.isFinite(value)) throw new Error("эмбеддинг содержит нечисловое значение");
    parts.push(value.toFixed(6));
  }
  return `[${parts.join(",")}]`;
}

type Extractor = (
  texts: string[],
  options: { pooling: "mean"; normalize: boolean }
) => Promise<{ tolist: () => number[][] | number[] }>;

let extractorPromise: Promise<Extractor> | null = null;

function cacheDir(): string {
  const dir = process.env.REPERTORY_EMBED_CACHE?.trim() || path.join(process.cwd(), ".cache", "huggingface");
  mkdirSync(dir, { recursive: true });
  return dir;
}

async function extractor(): Promise<Extractor> {
  if (!extractorPromise) {
    extractorPromise = import("@huggingface/transformers")
      .then(async (mod) => {
        mod.env.cacheDir = cacheDir();
        const pipe = await mod.pipeline("feature-extraction", EMBED_MODEL, { dtype: "q8" });
        return pipe as unknown as Extractor;
      })
      .catch((error: unknown) => {
        extractorPromise = null;
        throw error;
      });
  }
  return extractorPromise;
}

export async function embedTexts(texts: string[]): Promise<number[][]> {
  if (texts.length === 0) return [];
  const pipe = await extractor();
  const output = await pipe(texts, { pooling: "mean", normalize: true });
  const raw = output.tolist();
  const matrix = Array.isArray(raw[0]) ? (raw as number[][]) : [raw as number[]];
  if (matrix.length !== texts.length) {
    throw new Error(`модель вернула ${matrix.length} векторов на ${texts.length} текстов`);
  }
  for (const row of matrix) {
    if (row.length !== EMBED_DIMS) {
      throw new Error(
        `модель ${EMBED_MODEL} вернула вектор размерности ${row.length}, колонка рассчитана на ${EMBED_DIMS}`
      );
    }
  }
  return matrix;
}
