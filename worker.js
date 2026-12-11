import { processRecord } from "./engine.js";

self.onmessage = async ({ data }) => {
  try {
    const result = await processRecord(data, (progress) =>
      self.postMessage({ progress }),
    );
    self.postMessage(
      result,
      result.clean.map((channel) => channel.buffer),
    );
  } catch (error) {
    self.postMessage({ error: error.message });
  }
};
self.postMessage({ ready: true });
