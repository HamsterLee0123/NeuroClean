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
