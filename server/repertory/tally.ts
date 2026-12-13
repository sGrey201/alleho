import type { MatchType } from "./search";

export const MATCH_WEIGHT: Record<MatchType, number> = {
  exact: 1,
  cross_chapter: 0.8,
  broader: 0.6,
  semantic: 0.4,
  inverse: 0.3,
};

const MATCH_LABEL: Record<MatchType, string> = {
  exact: "точное совпадение",
  cross_chapter: "соседняя глава",
  broader: "шире нужной рубрики",
  semantic: "по смыслу",
  inverse: "обратная модальность",
};

export type TallyRemedy = {
  id: number;
  abbrev: string;
  name: string;
  grade: number;
  /** Publicum copied this grade from a child rubric of the opposite direction. */
  oppositePath?: string | null;
};

export type TallyRow = {
  symptom: string;
  weight: number;
  isNew: boolean;
  matchType: MatchType | "none";
  path: string | null;
  reason: string;
  remedies: TallyRemedy[];
  provingRemedyId: number | null;
  lookedAt: string[];
  branches: string[];
  queries: string[];
};

export type RemedyTotal = {
  id: number;
  abbrev: string;
  name: string;
  total: number;
};

export type CountRubric = {
  path: string;
  role: "main" | "parent" | "inverse";
  match: string;
  modernOnly: boolean;
  remedies: TallyRemedy[];
};

export type CountSymptom = {
  id: string;
  text: string;
  weight: number;
  proving: boolean;
  rubrics: CountRubric[];
};

export type CaseTotal = {
  remedy: string;
  covered: number;
  of: number;
  sum: number;
  weighted: number;
};

/** Kent-style total: one grade per symptom (the highest), then coverage, then the grade sum. */
export function countCase(symptoms: CountSymptom[]): { totals: CaseTotal[]; totalsWithProvings: CaseTotal[] } {
  return {
    totals: totalsFor(symptoms.filter((symptom) => !symptom.proving), symptoms.filter((symptom) => !symptom.proving).length),
    totalsWithProvings: totalsFor(symptoms, symptoms.length),
  };
}

function totalsFor(symptoms: CountSymptom[], of: number): CaseTotal[] {
  const grades = new Map<string, { covered: number; sum: number; weighted: number }>();
  for (const symptom of symptoms) {
    const best = new Map<string, number>();
    for (const rubric of symptom.rubrics) {
      for (const remedy of rubric.remedies) {
        if (remedy.oppositePath) continue;
        const current = best.get(remedy.abbrev) ?? 0;
        if (remedy.grade > current) best.set(remedy.abbrev, remedy.grade);
      }
    }
    best.forEach((grade, abbrev) => {
      const row = grades.get(abbrev) ?? { covered: 0, sum: 0, weighted: 0 };
      row.covered += 1;
      row.sum += grade;
      row.weighted += grade * symptom.weight;
      grades.set(abbrev, row);
    });
  }
  const totals: CaseTotal[] = [];
  grades.forEach((row, remedy) => {
    totals.push({ remedy, covered: row.covered, of, sum: row.sum, weighted: row.weighted });
  });
  totals.sort((left, right) => right.covered - left.covered || right.sum - left.sum || left.remedy.localeCompare(right.remedy));
  return totals;
}

export function sumRemedies(rows: TallyRow[]): RemedyTotal[] {
  const totals = new Map<number, RemedyTotal>();
  for (const row of rows) {
    if (row.matchType === "none") continue;
    const multiplier = MATCH_WEIGHT[row.matchType];
    for (const remedy of row.remedies) {
      if (remedy.oppositePath || isProving(row, remedy.id)) continue;
      const points = round(row.weight * multiplier * remedy.grade);
      const current = totals.get(remedy.id) ?? { id: remedy.id, abbrev: remedy.abbrev, name: remedy.name, total: 0 };
      current.total = round(current.total + points);
      totals.set(remedy.id, current);
    }
  }
  return Array.from(totals.values()).sort((left, right) => right.total - left.total || left.abbrev.localeCompare(right.abbrev));
}

export function renderRepertorization(rows: TallyRow[], totals: RemedyTotal[]): string {
  const lines: string[] = ["**Реперторизация**", "Publicum. Степени из базы, подсчёт сделан программой."];
  let symptom = "";
  for (const row of rows) {
    if (row.symptom !== symptom) {
      symptom = row.symptom;
      lines.push("");
      lines.push(`Симптом: ${row.symptom} (вес ${row.weight}${row.isNew ? ", новый после назначения" : ""})`);
    }
    if (row.matchType === "none" || !row.path) {
      lines.push("Рубрика не выбрана.");
      lines.push(`Смотрели главы и ветки: ${listed(row.branches)}`);
      lines.push(`Слова запроса: ${listed(row.queries)}`);
      continue;
    }
    const weight = MATCH_WEIGHT[row.matchType];
    lines.push(`- ${row.path} — ${MATCH_LABEL[row.matchType]}, множитель ${formatPoints(weight)}`);
    const own = row.remedies.filter((remedy) => !remedy.oppositePath);
    const rolledUp = row.remedies.filter((remedy) => remedy.oppositePath);
    if (own.length === 0 && rolledUp.length === 0) {
      lines.push("  Препаратов в рубрике нет.");
    } else if (own.length > 0) {
      lines.push(`  ${own.map((remedy) => remedyMark(row, remedy)).join(", ")}`);
    }
    if (rolledUp.length > 0) {
      lines.push(`  Из противоположной подрубрики, в сумму не входят: ${rolledUp.map((remedy) => `${remedy.abbrev} ${remedy.grade} (${remedy.oppositePath})`).join(", ")}`);
    }
    if (row.lookedAt.length > 0) {
      lines.push(`  Смотрели ещё: ${row.lookedAt.join("; ")}`);
    }
  }
  lines.push("");
  lines.push("**Сумма**");
  if (totals.length === 0) {
    lines.push("Суммировать нечего.");
  } else {
    for (const total of totals.slice(0, 15)) {
      lines.push(`- ${total.abbrev} ${formatPoints(total.total)}`);
    }
  }
  lines.push("Новый симптом, в чьей рубрике есть уже назначенный препарат, в сумму по этому препарату не входит: возможный прувинг.");
  return lines.join("\n");
}

function remedyMark(row: TallyRow, remedy: TallyRemedy): string {
  const base = `${remedy.abbrev} ${remedy.grade}`;
  return isProving(row, remedy.id) ? `${base} (возможный прувинг, из суммы исключён)` : base;
}

function isProving(row: TallyRow, remedyId: number): boolean {
  return row.isNew && row.provingRemedyId != null && row.provingRemedyId === remedyId;
}

function listed(values: string[]): string {
  return values.length > 0 ? values.join("; ") : "нет";
}

function round(value: number): number {
  return Math.round(value * 10) / 10;
}

function formatPoints(value: number): string {
  const rounded = round(value);
  return Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(1).replace(".", ",");
}
