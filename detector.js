import { extractWindows, score } from "./model/features.js";
import { weights } from "./model/detector-weights.js";

export function detectArtifacts(raw, fs) {
  const windows = extractWindows(raw, fs);
  const events = [];
  for (const type of fs < 80 ? ["blink"] : ["blink", "muscle"]) {
    let active = null;
    for (const { features, start, end } of windows) {
      const confidence = score(features, weights[type]);
      if (confidence < 0.5) {
        active = null;
      } else if (active) {
        active.end = end;
        active.confidence = Math.max(active.confidence, confidence);
      } else {
        active = { type, start, end, confidence };
        events.push(active);
      }
    }
  }
  return events.sort((a, b) => a.start - b.start);
}
