/** Tiny DOM toolkit for the in-game editor panel (no UI framework needed). */

export function h<K extends keyof HTMLElementTagNameMap>(tag: K, props: Record<string, string> = {}, ...children: Array<Node | string | null | undefined>): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (k === 'class') node.className = v;
    else if (k === 'text') node.textContent = v;
    else node.setAttribute(k, v);
  }
  for (const child of children) {
    if (child === null || child === undefined) continue;
    node.append(child);
  }
  return node;
}

export function button(label: string, onClick: () => void, cls = ''): HTMLButtonElement {
  const b = h('button', { type: 'button', class: `ed-btn ${cls}`.trim() }, label);
  b.addEventListener('click', (e) => {
    e.stopPropagation();
    onClick();
  });
  return b;
}

export function row(...children: Array<Node | string | null>): HTMLDivElement {
  return h('div', { class: 'ed-row' }, ...children);
}

export function field(label: string, input: HTMLElement): HTMLLabelElement {
  return h('label', { class: 'ed-field' }, h('span', { class: 'ed-label' }, label), input);
}

export function numberInput(value: number, onChange: (v: number) => void, step = 0.1): HTMLInputElement {
  const input = h('input', { type: 'number', step: String(step), class: 'ed-input' });
  input.value = String(Math.round(value * 1000) / 1000);
  input.addEventListener('change', () => {
    const v = Number(input.value);
    if (Number.isFinite(v)) onChange(v);
  });
  return input;
}

export function textInput(value: string, onChange: (v: string) => void, placeholder = ''): HTMLInputElement {
  const input = h('input', { type: 'text', class: 'ed-input', placeholder });
  input.value = value;
  input.addEventListener('change', () => onChange(input.value));
  return input;
}

export function colorInput(value: string, onChange: (v: string) => void): HTMLInputElement {
  const input = h('input', { type: 'color', class: 'ed-color' });
  input.value = /^#[0-9a-f]{6}$/i.test(value) ? value : '#ffffff';
  input.addEventListener('input', () => onChange(input.value));
  return input;
}

export function checkbox(value: boolean, onChange: (v: boolean) => void): HTMLInputElement {
  const input = h('input', { type: 'checkbox', class: 'ed-check' });
  input.checked = value;
  input.addEventListener('change', () => onChange(input.checked));
  return input;
}

export function select(options: Array<[string, string]>, value: string, onChange: (v: string) => void): HTMLSelectElement {
  const sel = h('select', { class: 'ed-input' });
  for (const [v, label] of options) {
    const opt = h('option', { value: v }, label);
    if (v === value) opt.selected = true;
    sel.append(opt);
  }
  sel.addEventListener('change', () => onChange(sel.value));
  return sel;
}

export function slider(label: string, value: number, min: number, max: number, step: number, onInput: (v: number) => void, format: (v: number) => string = (v) => String(Math.round(v * 100) / 100)): HTMLDivElement {
  const out = h('span', { class: 'ed-value' }, format(value));
  const input = h('input', { type: 'range', min: String(min), max: String(max), step: String(step), class: 'ed-range' });
  input.value = String(value);
  input.addEventListener('input', () => {
    const v = Number(input.value);
    out.textContent = format(v);
    onInput(v);
  });
  return h('div', { class: 'ed-slider' }, h('div', { class: 'ed-slider-head' }, h('span', { class: 'ed-label' }, label), out), input);
}

export function section(title: string, ...children: Array<Node | null>): HTMLElement {
  return h('section', { class: 'ed-section' }, h('h3', { class: 'ed-h3' }, title), ...children);
}

export function note(text: string): HTMLParagraphElement {
  return h('p', { class: 'ed-note' }, text);
}

export function download(filename: string, text: string): void {
  const blob = new Blob([text], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = h('a', { href: url, download: filename });
  document.body.append(a);
  a.click();
  a.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 2000);
}

