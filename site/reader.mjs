const $ = id => document.getElementById(id);
let marks = [];
let current = -1;
let renderTask;
let request = 0;
const urls = new Map();

function add(parent, tag, className, text) {
  const child = document.createElement(tag);
  if (className) child.className = className;
  if (text) child.textContent = text;
  parent.append(child);
  return child;
}

function stopRendering() {
  request++;
  renderTask?.cancel();
  renderTask = null;
  $("pdf-sheet").replaceChildren();
}

export function resetReader() {
  stopRendering();
  for (const url of urls.values()) URL.revokeObjectURL(url);
  urls.clear();
  marks = [];
  current = -1;
  $("paper").replaceChildren();
  $("pdf-page").replaceChildren();
}

function addRuns(parent, runs) {
  for (const run of runs) {
    let container = parent;
    if (run.bold) container = add(container, "strong");
    if (run.italic) container = add(container, "em");
    container.append(run.text);
  }
}

function addImages(parent, info, images) {
  for (const id of info.images) {
    if (!images.has(id)) {
      add(parent, "span", "missing-image", "Рисунок не удалось показать");
      continue;
    }
    if (!urls.has(id)) urls.set(id, URL.createObjectURL(images.get(id)));
    const image = add(parent, "img");
    image.loading = "lazy";
    image.alt = "Иллюстрация из документа";
    image.src = urls.get(id);
  }
}

function wordCell(paper, tables, info) {
  if (!tables.has(info.table)) {
    const wrap = add(paper, "div", "table-wrap");
    tables.set(info.table, add(wrap, "table"));
  }
  if (!tables.has(info.row)) tables.set(info.row, add(tables.get(info.table), "tr"));
  if (!tables.has(info.cell)) {
    const cell = add(tables.get(info.row), "td");
    cell.colSpan = info.span;
    tables.set(info.cell, cell);
  }
  return tables.get(info.cell);
}

function addNote(container, text, kind) {
  const note = add(container, "div", "reader-note " + kind, text);
  note.tabIndex = -1;
  marks.push(note);
}

export function showDocument(result, isMarked) {
  const paper = $("paper");
  const content = document.createDocumentFragment();
  const bySource = Object.groupBy(result.fragments, block => block.sourceIndex);
  const tables = new Map();
  const lastId = marks[current]?.dataset.id;
  marks = [];
  let page = 0;
  for (let index = 0; index < result.blocks.length; index++) {
    const source = result.blocks[index];
    const parts = bySource[index] ?? [];
    const info = result.layout?.[index];
    if (source.page && source.page !== page) {
      page = source.page;
      const link = add(content, "button", "page-link text-button", "Страница " + page + " · Открыть PDF ↗");
      link.type = "button";
      link.dataset.pdfPage = page;
    }
    const parent = info?.table ? wordCell(content, tables, info) : content;
    const para = add(parent, "div", "paragraph");
    if (source.kind === "heading") para.classList.add("heading");
    if (source.list) para.classList.add("list-item");
    if (info?.align === "center") para.classList.add("centered");
    if (parts[0]?.formatting) para.classList.add("imported");
    if (parts[0]?.formatStart) {
      addNote(para, "Оформление · " + parts[0].formatting, "format");
      marks.at(-1).dataset.id = "format-" + index;
    }
    for (const part of parts) {
      const flagged = isMarked(part);
      if (flagged) {
        const explanation = part.reasons.length ? part.reasons.join(" · ") : "Совокупность признаков выше порога";
        addNote(para, "Текст · " + explanation, "text");
        marks.at(-1).dataset.id = "text-" + part.id;
      }
      const span = add(para, flagged ? "mark" : "span");
      if (part.language) span.lang = part.language;
      if (info && parts.length === 1) addRuns(span, info.runs);
      else span.textContent = part.text + " ";
    }
    if (info) addImages(para, info, result.images);
  }
  paper.replaceChildren(content);
  current = marks.findIndex(mark => mark.dataset.id === lastId);
  updateJump();
}

function updateJump() {
  $("jump").hidden = !marks.length || $("reader").hidden;
  $("mark-position").textContent = current < 0 ? "К отметкам (" + marks.length + ")" : (current + 1) + " из " + marks.length;
  if (current >= 0) marks[current].classList.add("current");
}

function jump(delta) {
  if (!marks.length) return;
  marks[current]?.classList.remove("current");
  if (current < 0) current = delta === 1 ? 0 : marks.length - 1;
  else current = (current + delta + marks.length) % marks.length;
  updateJump();
  marks[current].scrollIntoView({ block: "center" });
}

$("back-mark").addEventListener("click", () => jump(-1));
$("forward-mark").addEventListener("click", () => jump(1));

export async function showPdf(result, number, isMarked) {
  stopRendering();
  const ownRequest = request;
  const select = $("pdf-page");
  if (!select.options.length) {
    for (let i = 1; i <= result.pageCount; i++) select.add(new Option(String(i), String(i)));
  }
  select.value = String(number);
  $("pdf-back").disabled = number === 1;
  $("pdf-forward").disabled = number === result.pageCount;
  $("pdf-status").textContent = "Открываем страницу…";
  try {
    const page = await result.pdf.getPage(number);
    if (request !== ownRequest) return;
    const base = page.getViewport({ scale: 1 });
    const scale = Math.min(1700 / base.width, 2400 / base.height);
    const viewport = page.getViewport({ scale });
    const canvas = document.createElement("canvas");
    canvas.width = Math.ceil(viewport.width);
    canvas.height = Math.ceil(viewport.height);
    canvas.setAttribute("aria-label", "Оригинал · страница " + number);
    renderTask = page.render({ canvas, viewport });
    await renderTask.promise;
    if (request !== ownRequest) return;
    const count = result.fragments.filter(item => item.page === number && (isMarked(item) || item.formatStart)).length;
    $("pdf-status").textContent = result.emptyPages.includes(number) ? "На странице нет текстового слоя."
      : "Отметок на странице — " + count + ". Подсветка доступна в режиме «Документ».";
    $("pdf-sheet").replaceChildren(canvas);
    page.cleanup();
  } catch {
    if (request === ownRequest) $("pdf-status").textContent = "Не удалось показать страницу. Извлечённый текст доступен в режиме «Документ».";
  }
}

export function selectView(view, result, isMarked, page) {
  for (const button of document.querySelectorAll("[data-view]")) {
    button.setAttribute("aria-pressed", String(button.dataset.view === view));
    if (button.dataset.view === "pdf") button.hidden = !result.pdf;
  }
  $("reader").hidden = view !== "document";
  $("cards").hidden = view !== "fragments";
  $("original").hidden = view !== "pdf";
  updateJump();
  if (view === "pdf") void showPdf(result, page || Number($("pdf-page").value) || 1, isMarked);
  else stopRendering();
}
