import { createReadStream } from "node:fs";
import { writeFile } from "node:fs/promises";
import { createInterface } from "node:readline";
import { chunks, detectLanguage, features, isFlagged, MIN_WORDS, normalize, score, shortWeakSignal, wordsIn } from "../site/analysis.mjs";

const dataset = new URL("../.data/records.jsonl", import.meta.url);
const samples = { ru: [], en: [] };
const seen = { ru: new Map(), en: new Map() };
for await (const line of createInterface({ input: createReadStream(dataset), crlfDelay: Infinity })) {
  const [language, source, split, kind, text] = JSON.parse(line);
  const normalized = normalize(text);
  // Use one passage per record so long samples do not dominate.
  const passage = chunks(normalized.slice(0, 9000), language)
    .find(part => wordsIn(part).length >= MIN_WORDS);
  if (!passage || detectLanguage(wordsIn(passage)) !== language) continue;
  const key = passage.toLowerCase();
  const previous = seen[language].get(key);
  if (previous?.kind === kind) continue;
  if (previous) {
    // A reference paragraph can also occur verbatim inside an edited sample.
    previous.conflict = true;
    continue;
  }
  const sample = { source, split, kind, language, wordCount: wordsIn(passage).length, values: features(passage, language) };
  seen[language].set(key, sample);
  samples[language].push(sample);
}

function fit(rows) {
  const kinds = Object.groupBy(rows, row => row.kind);
  const sourceCounts = Object.fromEntries(Object.entries(kinds).map(([kind, group]) => [
    kind, new Set(group.map(row => row.source)).size,
  ]));
  const sources = Object.groupBy(rows, row => `${row.kind}:${row.source}`);
  const shares = { human: .5, generated: .26, rewritten: .24 };
  const n = rows[0].values.length;
  const means = Array(n).fill(0);
  const scales = Array(n).fill(0);
  const weights = Array(n).fill(0);
  let intercept = 0;
  const weighted = rows.map(row => {
    const peers = sources[`${row.kind}:${row.source}`].length;
    return { ...row, mass: shares[row.kind] / (peers * sourceCounts[row.kind]), label: Number(row.kind !== "human") };
  });
  for (const { values, mass } of weighted) {
    values.forEach((value, i) => { means[i] += value * mass; });
  }
  for (const { values, mass } of weighted) {
    values.forEach((value, i) => { scales[i] += (value - means[i]) ** 2 * mass; });
  }
  scales.forEach((value, i) => { scales[i] = Math.max(.02, Math.sqrt(value)); });
  const standardized = weighted.map(row => ({
    ...row, values: row.values.map((value, i) => (value - means[i]) / scales[i]),
  }));
  for (let iteration = 0; iteration < 135; iteration++) {
    const gradient = Array(n).fill(0);
    let bias = 0;
    for (const { values, label, mass } of standardized) {
      let logit = intercept;
      for (let i = 0; i < n; i++) logit += values[i] * weights[i];
      const error = (1 / (1 + Math.exp(-logit)) - label) * mass;
      bias += error;
      for (let i = 0; i < n; i++) gradient[i] += error * values[i];
    }
    for (let i = 0; i < n; i++) weights[i] -= .36 * (gradient[i] + .025 * weights[i]);
    intercept -= .36 * bias;
  }
  return { means, scales, weights, intercept };
}

function calibrate(validation, model) {
  const human = Object.values(Object.groupBy(validation.filter(row => row.kind === "human"), row => row.source));
  if (!human.length || human.some(group => group.length < 50)) throw new Error("Too few human calibration samples");
  const scores = human.map(group => group.map(row => score(row.values, model)).sort((a, b) => b - a));
  return [.01, .05, .12].map(rate => Math.max(...scores.map(group => group[Math.floor(rate * group.length)] + 1e-8)));
}

function measure(rows, model) {
  const report = {};
  for (const [source, group] of Object.entries(Object.groupBy(rows, row => row.source))) {
    const counts = {};
    for (const [kind, bucket] of Object.entries(Object.groupBy(group, row => row.kind))) {
      const passages = bucket.map(row => ({
        language: row.language,
        score: score(row.values, model),
        shortWeak: shortWeakSignal(row.wordCount, row.values),
      }));
      const models = { [bucket[0].language]: model };
      counts[kind] = {
        total: passages.length,
        flags: model.thresholds.map((_, mode) => passages.filter(part => isFlagged(part, models, mode)).length),
      };
    }
    report[source] = counts;
  }
  return report;
}

const models = {};
for (const [language, rows] of Object.entries(samples)) {
  const partitions = Object.groupBy(rows.filter(row => !row.conflict), row => row.split);
  console.log(language, Object.fromEntries(Object.entries(partitions).map(([key, rows]) => [key, rows.length])));
  const model = fit(partitions.train);
  model.thresholds = calibrate(partitions.validation, model);
  model.evaluation = measure(partitions.test, model);
  models[language] = model;
  console.log(JSON.stringify(model.evaluation));
}
await writeFile(new URL("../site/model.json", import.meta.url), JSON.stringify(models, null, 2) + "\n");
