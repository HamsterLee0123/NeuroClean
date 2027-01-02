import {plan,profileAudit} from "./profile.js";
import { makeFilter } from "./preprocess.js";
import { fitEOG } from "./eog-regression.js";
import { autoClean } from "./auto-clean.js";
import { laggedECG } from "./cardiac.js";
import { deepDenoise } from "./preservation.js";
import { makeArtifactProcessor } from "./artifacts.js";
import { denoise, calculateMetrics } from "./signal.js";

export const windowModels = ["T", "F", "mlp", "cnn", "unet"];

// The worker and the in-page path execute exactly the same DSP and metrics.
export async function processRecord(payload,onProgress,beforeChannel) {
  const {record,config}=payload;
  const p=config.profile;
  if (!p) return runMethod(payload,onProgress,beforeChannel);
  const {mode,events}=plan(record,p);
  if (p.eyeSync && (!p.eyeSync.ok || !p.eyeVerified || mode!=="observe" ||
      ![p.study,p.target].includes("eye"))) throw Error("Invalid eye synchronization");
  if (!p.confirmed || mode!==config.mode || (mode==="filter" && (config.notchHz!==p.notchHz || config.highpassHz || config.lowpassHz))) throw Error("Invalid research plan");
  const profile={...p,fs:record.fs,times:events.map(e=>e.onset).sort((a,b)=>a-b)};
  const result=await runMethod({...payload,profile},v=>onProgress(v*.9),beforeChannel);
  result.metrics.profileAudit=profileAudit(record,result.clean,p,events,payload.eyeInput);
  onProgress(1);
  return result;
}

async function runMethod(
  { record, config, model, scan, profile },
  onProgress,
  beforeChannel,
) {
  if (config.mode === "auto")
    return autoClean(record, scan, onProgress, beforeChannel, undefined, profile,
      !profile && config.branch === "NC-auto-Mix" && config.emgRegression === true, config.emgOnly === true);
  const started = performance.now();
  const clean = [];
  const lags = [];
  const eog = config.mode === "eog" ? fitEOG(record, config.byEvent) : null;
  if (eog && !eog.indices.length) throw Error(eog.valid.length
    ? "可靠且不重叠的眨眼不足 3 次，未拟合。"
    : "没有可用的同步 EOG。" + eog.report.excluded.map(e=>e.name+" "+e.reason).join("、"));
  const process = config.mode === "filter" ? makeFilter(record, config) : eog ? eog.correct :
    config.mode === "targeted"
      ? config.lagged && config.strength > 0
        ? laggedECG(record, config, lags)
        : makeArtifactProcessor(record, config)
      : windowModels.includes(config.mode)
        ? (channel) => deepDenoise(channel, record.fs, config)
        : (channel) =>
            denoise(channel, record.fs, config.strength, config.mode, model);
  for (const [i, channel] of record.channels.entries()) {
    if (beforeChannel) await beforeChannel();
    const unflagged=profile && config.mode==="filter" && !record.qc[i].lines?.includes(config.notchHz);
    clean.push(
      (record.types && record.types[i] !== "EEG") || unflagged || config.mode === "observe" || config.strength === 0
        ? channel.slice()
        : process(channel, i),
    );
    onProgress((i + 1) / record.channels.length);
  }
  const metrics = calculateMetrics(record, clean);
  if (eog) metrics.eogRegression = eog.report;
  if (lags.length) metrics.lags = lags;
  metrics.seconds = (performance.now() - started) / 1000;
  return { clean, metrics };
}

// A null reply means that the worker transport failed. Errors returned by the
// processing code (e.g. an invalid ECG reference) are reported to the caller.
export function tryWorker(createWorker, payload, signal, onProgress) {
  return new Promise((resolve, reject) => {
    let worker, startupTimer;
    function cleanup() {
      clearTimeout(startupTimer);
      signal.removeEventListener("abort", unavailable);
      if (worker) {
        worker.onmessage = worker.onerror = worker.onmessageerror = null;
        worker.terminate();
      }
    }
    function unavailable() {
      cleanup();
      resolve(null);
    }
    function send(message) {
      try {
        worker.postMessage(message);
      } catch {
        unavailable();
      }
    }
    if (signal.aborted) return unavailable();
    try {
      worker = createWorker();
    } catch {
      return unavailable();
    }
    signal.addEventListener("abort", unavailable, { once: true });
    // Only time out bootstrapping. A large recording may legitimately take
    // longer once the worker has loaded and acknowledged readiness.
    startupTimer = setTimeout(unavailable, 5000);
    worker.onerror = (event) => {
      event.preventDefault();
      unavailable();
    };
    worker.onmessageerror = unavailable;
    worker.onmessage = ({ data }) => {
      if (data.ready) {
        clearTimeout(startupTimer);
        send(payload);
      } else if (data.progress !== undefined) {
        onProgress(data.progress, send);
      } else {
        cleanup();
        if (data.error) reject(new Error(data.error));
        else resolve(data);
      }
    };
  });
}
