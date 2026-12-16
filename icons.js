const paths = {
  scan: '<path d="M3 9V5a2 2 0 0 1 2-2h4m6 0h4a2 2 0 0 1 2 2v4M3 15v4a2 2 0 0 0 2 2h4m6 0h4a2 2 0 0 0 2-2v-4M3 12h5l2-5 4 10 2-5h5"/>',
  layout:
    '<rect x="3" y="3" width="18" height="18" rx="3"/><path d="M9 3v18m0-11h12"/>',
  history: '<path d="M3 11a9 9 0 1 1 2.7 7M3 4v7h7m2-4v5l3 2"/>',
  book: '<path d="M12 5v15m0-15C9 3 5 3 2 4v14c3-1 7-1 10 2 3-3 7-3 10-2V4c-3-1-7-1-10 1Z"/>',
  pulse: '<path d="M2 13h5l3-9 4 16 3-10 2 3h3"/>',
  wave: '<path d="M3 10v4m4-8v12m5-16v20m5-17v14m4-9v4"/>',
  download: '<path d="M12 3v12m-5-5 5 5 5-5M4 16v4h16v-4"/>',
  database:
    '<ellipse cx="12" cy="5" rx="8" ry="3"/><path d="M4 5v14c0 4 16 4 16 0V5M4 12c0 4 16 4 16 0"/>',
  "arrow-up-right": '<path d="M6 18 18 6M7 6h11v11"/>',
  upload: '<path d="M12 16V3m-5 5 5-5 5 5M4 15v5h16v-5"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  "file-wave":
    '<path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8Zm0 0v6h6M6 15h3l2-4 2 7 2-4 1 1h2"/>',
  "check-circle": '<circle cx="12" cy="12" r="9"/><path d="m8 12 3 3 5-6"/>',
  sliders:
    '<path d="M3 7h5m4 0h9M3 17h10m4 0h4"/><circle cx="10" cy="7" r="2"/><circle cx="15" cy="17" r="2"/>',
  reset: '<path d="M3 10a9 9 0 1 1 1 7M3 4v6h6"/>',
  cpu: '<rect x="5" y="5" width="14" height="14" rx="3"/><rect x="9" y="9" width="6" height="6" rx="1"/><path d="M9 2v3m6-3v3M9 19v3m6-3v3M2 9h3m-3 6h3m14-6h3m-3 6h3"/>',
  chevron: '<path d="m7 10 5 5 5-5"/>',
  sparkles:
    '<path d="m10 3 2.1 6.7L19 12l-6.9 2.3L10 21l-2.1-6.7L1 12l6.9-2.3ZM19 2l.9 2.9L23 6l-3.1 1.1L19 10l-.9-2.9L15 6l3.1-1.1Z"/>',
  "arrow-right": '<path d="M4 12h16m-7-7 7 7-7 7"/>',
  spectrum: '<path d="M3 19v-4m4 4V9m5 10V4m5 15V7m4 12v-6"/>',
  expand: '<path d="M3 9V3h6m6 0h6v6M3 15v6h6m6 0h6v-6"/>',
  minimize: '<path d="M9 3v6H3m12-6v6h6M3 15h6v6m6 0v-6h6"/>',
  play: '<path d="m7 4 13 8-13 8Z" fill="currentColor" stroke="none"/>',
  pause: '<path d="M8 5v14m8-14v14" stroke-width="4"/>',
  trend: '<path d="m3 17 6-6 4 4 8-9m-6 0h6v6"/>',
  attenuation: '<path d="M3 7h3l3 10 3-14 3 11 2-5 2 3h3"/>',
  timer:
    '<circle cx="12" cy="14" r="8"/><path d="M12 10v4l3 2M9 2h6m-3 0v4m6 1 2-2"/>',
  info: '<circle cx="12" cy="12" r="9"/><path d="M12 11v5m0-9v.5"/>',
  shield:
    '<path d="m12 2 8 3v6c0 5-4 9-8 11-4-2-8-6-8-11V5Z"/><path d="m8.5 12 2.5 2.5 4.5-5"/>',
  x: '<path d="m6 6 12 12m0-12L6 18"/>',
  check: '<path d="m4 12 5 5L20 6"/>',
  folder: '<path d="M3 6h6l2 3h10v10H3Z"/>',
  monitor:
    '<rect x="2" y="3" width="20" height="14" rx="2"/><path d="M12 17v4m-5 0h10"/>',
  trash: '<path d="M3 6h18M9 6V3h6v3m-10 0 1 15h12l1-15M10 10v7m4-7v7"/>',
};
export const icon = (name) =>
  `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${paths[name] || ""}</svg>`;
export function icons(root = document) {
  root.querySelectorAll("i[data-icon]").forEach((i) => {
    i.innerHTML = icon(i.dataset.icon);
  });
}
