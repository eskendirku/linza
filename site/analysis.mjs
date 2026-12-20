export const MODES = [
  { name: "Осторожный", description: "Более высокий порог. Меньше ложных отметок, больше пропусков." },
  { name: "Умеренный", description: "Средний порог. Удобен для предварительного просмотра." },
  { name: "Чувствительный", description: "Более низкий порог. Больше фрагментов для просмотра и больше ложных отметок." },
];

export const MIN_WORDS = 35;
export const MAX_WORDS = 60_000;
export const MAX_CHARACTERS = 650_000;
const MAX_FRAGMENT_WORDS = 220;
const WORD = /\p{L}[\p{L}\p{M}]*(?:[’'\-]\p{L}[\p{L}\p{M}]*)*/gu;
const segmenters = Object.fromEntries(["ru", "en"].map(language => [
  language, new Intl.Segmenter(language, { granularity: "sentence" }),
]));

const lexicon = {
  ru: {
    transition: /(?<!\p{L})(?:кроме того|более того|таким образом|тем не менее|в результате|в итоге|подводя итог|в заключение|с другой стороны|при этом|в конечном сч[её]те)(?!\p{L})/giu,
    general: /(?<!\p{L})(?:игра\p{L}* (?:ключев\p{L}*|важн\p{L}*) роль|имеет (?:большое|важное|особое) значение|комплексный подход|открыва\p{L}* (?:новые )?(?:возможности|перспективы)|в современном мире|является неотъемлемой частью|различные аспекты|широкий спектр|важно (?:отметить|подчеркнуть|понимать|учитывать)|следует (?:отметить|подчеркнуть|учитывать)|в условиях (?:современного|постоянно меняющегося) \p{L}+)(?!\p{L})/giu,
    parallel: /(?:не только[^.!?\n]{2,100},?\s+но и|как [^.!?\n]{2,70},\s*так и|с одной стороны[^.!?\n]{2,120}с другой стороны)/giu,
    dialogue: /(?:как языковая модель|надеюсь, (?:это|данный|этот)|дайте знать, если|если (?:вам|тебе) (?:нужно|понадобится)|по вашему запросу|(?:вот|ниже) (?:переписанный|перефразированный|исправленный) (?:вариант|текст))/giu,
    function: ["и", "в", "на", "с", "для", "по", "от", "который", "это", "также", "что", "как", "мы", "при", "данный", "из", "не", "его", "может", "был"],
  },
  en: {
    transition: /\b(?:furthermore|moreover|additionally|in conclusion|to summarize|in summary|therefore|thus|on the other hand|as a result|ultimately|in addition|nevertheless)\b/gi,
    general: /\b(?:play\w* (?:a|an) (?:crucial|key|pivotal|important) role|in today['’]s \w+|it is (?:important|essential|crucial|worth) to (?:note|highlight|recognize|underline|emphasize|consider)|opens? (?:up )?new (?:avenues|opportunities|possibilities)|a wide range of|multifaceted approach|a comprehensive understanding|an integral part|foster\w* innovation|dynamic landscape|underscores? the importance)\b/gi,
    parallel: /\b(?:not only[^.!?\n]{2,100},?\s+but also|not merely[^.!?\n]{2,100},?\s+but also)\b/gi,
    dialogue: /\b(?:as an ai (?:language model|assistant)|i hope this (?:helps|answers)|let me know if you|if you(?:'d| would) like,? i can|here(?: is|'s) (?:the|a) (?:revised|rewritten|polished) (?:version|paragraph|text))\b/gi,
    function: ["the", "of", "a", "to", "in", "on", "and", "for", "we", "with", "which", "by", "that", "is", "are", "this", "can", "an", "it", "as"],
  },
};

const COMMON = {
  ru: new Set("в и на с как что для по из это мы не при к но или был была были где если после который также о между об от так до том над более через два есть".split(" ")),
  en: new Set("the of a an to in on and for we with which by that is are this can it as at be these from was were have has their when an not both or they into between".split(" ")),
};

const groups = {
  transition: "Шаблонные переходы и подведение итогов",
  general: "Общие оценочные формулировки",
  parallel: "Повторяющиеся симметричные конструкции",
  dialogue: "Фразы, обращённые к собеседнику",
  rhythm: "Длина, ритм и начало предложений",
  vocabulary: "Повторяемость и распределение слов",
  syntax: "Распределение служебных слов и знаков препинания",
};

export function wordsIn(text) {
  return text.match(WORD) ?? [];
}

export function normalize(text) {
  return text.normalize("NFKC").replace(/[\u00ad\u200b\ufeff]/g, "")
    .replace(/\r\n?/g, "\n").replace(/[^\S\n]+/g, " ").trim();
}

export function detectLanguage(words) {
  let cyrillic = 0;
  let latin = 0;
  let russianCommon = 0;
  let englishCommon = 0;
  for (const word of words) {
    if (/^\p{Script=Cyrillic}+$/u.test(word)) cyrillic++;
    if (/^\p{Script=Latin}+$/u.test(word)) latin++;
    if (COMMON.ru.has(word.toLowerCase())) russianCommon++;
    if (COMMON.en.has(word.toLowerCase())) englishCommon++;
  }
  if (cyrillic >= words.length * .62 && russianCommon >= Math.max(2, words.length * .025)) return "ru";
  if (latin >= words.length * .8 && englishCommon >= Math.max(2, words.length * .05)) return "en";
  return null;
}

function sentences(text, language) {
  return Array.from(segmenters[language].segment(text), item => item.segment.trim()).filter(Boolean);
}

export function chunks(text, language) {
  const clean = normalize(text);
  if (wordsIn(clean).length <= MAX_FRAGMENT_WORDS) return [clean];
  const pieces = sentences(clean, language);
  const result = [];
  let buffer = [];
  let count = 0;
  for (const sentence of pieces) {
    const size = wordsIn(sentence).length;
    if (count && count + size > MAX_FRAGMENT_WORDS) {
      result.push(buffer.join(" "));
      buffer = [];
      count = 0;
    }
    if (size > MAX_FRAGMENT_WORDS) {
      const tokens = [...sentence.matchAll(WORD)];
      const parts = Math.ceil(size / MAX_FRAGMENT_WORDS);
      for (let offset = 0; offset < parts; offset++) {
        const start = offset === 0 ? 0 : tokens[Math.floor(size * offset / parts)].index;
        const next = tokens[Math.floor(size * (offset + 1) / parts)]?.index ?? sentence.length;
        result.push(sentence.slice(start, next).trim());
      }
    } else {
      buffer.push(sentence);
      count += size;
    }
  }
  if (buffer.length) result.push(buffer.join(" "));
  return result;
}

export const FEATURE_GROUPS = [
  "transition", "general", "parallel", "dialogue",
  "rhythm", "rhythm", "rhythm", "rhythm", "rhythm",
  "vocabulary", "vocabulary", "vocabulary", "vocabulary",
  ...Array(25).fill("syntax"),
];

export function features(text, language) {
  const words = wordsIn(text.toLowerCase());
  const n = words.length || 1;
  const starts = [];
  const lengths = [];
  for (const sentence of sentences(text, language)) {
    const tokens = wordsIn(sentence.toLowerCase());
    if (tokens.length < 2) continue;
    lengths.push(tokens.length);
    starts.push(tokens[0]);
  }
  const mean = n / Math.max(1, lengths.length);
  const spread = Math.sqrt(lengths.reduce((sum, size) => sum + (size - mean) ** 2, 0) / Math.max(1, lengths.length));
  const lex = lexicon[language];
  const frequency = new Map();
  for (const word of words) frequency.set(word, (frequency.get(word) ?? 0) + 1);
  const density = re => Math.min(20, (text.match(re)?.length ?? 0) * 100 / n);
  const distinct = new Set(words.slice(0, 35));
  return [
    density(lex.transition), density(lex.general), density(lex.parallel), density(lex.dialogue),
    Math.min(60, mean), Math.min(2, spread / mean),
    lengths.filter(size => size <= 10).length / Math.max(1, lengths.length),
    lengths.filter(size => size >= 28).length / Math.max(1, lengths.length),
    starts.length < 3 ? 0 : 1 - new Set(starts).size / starts.length,
    distinct.size / Math.min(35, n), frequency.size / Math.sqrt(n),
    words.reduce((sum, word) => sum + Math.min(word.length, 24), 0) / n,
    words.filter(word => word.length >= 9).length / n,
    density(/,/g), density(/;/g), density(/:/g), density(/\(/g), density(/[–—]/g),
    ...lex.function.map(word => Math.min(20, (frequency.get(word) ?? 0) * 100 / n)),
  ];
}

const REFERENCE_HEADING = /^(?:\d+(?:\.\d+)*\.?\s+)?(?:список (?:литературы|источников|использованн\p{L}+ (?:литературы|источников))|библиография|references|bibliography|works cited|литература)\s*[:.]?$/iu;
const APPENDIX_HEADING = /^(?:приложение|appendix)\s+[\p{L}\d]+[.:]?\s*(?:[^.!?]{0,80})$/iu;
const NON_PROSE = /^(?:\[\d+\]|https?:\/\/|doi\s*:|10\.\d{4,9}\/|(?:def|import)\s+\w+|from\s+\S+\s+import\s+|(?:figure|fig\.|рисунок|рис\.|table|таблица)\s+\d+)/iu;
const NEW_REPORT = /^(?:министерство (?:науки|образования)|(?:лабораторная|практическая) работа(?:\s*(?:№|No|\d|[.:«"]|$))|(?:цель(?: работы)?|ход работы|экспериментальное задание)\s*[:.]|(?:lab(?:oratory)? report|experiment)\s*(?:#?\d+|:|$))/iu;
const INSTRUCTION = /^(?:\d+[.)]\s*)?(?:инструкци[яи] (?:испытуем\p{L}*|участник\p{L}*|респондент\p{L}*)|instructions (?:to|for) (?:the )?participants)\s*[^.!?]{0,60}[:.]/iu;

export function isReferenceHeading(text) {
  return REFERENCE_HEADING.test(text);
}

export function prepareBlocks(blocks) {
  let references = false;
  return blocks.flatMap((block, sourceIndex) => {
    const text = normalize(block.text);
    if (!text) return [];
    if (block.kind !== "table") {
      if (isReferenceHeading(text)) references = true;
      if (APPENDIX_HEADING.test(text) || NEW_REPORT.test(text)) references = false;
    }
    const sequence = wordsIn(text);
    const language = detectLanguage(sequence);
    const excluded = references ? "Список источников"
      : block.kind === "table" ? "Таблица"
      : block.kind === "heading" ? "Заголовок"
      : INSTRUCTION.test(text) ? "Инструкция участнику"
      : NON_PROSE.test(text) || (text.match(/[=<>^{}∑∫±×÷]/g)?.length ?? 0) > Math.max(5, sequence.length / 5)
        ? "Формула, код, подпись или ссылка"
        : /^\s*[«“"][\s\S]+[»”"]\s*[.\d\s\[\]]*$/u.test(text) ? "Цитата"
        : !language && sequence.length >= MIN_WORDS ? "Язык вне диапазона оценки"
        : null;
    const parts = excluded || !language ? [text] : chunks(text, language);
    return parts.map(part => {
      const wordCount = wordsIn(part).length;
      return {
        ...block, sourceIndex, text: part, language, wordCount,
        excluded: excluded ?? (wordCount < MIN_WORDS ? "Меньше 35 слов" : null),
      };
    });
  });
}

// Formatting belongs to the source paragraph, even when it is split into chunks.
// Keep it separate from the classifier trained on plain text.
function formattingNotes(blocks) {
  const notes = new Map();
  const candidates = blocks.filter((block, index) =>
    (!index || blocks[index - 1].sourceIndex !== block.sourceIndex)
    && (!block.excluded || block.excluded === "Меньше 35 слов"));
  const markdown = /(?:\*\*[^*\n]{2,100}\*\*|^#{1,5}\s+\p{L}|\[[^\]\n]{2,90}\]\(https?:\/\/[^)\s]+\))/u;
  const marker = /^(?:[-*•▪]\s+|\d+[.)]\s+)/u;
  for (let i = 0; i < candidates.length; i++) {
    const block = candidates[i];
    const neighbours = candidates.slice(Math.max(0, i - 3), i + 4)
      .filter(other => Math.abs(block.sourceIndex - other.sourceIndex) <= 3 && other.page === block.page);
    const evidence = [];
    if (block.importStyle && block.fill && neighbours.some(other =>
      other !== block && other.importStyle && other.fill === block.fill)) {
      evidence.push("В соседних абзацах сохранились стиль ds-markdown-paragraph и одинаковая фоновая заливка. Возможна вставка из чата.");
    } else if (block.invisible && block.fill && marker.test(block.text) && block.wordCount >= 10 &&
      neighbours.filter(other => other.invisible && other.fill === block.fill &&
        other.wordCount >= 10 && marker.test(other.text)).length >= 3) {
      evidence.push("В нескольких пунктах списка повторяются невидимые символы и одинаковая заливка. Проверьте происхождение вставки.");
    }
    if (markdown.test(block.text)) {
      if (neighbours.some(other => other !== block && markdown.test(other.text))) {
        evidence.push("В нескольких абзацах остались видимые маркеры Markdown.");
      } else if (neighbours.filter(other => marker.test(other.text) || other.list).length >= 3) {
        evidence.push("В тексте рядом со списком остались видимые маркеры Markdown.");
      }
    }
    if (/contentReference\[oaicite:\d+\]|citeturn\d+(?:search|view)\d+/u.test(block.text)) {
      evidence.push("Сохранилась служебная разметка цитаты из чата.");
    }
    if (evidence.length) notes.set(block.sourceIndex, evidence.join(" "));
  }
  return notes;
}

export function score(values, model) {
  return model.weights.reduce((result, weight, index) => {
    return result + weight * (values[index] - model.means[index]) / model.scales[index];
  }, model.intercept);
}

export function shortWeakSignal(wordCount, values) {
  // A single cliché can dominate a short passage after length normalization.
  return wordCount < 60 && values.slice(0, 4).filter(Boolean).length < 2;
}

export function assess(blocks, models) {
  const prepared = prepareBlocks(blocks);
  const notes = formattingNotes(prepared);
  return prepared.map((block, index) => {
    const formatting = notes.get(block.sourceIndex);
    const result = { ...block, id: index + 1, formatting };
    if (formatting) result.formatStart = formatting !== notes.get(prepared[index - 1]?.sourceIndex);
    if (block.excluded || !block.language) return result;
    const model = models[block.language];
    const values = features(block.text, block.language);
    const contributions = new Map();
    model.weights.forEach((weight, i) => {
      const group = FEATURE_GROUPS[i];
      const contribution = weight * (values[i] - model.means[i]) / model.scales[i];
      contributions.set(group, (contributions.get(group) ?? 0) + contribution);
    });
    result.score = score(values, model);
    result.shortWeak = shortWeakSignal(block.wordCount, values);
    result.reasons = [...contributions]
      .filter(([, value]) => value > .12)
      .sort((a, b) => b[1] - a[1])
      .slice(0, 3).map(([group]) => groups[group]);
    return result;
  });
}

export function isFlagged(block, models, mode) {
  if (!Number.isFinite(block.score)) return false;
  if (mode === 0 && block.shortWeak && !block.formatting) return false;
  return block.score >= models[block.language].thresholds[mode];
}
