import {laneOf} from "./spatial.js";
import { firstEndingAfter } from "./detector.js";

export function closestIndex(events, t) {
  const lo = firstEndingAfter(events, t);
  if (lo === events.length) return lo - 1;
  if (lo === 0) return 0;
  return t - events[lo - 1].end < events[lo].start - t ? lo - 1 : lo;
}

export function drawOverview(root, events, duration, select) {
  root.hidden = !events.length;
  for (const lane of root.querySelectorAll("[data-lane]")) {
    const hits = events.filter((e) => laneOf(e) === lane.dataset.lane);
    lane.querySelector("b").textContent = hits.length;
    const bar = lane.querySelector("button");
    bar.disabled = !hits.length;
    bar.title = "";
    const svg = lane.querySelector("svg");
    // A single path keeps the element count independent of recording length.
    const x = (t) => ((1000 * t) / duration).toFixed(4);
    svg
      .querySelector("path")
      .setAttribute(
        "d",
        hits
          .map((e) => `M${x(e.start)} 2H${x(e.end)}v10H${x(e.start)}Z`)
          .join(""),
      );
    const at = (clientX) => {
      const rect = bar.getBoundingClientRect();
      return closestIndex(
        hits,
        (duration * (clientX - rect.left)) / rect.width,
      );
    };
    bar.onpointermove = hits.length
      ? (e) => {
          const hit = hits[at(e.clientX)];
          bar.title =
            hit.area +
            " · " +
            hit.start.toFixed(3) +
            "–" +
            hit.end.toFixed(3) +
            " s";
        }
      : null;
    let idx = -1;
    bar.onclick = hits.length
      ? (e) => {
          idx = e.detail ? at(e.clientX) : (idx + 1) % hits.length;
          select(hits[idx]);
        }
      : null;
  }
}
