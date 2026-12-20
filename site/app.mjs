import { isFlagged, MODES } from "./analysis.mjs";
import { InputError, readDocument, readPastedText } from "./documents.mjs";
import { resetReader, selectView, showDocument, showPdf } from "./reader.mjs";

const $ = id => document.getElementById(id);
const languageNames = { ru: "Русский", en: "Английский" };
const datasetKinds = {
  human: "Человеческий текст, ложные отметки",
  generated: "Генерация",
  unseen: "Генерация неизвестной модели",
  rewritten: "Выраженная редактура или переписывание",
  lightEdit: "Лёгкая редактура",
  mixed: "Смесь человеческого и сгенерированного текста",
};
const pageSize = 12;

const state = {
  source: "file", file: null, mode: 0, filter: "all", page: 0, busy: false,
  models: null, result: null, view: "document",
};
let modelRequest;

const demo = `Отчёт о лабораторной работе

Мы закрепили датчик на высоте 18 см над столом и проверили его показания по линейке. Первые три измерения исключили, потому что кронштейн заметно смещался при затяжке. После замены крепления разница между показанием датчика и делением линейки составила около одного миллиметра. Этого было достаточно для выбранного шага измерений.

В современном мире точные измерения играют ключевую роль в получении надёжных научных результатов. Важно подчеркнуть, что применение комплексного подхода позволяет учитывать различные аспекты исследуемого процесса. Кроме того, такой подход обеспечивает не только последовательность самого эксперимента, но и сопоставимость полученных данных. Таким образом, дальнейшее развитие методики открывает новые возможности для практического применения.

Список литературы
1. Запись методических указаний для демонстрации исключения библиографии.`;

function element(tag, value, className) {
  const node = document.createElement(tag);
  if (value) node.textContent = value;
  if (className) node.className = className;
  return node;
}

function message(id, value = "") {
  $(id).textContent = value;
  $(id).hidden = !value;
}

function loadModels() {
  modelRequest ??= fetch(new URL("./model.json", import.meta.url)).then(async response => {
    if (!response.ok) throw new Error("Cannot load model");
    const models = await response.json();
    state.models = models;
    return models;
  }).catch(error => {
    modelRequest = undefined;
    throw error;
  });
  return modelRequest;
}

function runAssessment(blocks, models) {
  const worker = new Worker(new URL("./assessment-worker.mjs", import.meta.url), { type: "module" });
  return new Promise((resolve, reject) => {
    worker.addEventListener("message", ({ data }) => {
      if (data.failed) reject(new Error("Cannot analyze document"));
      else resolve(data.fragments);
    }, { once: true });
    worker.addEventListener("error", reject, { once: true });
    worker.postMessage({ blocks, models });
  }).finally(() => worker.terminate());
}

function configureInputs() {
  $("drop").disabled = state.busy;
  $("pasted").disabled = state.busy;
  $("sample-button").disabled = state.busy;
  $("clear").disabled = state.busy;
  document.querySelectorAll("[data-input]").forEach(button => { button.disabled = state.busy; });
  const hasInput = state.source === "file" ? state.file !== null : Boolean($("pasted").value.trim());
  $("analyze").disabled = state.busy || !hasInput;
  $("analyze").setAttribute("aria-busy", String(state.busy));
}

function selectSource(source) {
  state.source = source;
  $("file-panel").hidden = source !== "file";
  $("text-panel").hidden = source !== "text";
  document.querySelectorAll("[data-input]").forEach(button => {
    button.setAttribute("aria-pressed", String(button.dataset.input === source));
  });
  message("error");
  configureInputs();
}

function selectFile(file) {
  if (state.busy || !file) return;
  state.file = file;
  $("drop-label").textContent = file.name;
  $("file-detail").textContent = "Нажмите или перетащите файл для замены";
  message("error");
  configureInputs();
}

function discardReport() {
  resetReader();
  void state.result?.pdf?.loadingTask.destroy();
  state.result = null;
  $("fragments").replaceChildren();
  $("results").hidden = true;
  $("report-name").textContent = "";
  message("report-note");
}

