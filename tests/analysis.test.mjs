import test from "node:test";
import assert from "node:assert/strict";
import { assess, isFlagged, prepareBlocks } from "../site/analysis.mjs";

test("A new lab after references resumes analysis, while participant instructions stay excluded", () => {
  const blocks = prepareBlocks([
    "Список литературы", "Издание 1", "Лабораторная работа № 4",
    "Инструкция испытуемому на первом этапе: выберите карточку.",
    "Здесь мы измерили время и записали результаты для каждой группы. ".repeat(5),
  ].map(text => ({ text })));
  assert.equal(blocks[1].excluded, "Список источников");
  assert.equal(blocks[3].excluded, "Инструкция участнику");
  assert.equal(blocks[4].excluded, null);
});

test("Formatting signals require context and stay outside table and reference content", () => {
  const imported = { text: "Обсуждение результатов", importStyle: true, fill: "FFFFFF" };
  const notes = assess([
    { text: "Цель: изучить эффект", fill: "FFFFFF", list: true },
    { text: "Методика: тест", fill: "FFFFFF", list: true },
    { text: "Обычное **выделение**" },
    imported, imported, { ...imported, kind: "table" }, { text: "References" }, imported,
  ], {});
  assert.deepEqual(notes.filter(item => item.formatting).map(item => item.id), [4, 5]);
  assert.equal(notes.filter(item => item.formatStart).length, 1);
});

test("Short weak signals need corroboration only in cautious mode", () => {
  const model = { ru: { thresholds: [2, 1, 0] } };
  const block = { language: "ru", score: 3, shortWeak: true };
  assert.equal(isFlagged(block, model, 0), false);
  assert.equal(isFlagged(block, model, 1), true);
  assert.equal(isFlagged({ ...block, formatting: "Markdown" }, model, 0), true);
  assert.equal(isFlagged({ ...block, formatting: "Markdown", score: -1 }, model, 0), false);
});
