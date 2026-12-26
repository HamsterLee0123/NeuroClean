import test from "node:test";
import assert from "node:assert/strict";
import { closestIndex } from "../event-strip.js";
import { peakLeads } from "../montage.js";

const blink = (start, end) => ({ type: "blink", start, end });
const muscle = (start, end) => ({ type: "muscle", start, end });

test("the overview selects the closest event on its own lane", () => {
  const lane = [blink(1, 2), blink(4, 5), blink(8, 9)];
  assert.deepEqual(
    [0, 1, 1.99, 2, 2.9, 3, 4, 7.9, 10].map((t) => closestIndex(lane, t)),
    [0, 0, 0, 0, 0, 1, 1, 2, 2],
  );
  assert.equal(closestIndex([], 1), -1);
});

test("peak leads preserve simultaneous eye and muscle events with exclusive ends", () => {
  const leads = [
    [blink(0, 10), muscle(1, 2), muscle(4, 5)],
    [muscle(2, 4), blink(3, 4), blink(5, 6)],
    [],
  ];
  for (const type of ["blink", "muscle"]) {
    for (let peak = 0; peak <= 11; peak += 0.125) {
      const expected = leads.flatMap((events, i) =>
        events.some((e) => e.type === type && e.start <= peak && peak < e.end)
          ? [i]
          : [],
      );
      assert.deepEqual(peakLeads(leads, { type, peak }), expected);
    }
  }
});
