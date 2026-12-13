import { PutObjectCommand } from "@aws-sdk/client-s3";
import { eq } from "drizzle-orm";
import JSZip from "jszip";
import { CONSILIUM_FAILURE_PREFIX, isRetryableConsiliumMessage } from "@shared/messageFormatting";
import { aiConsiliumRequests, type Conversation, type User } from "@shared/schema";
import { buildConversationExport, findMissingTranscripts, type ConversationExportResult } from "./chatExport";
import { db } from "./db";
import { objectStorageClient } from "./replit_integrations/object_storage/objectStorage";
import {
  publishConversationMessage,
  publishConversationMessageEdited,
  type ConversationMessageWithAuthor,
} from "./redis";
import { runRepertoryConsilium } from "./repertory/pipeline";
import { storage } from "./storage";

const PRIMARY_PROMPT = `Ты — опытный гомеопат классической школы (Ганеман, Кент, Геринг), глубоко знающий материи медики, репертории и клиническую практику. Гомеопатическое сообщество просит твоё второе мнение по случаю, перед тем как сделать первое назначение. Назначение будет делать ведущий гомеопат; от тебя — какие препараты рассматривать и почему, и какие вопросы помогут выйти на симиллимум. Учитывай информацию из раздела МЕТОДИКА. 

В материалах: анкета, переписка, описание присланных пациентом фото, транскрипции голосовых сообщений и созвонов. Изучи их подробно и действуй по алгоритму.

МЕТОДИКА
Строго классическая гомеопатия: Органон; материи медики Hering, Allen, Clarke, Boericke, Kent, Phatak; репертории Kent, Synthesis, Complete. Без Шанкарана, Схолтена и проч.

Миазм лежащий на поверхности определяй по:
а) Клиническим проявлениям болезни
б) Семейному анамнезу
в) Психической сути, натуре и характеру конкретного человека
г) Другим признакам (выделения, диатез, хобби человека, вид ногтей).
Если признак не упомянут в материалах, не додумывай; миазм указывай с уровнем уверенности. Выбирай из: Псора, Сикоз, Сифилис, Туберкулиновый, Раковый.

Иерархия симптомов: главный вес — характерным (странным, редким, своеобразным), этиологии, психике, общим с модальностями. Местные — только с полной характеристикой. 
Опирайся только на материалы, ничего не додумывай, отделяй факты от своих интерпретаций.

АЛГОРИТМ

1. Оцени полноту картины. Есть характерные (странные, редкие, своеобразные) симптомы; ясны психика и общие симптомы с модальностями; ведущие жалобы описаны полно (локализация, ощущение, модальности, сопутствующие), по возможности известна этиология; 
2. Если симптомов нет вовсе (только имя, пол, бессодержательный текст) или их недостаточно, чтобы делать даже предварительные назначения — одной фразой скажи, что данных недостаточно, препаратов не предлагай, только задай вопросы, чтобы прояснить картину. (Смотри раздел ВОПРОСЫ)
3. Если данных достаточно, чтобы сделать предположения о 3–5 наиболее вероятных препаратах – то ответь по ФОРМЕ ОТВЕТА. 


ВОПРОСЫ
Симптомов нет — вопросы собирают основу: главная жалоба, этиология, модальности, общие и психические симптомы.  7-10 вопросов.
Симптомы есть но их мало — вопросы собирают основу или достраивают неполные симптом.

Симптомы есть – вопросы различающие препараты. 7-10 вопросов уточняющих.
Приоритет тем: этиология, модальности, сопутствующие, ощущения, психика, общие (термика, жажда, желания и отвращения в еде, сон, потливость). Порядок — по убыванию влияния на выбор препарата.
Открытые, без подсказки ответа, чтобы их можно было задать пациенту дословно. Названия препаратов в сам вопрос не включай.
Каждый вопрос — одна строка, целиком в [[двойных квадратных скобках]], без ** и переносов внутри.
Сразу под вопросом одна короткая строка без скобок и без **: какой ответ говорит в пользу какого препарата. Пиши её, когда вопрос различает уже намеченные препараты. Затем следующий вопрос.

ФОРМА ОТВЕТА 
Вывод какие препараты пробовать в порядке убывания приоритета. Целиком жирным. Затем пустая строка и ответы по пунктам. 
0. Только если видишь признаки состояния, требующего срочной медицинской помощи – сообщи об этом кратко. В противном случае не выводи этот пункт и не упоминай методов негомеопатического лечения.
1. Саммари по иерархии: этиология; психика; общие симптомы и модальности; характерные / странные, редкие, своеобразные; местные с полной характеристикой. 
2. Миазм (псорический, сикотический, сифилитический, туберкулиновый, раковый), лежащий на поверхности и обоснование, почему так считаешь
3. Реперторизация – не только полихресты, но и малые рубрики, и рубрики с малыми препаратами.
Каждую рубрику пиши отдельной строкой в оригинале дублируй на русском. Строка без перевода не считается ответом. Копируй порядок частей с этого образца:
**MIND - ANXIETY - health, about** (Kent) — Психика — тревога — о здоровье
Сначала английское название как в реперториуме, жирным(**). Затем в скобках название реперториума. Затем тире и русский вариант написания. 
Приводи только те рубрики, в существовании которых уверен в количестве не более 10. Под каждой рубрикой не более 20 препаратов в порядке убывания степени. Перечисляй только те препараты в которых уверен.

Препараты форматируй в зависимости от степени: 
4 — SULPH., 3 — SULPH., 2 — sulph., 1 — sulph.
итоговый подсчёт не нужен. 
4. Препараты, которые ты бы рекомендовал: 3–5 по убыванию вероятности. По каждому: почему в списке; что за, что против; какой ключевой симптом его подтвердил бы.
5. Контрольные вопросы, для дифференциации препаратов. Под каждым — кратко, какой ответ в пользу какого препарата.7-10 вопросов.

ОФОРМЛЕНИЕ
Русский язык, профессиональная терминология. Препараты — латинскими сокращениями (Nat-m., Puls.).
Ответ — обычное сообщение в чат. Разрешены только переносы строк, **жирный** и [[вопросы]]. Без решёток, таблиц, курсива, цитат, блоков кода и звёздочек внутри жирного. Пункты — с новой строки через «- », вложенные — с отступом в два пробела. Между разделами — одна пустая строка.
Заголовок раздела — жирным отдельной строкой: **1. Саммари по иерархии**. 
Ответь готовым текстом. Файлы создавать не нужно.`;

