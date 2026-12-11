export const samples = [
  {
    id: "rest",
    name: "静息态脑电",
    file: "resting_state_01.csv",
    description: "闭眼静息 · 混合噪声",
    fs: 256,
    seconds: 30,
    seed: 17,
  },
  {
    id: "line",
    target: "mains",
    name: "工频干扰样本",
    file: "line_noise_02.csv",
    description: "50 Hz 工频 · α 节律",
    fs: 256,
    seconds: 20,
    seed: 72,
  },
  {
    id: "muscle",
    target: "muscle",
    name: "肌电干扰样本",
    file: "muscle_artifact_03.csv",
    description: "间歇性肌电 · 宽带噪声",
    fs: 250,
    seconds: 24,
    seed: 39,
  },
  {
    id: "blink",
    target: "blink",
    name: "眨眼伪迹样本",
    file: "eye_blinks.csv",
    description: "额前优势的孤立慢脉冲",
    fs: 256,
    seconds: 20,
    seed: 51,
  },
  {
    id: "drift",
    target: "drift",
    name: "基线漂移样本",
    file: "baseline_drift.csv",
    description: "缓慢起伏的电极基线",
    fs: 256,
    seconds: 30,
    seed: 19,
  },
  {
    id: "spike",
    target: "spike",
    name: "电极尖峰样本",
    file: "electrode_spikes.csv",
    description: "短时电极跳变 · 正负尖峰",
    fs: 256,
    seconds: 18,
    seed: 67,
  },
  {
    id: "ecg",
    target: "ecg",
    name: "心电串扰样本",
    file: "cardiac_artifacts.csv",
    description: "8 路 EEG 与同步 ECG 参考",
    fs: 256,
    seconds: 20,
    seed: 83,
  },
];
function cardiacWave(t) {
  const phase = (t % 0.91) - 0.32;
  const peak = (center, width) =>
    Math.exp(-0.5 * ((phase - center) / width) ** 2);
  return (
    240 * peak(0, 0.014) - 50 * peak(0.032, 0.018) + 32 * peak(0.22, 0.045)
  );
}
const tau = 2 * Math.PI;
const clip = (x, lo, hi) => Math.min(hi, Math.max(lo, x));
export function demo(id = "rest") {
  const item = samples.find((s) => s.id === id) || samples[0];
  const { fs, seconds } = item,
    names = ["Fp1", "Fp2", "F3", "F4", "C3", "C4", "O1", "O2"];
  let seed = item.seed;
  function random() {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed / 4294967296;
  }
  const reference = [],
    channels = [];
  for (let ch = 0; ch < names.length; ch++) {
    const clean = new Float32Array(fs * seconds),
      raw = new Float32Array(clean.length);
    let slow = 0,
      fast = 0;
    for (let i = 0; i < raw.length; i++) {
      const t = i / fs,
        p = ch * 0.51,
        rnd = random() + random() + random() - 1.5;
      slow = 0.94 * slow + 1.9 * rnd;
      fast = 0.7 * fast + 2.5 * (random() - 0.5);
      clean[i] =
        8 *
          Math.sin(tau * (8.7 * t + 0.13 * Math.sin(t * 3)) + p) *
          (1 + 0.57 * Math.sin(t * 4.1 + p)) +
        5.3 * Math.sin(tau * 4.6 * t + p) +
        3.4 * Math.sin(tau * 14.3 * t + p) +
        slow +
        fast;
      const blink = Math.max(0, Math.cos((tau * (t - 0.62)) / 2.53)) ** 70;
      const burst = Math.max(0, Math.cos((tau * (t - 0.34)) / 1.61)) ** 8;
      const line = Math.sin(tau * 50 * t + p);
      let artifact;
      switch (item.id) {
        case "blink":
          artifact =
            [130, 120, 75, 72, 45, 42, 24, 22][ch] *
            Math.max(0, Math.cos((tau * (t - 0.85)) / 3.3)) ** 42;
          break;
        case "muscle":
          artifact =
            burst *
            (55 * rnd +
              16 * Math.sin(tau * 43.5 * t + p) +
              11 * Math.sin(tau * 68 * t));
          break;
        case "line":
          artifact = 24 * line;
          break;
        case "drift":
          artifact =
            29 * Math.sin(tau * 0.18 * t + p) + 8 * Math.cos(tau * 0.08 * t);
          break;
        case "spike": {
          const period = Math.round(fs * 1.83),
            shifted = i + 21 * ch;
          artifact =
            shifted % period === 110 || shifted % period === 111
              ? 108 * (-1) ** Math.floor(shifted / period)
              : 0;
          break;
        }
        case "ecg":
          artifact = (0.21 + ch * 0.025) * cardiacWave(t);
          break;
        default:
          artifact =
            8.5 * line +
            4 * Math.sin(tau * 0.5 * t + p) +
            rnd * (13 + 21 * burst) +
            26 * blink;
      }
      raw[i] = clean[i] + artifact;
    }
    channels.push(raw);
    reference.push(clean);
  }
  if (item.id === "ecg") {
    const lead = Float32Array.from({ length: fs * seconds }, (_, i) =>
      cardiacWave(i / fs),
    );
    names.push("ECG");
    channels.push(lead);
    reference.push(lead.slice());
  }
  return { name: item.file, fs, names, channels, reference, sample: item.id };
}
export function fft(re, im, inverse = false) {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) {
      [re[i], re[j]] = [re[j], re[i]];
      [im[i], im[j]] = [im[j], im[i]];
    }
  }
  for (let len = 2; len <= n; len *= 2) {
    const angle = ((inverse ? 1 : -1) * tau) / len,
      c = Math.cos(angle),
      s = Math.sin(angle);
    for (let start = 0; start < n; start += len) {
      let wr = 1,
        wi = 0;
      for (let j = 0; j < len / 2; j++) {
        const a = start + j,
          b = a + len / 2,
          tr = wr * re[b] - wi * im[b],
          ti = wr * im[b] + wi * re[b];
        re[b] = re[a] - tr;
        im[b] = im[a] - ti;
        re[a] += tr;
        im[a] += ti;
        const next = wr * c - wi * s;
        wi = wr * s + wi * c;
        wr = next;
      }
    }
  }
  if (inverse)
    for (let i = 0; i < n; i++) {
      re[i] /= n;
      im[i] /= n;
    }
}
function predict(model, input, hidden, second) {
  let prev = input;
  for (let k = 0; k < 3; k++) {
    const bias = model.biases[k],
      w = model.weights[k],
      out = k === 0 ? hidden : second;
    for (let j = 0; j < bias.length; j++) {
      let value = bias[j];
      for (let i = 0; i < w.length; i++) value += w[i][j] * prev[i];
      if (k === 2) return clip(value, 0, 1);
      out[j] = Math.tanh(value);
    }
    prev = out;
  }
}
export function denoise(raw, fs, strength, mode, model) {
  const n = clip(2 ** Math.round(Math.log2(fs)), 32, 2048),
    hop = n / 2;
  const win = Float64Array.from({ length: n }, (_, i) =>
    Math.sin((Math.PI * (i + 0.5)) / n),
  );
  const result = new Float32Array(raw.length),
    re = new Float64Array(n),
    im = new Float64Array(n),
    p = new Float64Array(hop + 1);
  const hidden = new Float64Array(16),
    second = new Float64Array(8),
    input = new Float64Array(5);
  const floorLo = Math.min(hop, Math.ceil(fs < 70 ? n * 0.35 : (35 * n) / fs));
  const floorHi = Math.min(hop, Math.floor((90 * n) / fs));
  for (let start = -hop; start < raw.length; start += hop) {
    im.fill(0);
    for (let i = 0; i < n; i++)
      re[i] = raw[clip(start + i, 0, raw.length - 1)] * win[i];
    fft(re, im);
    let base = 0,
      count = 0;
    for (let j = 0; j <= hop; j++) {
      p[j] = re[j] ** 2 + im[j] ** 2;
      const f = (j * fs) / n;
      if (f >= 3 && f <= 30) {
        base += p[j];
        count++;
      }
    }
    base = base / Math.max(1, count) + 1e-12;
    const floor = p.slice(floorLo, floorHi + 1).sort();
    input[3] =
      clip(
        Math.log10((floor[Math.floor(floor.length / 2)] || 0) / base + 1e-10),
        -5,
        3,
      ) / 3;
    for (let j = 0; j <= hop; j++) {
      const f = (j * fs) / n;
      let gain;
      if (mode === "neural") {
        let local = 0;
        for (let k = -2; k <= 2; k++) local += p[clip(j + k, 0, hop)] / 5;
        input[0] = Math.log1p(f) / 4;
        input[1] = clip(Math.log10(p[j] / base + 1e-10), -5, 3) / 3;
        input[2] = clip(Math.log10(p[j] / (local + 1e-12) + 1e-10), -4, 1) / 2;
        input[4] = Math.exp(
          -0.5 * (Math.min(Math.abs(f - 50), Math.abs(f - 60)) / 1.5) ** 2,
        );
        gain = predict(model, input, hidden, second);
      } else gain = (1 - Math.exp(-((f / 1.2) ** 4))) / (1 + (f / 40) ** 12);
      gain = 1 - (strength / 100) * (1 - gain);
      re[j] *= gain;
      im[j] *= gain;
      if (j > 0 && j < hop) {
        re[n - j] *= gain;
        im[n - j] *= gain;
      }
    }
    fft(re, im, true);
    for (let i = Math.max(0, -start); i < Math.min(n, raw.length - start); i++)
      result[start + i] += re[i] * win[i];
  }
  return result;
}
export function spectrum(values, fs, start, span) {
  const n = clip(2 ** Math.round(Math.log2(fs)), 32, 2048),
    re = new Float64Array(n),
    im = new Float64Array(n),
    psd = new Float64Array(n / 2 + 1);
  const begin = Math.floor(start * fs),
    end = Math.min(values.length, begin + Math.round(span * fs));
  let windows = 0;
  for (
    let pos = begin;
    pos < end && (windows === 0 || pos + n <= end);
    pos += n / 2
  ) {
    for (let i = 0; i < n; i++)
      re[i] =
        (pos + i < end ? values[pos + i] : 0) *
        (0.5 - 0.5 * Math.cos((tau * i) / n));
    im.fill(0);
    fft(re, im);
    for (let i = 0; i < psd.length; i++)
      psd[i] +=
        ((re[i] ** 2 + im[i] ** 2) * (i === 0 || i === n / 2 ? 1 : 2)) /
        (fs * n * 0.375);
    windows++;
  }
  return psd.map(
    (v) => 10 * Math.log10(Math.max(1e-8, v / Math.max(1, windows))),
  );
}
export function calculateMetrics(data, clean) {
  let before = 0,
    after = 0,
    removed = 0,
    noiseBefore = 0,
    noiseAfter = 0,
    n = 0;
  data.channels.forEach((channel, ch) => {
    for (let i = 0; i < channel.length; i++) {
      const x = channel[i],
        y = clean[ch][i];
      before += x * x;
      after += y * y;
      removed += (x - y) ** 2;
      n++;
      if (data.reference) {
        noiseBefore += (x - data.reference[ch][i]) ** 2;
        noiseAfter += (y - data.reference[ch][i]) ** 2;
      }
    }
  });
  return {
    improvement: data.reference
      ? 10 *
        Math.log10(Math.max(noiseBefore, 1e-20) / Math.max(noiseAfter, 1e-20))
      : null,
    removed: Math.sqrt(removed / n),
    attenuation: 100 * (1 - Math.sqrt(after / Math.max(before, 1e-20))),
  };
}
export function parseCSV(text, manualFs, fileName) {
  const lines = text
    .replace(/^\uFEFF/, "")
    .trim()
    .split(/\r?\n/)
    .filter((l) => l.trim());
  if (lines.length < 3) throw Error("文件至少需要一行通道名和两行采样数据。");
  const split = lines[0].includes("\t") ? "\t" : ",";
  const headers = lines
    .shift()
    .split(split)
    .map((s) => s.trim().replace(/^"|"$/g, ""));
  const timed = /^(time(_s)?|seconds?|t|时间|时间\s*\(s\))$/i.test(headers[0]);
  const names = headers.slice(timed ? 1 : 0);
  if (
    !names.length ||
    names.length > 32 ||
    names.some((n) => !n || n.length > 64) ||
    new Set(names).size !== names.length ||
    headers.every((h) => Number.isFinite(Number(h)))
  )
    throw Error("首行应包含 1–32 个唯一的通道名，例如 Fp1,Fp2。");
  if (lines.length * names.length > 2500000)
    throw Error("数据量过大，请选择不超过 250 万个采样值的片段。");
  const channels = names.map(() => new Float32Array(lines.length));
  let first = 0,
    step = 0,
    previous = 0;
  lines.forEach((line, i) => {
    const cells = line.split(split);
    if (
      cells.length !== headers.length ||
      cells.some(
        (v) =>
          !v.trim() ||
          !Number.isFinite(Number(v)) ||
          Math.abs(Number(v)) > 1e12,
      )
    )
      throw Error(`第 ${i + 2} 行包含缺失值、无效数字或列数不一致。`);
    if (timed) {
      const time = Number(cells[0]);
      if (i === 0) first = time;
      else if (i === 1) step = time - first;
      if (
        i > 0 &&
        (time <= previous ||
          Math.abs(time - previous - step) > Math.max(1e-7, step * 0.025))
      )
        throw Error("时间列须以秒为单位，采样间隔须均匀。");
      previous = time;
    }
    channels.forEach((arr, ch) => {
      arr[i] = Number(cells[ch + (timed ? 1 : 0)]);
    });
  });
  const fs = timed ? (lines.length - 1) / (previous - first) : Number(manualFs);
  if (!Number.isFinite(fs) || fs < 32 || fs > 2048)
    throw Error("支持 32–2048 Hz 的采样率，请检查时间列或采样率。");
  if (lines.length < fs * 0.5) throw Error("请至少提供 0.5 秒的 EEG 数据。");
  return { name: fileName, fs, names, channels };
}
