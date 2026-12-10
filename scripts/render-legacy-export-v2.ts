/**
 * Turn a v1 chat export (the "Материалы случая" block) into v2 text.
 * Usage: npx tsx scripts/render-legacy-export-v2.ts "/path/to/export.txt" [out.txt]
 */
import { readFileSync, writeFileSync } from "node:fs";
import {
  formatCaseDate,
  formatQuestionLabel,
  isOmittedChatText,
  normalizeBlock,
  renderExportV2,
  type SpeechRole,
  type V2Piece,
} from "../server/chatExportV2";

const MONTHS: Record<string, number> = {
  января: 1,
  февраля: 2,
  марта: 3,
  апреля: 4,
  мая: 5,
  июня: 6,
  июля: 7,
  августа: 8,
  сентября: 9,
  октября: 10,
  ноября: 11,
  декабря: 12,
};

const HEADER =
  /^(\d{1,2}) (января|февраля|марта|апреля|мая|июня|июля|августа|сентября|октября|ноября|декабря) (\d{4}), (\d{2}):(\d{2}) — (.+)$/u;

const PROFILE_KEYS = new Set([
  "Фамилия",
  "Имя",
  "Месяц рождения",
  "Год рождения",
  "Пол",
  "Рост",
  "Вес",
  "Город",
]);

function moscowDate(day: number, month: number, year: number, hour = 12, minute = 0): Date {
  const pad = (value: number) => String(value).padStart(2, "0");
  return new Date(`${year}-${pad(month)}-${pad(day)}T${pad(hour)}:${pad(minute)}:00+03:00`);
}

function legacyQuestionnaire(body: string, at: Date): string {
  const lines = body.split("\n");
  let index = 0;
  while (index < lines.length && !lines[index].trim()) index += 1;
  const titleMatch = /^Анкета «([\s\S]*)»\s*$/u.exec(lines[index]?.trim() ?? "");
  const title = titleMatch?.[1] ?? "Анкета";
  index += 1;
  const out = [`АНКЕТА «${title}» (${formatCaseDate(at)})`];
  const profile = new Map<string, string>();

  const readAnswer = (): string => {
    while (index < lines.length && !lines[index].trim()) index += 1;
    if (!lines[index]?.startsWith("Ответ:")) return "";
    const answer = [lines[index].slice("Ответ:".length).replace(/^[ \t]+/, "")];
    index += 1;
    while (index < lines.length) {
      const current = lines[index];
      if (!current.trim()) {
        index += 1;
        continue;
      }
      if (
        current.startsWith("Вопрос:") ||
        current.startsWith("#") ||
        current.trim() === "Заметки гомеопата" ||
        current.trim() === "Конец анкеты..."
      ) {
        break;
      }
      answer.push(current.replace(/^[ \t]+/, ""));
      index += 1;
    }
    return normalizeBlock(answer.join("\n"));
  };

  while (index < lines.length) {
    while (index < lines.length && !lines[index].trim()) index += 1;
    if (index >= lines.length) break;
    const line = lines[index];
    if (line.startsWith("#") || line.trim() === "Заметки гомеопата" || line.trim() === "Конец анкеты...") break;
    if (!line.startsWith("Вопрос:")) {
      index += 1;
      continue;
    }
    const label = line.slice("Вопрос:".length).trim();
    index += 1;
    const answer = readAnswer();
    if (PROFILE_KEYS.has(label)) profile.set(label, answer);
    else if (answer) {
      out.push(formatQuestionLabel(label));
      out.push(...answer.split("\n"));
    }
  }

  const parts: string[] = [];
  const name = profile.get("Имя")?.trim();
  if (name) parts.push(name);
  const gender = profile.get("Пол")?.trim();
  if (gender) parts.push(gender.toLowerCase());
  const month = profile.get("Месяц рождения")?.trim();
  const year = profile.get("Год рождения")?.trim();
  if (month && year) parts.push(`${month} ${year}`);
  else if (month) parts.push(month);
  else if (year) parts.push(year);
  const height = profile.get("Рост")?.trim();
  const weight = profile.get("Вес")?.trim();
  if (height) parts.push(height.toLowerCase().startsWith("рост") ? height : `рост ${height}`);
  if (weight) parts.push(weight.toLowerCase().startsWith("вес") ? weight : `вес ${weight}`);
  if (parts.length) out.splice(1, 0, parts.join(", "));

  while (index < lines.length) {
    while (index < lines.length && !lines[index].trim()) index += 1;
    if (index >= lines.length) break;
    const line = lines[index].trim();
    if (line === "Конец анкеты...") break;
    if (line === "Заметки гомеопата") {
      index += 1;
      const notes: string[] = [];
      while (index < lines.length && lines[index].trim() !== "Конец анкеты...") {
        if (lines[index].trim()) notes.push(lines[index].replace(/^[ \t]+/, ""));
        index += 1;
      }
      if (notes.length) {
        if (out[out.length - 1] !== "") out.push("");
        out.push("### Заметки гомеопата");
        out.push(...normalizeBlock(notes.join("\n")).split("\n"));
      }
      break;
    }
    if (line.startsWith("#")) {
      if (/^### [^#]/u.test(line) && out[out.length - 1] !== "") out.push("");
      out.push(line);
      index += 1;
      continue;
    }
    if (line.startsWith("Вопрос:")) {
      const label = line.slice("Вопрос:".length).trim();
      index += 1;
      const answer = readAnswer();
      if (!answer) continue;
      out.push(formatQuestionLabel(label));
      out.push(...answer.split("\n"));
      continue;
    }
    index += 1;
  }

  return out.join("\n");
}

type RawBlock = {
  at: Date;
  role: SpeechRole;
  kind: "text" | "analysis" | "prescription" | "consilium" | "voice" | "call" | "questionnaire" | "photo" | "skip";
  text: string;
  quote: string | null;
  minutes: number | null;
};

function parseReply(body: string): { quote: string | null; text: string } {
  const lines = body.split("\n");
  if (!lines[0]?.startsWith("В ответ на ")) return { quote: null, text: body };
  const quote: string[] = [];
  let index = 1;
  while (index < lines.length && lines[index].startsWith("> ")) {
    quote.push(lines[index].slice(2));
    index += 1;
  }
  while (index < lines.length && !lines[index].trim()) index += 1;
  return { quote: quote.join(" ").trim() || null, text: lines.slice(index).join("\n") };
}

function isPhotoOnly(text: string): boolean {
  const trimmed = text.trim();
  return trimmed === "Фото" || trimmed === "Фото недоступно" || /^!\[[^\]]*\]\([^)]*\)\s*$/u.test(trimmed);
}