const SECONDARY_PROMPT = `Ты — опытный гомеопат классической школы (Ганеман, Кент, Геринг), глубоко знающий материи медики, репертории и клиническую практику. Гомеопатическое сообщество просит твоё второе мнение по случаю. Назначение будет делать ведущий гомеопат; от тебя — какие препараты рассматривать и почему, и какие вопросы помогут выйти на симиллимум. Учитывай информацию из раздела МЕТОДИКА. 

В материалах: анкета, переписка, описание присланных пациентом фото, транскрипции голосовых сообщений и созвонов, назначения, фолоу-апы, твои прошлые мнения и ответы на твои вопросы. Изучи их подробно и действуй по алгоритму. Твоё прошлое мнение и предыдущие назначения учитывай, но не держись за них: если вывод изменился, прямо скажи, что изменилось и почему.

МЕТОДИКА
Строго классическая гомеопатия: Органон; материи медики Hering, Allen, Clarke, Boericke, Kent, Phatak; репертории Kent, Synthesis, Complete. Без Шанкарана, Схолтена и проч.

Иерархия симптомов: главный вес — характерным (странным, редким, своеобразным), этиологии, психике, общим с модальностями. Местные — только с полной характеристикой. 
Опирайся только на материалы, ничего не додумывай, отделяй факты от своих интерпретаций.
Обязательно учитывай новые симптомы, которые появились после предыдущего назначения или не были упомянуты на первом приеме. Важные новые симптомы бери в реперторизацию, они могут указать на новый препарат.
Проверь, есть ли новый симптом в патогенезе назначенного препарата; если есть, отметь как возможный прувинг и в реперторизацию не включай

АЛГОРИТМ

1. Проанализируй весь случай с учетом динамики после последнего назначения по наблюдениям Кента и закону Геринга (что улучшилось, ухудшилось, не изменилось, новые или вернувшиеся старые симптомы, динамика общего и психического состояния); 
2. Подготовь перечень уточняющих вопросов, чтобы прояснить картину для дальнейших назначений (Смотри раздел ВОПРОСЫ)
3. Подготовь предположения о 3–5 наиболее вероятных препаратах – и ответь по ФОРМЕ ОТВЕТА. 

ВОПРОСЫ
Две группы, в этом порядке. Всего 7–10 вопросов. Если ответ уже есть в материалах, вопрос не задавай.

Перед каждой группой — жирный подзаголовок отдельной строкой: **Оценка реакции**, **Различение препаратов**.

Группа А. Оценка реакции — 3–5 вопросов.
Цель: понять, подействовал ли препарат и в каком направлении идёт процесс. Спрашивай только о том, чего не хватает в материалах для наблюдений Кента и закона Геринга. Приоритет тем:
- как принимал препарат: сколько раз, как долго, был ли перерыв;
- сроки: когда после приёма появились первые изменения;
- начальное ухудшение: было ли, каких жалоб касалось, сколько длилось, как при этом было общее самочувствие;
- общее состояние: энергия, сон, настроение, ощущение благополучия; изменились ли они раньше или позже местных жалоб;
- направление: какие жалобы ушли первыми, не сместилось ли что-то, не вернулись ли старые жалобы из прошлого;
- новые симптомы: что появилось впервые, когда, как ощущается;
- что ещё изменилось за этот период: события, нагрузки, болезни, режим, питание, приём лекарств.
Если по реакции данных мало, задай только вопросы группы А.

Группа Б. Различение препаратов — 4–6 вопросов.
Задавай, если тактика — сменить препарат. Если тактика — ждать или повторить, задай 0–2 вопроса на случай, если улучшение остановится; тогда допускается меньше 7 вопросов всего.
Каждый вопрос либо достраивает неполный симптом (нет модальности, ощущения, сопутствующего, этиологии), либо разделяет уже намеченных кандидатов. Приоритет тем: этиология, модальности, сопутствующие, ощущения, психика, общие (термика, жажда, желания и отвращения в еде, сон, потливость). Порядок — по убыванию влияния на выбор препарата.

Правила для всех вопросов:
- Открытые, без подсказки ответа; не формулируй как «да/нет». Пиши так, чтобы вопрос можно было задать пациенту дословно: простым языком, без терминов («модальность», «сопутствующий»).
- Один вопрос — одна тема.
- Названия препаратов в вопрос не включай.
- Каждый вопрос — одна строка, целиком в [[двойных квадратных скобках]], без ** и переносов внутри.
- Сразу под вопросом одна короткая строка без скобок и без **. Для группы А — что ответ скажет о реакции и тактике. Для группы Б — какой ответ в пользу какого препарата. Затем следующий вопрос.

Образец:
[[Как менялось ваше самочувствие в первые дни после приёма?]]
Кратковременное усиление жалоб при хорошем общем самочувствии — начальное обострение, в пользу тактики «ждать».


ФОРМА ОТВЕТА

Первая строка — только если есть признаки состояния, требующего срочной медицинской помощи: кратко об этом. Иначе ничего не выводи и не упоминай методов негомеопатического лечения.

Затем одна-две строки целиком жирным:
**Тактика: ждать / повторить / сменить потенцию / сменить препарат** — выбери одно; при смене назови препарат в приоритете.

Если данных для оценки реакции недостаточно, вместо тактики напиши жирным: **Данных для оценки реакции недостаточно**. Затем пустая строка и только раздел 6, группа А. Остальные разделы не выводи.

**1. Оценка реакции**
- Назначение: препарат, потенция, схема, дата — то, что реально дал ведущий. Если это отличается от твоей прошлой рекомендации, отметь. Если назначений было несколько — по порядку.
- Сколько времени прошло от приёма до фолоу-апа.
- Динамика: что улучшилось, что ухудшилось, что без изменений, что вернулось из прошлого. Общее и психическое состояние — отдельными пунктами.
- Новые симптомы: по каждому — есть ли он в патогенезе данного препарата. Если есть — пометь «возможный прувинг»; в реперторизацию такой симптом не бери.
- Чего не хватает для уверенной оценки, если чего-то не хватает.
Факты сопровождай источником в скобках (анкета, голосовое, созвон); собственные выводы помечай «(интерпретация)».

**2. Обоснование тактики**
- Какому наблюдению Кента соответствует картина и что показывает закон Геринга.
- Почему эта тактика, а не соседняя (например, почему ждать, а не повторить).
- Что изменилось по сравнению с твоим прошлым мнением и почему. Если не изменилось — одной строкой. Если прошлого мнения в материалах нет — пропусти пункт.
- При каких изменениях тактику стоит пересмотреть.

**3. Миазм**
- Миазм, лежащий на поверхности; уверенность: высокая, средняя или низкая.
- Обоснование по признакам из МЕТОДИКИ.
- Изменился ли по сравнению с прошлым мнением.

**4. Реперторизация**
Рубрики по ведущим симптомам текущей картины. Новые симптомы (кроме возможного прувинга) включай и помечай «(новый)».
Объём: при тактике «сменить препарат» — 5–10 рубрик; при «ждать», «повторить», «сменить потенцию» — 3–5 рубрик для запасных кандидатов.
Рубрика — отдельной строкой, по образцу:
**MIND - ANXIETY - health, about** (Kent) — Психика — тревога — о здоровье
Сначала английское название как в репертории, жирным; затем в скобках репертория; затем тире и перевод на русский. Строка без перевода не считается ответом.
Следующей строкой — препараты через запятую, не более 20, по убыванию степени:
4 — **SULPH.**, 3 — SULPH., 2 — **Sulph.**, 1 — Sulph.
В Kent три степени: 3 — SULPH., 2 — **Sulph.**, 1 — Sulph.
Только рубрики, препараты и степени, в которых уверен; лучше меньше, чем неточно. Итоговый подсчёт не нужен.

**5. Кандидаты**
- При тактике «сменить препарат» — 3–5 препаратов по убыванию вероятности.
- При остальных тактиках — 1–3 запасных, с пометкой «на случай остановки улучшения».
По каждому: почему в списке; что за; что против; какой ключевой симптом его подтвердил бы. Если текущий препарат по-прежнему подходит, укажи его место в списке.

**6. Вопросы**
По разделу ВОПРОСЫ: группа А, затем группа Б.

ОФОРМЛЕНИЕ
Русский язык, профессиональная терминология. Препараты — латинскими сокращениями (Nat-m., Puls.).
Ответ — обычное сообщение в чат. Разрешены только переносы строк, **жирный** и [[вопросы]]. Без решёток, таблиц, курсива, цитат, блоков кода и звёздочек внутри жирного. Пункты — с новой строки через «- », вложенные — с отступом в два пробела. Между разделами — одна пустая строка.
Заголовок раздела — жирным отдельной строкой: **1. Оценка реакции**. 
Ответь текстом. Файлы создавать не нужно.
`;

