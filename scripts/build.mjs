import { cp, mkdir, readFile, writeFile } from "node:fs/promises";

const root = new URL("../", import.meta.url);
const target = new URL("dist/", root);
const model = JSON.parse(await readFile(new URL("site/model.json", root), "utf8"));
if (!model.ru?.thresholds || !model.en?.thresholds) throw new Error("Missing classification weights");

await cp(new URL("site/", root), target, { recursive: true });
await mkdir(new URL("vendor/pdf/", target), { recursive: true });
await mkdir(new URL("vendor/zip/", target), { recursive: true });
for (const filename of ["pdf.min.mjs", "pdf.worker.min.mjs"]) {
  await cp(new URL(`node_modules/pdfjs-dist/build/${filename}`, root), new URL(`vendor/pdf/${filename}`, target));
}
for (const name of ["cmaps", "standard_fonts", "iccs", "LICENSE"]) {
  await cp(new URL(`node_modules/pdfjs-dist/${name}`, root), new URL(`vendor/pdf/${name}`, target), { recursive: true });
}
for (const [source, filename] of [["dist/zip-native.min.js", "zip-native.min.js"], ["LICENSE", "LICENSE"]]) {
  await cp(new URL(`node_modules/@zip.js/zip.js/${source}`, root), new URL(`vendor/zip/${filename}`, target));
}
await writeFile(new URL(".nojekyll", target), "");
console.log("Site built in dist/");