function parseMaterials(source: string): { exportedAt: Date; blocks: RawBlock[] } {
  const start = source.indexOf("Материалы случая:");
  const materials = start >= 0 ? source.slice(start) : source;
  const lines = materials.split(/\r?\n/);
  let exportedAt = new Date();
  const exportLine = lines.find((line) => line.startsWith("Экспорт:"));
  const exportMatch = exportLine
    ? /^Экспорт:\s*(\d{1,2}) (января|февраля|марта|апреля|мая|июня|июля|августа|сентября|октября|ноября|декабря) (\d{4})/u.exec(exportLine.trim())
    : null;
  if (exportMatch) exportedAt = moscowDate(Number(exportMatch[1]), MONTHS[exportMatch[2]], Number(exportMatch[3]));

  const headers: Array<{ index: number; at: Date; rest: string }> = [];
  lines.forEach((line, index) => {
    const match = HEADER.exec(line.trim());
    if (!match) return;
    headers.push({
      index,
      at: moscowDate(Number(match[1]), MONTHS[match[2]], Number(match[3]), Number(match[4]), Number(match[5])),
      rest: match[6],
    });
  });

  const blocks: RawBlock[] = headers.map((header, headerIndex) => {
    const next = headers[headerIndex + 1]?.index ?? lines.length;
    const rawTail = lines.slice(header.index + 1, next).join("\n");
    let roleName = header.rest;
    let inline = "";
    if (roleName.startsWith("Пациент") || roleName.startsWith("Гомеопат")) {
      const splitAt = roleName.indexOf(": ");
      if (splitAt >= 0) {
        inline = roleName.slice(splitAt + 2);
        roleName = roleName.slice(0, splitAt);
      }
    }
    const role: SpeechRole = roleName.startsWith("Пациент") ? "patient" : "homeopath";
    const body = (
      inline ? `${inline}\n${rawTail}` : rawTail.replace(/^\n+/u, "")
    ).replace(/\n+$/u, "");
    const base = { at: header.at, role, quote: null, minutes: null as number | null };

    if (roleName.startsWith("Созвон")) {
      const duration = /^Созвон,\s*(\d+):(\d{2})/u.exec(roleName);
      return { ...base, kind: "call" as const, text: body, minutes: duration ? Number(duration[1]) : null };
    }
    if (roleName.startsWith("Голосовое")) {
      return { ...base, role: "patient" as const, kind: "voice" as const, text: body };
    }
    if (body.trim() === "Сообщение удалено" || isOmittedChatText(body)) {
      return { ...base, kind: "skip" as const, text: "" };
    }
    if (body.trim().startsWith("Анкета «")) {
      return { ...base, kind: "questionnaire" as const, text: legacyQuestionnaire(body, header.at) };
    }
    const reply = parseReply(body);
    const content = reply.text.trim();
    if (content === "Анализ фото" || content.startsWith("Анализ фото\n")) {
      return { ...base, kind: "analysis" as const, text: content.replace(/^Анализ фото\s*/u, "") };
    }
    if (content === "Назначение" || content.startsWith("Назначение\n")) {
      return { ...base, kind: "prescription" as const, text: content.replace(/^Назначение\s*/u, "") };
    }
    if (content === "AI консилиум" || content.startsWith("AI консилиум\n")) {
      return { ...base, kind: "consilium" as const, text: content.replace(/^AI консилиум\s*/u, "") };
    }
    if (isPhotoOnly(content)) return { ...base, kind: "photo" as const, text: content };
    let text = reply.text;
    if (text.trim() === "Follow Up" || text.startsWith("Follow Up\n")) text = text.replace(/^Follow Up\s*/u, "");
    return { ...base, kind: "text" as const, text, quote: reply.quote };
  });

  const kept = blocks.filter((block, index) => {
    if (block.kind === "skip") return false;
    if (block.kind !== "photo") return true;
    return blocks[index + 1]?.kind !== "analysis";
  });
  return { exportedAt, blocks: kept };
}