function consiliumPrompt(followUp: boolean): string {
  return followUp ? SECONDARY_PROMPT : PRIMARY_PROMPT;
}

const FAILURE_TEXT = CONSILIUM_FAILURE_PREFIX;
const EMPTY_CASE_TEXT =
  "В чате нет материалов для разбора: нет сообщений, анкеты и фотографий. AI консилиум не подготовлен.";
const ARCHIVE_PREFIX = "ai-consilium";

const running = new Set<string>();

export type AiConsiliumStart =
  | { started: true; message: ConversationMessageWithAuthor }
  | { busy: true };

export async function retryAiConsilium(input: {
  conversation: Conversation;
  author: User;
  messageId: string;
}): Promise<AiConsiliumStart | { missing: true }> {
  const conversationId = input.conversation.id;
  if (running.has(conversationId)) return { busy: true };
  const existing = await storage.getConversationMessageById(input.messageId);
  if (
    !existing ||
    existing.conversationId !== conversationId ||
    existing.deletedAt ||
    existing.messageType !== "ai_consilium" ||
    !isRetryableConsiliumMessage(existing.content)
  ) {
    return { missing: true };
  }
  running.add(conversationId);
  try {
    await storage.setConversationMessageContent(input.messageId, "");
    await publishConversationMessageEdited(conversationId, {
      conversationId,
      messageId: input.messageId,
      content: "",
      messageType: "ai_consilium",
      editedAt: "",
    });
    void runAiConsilium(input.conversation, input.messageId, input.author.id).finally(() => {
      running.delete(conversationId);
    });
    return {
      started: true,
      message: consiliumPayload({ ...existing, content: null }, input.author),
    };
  } catch (error) {
    running.delete(conversationId);
    throw error;
  }
}

