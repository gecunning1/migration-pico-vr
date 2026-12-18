import { button, checkbox, download, h, note, row, section, slider } from '../editor/ui';
import { FILTER_PRESETS, NEUTRAL_FILTER, sanitizeFilter, type FilterSettings, type ScreenFilter } from '../post/ScreenFilter';

type NumberKey = { [K in keyof FilterSettings]: FilterSettings[K] extends number ? K : never }[keyof FilterSettings];

interface SliderDef {
  key: NumberKey;
  label: string;
  min: number;
  max: number;
  step: number;
  format?: (v: number) => string;
}

const pct = (v: number) => `${Math.round(v * 100)}%`;
const signed = (v: number) => (Math.abs(v) < 0.005 ? '0' : `${v > 0 ? '+' : ''}${v.toFixed(2)}`);
const times = (v: number) => `${v.toFixed(2)}×`;

const GROUPS: Array<{ title: string; sliders: SliderDef[]; extra?: 'grainAnimated' }> = [
  {
    title: '像素',
    sliders: [
      { key: 'pixelSize', label: '像素块大小', min: 1, max: 16, step: 1, format: (v) => (v <= 1 ? '关' : `${Math.round(v)} px`) },
      { key: 'posterize', label: '色阶（颜色层数）', min: 0, max: 32, step: 1, format: (v) => (v < 2 ? '关' : `${Math.round(v)} 级`) },
      { key: 'dither', label: '色阶抖动', min: 0, max: 1, step: 0.05, format: pct },
    ],
  },
  {
    title: '噪点与胶片',
    sliders: [
      { key: 'grain', label: '噪点', min: 0, max: 1, step: 0.01, format: pct },
      { key: 'grainSize', label: '噪点颗粒', min: 1, max: 6, step: 0.5, format: (v) => `${v} px` },
      { key: 'scanlines', label: '扫描线', min: 0, max: 1, step: 0.01, format: pct },
      { key: 'flicker', label: '闪烁', min: 0, max: 1, step: 0.01, format: pct },
      { key: 'fade', label: '褪色', min: 0, max: 1, step: 0.01, format: pct },
    ],
    extra: 'grainAnimated',
  },
  {
    title: '数字屏幕',
    sliders: [
      { key: 'glitch', label: '信号故障', min: 0, max: 1, step: 0.01, format: pct },
      { key: 'scanBar', label: '滚动亮带', min: 0, max: 1, step: 0.01, format: pct },
      { key: 'lcd', label: '屏幕像素格', min: 0, max: 1, step: 0.01, format: pct },
    ],
  },
  {
    title: '色彩',
    sliders: [
      { key: 'exposure', label: '曝光', min: -1.5, max: 1.5, step: 0.05, format: signed },
      { key: 'contrast', label: '对比度', min: 0.5, max: 1.6, step: 0.01, format: times },
      { key: 'saturation', label: '饱和度', min: 0, max: 2, step: 0.01, format: times },
      { key: 'temperature', label: '色温（冷 ↔ 暖）', min: -1, max: 1, step: 0.02, format: signed },
      { key: 'tint', label: '色调（绿 ↔ 品红）', min: -1, max: 1, step: 0.02, format: signed },
      { key: 'sepia', label: '怀旧棕褐', min: 0, max: 1, step: 0.01, format: pct },
    ],
  },
  {
    title: '镜头',
    sliders: [
      { key: 'vignette', label: '暗角', min: 0, max: 1, step: 0.01, format: pct },
      { key: 'aberration', label: '色差', min: 0, max: 1, step: 0.01, format: pct },
      { key: 'glow', label: '泛光', min: 0, max: 1, step: 0.01, format: pct },
      { key: 'blur', label: '模糊', min: 0, max: 1, step: 0.01, format: pct },
      { key: 'edgeBlur', label: '边缘柔焦', min: 0, max: 1, step: 0.01, format: pct },
      { key: 'radialBlur', label: '径向模糊（速度感）', min: 0, max: 1, step: 0.01, format: pct },
      { key: 'sharpen', label: '锐化', min: 0, max: 1, step: 0.01, format: pct },
      { key: 'distortion', label: '镜头畸变', min: 0, max: 1, step: 0.01, format: pct },
    ],
  },
];

const PANEL_CSS = `
.filter-presets { display: grid; grid-template-columns: repeat(4, 1fr); gap: 6px; }
.filter-presets .ed-btn { padding: 7px 4px; }
.filter-compare { user-select: none; }
`;

/**
 * Screen filter editor in the development console: presets plus live sliders
 * for pixels, colour levels, grain, scanlines, colour grading and lens
 * effects. Changes show immediately and are remembered on this device; the
 * settings can be copied out as JSON and pasted back in.
 */
export class FilterEditor {
  readonly panel: HTMLElement;
  private readonly filter: ScreenFilter;
  private readonly body: HTMLElement;
  private visibleNow = false;
  /** V29: the console's 打包上传 section (the texts and prompts with the filter), when the game gives one. */
  pack: (() => HTMLElement) | null = null;

