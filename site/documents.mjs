import { isReferenceHeading, MAX_CHARACTERS, normalize, wordsIn, MAX_WORDS } from "./analysis.mjs";

export const MAX_PAGES = 150;
export const MAX_FILE_MB = 30;
const MAX_XML_BYTES = 16 * 1024 * 1024;
const W = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
const W_STRICT = "http://purl.oclc.org/ooxml/wordprocessingml/main";

export class InputError extends Error {}

function pageLimit() {
  return new InputError("Документ превышает лимит в 150 страниц.");
}

function normalizeBlocks(blocks, details) {
  const cleaned = blocks.map(block => ({
    ...block, text: normalize(block.text), invisible: /[\u200b\u200c\u2060]/u.test(block.text),
  }));
  const characters = cleaned.reduce((sum, block) => sum + block.text.length, 0);
  if (characters > MAX_CHARACTERS || cleaned.reduce((sum, block) => sum + wordsIn(block.text).length, 0) > MAX_WORDS) {
    throw new InputError("В документе слишком много текста. Предел проверки — 60 000 слов или 650 000 символов.");
  }
  if (!characters) throw new InputError("В документе нет доступного текста.");
  return { blocks: cleaned, ...details };
}

function xmlDocument(xml) {
  if (/<!DOCTYPE/i.test(xml)) throw new InputError("Этот XML внутри DOCX не поддерживается.");
  const doc = new DOMParser().parseFromString(xml, "application/xml");
  if (doc.querySelector("parsererror")) throw new InputError("Внутренний XML документа повреждён.");
  return doc;
}

async function zipXml(entry, limit = MAX_XML_BYTES) {
  if (entry.encrypted || entry.uncompressedSize > limit) {
    throw new InputError("DOCX защищён или превышает объём, доступный для проверки.");
  }
  let decoder;
  const parts = [];
  let length = 0;
  await entry.getData(new WritableStream({
    write(chunk) {
      length += chunk.byteLength;
      if (length > limit) throw new InputError("Распакованный DOCX превышает допустимый объём.");
      if (!decoder) {
        const [first, second] = chunk;
        const littleEndian = (first === 255 && second === 254) || (first === 60 && second === 0);
        const bigEndian = (first === 254 && second === 255) || (first === 0 && second === 60);
        decoder = new TextDecoder(littleEndian ? "utf-16le" : bigEndian ? "utf-16be" : "utf-8");
      }
      parts.push(decoder.decode(chunk, { stream: true }));
    },
  }), { useWebWorkers: false, checkSignature: true });
  if (!decoder) throw new InputError("Внутренний XML документа пуст.");
  parts.push(decoder.decode());
  return xmlDocument(parts.join(""));
}

function wordXmlBlocks(doc, styles) {
  const ns = doc.documentElement.namespaceURI;
  if (doc.documentElement.localName !== "document" || ![W, W_STRICT].includes(ns)) {
    throw new InputError("Внутри архива отсутствует основной документ Word.");
  }
  const body = doc.getElementsByTagNameNS(ns, "body")[0];
  if (!body) throw new InputError("Не удалось прочитать содержимое Word.");
  const blocks = [];
  const layout = [];
  const ids = new Map();
  function nodeId(node) {
    if (!ids.has(node)) ids.set(node, ids.size + 1);
    return ids.get(node);
  }
  const styleNames = new Map();
  for (const style of styles?.getElementsByTagNameNS(ns, "style") ?? []) {
    const name = style.getElementsByTagNameNS(ns, "name")[0]?.getAttributeNS(ns, "val");
    styleNames.set(style.getAttributeNS(ns, "styleId"), name);
  }
  const attr = (node, tag, key = "val") => node?.getElementsByTagNameNS(ns, tag)[0]?.getAttributeNS(ns, key);
  const enabled = (node, tag) => {
    const prop = node?.getElementsByTagNameNS(ns, tag)[0];
    return Boolean(prop && !["0", "false", "off"].includes(prop.getAttributeNS(ns, "val")));
  };
  const headings = /^(?:heading|заголовок|title|название|subtitle|подзаголовок)\s*\d*$/iu;
  const paragraphs = body.getElementsByTagNameNS(ns, "p");
  for (const paragraph of paragraphs) {
    if (paragraph.parentElement.closest("*|p, *|del, *|moveFrom")) continue;
    const walker = doc.createTreeWalker(paragraph, NodeFilter.SHOW_ELEMENT, {
      acceptNode(node) {
        return node.namespaceURI === ns && !["del", "moveFrom", "p", "drawing", "pict"].includes(node.localName)
          ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_REJECT;
      },
    });
    const parts = [];
    const runs = [];
    const properties = paragraph.getElementsByTagNameNS(ns, "pPr")[0];
    let fill = attr(properties, "shd", "fill");
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      if (!["t", "tab", "br", "cr"].includes(node.localName)) continue;
      const text = node.localName === "t" ? node.textContent : " ";
      const props = node.parentElement.getElementsByTagNameNS(ns, "rPr")[0];
      fill ||= attr(props, "shd", "fill");
      parts.push(text);
      runs.push({ text, bold: enabled(props, "b"), italic: enabled(props, "i") });
    }
    const style = attr(properties, "pStyle") ?? "";
    const name = styleNames.get(style) || style;
    const cell = paragraph.closest("*|tc");
    const kind = cell ? "table" : headings.test(name) ? "heading" : "text";
    const list = Boolean(attr(properties, "numId"));
    const importStyle = [style, name].some(value => /^ds-markdown-paragraph$/i.test(value));
    const images = Array.from(paragraph.getElementsByTagNameNS("*", "blip"),
      image => image.getAttributeNS("http://schemas.openxmlformats.org/officeDocument/2006/relationships", "embed")).filter(Boolean);
    if (!cell && !images.length && !parts.join("").trim()) continue;
    blocks.push({ text: parts.join(""), kind, list, importStyle,
      fill: /^[a-f\d]{6}$/i.test(fill) ? fill.toUpperCase() : null });
    const info = { runs, images, align: attr(properties, "jc") };
    if (cell) {
      info.table = nodeId(cell.closest("*|tbl"));
      info.row = nodeId(cell.closest("*|tr"));
      info.cell = nodeId(cell);
      info.span = Math.min(64, Number(attr(cell, "gridSpan")) || 1);
    }
    layout.push(info);
  }
  const explicitBreaks = Array.from(body.getElementsByTagNameNS(ns, "br"))
    .filter(node => node.getAttributeNS(ns, "type") === "page").length;
  const renderedBreaks = body.getElementsByTagNameNS(ns, "lastRenderedPageBreak").length;
  if (Math.max(explicitBreaks, renderedBreaks) >= MAX_PAGES) throw pageLimit();
  return { blocks, layout };
}