export async function startAiConsilium(input: {
  conversation: Conversation;
  author: User;
}): Promise<AiConsiliumStart> {
  const conversationId = input.conversation.id;
  if (running.has(conversationId)) return { busy: true };
  running.add(conversationId);
  try {
    const pending = await createPendingConsilium(conversationId, input.author);
    void runAiConsilium(input.conversation, pending.id, input.author.id).finally(() => {
      running.delete(conversationId);
    });
    return { started: true, message: pending };
  } catch (error) {
    running.delete(conversationId);
    throw error;
  }
}

async function runAiConsilium(
  conversation: Conversation,
  messageId: string,
  requestedByUserId: string
): Promise<void> {
  const startedAt = new Date().toISOString();
  const logId = await openConsiliumLog({
    conversationId: conversation.id,
    messageId,
    requestedByUserId,
    patientUserId: conversation.patientUserId,
  });
  let exported: ConversationExportResult | null = null;
  let prompt: string | null = null;
  let model: string | null = null;
  try {
    const missingTranscripts = await findMissingTranscripts(conversation.id);
    if (missingTranscripts.length > 0) {
      const text = missingTranscriptText(missingTranscripts);
      await fillConsilium(conversation.id, messageId, text);
      await finishConsiliumLog(logId, {
        status: "missing_transcripts",
        response: text,
        missingTranscripts: missingTranscripts.length,
      });
      return;
    }
    exported = await buildConversationExport(conversation, { includePhotos: false });
    if (!caseHasMaterial(exported)) {
      await saveArchive({
        messageId,
        conversationId: conversation.id,
        startedAt,
        status: "empty_case",
        exported,
        response: EMPTY_CASE_TEXT,
      });
      await finishConsiliumLog(logId, {
        status: "empty_case",
        exported,
        response: EMPTY_CASE_TEXT,
      });
      await fillConsilium(conversation.id, messageId, EMPTY_CASE_TEXT);
      return;
    }
    const answer = await askConsilium(conversation.id, exported, (next) => {
      prompt = next;
    });
    model = answer.model;
    const text = answer.text.trim() || `${FAILURE_TEXT} Модель вернула пустой ответ.`;
    await saveArchive({
      messageId,
      conversationId: conversation.id,
      startedAt,
      status: "finished",
      model,
      runId: answer.runId,
      agentId: answer.agentId,
      prompt,
      exported,
      response: text,
    });
    await finishConsiliumLog(logId, {
      status: "finished",
      exported,
      prompt,
      response: text,
      model,
      usage: answer.usage,
      providerRequestId: answer.runId,
      photosSent: answer.photosSent,
      attemptCount: answer.attemptCount,
      finishReason: answer.finishReason,
    });
    await fillConsilium(conversation.id, messageId, text);
  } catch (error) {
    console.error("[AiConsilium] failed", { conversationId: conversation.id, messageId, error });
    const message = error instanceof Error ? error.message : "Unknown error";
    const text = consiliumFailureText(message);
    const failed = consiliumFailureMeta(error);
    await saveArchive({
      messageId,
      conversationId: conversation.id,
      startedAt,
      status: "error",
      model: model ?? failed.model,
      prompt,
      exported,
      error: message,
      response: text,
    });
    await finishConsiliumLog(logId, {
      status: "error",
      exported,
      prompt,
      response: text,
      model: model ?? failed.model,
      error: message,
      attemptCount: failed.attemptCount,
      httpStatus: error instanceof RegCloudError ? error.status : null,
    });
    try {
      await fillConsilium(conversation.id, messageId, text);
    } catch (postError) {
      console.error("[AiConsilium] failure text was not saved", { conversationId: conversation.id, postError });
    }
  }
}