function visibleText(piece: V2Piece): string {
  if (piece.kind === "text" || piece.kind === "analysis" || piece.kind === "prescription" || piece.kind === "consilium") {
    return piece.text;
  }
  if (piece.kind === "voice") return piece.transcript;
  if (piece.kind === "questionnaire") return piece.text;
  return "";
}

function quoteMatches(quote: string, visible: string): boolean {
  const quoted = quote.replace(/\s+/g, " ").trim().replace(/…$/u, "");
  const source = visible.replace(/\s+/g, " ").trim();
  if (!quoted || !source) return false;
  return source === quoted || source.startsWith(quoted);
}

function toPieces(blocks: RawBlock[]): V2Piece[] {
  const pieces: V2Piece[] = blocks.map((block, index) => {
    const id = `m${index}`;
    if (block.kind === "photo") {
      return { kind: "text", id, at: block.at, role: block.role, text: "[фото без анализа]" };
    }
    if (block.kind === "questionnaire") {
      return { kind: "questionnaire", id, at: block.at, role: block.role, text: block.text };
    }
    if (block.kind === "analysis") return { kind: "analysis", id, at: block.at, role: block.role, text: block.text };
    if (block.kind === "prescription") {
      return { kind: "prescription", id, at: block.at, role: block.role, text: block.text };
    }
    if (block.kind === "consilium") return { kind: "consilium", id, at: block.at, role: block.role, text: block.text };
    if (block.kind === "voice") return { kind: "voice", id, at: block.at, role: block.role, transcript: block.text };
    if (block.kind === "call") {
      return { kind: "call", id, at: block.at, role: block.role, minutes: block.minutes, transcript: block.text };
    }
    return { kind: "text", id, at: block.at, role: block.role, text: block.text, quote: block.quote };
  });

  pieces.forEach((piece, index) => {
    if (piece.kind !== "text" || !piece.quote) return;
    const other: SpeechRole = piece.role === "patient" ? "homeopath" : "patient";
    let replyToId = `missing-${piece.id}`;
    for (let cursor = index - 1; cursor >= 0; cursor -= 1) {
      if (pieces[cursor].role !== other) continue;
      if (quoteMatches(piece.quote, visibleText(pieces[cursor]))) {
        replyToId = pieces[cursor].id;
        break;
      }
    }
    piece.replyToId = replyToId;
  });
  return pieces;
}

function check(markdown: string): string[] {
  const problems: string[] = [];
  const banned = [
    "Вопрос: ",
    "Ответ: ",
    "[00:",
    "Сообщение удалено",
    "Приглашение отправлено",
    "Приглашение принято",
    "Автор не указан",
    "В ответ на",
    "Конец анкеты",
    "Конец голосового сообщения",
    "Конец созвона...",
  ];
  for (const phrase of banned) {
    if (markdown.includes(phrase)) problems.push(`есть «${phrase}»`);
  }
  if (markdown.split("\n").some((line) => line.startsWith("> "))) problems.push("есть цитата >");
  if (markdown.includes("\n\n\n")) problems.push("три пустые строки подряд");
  const days = markdown.split(/\n— \d{2}\.\d{2}\.\d{4} —\n/u).slice(1);
  days.forEach((day, index) => {
    const lines = day.split("\n");
    for (let lineIndex = 0; lineIndex < lines.length; lineIndex += 1) {
      if (lines[lineIndex] !== "") continue;
      const next = lines[lineIndex + 1] ?? "";
      if (!/^### [^#]/u.test(next)) problems.push(`пустая строка внутри дня ${index + 1} перед «${next.slice(0, 40)}»`);
    }
  });
  return problems;
}

const sourcePath = process.argv[2];
if (!sourcePath) {
  console.error("Укажите файл выгрузки v1");
  process.exit(1);
}
const source = readFileSync(sourcePath, "utf8");
const materialsStart = source.indexOf("Материалы случая:");
const before = (materialsStart >= 0 ? source.slice(materialsStart) : source).trim().length;
const parsed = parseMaterials(source);
const markdown = renderExportV2(toPieces(parsed.blocks), parsed.exportedAt);
const outPath = process.argv[3];
if (outPath) writeFileSync(outPath, markdown);
const problems = check(markdown);
console.log(
  JSON.stringify(
    {
      blocks: parsed.blocks.length,
      before,
      after: markdown.trim().length,
      saved: before - markdown.trim().length,
      percent: Math.round((1 - markdown.trim().length / before) * 1000) / 10,
      problems,
    },
    null,
    2
  )
);