async function wordImages(entries, layout) {
  const images = new Map();
  const rels = entries.find(entry => entry.filename === "word/_rels/document.xml.rels");
  const wanted = new Set(layout.flatMap(item => item.images));
  if (!rels || !wanted.size) return images;
  const links = await zipXml(rels, 1024 * 1024);
  let budget = 24 * 1024 * 1024;
  for (const link of links.getElementsByTagNameNS("*", "Relationship")) {
    const id = link.getAttribute("Id");
    const path = link.getAttribute("Target") ?? "";
    if (!wanted.has(id) || link.getAttribute("TargetMode") === "External") continue;
    const match = /^media\/[^/\\]+\.(png|jpe?g|gif|webp)$/i.exec(path);
    if (!match) continue;
    const entry = entries.find(item => item.filename === "word/" + path);
    if (!entry || entry.uncompressedSize > budget || entry.encrypted) continue;
    const type = "image/" + match[1].toLowerCase().replace(/^jpg$/, "jpeg");
    try {
      const blob = await entry.getData(new globalThis.zip.BlobWriter(type), { useWebWorkers: false, checkSignature: true });
      budget -= blob.size;
      images.set(id, blob);
    } catch {
      // Some Word files have readable text but individual images with a bad ZIP checksum.
      continue;
    }
  }
  return images;
}

async function openDocx(file) {
  const { BlobReader, ZipReader } = globalThis.zip;
  const zip = new ZipReader(new BlobReader(file));
  try {
    const entries = await zip.getEntries();
    const main = entries.find(entry => entry.filename === "word/document.xml");
    if (!main) throw new InputError("Не удалось найти документ Word. Выберите файл DOCX.");
    const props = entries.find(entry => entry.filename === "docProps/app.xml");
    const meta = props ? await zipXml(props, 256 * 1024) : null;
    const pageValue = Number(meta?.getElementsByTagNameNS("*", "Pages")[0]?.textContent);
    const pageEstimate = Number.isSafeInteger(pageValue) && pageValue > 0 ? pageValue : null;
    if (pageEstimate > MAX_PAGES) throw pageLimit();
    const styles = entries.find(entry => entry.filename === "word/styles.xml");
    const { blocks, layout } = wordXmlBlocks(await zipXml(main), styles ? await zipXml(styles) : null);
    const images = await wordImages(entries, layout);
    return normalizeBlocks(blocks, { type: "DOCX", pageEstimate, layout, images });
  } finally {
    await zip.close();
  }
}