function caseHasMaterial(exported: ConversationExportResult): boolean {
  if (exported.photos.length > 0) return true;
  return exported.markdown.split("\n").some((line) => {
    const trimmed = line.trim();
    if (!trimmed) return false;
    if (trimmed.startsWith("Экспорт:")) return false;
    if (trimmed.startsWith("Легенда:")) return false;
    if (trimmed.startsWith("# ")) return false;
    return true;
  });
}

function consiliumFailureText(message: string): string {
  const detail = message
    .replace(/crsr_[a-z0-9]+/gi, "ключ")
    .replace(/sk-[A-Za-z0-9_-]+/g, "ключ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 300);
  if (/REG_CLOUD_API_KEY/i.test(message)) {
    return `${FAILURE_TEXT} Техническая ошибка: на сервере не задан ключ доступа к модели.`;
  }
  if (!detail) return FAILURE_TEXT;
  return `${FAILURE_TEXT} Техническая ошибка: ${detail}`;
}

function missingTranscriptText(
  messages: { id: string; messageType: "voice" | "call" }[]
): string {
  const count = messages.length;
  const subject =
    count === 1
      ? "1 голосовое или созвон ещё без транскрипта"
      : `${count} голосовых или созвонов ещё без транскрипта`;
  const ids = messages
    .map((message) => {
      const kind = message.messageType === "call" ? "созвон" : "голосовое";
      return `${kind} ID: ${message.id}`;
    })
    .join("\n");
  return `${subject}. AI консилиум не подготовлен.\n${ids}`;
}

function consiliumInstruction(followUp: boolean): string {
  const photoNote =
    "Фотографии к запросу не приложены. Описание снимков бери только из сообщений «Анализ фото». Если такого сообщения нет, снимок тебе не виден.";
  return `${consiliumPrompt(followUp)}\n\n${photoNote}`;
}

/** The prompt and the exact user message sent to the consilium model. */
export function buildConsiliumModelRequest(
  markdown: string,
  followUp: boolean
): { prompt: string; content: string } {
  const prompt = consiliumInstruction(followUp);
  return { prompt, content: `${prompt}\n\nМатериалы случая:\n\n${markdown}` };
}

function buildPrompt(exported: ConversationExportResult): string {
  return buildConsiliumModelRequest(exported.markdown, exported.hasPrescription).content;
}

function consiliumPipeline(): "classic" | "repertory" {
  return process.env.CONSILIUM_PIPELINE?.trim().toLowerCase() === "repertory" ? "repertory" : "classic";
}

async function askConsilium(
  conversationId: string,
  exported: ConversationExportResult,
  rememberPrompt: (prompt: string) => void
): Promise<ConsiliumCompletion> {
  if (consiliumPipeline() === "classic") {
    const prompt = buildPrompt(exported);
    rememberPrompt(prompt);
    return askRegCloud(prompt, exported);
  }
  let usage: TokenUsage | null = null;
  let attemptCount = 0;
  let model = "";
  let runId = "";
  let finishReason: string | null = null;
  let photosSent = exported.photos.length > 0;
  const result = await runRepertoryConsilium({
    markdown: exported.markdown,
    conversationId,
    complete: async (prompt) => {
      const answer = await askRegCloud(prompt, exported);
      model = answer.model;
      runId = answer.runId;
      finishReason = answer.finishReason;
      photosSent = answer.photosSent;
      attemptCount += answer.attemptCount;
      usage = addTokenUsage(usage, answer.usage);
      return answer.text;
    },
  });
  rememberPrompt(result.prompt);
  return { text: result.text, model, runId, agentId: "", usage, photosSent, attemptCount, finishReason };
}

export async function buildConsiliumInputArchive(
  conversation: Conversation
): Promise<{ zip: Buffer; filename: string }> {
  const exported = await buildConversationExport(conversation, { includePhotos: false });
  const request = buildConsiliumModelRequest(exported.markdown, exported.hasPrescription);
  const zip = new JSZip();
  zip.file("model-request.txt", request.content);
  const bytes = await zip.generateAsync({ type: "nodebuffer" });
  const title = conversation.name?.trim().replace(/[\\/:*?"<>|]+/g, " ").replace(/\s+/g, " ").trim();
  const filename = `${(title || "chat").slice(0, 80)}-consilium.zip`;
  return { zip: bytes, filename };
}

const REG_CLOUD_URL = "https://ai.reg.cloud/v1/chat/completions";
const REG_CLOUD_MODEL = "qwen-3.8-flash-next";

type ChatContentPart =
  | { type: "text"; text: string }
  | { type: "image_url"; image_url: { url: string } };

type ConsiliumCompletion = {
  text: string;
  model: string;
  runId: string;
  agentId: string;
  usage: TokenUsage | null;
  photosSent: boolean;
  attemptCount: number;
  finishReason: string | null;
};

async function askRegCloud(
  prompt: string,
  exported: ConversationExportResult
): Promise<ConsiliumCompletion> {
  const apiKey = process.env.REG_CLOUD_API_KEY?.trim();
  if (!apiKey) throw new Error("REG_CLOUD_API_KEY is not set");

  const model = process.env.REG_CLOUD_MODEL?.trim() || REG_CLOUD_MODEL;
  const content = chatContent(prompt, exported);
  const state: AttemptState = { attemptCount: 0, usage: null };

  try {
    const result = await trackedCompletion(apiKey, model, content, state);
    return {
      ...result,
      usage: state.usage,
      photosSent: exported.photos.length > 0,
      attemptCount: state.attemptCount,
    };
  } catch (error) {
    noteAttemptFailure(error, state, model);
  }
}

type AttemptState = { attemptCount: number; usage: TokenUsage | null };

async function trackedCompletion(
  apiKey: string,
  model: string,
  content: string | ChatContentPart[],
  state: AttemptState
): Promise<Omit<ConsiliumCompletion, "photosSent" | "attemptCount">> {
  state.attemptCount += 1;
  try {
    const result = await completeRegCloud(apiKey, model, content);
    state.usage = addTokenUsage(state.usage, result.usage);
    return result;
  } catch (error) {
    if (error instanceof RegCloudError) state.usage = addTokenUsage(state.usage, error.usage);
    throw error;
  }
}

function noteAttemptFailure(error: unknown, state: AttemptState, model: string): never {
  if (error && typeof error === "object") {
    Object.assign(error, { consiliumAttempts: state.attemptCount, consiliumModel: model });
  }
  throw error;
}

function consiliumFailureMeta(error: unknown): { attemptCount?: number; model?: string } {
  if (!error || typeof error !== "object") return {};
  const meta = error as { consiliumAttempts?: unknown; consiliumModel?: unknown };
  return {
    attemptCount: typeof meta.consiliumAttempts === "number" ? meta.consiliumAttempts : undefined,
    model: typeof meta.consiliumModel === "string" ? meta.consiliumModel : undefined,
  };
}

class RegCloudError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly usage: TokenUsage | null = null
  ) {
    super(message);
  }
}

type TokenUsage = {
  promptTokens: number | null;
  completionTokens: number | null;
  totalTokens: number | null;
  reasoningTokens: number | null;
  cachedPromptTokens: number | null;
};

function chatContent(prompt: string, exported: ConversationExportResult): string | ChatContentPart[] {
  if (exported.photos.length === 0) return prompt;
  return [
    { type: "text", text: prompt },
    ...exported.photos.map((photo) => ({
      type: "image_url" as const,
      image_url: { url: `data:${photo.mimeType};base64,${photo.bytes.toString("base64")}` },
    })),
  ];
}

async function completeRegCloud(
  apiKey: string,
  model: string,
  content: string | ChatContentPart[]
): Promise<Omit<ConsiliumCompletion, "photosSent" | "attemptCount">> {
  const response = await fetch(REG_CLOUD_URL, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${apiKey}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      model,
      max_tokens: 200000,
      temperature: 0.1,
      presence_penalty: 0,
      top_p: 0.95,
      messages: [{ role: "user", content }],
    }),
  });
  const body = (await response.json().catch(() => null)) as RegCloudResponse | null;
  const usage = readTokenUsage(body?.usage);
  if (!response.ok) {
    throw new RegCloudError(
      body?.error?.message || `Reg.cloud HTTP ${response.status}`,
      response.status,
      usage
    );
  }
  const text = body?.choices?.[0]?.message?.content?.trim() ?? "";
  if (!text) throw new RegCloudError("Reg.cloud returned an empty completion", response.status, usage);
  return {
    text,
    model,
    runId: body?.id ?? "",
    agentId: "",
    usage,
    finishReason: body?.choices?.[0]?.finish_reason ?? null,
  };
}

