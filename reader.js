import { readRecording } from "./formats.js";
self.onmessage = async ({ data }) => {
  try {
    const record = await readRecording(data.files, data.options);
    self.postMessage(
      { record },
      record.channels.map((a) => a.buffer),
    );
  } catch (e) {
    self.postMessage({ error: e.message });
  }
};
self.postMessage({ ready: true });