function pdfTextBlocks(items, page) {
  const lines = [];
  let text = "";
  let first = null;
  let last = null;
  function flush() {
    if (text.trim() && first) lines.push({ text: text.trim(), ...first });
    text = "";
    first = null;
    last = null;
  }
  for (const item of items) {
    if (!("str" in item)) continue;
    if (!item.str.trim()) {
      if (text && item.str) text += item.str;
      if (item.hasEOL) flush();
      continue;
    }
    const [, , , scale, x, y] = item.transform;
    const height = Math.abs(scale) || item.height || 10;
    const discontinuity = last && (Math.abs(y - last.y) > Math.max(2, height * .48)
      || (last.end - x > height * 2) || x - last.end > height * 4);
    if (discontinuity) flush();
    if (last && x - last.end > height * .15 && !/\s$/.test(text)) text += " ";
    first ??= { x, y, height };
    last = { y, end: x + item.width };
    text += item.str;
    if (item.hasEOL) flush();
  }
  flush();

  const offsets = lines.slice(1).map((line, i) => lines[i].y - line.y)
    .filter((offset, i) => offset > 2 && offset < lines[i].height * 2.4).sort((a, b) => a - b);
  const typicalGap = offsets[Math.floor(offsets.length / 2)];
  const blocks = [];
  let paragraph = "";
  let start = null;
  for (const [index, line] of lines.entries()) {
    const previous = lines[index - 1];
    const gap = previous && previous.y - line.y;
    const heading = previous && previous.text.length < 60 && /^(?:\d+(?:\.\d+)*\.?\s+|[A-ZА-ЯЁ])/.test(previous.text)
      && !/[.!?]$/.test(previous.text) && gap > previous.height * 1.65;
    if (start && (heading || isReferenceHeading(previous.text) || isReferenceHeading(line.text)
      || gap < 0 || gap > Math.max(line.height * 1.7, (typicalGap ?? 0) * 1.42)
      || (line.x - start.x > line.height * 1.1 && /[.!?]$/.test(previous.text)))) {
      blocks.push({ text: paragraph, page });
      start = null;
      paragraph = "";
    }
    start ??= line;
    if (/[\p{L}]-$/u.test(paragraph) && /^\p{Ll}/u.test(line.text)) {
      paragraph = paragraph.slice(0, -1) + line.text;
    } else {
      paragraph += (paragraph ? " " : "") + line.text;
    }
  }
  if (paragraph) blocks.push({ text: paragraph, page });
  return blocks;
}

async function openPdf(file, progress) {
  const pdfjs = await import("./vendor/pdf/pdf.min.mjs");
  const vendor = new URL("./vendor/pdf/", import.meta.url);
  pdfjs.GlobalWorkerOptions.workerSrc = new URL("pdf.worker.min.mjs", vendor).href;
  const task = pdfjs.getDocument({
    data: new Uint8Array(await file.arrayBuffer()),
    cMapUrl: new URL("cmaps/", vendor).href,
    standardFontDataUrl: new URL("standard_fonts/", vendor).href,
    iccUrl: new URL("iccs/", vendor).href,
    useWasm: false,
    disableFontFace: true,
    isEvalSupported: false,
  });
  let retained = false;
  try {
    const pdf = await task.promise;
    if (pdf.numPages > MAX_PAGES) throw pageLimit();
    const blocks = [];
    const emptyPages = [];
    let length = 0;
    for (let i = 1; i <= pdf.numPages; i++) {
      progress(i, pdf.numPages);
      const page = await pdf.getPage(i);
      const { items } = await page.getTextContent();
      const contents = pdfTextBlocks(items, i);
      page.cleanup();
      if (!contents.length) emptyPages.push(i);
      for (const block of contents) {
        length += block.text.length;
        if (length > MAX_CHARACTERS) throw new InputError("Текст PDF превышает предел в 650 000 символов.");
        blocks.push(block);
      }
    }
    if (!blocks.length) {
      throw new InputError("В PDF отсутствует текстовый слой. Откройте версию с распознанным текстом или вставьте текст вручную.");
    }
    const result = normalizeBlocks(blocks, { type: "PDF", pageCount: pdf.numPages, emptyPages, pdf });
    retained = true;
    return result;
  } catch (error) {
    if (error.name === "PasswordException") throw new InputError("PDF защищён паролем. Откройте копию без пароля.");
    throw error;
  } finally {
    if (!retained) await task.destroy();
  }
}

export async function readDocument(file, progress) {
  const extension = file.name.split(".").pop().toLowerCase();
  if (!["pdf", "docx"].includes(extension)) throw new InputError("Выберите файл PDF или DOCX.");
  if (file.size === 0) throw new InputError("Файл пуст.");
  if (file.size > MAX_FILE_MB * 1024 * 1024) throw new InputError("Размер файла превышает 30 МБ.");
  return extension === "pdf" ? openPdf(file, progress) : openDocx(file);
}

export function readPastedText(text, name = "Вставленный текст") {
  return normalizeBlocks(normalize(text).split(/\n+/).map(line => ({ text: line })), { type: "Текст", name });
}