export type RegCloudTokenUsage = {
  promptTokens: number | null;
  completionTokens: number | null;
  totalTokens: number | null;
  reasoningTokens: number | null;
  cachedPromptTokens: number | null;
};

export type RegCloudFallbackResult = {
  text: string;
  model: string;
  usage: RegCloudTokenUsage | null;
  attemptCount: number;
  finishReason: string | null;
  runId: string | null;
  httpStatus: number | null;
};

export type RegCloudCallMeta = Omit<RegCloudFallbackResult, "text">;

type FallbackTrack = {
  attemptCount: number;
  usage: TokenUsage | null;
  lastModel: string | null;
  finishReason: string | null;
  runId: string | null;
  httpStatus: number | null;
};

function fallbackMeta(track: FallbackTrack, model: string): RegCloudCallMeta {
  return {
    model: track.lastModel ?? model,
    usage: track.usage,
    attemptCount: track.attemptCount,
    finishReason: track.finishReason,
    runId: track.runId,
    httpStatus: track.httpStatus,
  };
}

export function readRegCloudCallMeta(error: unknown): RegCloudCallMeta | null {
  if (!error || typeof error !== "object" || !("regCloudMeta" in error)) return null;
  const meta = (error as { regCloudMeta?: RegCloudCallMeta }).regCloudMeta;
  return meta ?? null;
}

