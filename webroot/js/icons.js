// One authored icon set: 24px grid, 1.75 stroke, round caps.
const P = {
  pass: '<path d="M4 6.5A1.5 1.5 0 0 1 5.5 5h13A1.5 1.5 0 0 1 20 6.5V9a2 2 0 0 0 0 4v4.5a1.5 1.5 0 0 1-1.5 1.5h-13A1.5 1.5 0 0 1 4 17.5V13a2 2 0 0 0 0-4Z"/><path d="M14.5 5.5v13" stroke-dasharray="1.5 2.2"/><path d="M7.5 10h4M7.5 14h3"/>',
  board: '<path d="M3.5 5.5h17v13h-17z"/><path d="M3.5 9.5h17M9.5 9.5v9M15.5 9.5v9"/>',
  exit: '<path d="M10 4.5H6.5A1.5 1.5 0 0 0 5 6v12a1.5 1.5 0 0 0 1.5 1.5H10"/><path d="M13.5 8l4 4-4 4M17.5 12H9"/>',
  serve: '<rect x="4.5" y="13.5" width="15" height="6" rx="1.5"/><path d="M8 16.5h3"/><path d="M12 10V3.5M8.5 7 12 3.5 15.5 7"/>',
  folder: '<path d="M3.5 7A1.5 1.5 0 0 1 5 5.5h4.2l2 2.5H19A1.5 1.5 0 0 1 20.5 9.5v8A1.5 1.5 0 0 1 19 19H5a1.5 1.5 0 0 1-1.5-1.5Z"/><path d="M3.5 11h17"/>',
  sliders:'<path d="M5 7h8M17 7h2M5 17h2M11 17h8"/><circle cx="15" cy="7" r="2"/><circle cx="9" cy="17" r="2"/>',
  arrow: '<path d="M4 12h15M14 6.5l5.5 5.5-5.5 5.5"/>',
  copy: '<rect x="8.5" y="8.5" width="11" height="11" rx="1.5"/><path d="M15.5 8.5V6A1.5 1.5 0 0 0 14 4.5H6A1.5 1.5 0 0 0 4.5 6v8A1.5 1.5 0 0 0 6 15.5h2.5"/>',
  alert: '<path d="M12 7.5v6"/><circle cx="12" cy="16.8" r=".4" fill="currentColor"/><path d="M10.3 3.9 2.8 17.2A2 2 0 0 0 4.5 20h15a2 2 0 0 0 1.7-2.8L13.7 3.9a2 2 0 0 0-3.4 0Z"/>',
  chevron: '<path d="M9.5 6l6 6-6 6"/>',
  back: '<path d="M15 5.5 8.5 12l6.5 6.5"/>',
  refresh: '<path d="M19.5 12a7.5 7.5 0 1 1-2.2-5.3"/><path d="M19.5 4.5v4h-4"/>',
  link: '<path d="M14 4.5h5.5V10M19.5 4.5 11 13"/><path d="M17.5 13.5v4A1.5 1.5 0 0 1 16 19H6.5A1.5 1.5 0 0 1 5 17.5V8a1.5 1.5 0 0 1 1.5-1.5h4"/>',
  power: '<path d="M12 3.5v8"/><path d="M7 6.8a7 7 0 1 0 10 0"/>',
  key: '<circle cx="8" cy="15" r="3.5"/><path d="m10.5 12.5 8-8M16 7l2.5 2.5M13.5 9.5 15.5 11.5"/>',
};

export function icon(name, cls = "") {
  return `<svg class="i ${cls}" viewBox="0 0 24 24" aria-hidden="true">${P[name] || ""}</svg>`;
}
