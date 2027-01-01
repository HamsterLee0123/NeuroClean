// Evidence is fixed at fit time. Only the source traces and removal preview move.
export const caution = `
  <p class="ic-tip">高相关成分也可能混入脑信号，勾选前请对照头皮图、功率谱和下方移除预览。</p>
  <details class="ic-help"><summary>图谱说明</summary>
    <p>头皮图上方为额前，红正蓝负；r 为与首路 EOG 或 ECG 参考通道的相关系数。如需 ICLabel 自动分类，可使用 Python 本机脚本。</p>
  </details>`;

function charts({names, xy, mixing, psd, df}, k) {
  const w = mixing.map(row => row[k]);
  const max = Math.max(...w.map(Math.abs));
  const strongest = w.findIndex(v => Math.abs(v) === max);
  const count = xy.filter(Boolean).length;
  const db = psd[k], hi = Math.ceil(Math.max(...db)), lo = Math.floor(Math.min(...db)) - 1;
  const points = Array.from(db, (v, i) =>
    (36 + 276*i/Math.max(1,db.length-1)).toFixed(1) + "," + (99 - 90*(v-lo)/(hi-lo)).toFixed(1));
  const panel = document.createElement("div");
  panel.className = "ic-charts";
  panel.innerHTML = `<div>头皮投影  ${count}/${names.length}
    ${count ? `<svg viewBox="-6 -6 112 112" role="img" aria-label="头皮投影，额侧朝上">
      <circle cx="50" cy="50" r="46" fill="white" stroke="#9691a5"/>
      <path d="M43 5L50 -3L57 5" fill="none" stroke="#9691a5"/>
      ${xy.map((pos,i) => pos ? `<circle cx="${pos[0]}" cy="${pos[1]}" r="3.4"
        fill="${w[i] < 0 ? "#2258b3" : "#c53451"}" fill-opacity="${Math.abs(w[i])/max}"
        stroke="#696479" stroke-width=".4"><title></title></circle>` : "").join("")}
    </svg>蓝 −　红 +` : "<p>未匹配电极坐标</p>"}</div>
    <div>功率谱 PSD (dB/Hz)
      <svg viewBox="0 0 328 122" role="img" aria-label="功率谱密度">
        <path d="M36 9V99H312" fill="none" stroke="#aba7bb"/>
        <polyline fill="none" stroke="#6552a8" stroke-width="1.5" points="${points.join(" ")}"/>
        <text x="1" y="14">${hi}</text><text x="1" y="99">${lo}</text>
        ${[0,1,2,3,4].map(i => `<text x="${36+i*69}" y="116" text-anchor="middle">${+(df*(db.length-1)*i/4).toFixed(1)}</text>`).join("")}
      </svg>频率 Hz · 最强投影 <b></b></div>`;
  panel.querySelector("b").textContent = names[strongest];
  const titles = panel.querySelectorAll("title");
  let j = 0;
  xy.forEach((pos,i) => {
    if (pos) titles[j++].textContent = names[i] + "  " + (w[i]/max).toFixed(3);
  });
  return panel;
}

export function componentRows(container, evidence) {
  const {refs, scores, variance} = evidence;
  container.replaceChildren();
  container.scrollTop = 0;
  variance.forEach((v, i) => {
    const row = document.createElement("div");
    row.className = "ic-row";
    row.innerHTML = `<label><input type="checkbox" value="${i}">移除 IC ${i}</label>
      <details><summary></summary></details><div class="ic-source"></div>`;
    const details = row.querySelector("details");
    const r = kind => {
      const value = scores[kind]?.[i], name = refs[kind];
      if (value == null) return "无";
      return (name.toLowerCase() === kind ? "" : name + " ") + "r=" + value.toFixed(2);
    };
    details.firstChild.textContent = `方差 ${(100*v).toFixed(1)}% · EOG ${r("eog")} · ECG ${r("ecg")} · 查看图谱`;
    details.ontoggle = () => {
      if (details.open && details.children.length === 1) details.append(charts(evidence, i));
    };
    details.open = i === 0;
    container.append(row);
  });
}

export function wave(lines) {
  const limit = Math.max(...lines.map(a => a.reduce((m,v) => Math.max(m, Math.abs(v)), 0))) || 1;
  return `<svg viewBox="0 0 540 66" aria-hidden="true">${lines.map((a, j) => `<polyline fill="none" stroke="${j ? "#c4476a" : "#57489c"}" stroke-width="1.2" points="${Array.from(a, (v, i) => (539*i/Math.max(1,a.length-1)).toFixed(1) + "," + (33-31*v/limit).toFixed(1)).join(" ")}"/>`).join("")}</svg>`;
}

export function removalPreview(raw, sources, weights, ids) {
  if (!ids.length) return "勾选成分后，这里会显示移除前后的波形预览。";
  const removed = Float64Array.from(raw, (_, t) =>
    ids.reduce((v, k) => v + weights[k] * sources[k][t], 0));
  const after = Float64Array.from(raw, (v,t) => v - removed[t]);
  const peak = removed.reduce((m,v) => Math.max(m, Math.abs(v)), 0);
  return "紫线：移除前 · 红线：移除后（同标尺）" + wave([raw, after]) +
    "将被移除的成分投影（IC " + ids.join("、") + "，±" + peak.toPrecision(3) + " μV）" + wave([removed]);
}