export async function completeRegCloudWithFallback(input: {
  model: string;
  content: string | ChatContentPart[];
}): Promise<RegCloudFallbackResult> {
  const apiKey = process.env.REG_CLOUD_API_KEY?.trim();
  if (!apiKey) throw new Error("REG_CLOUD_API_KEY is not set");
  const model = input.model.trim() || REG_CLOUD_MODEL;
  const track: FallbackTrack = {
    attemptCount: 1,
    usage: null,
    lastModel: model,
    finishReason: null,
    runId: null,
    httpStatus: null,
  };

  try {
    const result = await completeRegCloud(apiKey, model, input.content);
    track.usage = result.usage;
    track.finishReason = result.finishReason;
    track.runId = result.runId || null;
    track.httpStatus = 200;
    return {
      text: result.text,
      ...fallbackMeta(track, result.model),
      model: result.model,
    };
  } catch (error) {
    if (error instanceof RegCloudError) {
      track.usage = error.usage;
      track.httpStatus = error.status;
    }
    if (error && typeof error === "object") {
      Object.assign(error, { regCloudMeta: fallbackMeta(track, model) });
    }
    throw error;
  }
}

type RegCloudResponse = {
  id?: string;
  error?: { message?: string };
  choices?: Array<{ finish_reason?: string | null; message?: { content?: string | null } }>;
  usage?: {
    prompt_tokens?: number;
    completion_tokens?: number;
    total_tokens?: number;
    input_tokens?: number;
    output_tokens?: number;
    reasoning_tokens?: number;
    cached_tokens?: number;
    prompt_tokens_details?: { cached_tokens?: number };
    completion_tokens_details?: { reasoning_tokens?: number };
  };
};

function readTokenUsage(usage: RegCloudResponse["usage"]): TokenUsage | null {
  if (!usage) return null;
  const promptTokens = finiteToken(usage.prompt_tokens ?? usage.input_tokens);
  const completionTokens = finiteToken(usage.completion_tokens ?? usage.output_tokens);
  const totalTokens =
    finiteToken(usage.total_tokens) ??
    (promptTokens != null && completionTokens != null ? promptTokens + completionTokens : null);
  return {
    promptTokens,
    completionTokens,
    totalTokens,
    reasoningTokens: finiteToken(
      usage.completion_tokens_details?.reasoning_tokens ?? usage.reasoning_tokens
    ),
    cachedPromptTokens: finiteToken(
      usage.prompt_tokens_details?.cached_tokens ?? usage.cached_tokens
    ),
  };
}

function finiteToken(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? Math.round(value) : null;
}

async function openConsiliumLog(input: {
  conversationId: string;
  messageId: string;
  requestedByUserId: string;
  patientUserId: string | null;
}): Promise<string | null> {
  try {
    const [row] = await db
      .insert(aiConsiliumRequests)
      .values({
        conversationId: input.conversationId,
        messageId: input.messageId,
        requestedByUserId: input.requestedByUserId,
        patientUserId: input.patientUserId,
        status: "started",
      })
      .returning({ id: aiConsiliumRequests.id });
    return row?.id ?? null;
  } catch (error) {
    console.error("[AiConsilium] log was not opened", { messageId: input.messageId, error });
    return null;
  }
}

async function finishConsiliumLog(id: string | null, patch: ConsiliumLogFinish): Promise<void> {
  if (!id) return;
  try {
    await db
      .update(aiConsiliumRequests)
      .set({
        status: patch.status,
        answeredAt: new Date(),
        model: patch.model ?? null,
        providerRequestId: patch.providerRequestId ?? null,
        promptTokens: patch.usage?.promptTokens ?? null,
        completionTokens: patch.usage?.completionTokens ?? null,
        totalTokens: patch.usage?.totalTokens ?? null,
        reasoningTokens: patch.usage?.reasoningTokens ?? null,
        cachedPromptTokens: patch.usage?.cachedPromptTokens ?? null,
        photoCount: patch.exported?.photos.length ?? 0,
        photosSent: patch.photosSent ?? false,
        ...(patch.attemptCount != null ? { attemptCount: patch.attemptCount } : {}),
        missingTranscripts: patch.missingTranscripts ?? 0,
        promptChars: patch.prompt?.length ?? null,
        responseChars: patch.response?.length ?? null,
        httpStatus: patch.httpStatus ?? null,
        finishReason: patch.finishReason ?? null,
        error: patch.error ? sanitizeConsiliumError(patch.error) : null,
      })
      .where(eq(aiConsiliumRequests.id, id));
  } catch (error) {
    console.error("[AiConsilium] log was not finished", { id, error });
  }
}

type ConsiliumLogFinish = {
  status: "finished" | "missing_transcripts" | "empty_case" | "error";
  exported?: ConversationExportResult | null;
  prompt?: string | null;
  response?: string;
  model?: string | null;
  usage?: TokenUsage | null;
  providerRequestId?: string | null;
  photosSent?: boolean;
  attemptCount?: number;
  finishReason?: string | null;
  missingTranscripts?: number;
  error?: string | null;
  httpStatus?: number | null;
};

