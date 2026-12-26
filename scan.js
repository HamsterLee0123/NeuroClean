// Scan one channel at a time so the worker never needs a second full recording.
import { detectArtifacts } from "./detector.js";

self.onmessage = ({ data }) => {
  const events = detectArtifacts(data.raw, data.fs);
  self.postMessage({ progress: events });
  if (data.last) self.postMessage({ done: true });
};
self.postMessage({ ready: true });
