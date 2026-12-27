import { fitICA } from "./fastica.js";
import { processRecord } from "./engine.js";

self.onmessage = async ({ data }) => {
  try {
    if (data.ica) {
      self.postMessage(
        fitICA(data.ica, (progress) => self.postMessage({ progress })),
      );
      return;
    }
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
