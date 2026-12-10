import type {
  QuestionnaireInstanceData,
  QuestionnaireNode,
  QuestionnaireTemplateStructure,
} from "@shared/questionnaireTypes";

/** Hesitation tokens removed from voice messages and calls, with a neighboring comma. */
export const FILLER_TOKEN_PATTERNS = [
  "а(?:-а)+",
  "э(?:-э)+",
  "м(?:-м)+",
  "эм(?:-м+)+",
  "эм+",
  "м{3,}",
  "хм+",
] as const;

/** Backchannel words. A turn made only of these is dropped, except «да»/«нет» answering a question. */
export const BACKCHANNEL_WORDS = [
  "угу",
  "ага",
  "ммм",
  "так",
  "понятно",
  "хорошо",
  "да",
  "да-да",
  "ой",
  "ну",
  "а",
] as const;

const BACKCHANNEL_SET = new Set<string>(BACKCHANNEL_WORDS);
const FILLER_SOURCE = FILLER_TOKEN_PATTERNS.join("|");
const NOT_WORD = "[^A-Za-z0-9А-Яа-яЁё_]";
const FILLER_RE = new RegExp(
  `(^|${NOT_WORD})([ \\t]*,[ \\t]*|[ \\t]*)(?:${FILLER_SOURCE})(?=$|${NOT_WORD})([ \\t]*,)?`,
  "gi"
);

const MONTHS_NOMINATIVE = [
  "январь",
  "февраль",
  "март",
  "апрель",
  "май",
  "июнь",
  "июль",
  "август",
  "сентябрь",
  "октябрь",
  "ноябрь",
  "декабрь",
];

export const PATIENT_INVITE_WELCOME_MESSAGE = [
  "Здравствуйте! Спасибо, что обратились.",
  "",
  "**Как проходит консультация:**",
  "1. Вы заполняете анкету, которую я пришлю следующим сообщением. Отвечайте своими словами, как вам удобно. Любые мелочи могут оказаться важными.",
  "2. Я изучаю ваши ответы и, если нужно, задаю уточняющие вопросы здесь, в чате или мы договоримся о времени созвона.",
  "",
  "**Важно:**",
  "• Всё, что вы расскажете, остаётся конфиденциальным. Заполняя анкету, вы соглашаетесь на обработку ваших персональных данных для проведения консультации.",
  "",
  "Если что-то в анкете непонятно, пропустите вопрос или напишите мне. Буду ждать ваших ответов!",
].join("\n");

export type SpeechRole = "patient" | "homeopath";

export type V2Piece = {
  id: string;
  at: Date;
  role: SpeechRole;
  replyToId?: string | null;
  quote?: string | null;
} & (
  | { kind: "text"; text: string }
  | { kind: "questionnaire"; text: string }
  | { kind: "analysis"; text: string }
  | { kind: "prescription"; text: string }
  | { kind: "consilium"; text: string }
  | { kind: "voice"; transcript: string }
  | { kind: "call"; minutes: number | null; transcript: string | null }
);

export function formatCaseDate(date: Date): string {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Europe/Moscow",
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
  }).formatToParts(date);
  const get = (type: Intl.DateTimeFormatPartTypes) => parts.find((part) => part.type === type)?.value ?? "";
  return `${get("day")}.${get("month")}.${get("year")}`;
}

export function isOmittedChatText(text: string): boolean {
  const trimmed = text.replace(/\r\n/g, "\n").trim();
  return (
    trimmed === "Приглашение отправлено" ||
    trimmed === "Приглашение принято" ||
    trimmed === PATIENT_INVITE_WELCOME_MESSAGE
  );
}

/** Drop leading spaces and empty lines. Keep wording, list markers, and inner spaces. */
export function normalizeBlock(text: string): string {
  return text
    .replace(/\r\n/g, "\n")
    .split("\n")
    .map((line) => line.replace(/^[ \t]+/, ""))
    .filter((line) => line.trim().length > 0)
    .join("\n");
}

export function formatQuestionLabel(label: string): string {
  const trimmed = label.trim();
  if (!trimmed) return "?";
  if (trimmed.endsWith("?")) return trimmed;
  return `${trimmed.replace(/[.:\s]+$/, "")}?`;
}

export function shortQuote(text: string): string {
  const flat = text.replace(/\s+/g, " ").trim();
  if (flat.length <= 60) return flat;
  return `${flat.slice(0, 60)}…`;
}

