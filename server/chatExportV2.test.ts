import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { QuestionnaireInstanceData, QuestionnaireTemplateStructure } from "@shared/questionnaireTypes";
import {
  cleanCallLines,
  cleanUtterance,
  formatQuestionLabel,
  prepareAnalysisText,
  prepareConsiliumText,
  renderExportV2,
  renderQuestionnaireV2,
  stripFillers,
  type V2Piece,
} from "./chatExportV2";

const at = new Date("2026-11-23T17:08:00+03:00");

describe("speech cleanup", () => {
  it("removes hesitation tokens and a neighboring comma", () => {
    const input =
      "Добрый день, Евгения. А-а, менструация. Получается, что я как бы м-м-м Больше кровила. Э-э-э, тогда. гулять, а-а, сказал. И-и хммм";
    assert.equal(
      stripFillers(input),
      "Добрый день, Евгения. менструация. Получается, что я как бы Больше кровила. тогда. гулять, сказал. И-и"
    );
  });

  it("drops leading backchannels and keeps the question", () => {
    assert.equal(
      cleanUtterance("Угу. Угу. А скажите, плакать не хочется?", false),
      "А скажите, плакать не хочется?"
    );
  });

  it("drops a one-word turn unless it answers a question", () => {
    assert.equal(cleanUtterance("Пока.", false), null);
    assert.equal(cleanUtterance("Нет.", false), null);
    assert.equal(cleanUtterance("Нет.", true), "Нет.");
    assert.equal(cleanUtterance("Да", true), "Да");
    assert.equal(cleanUtterance("Угу.", true), null);
  });

  it("merges call turns split by a dropped backchannel", () => {
    const lines = cleanCallLines([
      { role: "patient", text: "Первая часть жалобы." },
      { role: "homeopath", text: "Угу." },
      { role: "patient", text: "И вторая часть." },
      { role: "homeopath", text: "Оля?" },
      { role: "homeopath", text: "Ольга, слышно меня?" },
      { role: "patient", text: "Ой." },
    ]);
    assert.deepEqual(lines, [
      { role: "patient", text: "Первая часть жалобы. И вторая часть." },
      { role: "homeopath", text: "Оля? Ольга, слышно меня?" },
    ]);
  });
});

describe("case text", () => {
  it("formats questionnaire questions and keeps heading text", () => {
    const structure: QuestionnaireTemplateStructure = {
      root: [
        {
          id: "general",
          title: "Общие сведения",
          children: [
            {
              id: "work",
              title: "Род занятий",
              tags: [{ id: "study", label: "Учеба" }],
            },
          ],
        },
        {
          id: "women",
          title: "Женская половая сфера (заполняют женщины)",
          children: [
            {
              id: "cycle",
              title: "Менструальный цикл (если есть менструации)",
              tags: [{ id: "age", label: "Возраст первой менструации." }],
            },
          ],
        },
      ],
    };
    const data: QuestionnaireInstanceData = {
      patientProfile: {
        firstName: "Ольга",
        lastName: "Иванова",
        birthMonth: 10,
        birthYear: 1983,
        gender: "female",
        height: 160,
        weight: 70,
        city: "Берлин",
      },
      sections: {
        work: [{ tagKey: "study", description: "учусь\n\nпо вечерам" }],
        cycle: [{ tagKey: "age", description: "13 л" }],
      },
      homeopathNotes: "Температуры не бывает.",
      flaggedTagKeys: [],
      flaggedNodeIds: [],
    };
    const text = renderQuestionnaireV2("Первичный гомеопатический опросник", structure, data, at);
    assert.match(text, /^АНКЕТА «Первичный гомеопатический опросник» \(23\.11\.2026\)\nОльга, женский, октябрь 1983, рост 160, вес 70\n\n### Общие сведения\n#### Род занятий\nУчеба\?\nучусь\nпо вечерам/);
    assert.match(text, /### Женская половая сфера \(заполняют женщины\)\n#### Менструальный цикл \(если есть менструации\)\nВозраст первой менструации\?\n13 л/);
    assert.match(text, /\n\n### Заметки гомеопата\nТемпературы не бывает\.$/);
    assert.equal(text.includes("Конец анкеты"), false);
    assert.equal(text.includes("Вопрос:"), false);
    assert.equal(text.includes("Иванова"), false);
    assert.equal(formatQuestionLabel("Как вы спите?"), "Как вы спите?");
  });

  it("prints photo analysis as stored and copies consilium text", () => {
    assert.equal(
      prepareAnalysisText("- Объект: язык.\n- Налёт.\n"),
      "Анализ фото:\n- Объект: язык.\n- Налёт.\nКонец анализа"
    );
    const body = "**Оценка реакции**\n- Реакция пациента:\n  - Улучшение\n  - Псора: зябкость";
    assert.equal(prepareConsiliumText(body), body);
    const markdown = renderExportV2(
      [{ kind: "consilium", id: "c", at, role: "homeopath", text: body }],
      at
    );
    assert.match(
      markdown,
      /Г — AI КОНСИЛИУМ:\n\*\*Оценка реакции\*\*\n- Реакция пациента:\n  - Улучшение\n  - Псора: зябкость\n— конец консилиума —/
    );
  });

  it("groups a day without blank lines and shortens an earlier quote", () => {
    const pieces: V2Piece[] = [
      { kind: "text", id: "q1", at, role: "homeopath", text: "вы написали про то, что папа заразил маму ЗППП, не припомните, это было до Вашего рождения или после?" },
      { kind: "text", id: "q2", at, role: "homeopath", text: "Отец умер уже после мамы?" },
      { kind: "text", id: "q3", at, role: "homeopath", text: "еще вопрос - как Вы относитесь к луку?" },
      {
        kind: "text",
        id: "a1",
        at,
        role: "patient",
        replyToId: "q1",
        quote: "вы написали про то, что папа заразил маму ЗППП, не припомните, это было до Вашего рождения или после?",
        text: "Это было после",
      },
      {
        kind: "text",
        id: "a3",
        at,
        role: "patient",
        replyToId: "q3",
        quote: "еще вопрос - как Вы относитесь к луку?",
        text: "Я очень люблю лук",
      },
      {
        kind: "analysis",
        id: "photo",
        at,
        role: "homeopath",
        text: "- Объект: язык, дорсальная поверхность.\n- Налёт беловато-серый.",
      },
    ];
    const markdown = renderExportV2(pieces, new Date("2026-12-09T16:13:00+03:00"));
    assert.match(markdown, /^Экспорт: 09\.12\.2026\nЛегенда: П — пациент, Г — гомеопат\.\n\n— 23\.11\.2026 —\n/);
    assert.match(markdown, /П \(на «вы написали про то, что папа заразил маму ЗППП, не припомнит…»\): Это было после/);
    assert.match(markdown, /П: Я очень люблю лук/);
    assert.equal(markdown.includes("П (на «еще вопрос"), false);
    assert.match(markdown, /Анализ фото:\n- Объект: язык, дорсальная поверхность\.\n- Налёт беловато-серый\.\nКонец анализа/);
    assert.equal(markdown.includes("\n\n\n"), false);
    const day = markdown.split("— 23.11.2026 —\n")[1] ?? "";
    assert.equal(day.includes("\n\n"), false);
  });
});