async function analyze({ sample = false } = {}) {
  if (state.busy) return;
  state.busy = true;
  discardReport();
  message("error");
  message("status", "Читаем документ…");
  configureInputs();
  let data;
  try {
    const { file, source } = state;
    if (source === "text") {
      data = readPastedText($("pasted").value, sample ? "Демонстрационный отчёт" : undefined);
    } else {
      data = await readDocument(file, (page, total) => message("status", `Читаем PDF · ${page} из ${total}`));
      data.name = file.name;
    }
    message("status", "Сравниваем признаки текста…");
    const models = await loadModels();
    const fragments = await runAssessment(data.blocks, models);
    state.result = { ...data, fragments };
    state.view = "document";
    state.filter = "all";
    state.page = 0;
    render();
    $("results-title").focus();
  } catch (error) {
    if (!state.result) void data?.pdf?.loadingTask.destroy();
    discardReport();
    const description = error instanceof InputError ? error.message
      : "Проверка прервалась. Попробуйте открыть файл повторно или вставить текст вручную.";
    message("error", description);
  } finally {
    state.busy = false;
    message("status");
    configureInputs();
  }
}

function renderFragment(block, flagged) {
  const node = element("article", "", `fragment${flagged ? " flagged" : block.excluded ? " excluded" : ""}`);
  const meta = element("div", "", "fragment-meta");
  const location = block.page ? `Страница ${block.page} · фрагмент ${block.id}` : `Фрагмент ${block.id}`;
  meta.append(element("span", location));
  if (block.language) meta.append(element("span", languageNames[block.language]));
  if (flagged) meta.append(element("strong", "Для просмотра"));
  if (block.excluded) meta.append(element("span", block.excluded));
  const text = element("p", block.text);
  if (block.language) text.lang = block.language;
  node.append(meta, text);
  if (block.formatting) node.append(element("p", "Оформление · " + block.formatting, "reader-note format"));
  if (flagged && block.reasons.length) node.append(element("p", block.reasons.join(" · "), "reasons"));
  return node;
}

function isMarked(fragment) {
  return isFlagged(fragment, state.models, state.mode);
}

function render(refreshDocument = true) {
  if (!state.result) return;
  const { fragments, name, type, pageCount, pageEstimate, emptyPages } = state.result;
  const flagged = fragments.filter(isMarked);
  const format = fragments.filter(fragment => fragment.formatting);
  const excluded = fragments.filter(fragment => fragment.excluded);
  const scored = fragments.length - excluded.length;
  $("report-name").textContent = [name, type, pageCount ? `Страниц ${pageCount}` : pageEstimate ? `Страниц по данным Word ${pageEstimate}` : ""]
    .filter(Boolean).join(" · ");
  $("flag-count").textContent = flagged.length;
  $("format-count").textContent = format.filter(fragment => fragment.formatStart).length;
  $("scored-count").textContent = scored;
  $("excluded-count").textContent = excluded.length;
  const notes = [];
  if (scored === 0) notes.push("Для оценки нужен связный фрагмент от 35 слов на русском или английском.");
  if (scored && flagged.length === 0) notes.push("При выбранной строгости текстовая модель не выделила фрагменты.");
  if (format.length) notes.push("Фиолетовым отмечены возможные следы вставки. Они сохраняются при смене строгости.");
  if (emptyPages?.length) {
    const preview = emptyPages.slice(0, 8).join(", ");
    notes.push(`Страницы без текстового слоя (${emptyPages.length}): ${preview}${emptyPages.length > 8 ? "…" : ""}.`);
  }
  if (type === "PDF") notes.push("Проверьте порядок извлечённого текста на страницах с колонками и таблицами.");
  message("report-note", notes.join(" "));
  if (refreshDocument) {
    showDocument(state.result, isMarked);
    selectView(state.view, state.result, isMarked);
  }

  document.querySelectorAll("[data-filter]").forEach(button => {
    button.setAttribute("aria-pressed", String(button.dataset.filter === state.filter));
  });
  const filtered = { all: fragments, flagged: fragments.filter(block => isMarked(block) || block.formatting), format, excluded }[state.filter];
  const totalPages = Math.max(1, Math.ceil(filtered.length / pageSize));
  state.page = Math.min(state.page, totalPages - 1);
  const start = state.page * pageSize;
  const items = filtered.slice(start, start + pageSize).map(block => renderFragment(block, isMarked(block)));
  $("fragments").replaceChildren(...(items.length ? items : [element("p", "В этом списке пока нет фрагментов.", "muted")]));
  $("pager").hidden = totalPages <= 1;
  $("previous").disabled = state.page === 0;
  $("next").disabled = state.page + 1 >= totalPages;
  $("pager-position").textContent = `${start + 1}–${Math.min(start + pageSize, filtered.length)} из ${filtered.length}`;
  $("results").hidden = false;
}