export function stripFillers(text: string): string {
  const replaced = text.replace(
    FILLER_RE,
    (_full, boundary: string, before: string, after: string | undefined) => {
      const earlierComma = boundary === "," || before.includes(",");
      const laterComma = (after ?? "").includes(",");
      if (earlierComma && laterComma) {
        if (boundary && boundary !== "," && boundary !== " " && boundary !== "\t") return `${boundary}, `;
        return ", ";
      }
      if (!boundary || boundary === "," || boundary === " " || boundary === "\t") {
        return boundary === " " || boundary === "\t" ? " " : "";
      }
      return `${boundary} `;
    }
  );
  return replaced.replace(/[ \t]{2,}/g, " ").replace(/^[ \t]+/, "").replace(/[ \t]+$/, "");
}

function speechWord(token: string): string {
  return token
    .toLowerCase()
    .replace(/^[«"'(]+/, "")
    .replace(/[»"').!?,…:;]+$/, "");
}

function stripLeadingBackchannels(text: string): string {
  let rest = text.trim();
  while (rest) {
    const match = /^(.+?[.!?…])(?:\s+|$)/.exec(rest);
    if (!match) break;
    const words = match[1].split(/[\s,]+/).map(speechWord).filter(Boolean);
    if (words.length === 0 || !words.every((word) => BACKCHANNEL_SET.has(word))) break;
    rest = rest.slice(match[0].length).trim();
  }
  return rest;
}

export function shouldDropUtterance(text: string, previousOtherIsQuestion: boolean): boolean {
  const trimmed = text.trim();
  if (!trimmed) return true;
  const words = trimmed.split(/\s+/).map(speechWord).filter(Boolean);
  if (words.length === 0) return true;
  const answerToQuestion =
    previousOtherIsQuestion && words.length === 1 && (words[0] === "да" || words[0] === "нет");
  if (answerToQuestion) return false;
  if (words.every((word) => BACKCHANNEL_SET.has(word))) return true;
  if (words.length === 1 && !trimmed.endsWith("?") && !previousOtherIsQuestion) return true;
  return false;
}

export function cleanUtterance(text: string, previousOtherIsQuestion: boolean): string | null {
  const flat = stripLeadingBackchannels(stripFillers(text.replace(/\s*\n\s*/g, " ").trim()));
  if (shouldDropUtterance(flat, previousOtherIsQuestion)) return null;
  return flat;
}

export function stripVoiceBoilerplate(transcript: string): string {
  return transcript
    .replace(/^\uFEFF/, "")
    .trim()
    .replace(/^Автор не указан:\s*/, "")
    .replace(/\n*Конец голосового сообщения\.{3}\s*$/, "")
    .trim();
}

const CALL_LINE = /^\[(\d{2}):(\d{2}):(\d{2})\]\s*(Гомеопат|Пациент):\s*(.*)$/;

export function parseCallTranscript(transcript: string): Array<{ role: SpeechRole; text: string }> {
  const lines: Array<{ role: SpeechRole; text: string }> = [];
  for (const raw of transcript.split(/\r?\n/)) {
    const trimmed = raw.trim();
    if (!trimmed || /^Конец созвона/.test(trimmed)) continue;
    const match = CALL_LINE.exec(trimmed);
    if (match) {
      lines.push({
        role: match[4] === "Пациент" ? "patient" : "homeopath",
        text: match[5],
      });
      continue;
    }
    const last = lines[lines.length - 1];
    if (last) last.text = `${last.text} ${trimmed}`;
  }
  return lines;
}

export function cleanCallLines(
  lines: Array<{ role: SpeechRole; text: string }>
): Array<{ role: SpeechRole; text: string }> {
  const prepared = lines.map((line) => ({
    role: line.role,
    text: stripLeadingBackchannels(stripFillers(line.text.replace(/\s*\n\s*/g, " ").trim())),
  }));
  const kept: Array<{ role: SpeechRole; text: string }> = [];
  for (let index = 0; index < prepared.length; index += 1) {
    const line = prepared[index];
    let previousOther = "";
    for (let cursor = index - 1; cursor >= 0; cursor -= 1) {
      if (prepared[cursor].role !== line.role && prepared[cursor].text.trim()) {
        previousOther = prepared[cursor].text;
        break;
      }
    }
    if (shouldDropUtterance(line.text, previousOther.trim().endsWith("?"))) continue;
    kept.push(line);
  }
  const merged: Array<{ role: SpeechRole; text: string }> = [];
  for (const line of kept) {
    const last = merged[merged.length - 1];
    if (last && last.role === line.role) {
      last.text = `${last.text} ${line.text}`.replace(/ {2,}/g, " ").trim();
    } else {
      merged.push({ ...line });
    }
  }
  return merged;
}

/** Consilium body is copied as stored: bold markers, list indents and blank lines stay. */
export function prepareConsiliumText(text: string): string {
  return text.replace(/\r\n/g, "\n").replace(/^\n+/, "").replace(/\n+$/, "");
}

export function prepareAnalysisText(text: string): string {
  const body = normalizeBlock(text.replace(/^\s*Анализ фото\s*$/gim, ""));
  return `Анализ фото:\n${body}\nКонец анализа`;
}

function roleMark(role: SpeechRole): "П" | "Г" {
  return role === "patient" ? "П" : "Г";
}

function renderTextBlock(role: SpeechRole, text: string, quote: string | null): string {
  const lines = normalizeBlock(text).split("\n").filter(Boolean);
  if (lines.length === 0) return "";
  const mark = roleMark(role);
  const head = quote ? `${mark} (на «${quote}»): ${lines[0]}` : `${mark}: ${lines[0]}`;
  return [head, ...lines.slice(1)].join("\n");
}

function renderCall(minutes: number | null, transcript: string | null): { text: string; last: Partial<Record<SpeechRole, string>> } {
  const head = minutes == null ? "СОЗВОН" : `СОЗВОН (${minutes} мин)`;
  if (!transcript?.trim()) {
    return { text: `${head}\nТранскрипт ещё не готов\n— конец созвона —`, last: {} };
  }
  const cleaned = cleanCallLines(parseCallTranscript(transcript));
  if (cleaned.length === 0 && /Транскрипт ещё не готов/.test(transcript)) {
    return { text: `${head}\nТранскрипт ещё не готов\n— конец созвона —`, last: {} };
  }
  const last: Partial<Record<SpeechRole, string>> = {};
  const body = cleaned.map((line) => {
    last[line.role] = line.text;
    return `${roleMark(line.role)}: ${line.text}`;
  });
  return { text: [head, ...body, "— конец созвона —"].join("\n"), last };
}

function profileLine(data: QuestionnaireInstanceData): string {
  const profile = data.patientProfile;
  const parts: string[] = [];
  const firstName = profile.firstName.trim();
  if (firstName) parts.push(firstName);
  if (profile.gender === "male") parts.push("мужской");
  else if (profile.gender === "female") parts.push("женский");
  else if (profile.gender === "other") parts.push("другой");
  const month = profile.birthMonth != null ? MONTHS_NOMINATIVE[profile.birthMonth - 1] : "";
  const year = profile.birthYear != null ? String(profile.birthYear) : "";
  if (month && year) parts.push(`${month} ${year}`);
  else if (month) parts.push(month);
  else if (year) parts.push(year);
  if (profile.height != null && Number.isFinite(profile.height)) parts.push(`рост ${profile.height}`);
  if (profile.weight != null && Number.isFinite(profile.weight)) parts.push(`вес ${profile.weight}`);
  return parts.join(", ");
}

function pushHeading(lines: string[], marks: string, title: string) {
  if (marks === "###" && lines.length > 0 && lines[lines.length - 1] !== "") lines.push("");
  lines.push(`${marks} ${title}`);
}

function renderNodes(
  nodes: QuestionnaireNode[],
  sections: QuestionnaireInstanceData["sections"],
  depth: number,
  lines: string[]
) {
  for (const node of nodes) {
    const entries = (sections[node.id] ?? []).filter((entry) => entry.description.trim());
    const childStart = lines.length;
    if (node.children?.length) renderNodes(node.children, sections, depth + 1, lines);
    const childLines = lines.splice(childStart);
    if (entries.length === 0 && childLines.length === 0) continue;
    const marks = "#".repeat(Math.min(depth + 2, 6));
    pushHeading(lines, marks, node.title);
    const tagById = new Map((node.tags ?? []).map((tag) => [tag.id, tag.label]));
    for (const entry of entries) {
      const answer = normalizeBlock(entry.description);
      if (!answer) continue;
      lines.push(formatQuestionLabel(tagById.get(entry.tagKey) ?? entry.tagKey));
      lines.push(...answer.split("\n"));
    }
    if (childLines.length === 0) continue;
    if (childLines[0]?.startsWith("### ") && lines[lines.length - 1] !== "") lines.push("");
    lines.push(...childLines);
  }
}

export function renderQuestionnaireV2(
  templateName: string,
  structure: QuestionnaireTemplateStructure | null,
  data: QuestionnaireInstanceData | null,
  at: Date
): string {
  const lines = [`АНКЕТА «${templateName}» (${formatCaseDate(at)})`];
  if (!structure || !data) {
    lines.push("Нет заполненных полей");
    return lines.join("\n");
  }
  const profile = profileLine(data);
  if (profile) lines.push(profile);
  renderNodes(structure.root, data.sections, 1, lines);
  const notes = data.homeopathNotes?.trim();
  if (notes) {
    if (lines[lines.length - 1] !== "") lines.push("");
    lines.push("### Заметки гомеопата");
    lines.push(...normalizeBlock(notes).split("\n"));
  }
  if (lines.length === 1) lines.push("Нет заполненных полей");
  return lines.join("\n");
}

function utteranceOf(piece: V2Piece, rendered: string): string {
  if (piece.kind === "text") return normalizeBlock(piece.text);
  if (piece.kind === "voice") return rendered.replace(/^[ПГ] — голосовое:\s*/, "");
  if (piece.kind === "analysis" || piece.kind === "prescription" || piece.kind === "consilium" || piece.kind === "questionnaire") {
    return rendered;
  }
  return rendered;
}

export function renderExportV2(pieces: V2Piece[], exportedAt: Date): string {
  const lines = [`Экспорт: ${formatCaseDate(exportedAt)}`, "Легенда: П — пациент, Г — гомеопат."];
  const lastId: Record<SpeechRole, string | null> = { patient: null, homeopath: null };
  const lastUtterance: Record<SpeechRole, string> = { patient: "", homeopath: "" };
  let currentDay = "";

  for (const piece of pieces) {
    const day = formatCaseDate(piece.at);
    const other: SpeechRole = piece.role === "patient" ? "homeopath" : "patient";
    const previousOtherIsQuestion = lastUtterance[other].trim().endsWith("?");
    let block = "";
    let callLast: Partial<Record<SpeechRole, string>> | null = null;

    if (piece.kind === "text") {
      const showQuote = Boolean(piece.quote?.trim()) && piece.replyToId !== lastId[other];
      block = renderTextBlock(piece.role, piece.text, showQuote ? shortQuote(piece.quote ?? "") : null);
    } else if (piece.kind === "questionnaire") {
      block = piece.text.trim();
    } else if (piece.kind === "analysis") {
      block = prepareAnalysisText(piece.text);
    } else if (piece.kind === "prescription") {
      const body = normalizeBlock(piece.text);
      if (!body) continue;
      const [first, ...rest] = body.split("\n");
      block = [`Г — НАЗНАЧЕНИЕ: ${first}`, ...rest].join("\n");
    } else if (piece.kind === "consilium") {
      const body = prepareConsiliumText(piece.text);
      if (!body) continue;
      block = `Г — AI КОНСИЛИУМ:\n${body}\n— конец консилиума —`;
    } else if (piece.kind === "voice") {
      const cleaned = cleanUtterance(stripVoiceBoilerplate(piece.transcript), previousOtherIsQuestion);
      if (!cleaned) continue;
      block = `${roleMark(piece.role)} — голосовое: ${cleaned}`;
    } else if (piece.kind === "call") {
      const rendered = renderCall(piece.minutes, piece.transcript);
      block = rendered.text;
      callLast = rendered.last;
    }

    if (!block.trim()) continue;
    if (day !== currentDay) {
      lines.push("", `— ${day} —`);
      currentDay = day;
    }
    lines.push(...block.split("\n"));
    lastId[piece.role] = piece.id;
    if (callLast) {
      if (callLast.patient) lastUtterance.patient = callLast.patient;
      if (callLast.homeopath) lastUtterance.homeopath = callLast.homeopath;
    } else {
      lastUtterance[piece.role] = utteranceOf(piece, block);
    }
  }

  return `${collapseExtraBlanks(lines.join("\n")).trimEnd()}\n`;
}

function collapseExtraBlanks(text: string): string {
  const marker = /Г — AI КОНСИЛИУМ:\n[\s\S]*?\n— конец консилиума —/g;
  let result = "";
  let last = 0;
  let match: RegExpExecArray | null;
  while ((match = marker.exec(text))) {
    result += text.slice(last, match.index).replace(/\n{3,}/g, "\n\n");
    result += match[0];
    last = match.index + match[0].length;
  }
  return result + text.slice(last).replace(/\n{3,}/g, "\n\n");
}
