// Multiple least squares with an intercept. Project onto an orthonormal
// basis of centered references so correlated EOGs are not subtracted twice.
const dot = (a,b) => a.reduce((sum,v,i) => sum + v*b[i], 0);
const mean = x => x.reduce((s,v) => s+v,0) / x.length;

export function fitEOG({ channels, types }) {
  const basis = [], indices = [];
  for (const [i,x] of channels.entries()) {
    if (types[i] !== "EOG") continue;
    const dc = mean(x);
    const q = Float64Array.from(x, v => v-dc);
    const energy = dot(q,q);
    if (!(energy > 1e-12*x.length)) continue;
    for (const u of basis) {
      const scale = dot(q,u);
      for (let t=0; t<q.length; t++) q[t] -= scale*u[t];
    }
    const norm = Math.sqrt(dot(q,q));
    if (!(norm > 1e-6*Math.sqrt(energy))) continue;
    for (let t=0; t<q.length; t++) q[t] /= norm;
    basis.push(q);
    indices.push(i);
  }
  function correct(x) {
    const dc = mean(x);
    const gains = basis.map(q => q.reduce((s,v,i) => s + v*(x[i]-dc), 0));
    return x.map((v,t) => v - basis.reduce((s,q,i) => s + gains[i]*q[t], 0));
  }
  return { indices, correct };
}
