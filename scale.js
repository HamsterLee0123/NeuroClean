// View bounds only. Keep a common gain even if filtering changed the DC level.
export function waveScale(series, auto = true) {
  let peak = 0;
  const centers = series.map((values) => {
    if (!values?.length) return 0;
    let min = Infinity,
      max = -Infinity;
    for (const v of values) {
      min = Math.min(min, v);
      max = Math.max(max, v);
    }
    const center = auto && (min > 0 || max < 0) ? (min + max) / 2 : 0;
    peak = Math.max(peak, max - center, center - min);
    return center;
  });
  const step = 10 ** Math.floor(Math.log10(Math.max(peak, 0.001))) / 2;
  return {
    centers,
    radius: Math.max(
      auto ? 0.5 : 0.001,
      Math.ceil((peak * 1.06) / step) * step,
    ),
  };
}

// Use the input mean for both traces so a real DC change remains visible.
export function displayTraces(series, demean, difference) {
  if (!demean || !series[0].length) return series;
  const mean = series[0].reduce((sum, v) => sum + v, 0) / series[0].length;
  return series.map((row, i) =>
    !row || (difference && i === 1) ? row : Float64Array.from(row, v => v - mean)
  );
}

// Compare native samples before any visual centering or pixel decimation.
export function changes(input, output, from = 0, to = input.length) {
  let count = 0,
    peak = 0,
    energy = 0;
  for (let i = from; i < to; i++) {
    const d = input[i] - output[i];
    if (d !== 0) count++;
    peak = Math.max(peak, Math.abs(d));
    energy += d * d;
  }
  return { count, peak, rms: Math.sqrt(energy / (to - from)) };
}

// Overlay must use a single origin, even if the output lost its DC offset.
export function sharedScale(series, auto) {
  if (!auto || series.some((row) => !row)) return waveScale(series, auto);
  let lo = Infinity,
    hi = -Infinity;
  for (const row of series)
    for (const v of row) {
      lo = Math.min(lo, v);
      hi = Math.max(hi, v);
    }
  const { centers, radius } = waveScale([[lo, hi]]);
  return { centers: series.map(() => centers[0]), radius };
}
