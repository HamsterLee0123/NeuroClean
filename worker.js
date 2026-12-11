import { makeArtifactProcessor } from "./artifacts.js";
import { denoise, calculateMetrics } from "./signal.js";
let model;
self.onmessage = async ({ data: { record, ...config } }) => {
  const { mode, strength } = config;
  try {
    if (!model && mode === "neural") {
      const response = await fetch("./model/spectral-mask.json");
      if (!response.ok) throw Error("模型加载失败，请刷新后重试。");
      model = await response.json();
    }
    const started = performance.now(),
      clean = [];
    const process =
      mode === "targeted"
        ? makeArtifactProcessor(record, config)
        : (channel) => denoise(channel, record.fs, strength, mode, model);
    for (const [i, channel] of record.channels.entries()) {
      clean.push(process(channel, i));
      self.postMessage({ progress: (i + 1) / record.channels.length });
    }
    const metrics = calculateMetrics(record, clean);
    metrics.seconds = (performance.now() - started) / 1000;
    self.postMessage(
      { clean, metrics },
      clean.map((c) => c.buffer),
    );
  } catch (e) {
    self.postMessage({ error: e.message });
  }
};