function renderMetrics(models) {
  const nodes = [element("p", "В таблицах показано число отметок на отложенных текстах с учётом длины фрагмента. Оформление файлов в этих корпусах отсутствует. Корпуса состоят преимущественно из аннотаций, эссе и отредактированных образцов. Эти замеры не переносятся напрямую на университетские работы.")];
  for (const [language, model] of Object.entries(models)) {
    nodes.push(element("h3", languageNames[language]));
    const scroll = element("div", "", "metrics-scroll");
    const table = element("table");
    const head = table.createTHead().insertRow();
    for (const label of ["Корпус и тип текста", ...MODES.map(mode => mode.name)]) {
      const th = element("th", label);
      th.scope = "col";
      head.append(th);
    }
    const body = table.createTBody();
    for (const [source, kinds] of Object.entries(model.evaluation)) {
      for (const [kind, { total, flags }] of Object.entries(kinds)) {
        const row = body.insertRow();
        const label = element("th", `${source} · ${datasetKinds[kind]}`);
        label.scope = "row";
        row.append(label);
        for (const count of flags) row.insertCell().textContent = `${count} / ${total}`;
      }
    }
    scroll.append(table);
    nodes.push(scroll);
  }
  $("metrics").replaceChildren(...nodes);
}

document.querySelectorAll("[data-input]").forEach(button => {
  button.addEventListener("click", () => selectSource(button.dataset.input));
});
document.querySelectorAll("[data-filter]").forEach(button => {
  button.addEventListener("click", () => {
    state.filter = button.dataset.filter;
    state.page = 0;
    render(false);
  });
});
document.querySelectorAll("[data-view]").forEach(button => {
  button.addEventListener("click", () => {
    state.view = button.dataset.view;
    selectView(state.view, state.result, isMarked);
  });
});
$("paper").addEventListener("click", event => {
  const page = Number(event.target.dataset.pdfPage);
  if (!page) return;
  state.view = "pdf";
  selectView(state.view, state.result, isMarked, page);
  $("original").scrollIntoView({ block: "start" });
});
$("pdf-page").addEventListener("change", event => showPdf(state.result, Number(event.target.value), isMarked));
$("pdf-back").addEventListener("click", () => showPdf(state.result, Number($("pdf-page").value) - 1, isMarked));
$("pdf-forward").addEventListener("click", () => showPdf(state.result, Number($("pdf-page").value) + 1, isMarked));
document.querySelectorAll("[data-method]").forEach(button => {
  button.addEventListener("click", () => { $("method").showModal(); });
});
$("metrics-details").addEventListener("toggle", async event => {
  if (!event.currentTarget.open) return;
  try {
    renderMetrics(await loadModels());
  } catch {
    $("metrics").textContent = "Не удалось загрузить результаты замеров.";
  }
});

$("drop").addEventListener("click", () => $("file").click());
$("file").addEventListener("change", event => {
  selectFile(event.target.files[0]);
  event.target.value = "";
});
for (const name of ["dragover", "drop"]) {
  document.addEventListener(name, event => {
    if (event.dataTransfer.types.includes("Files")) event.preventDefault();
  });
}
$("drop").addEventListener("dragover", event => {
  if (!event.dataTransfer.types.includes("Files")) return;
  event.dataTransfer.dropEffect = state.busy ? "none" : "copy";
  if (!state.busy) $("drop").classList.add("is-over");
});
$("drop").addEventListener("dragleave", event => {
  if (!$("drop").contains(event.relatedTarget)) $("drop").classList.remove("is-over");
});
$("drop").addEventListener("drop", event => {
  $("drop").classList.remove("is-over");
  if (event.dataTransfer.files.length > 1) {
    message("error", "Выберите один документ для проверки.");
    return;
  }
  selectFile(event.dataTransfer.files[0]);
});
$("pasted").addEventListener("input", () => {
  message("error");
  configureInputs();
});
$("analyze").addEventListener("click", () => { void analyze(); });
$("sample-button").addEventListener("click", () => {
  selectSource("text");
  $("pasted").value = demo;
  void analyze({ sample: true });
});
$("mode").addEventListener("change", event => {
  state.mode = Number(event.target.value);
  $("mode-detail").textContent = MODES[state.mode].description;
  state.page = 0;
  render();
});
$("previous").addEventListener("click", () => {
  state.page--;
  render(false);
});
$("next").addEventListener("click", () => {
  state.page++;
  render(false);
});
$("clear").addEventListener("click", () => {
  discardReport();
  state.file = null;
  $("pasted").value = "";
  $("drop-label").textContent = "Выберите файл";
  $("file-detail").textContent = "или перетащите PDF или DOCX сюда";
  message("error");
  configureInputs();
  (state.source === "file" ? $("drop") : $("pasted")).focus();
});
$("mode-detail").textContent = MODES[state.mode].description;
configureInputs();