  constructor(filter: ScreenFilter) {
    this.filter = filter;
    if (!document.getElementById('filter-editor-style')) {
      const style = h('style', { id: 'filter-editor-style' });
      style.textContent = PANEL_CSS;
      document.head.append(style);
    }
    this.body = h('div');
    this.panel = h('div', { class: 'filter-editor', 'data-combos-ui-region': 'controls', 'data-combos-ui-id': 'filter-editor' }, this.body);
  }

  get visible(): boolean {
    return this.visibleNow;
  }

  open(parent: HTMLElement): void {
    this.visibleNow = true;
    this.render();
    parent.append(this.panel);
  }

  close(): void {
    if (!this.visibleNow) return;
    this.visibleNow = false;
    this.filter.bypass = false;
    this.panel.remove();
  }

  private apply(next: FilterSettings, rerender = false): void {
    this.filter.set(next);
    if (rerender) this.render();
  }

  private render(): void {
    const f = this.filter.settings;
    this.body.innerHTML = '';

    const compare = button('按住对比原画', () => undefined, 'filter-compare');
    compare.setAttribute('data-combos-ui-id', 'filter-compare');
    const hold = (on: boolean) => { this.filter.bypass = on; };
    compare.addEventListener('pointerdown', () => hold(true));
    for (const type of ['pointerup', 'pointerleave', 'pointercancel'] as const) compare.addEventListener(type, () => hold(false));
    this.body.append(section('总开关',
      row(h('label', { class: 'ed-field' }, h('span', { class: 'ed-label' }, '启用滤镜'), checkbox(f.enabled, (v) => this.apply({ ...this.filter.settings, enabled: v }))), compare),
    ));

    const presets = h('div', { class: 'filter-presets' });
    for (const preset of FILTER_PRESETS) {
      const b = button(preset.label, () => this.apply({ ...NEUTRAL_FILTER, ...preset.settings, enabled: true }, true));
      b.setAttribute('data-combos-ui-id', `filter-preset-${preset.id}`);
      if (matches(f, preset.settings)) b.classList.add('on');
      presets.append(b);
    }
    this.body.append(section('预设', presets, note('选一个预设，再用下面的滑块细调。')));

    for (const group of GROUPS) {
      const nodes: HTMLElement[] = group.sliders.map((def) => {
        const control = slider(def.label, f[def.key], def.min, def.max, def.step, (v) => this.apply({ ...this.filter.settings, [def.key]: v }), def.format);
        control.querySelector('input')?.setAttribute('data-combos-ui-id', `filter-${def.key}`);
        return control;
      });
      if (group.extra === 'grainAnimated') {
        nodes.splice(2, 0, row(h('label', { class: 'ed-field' }, h('span', { class: 'ed-label' }, '动态噪点'), checkbox(f.grainAnimated, (v) => this.apply({ ...this.filter.settings, grainAnimated: v })))));
      }
      this.body.append(section(group.title, ...nodes));
    }

    const io = h('textarea', { class: 'ed-input ed-json', spellcheck: 'false', placeholder: '把复制的参数粘贴到这里，再点“导入参数”' });
    io.style.minHeight = '90px';
    io.setAttribute('data-combos-ui-id', 'filter-parameters');
    const copy = button('复制参数', () => {
      const text = JSON.stringify(this.filter.settings, null, 2);
      io.value = text;
      void navigator.clipboard?.writeText(text).catch(() => undefined);
    });
    const load = button('导入参数', () => {
      try {
        this.apply(sanitizeFilter(JSON.parse(io.value)), true);
      } catch {
        io.value = '参数格式不对：请粘贴“复制参数”得到的 JSON。';
      }
    }, 'primary');
    load.setAttribute('data-combos-ui-id', 'filter-import');
    const exportSettings = button('导出 shader 参数', () => download('screen-filter.json', JSON.stringify(this.filter.settings, null, 2)));
    exportSettings.setAttribute('data-combos-ui-id', 'filter-export');
    const reset = button('恢复原画', () => this.apply({ ...NEUTRAL_FILTER }, true), 'danger');
    this.body.append(section('参数', row(reset, copy, load, exportSettings), io, note('设置会自动保存在这台设备上。按 ～、F2、F4 或 Esc 关闭控制台，滤镜会继续生效。要让所有玩家看到，点下面的「打包上传」。')));
    if (this.pack) this.body.append(this.pack());
  }
}

/** A preset is current when every value it sets matches and everything else is neutral. */
function matches(f: FilterSettings, preset: Partial<FilterSettings>): boolean {
  const target: FilterSettings = { ...NEUTRAL_FILTER, ...preset, enabled: f.enabled };
  return (Object.keys(target) as Array<keyof FilterSettings>).every((k) => {
    const a = f[k];
    const b = target[k];
    return typeof a === 'number' && typeof b === 'number' ? Math.abs(a - b) < 1e-3 : a === b;
  });
}
