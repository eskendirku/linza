import { assess } from "./analysis.mjs";

self.addEventListener("message", ({ data }) => {
  try {
    self.postMessage({ fragments: assess(data.blocks, data.models) });
  } catch {
    self.postMessage({ failed: true });
  }
});