export const EDITOR_CSS = `
.ed-panel { position: absolute; top: 12px; right: 12px; bottom: 12px; width: 372px; max-width: calc(100% - 24px); display: flex; flex-direction: column; z-index: 30; pointer-events: auto;
  background: rgba(22, 20, 26, 0.9); color: #f3eee6; border-radius: 14px; box-shadow: 0 18px 60px rgba(0,0,0,0.45); font: 12.5px/1.45 "PingFang SC", "Microsoft YaHei", "Noto Sans CJK SC", sans-serif; backdrop-filter: blur(10px); overflow: hidden; }
.ed-panel.hidden { display: none; }
.ed-head { display: flex; align-items: center; justify-content: space-between; padding: 12px 14px 8px; border-bottom: 1px solid rgba(255,255,255,0.08); }
.ed-title { font-weight: 700; letter-spacing: 0.12em; font-size: 13px; }
.ed-stats { font-size: 11px; opacity: 0.72; font-variant-numeric: tabular-nums; }
.ed-tabs { display: grid; grid-template-columns: repeat(7, minmax(0, 1fr)); gap: 2px; padding: 6px 8px 0; }
.ed-tab { min-width: 0; padding: 7px 0; border: 0; border-radius: 8px 8px 0 0; background: transparent; color: #cfc6b8; cursor: pointer; font: inherit; }
.ed-tab.on { background: rgba(255,255,255,0.08); color: #fff; font-weight: 700; }
.ed-body { flex: 1; overflow-y: auto; padding: 10px 12px 16px; background: rgba(255,255,255,0.04); }
.ed-section { margin-bottom: 14px; padding-bottom: 10px; border-bottom: 1px dashed rgba(255,255,255,0.08); }
.ed-h3 { margin: 4px 0 8px; font-size: 12px; letter-spacing: 0.14em; color: #ffcf9c; font-weight: 700; }
.ed-row { display: flex; flex-wrap: wrap; gap: 6px; margin: 6px 0; align-items: center; }
.ed-btn { padding: 6px 10px; border-radius: 7px; border: 1px solid rgba(255,255,255,0.16); background: rgba(255,255,255,0.06); color: #f3eee6; cursor: pointer; font: inherit; }
.ed-btn:hover { background: rgba(255,255,255,0.14); }
.ed-btn.primary { background: #e98b5d; border-color: transparent; color: #24150e; font-weight: 700; }
.ed-btn.on { background: #5c86b8; border-color: transparent; }
.ed-btn.danger { border-color: rgba(255,120,110,0.5); color: #ffb3aa; }
.ed-field { display: grid; grid-template-columns: 76px 1fr; gap: 8px; align-items: center; margin: 4px 0; }
.ed-label { opacity: 0.78; }
.ed-input { width: 100%; box-sizing: border-box; padding: 5px 7px; border-radius: 6px; border: 1px solid rgba(255,255,255,0.14); background: rgba(0,0,0,0.25); color: #fff; font: inherit; }
textarea.ed-input { min-height: 54px; resize: vertical; font-family: inherit; }
textarea.ed-json { min-height: 240px; font: 11px/1.4 ui-monospace, Menlo, Consolas, monospace; white-space: pre; }
.ed-color { width: 44px; height: 26px; border: 0; background: none; padding: 0; }
.ed-slider { margin: 6px 0 8px; }
.ed-slider-head { display: flex; justify-content: space-between; margin-bottom: 2px; }
.ed-value { font-variant-numeric: tabular-nums; color: #ffd9b0; }
.ed-range { width: 100%; }
.ed-note { margin: 4px 0; opacity: 0.66; font-size: 11.5px; }
.ed-list { display: flex; flex-direction: column; gap: 6px; }
.ed-card { padding: 8px; border-radius: 8px; background: rgba(0,0,0,0.22); border: 1px solid rgba(255,255,255,0.06); }
.ed-card.sel { border-color: #e98b5d; }
.ed-kv { display: grid; grid-template-columns: 1fr 90px; gap: 6px; align-items: center; margin: 3px 0; }
.ed-problems { color: #ffb3aa; font-size: 11.5px; white-space: pre-wrap; }
.ed-ok { color: #a8e0a0; font-size: 11.5px; }
.ed-badge { display: inline-block; padding: 1px 6px; border-radius: 5px; background: rgba(255,255,255,0.1); margin-right: 4px; font-size: 11px; }
`;
