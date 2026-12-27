// Scan one channel at a time so the worker never needs a second full recording.
import { scanChannel } from "./detector.js";

self.onmessage = ({ data }) => {
  const result = scanChannel(data.raw, data.fs);
  self.postMessage({ progress: result });
  if (data.last) self.postMessage({ done: true });
};
self.postMessage({ ready: true });