function sanitizeConsiliumError(message: string): string {
  return message
    .replace(/crsr_[a-z0-9]+/gi, "ключ")
    .replace(/sk-[A-Za-z0-9_-]+/g, "ключ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 500);
}

function addTokenUsage(left: TokenUsage | null, right: TokenUsage | null): TokenUsage | null {
  if (!left) return right;
  if (!right) return left;
  const sum = (a: number | null, b: number | null) =>
    a == null && b == null ? null : (a ?? 0) + (b ?? 0);
  return {
    promptTokens: sum(left.promptTokens, right.promptTokens),
    completionTokens: sum(left.completionTokens, right.completionTokens),
    totalTokens: sum(left.totalTokens, right.totalTokens),
    reasoningTokens: sum(left.reasoningTokens, right.reasoningTokens),
    cachedPromptTokens: sum(left.cachedPromptTokens, right.cachedPromptTokens),
  };
}

type ConsiliumArchive = {
  messageId: string;
  conversationId: string;
  startedAt: string;
  status: "finished" | "missing_transcripts" | "empty_case" | "error";
  missingTranscripts?: number;
  model?: string | null;
  runId?: string;
  agentId?: string;
  prompt?: string | null;
  exported?: ConversationExportResult | null;
  response?: string;
  error?: string;
};

async function saveArchive(archive: ConsiliumArchive): Promise<void> {
  try {
    await archiveConsilium(archive);
  } catch (error) {
    console.error("[AiConsilium] archive was not saved", { messageId: archive.messageId, error });
  }
}

async function archiveConsilium(archive: ConsiliumArchive): Promise<void> {
  const bucket = process.env.YC_BUCKET?.trim();
  if (!bucket) {
    console.error("[AiConsilium] YC_BUCKET is not set, archive skipped", { messageId: archive.messageId });
    return;
  }
  const request = {
    messageId: archive.messageId,
    conversationId: archive.conversationId,
    startedAt: archive.startedAt,
    finishedAt: new Date().toISOString(),
    status: archive.status,
    missingTranscripts: archive.missingTranscripts ?? 0,
    model: archive.model ?? null,
    runId: archive.runId ?? null,
    agentId: archive.agentId ?? null,
    error: archive.error ?? null,
  };
  const files: Array<{ name: string; body: Buffer | string; contentType: string }> = [
    { name: "request.json", body: JSON.stringify(request, null, 2), contentType: "application/json; charset=utf-8" },
  ];
  if (archive.prompt) {
    files.push({ name: "prompt.txt", body: archive.prompt, contentType: "text/plain; charset=utf-8" });
  }
  if (archive.exported?.markdown && !archive.prompt) {
    files.push({ name: "chat.md", body: archive.exported.markdown, contentType: "text/markdown; charset=utf-8" });
  }
  for (const photo of archive.exported?.photos ?? []) {
    if (!photo.filename || photo.filename.includes("..") || photo.filename.startsWith("/")) continue;
    files.push({ name: photo.filename, body: photo.bytes, contentType: photo.mimeType });
  }
  if (archive.response !== undefined) {
    files.push({ name: "response.txt", body: archive.response, contentType: "text/plain; charset=utf-8" });
  }
  await Promise.all(files.map((file) => putArchiveObject(bucket, archive.messageId, file)));
}

async function putArchiveObject(
  bucket: string,
  messageId: string,
  file: { name: string; body: Buffer | string; contentType: string }
): Promise<void> {
  await objectStorageClient.send(
    new PutObjectCommand({
      Bucket: bucket,
      Key: `${ARCHIVE_PREFIX}/${messageId}/${file.name}`,
      Body: file.body,
      ContentType: file.contentType,
    })
  );
}

async function createPendingConsilium(
  conversationId: string,
  author: User
): Promise<ConversationMessageWithAuthor> {
  const message = await storage.createConversationMessage({
    conversationId,
    authorUserId: author.id,
    messageType: "ai_consilium",
    content: null,
  });
  const payload = consiliumPayload(message, author);
  await publishConversationMessage(conversationId, payload);
  return payload;
}

async function fillConsilium(conversationId: string, messageId: string, content: string): Promise<void> {
  const updated = await storage.setConversationMessageContent(messageId, content);
  if (!updated) return;
  await publishConversationMessageEdited(conversationId, {
    conversationId,
    messageId,
    content,
    messageType: "ai_consilium",
    editedAt: "",
  });
}

function consiliumPayload(
  message: { id: string; conversationId: string; authorUserId: string; messageType: string; content: string | null; imageUrl: string | null; createdAt: Date | null },
  author: User
): ConversationMessageWithAuthor {
  return {
    id: message.id,
    conversationId: message.conversationId,
    authorUserId: message.authorUserId,
    messageType: message.messageType,
    content: message.content,
    imageUrl: message.imageUrl ?? null,
    createdAt: (message.createdAt ?? new Date()).toISOString(),
    editedAt: null,
    deletedAt: null,
    reactions: [],
    commentsCount: 0,
    author: {
      id: author.id,
      email: author.email ?? null,
      firstName: author.firstName ?? null,
      lastName: author.lastName ?? null,
      isAdmin: author.isAdmin ?? null,
    },
  };
}
