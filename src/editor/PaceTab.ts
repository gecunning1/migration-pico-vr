import type { PaceMode, SceneConfig } from '../core/Config';
import type { ChoiceFilter } from '../core/DisplayChoices';
import type { GameManager } from '../core/GameManager';
import { dataSeconds, modeKnobs, PACE_KNOBS, PACE_MODES, paceModes, resolvePace, type PaceKnob, type PaceKnobs } from '../core/Pace';
import { Choices, changesSection, nodeName, searchBox } from './DisplayTabs';
import { button, checkbox, h, note, row, section } from './ui';

/** The kinds of pacing, in the console's words: name and what it does. */
const MODES: Record<PaceMode, [string, string]> = {
  QuickData: ['快速数据', '数据约 1 秒形成，核心数值停留供阅读，快速退场；说明文字在图表消失后继续留在屏幕上读完'],
  EnvironmentalData: ['环境数据', '数据出现在场景自己的物件上；玩家不减速，记忆一直保持到数据退场时才恢复'],
  InteractionDriven: ['交互驱动', '节奏由操作推动：前几轮更费力、越做越快，轮间停顿缩短；提示随熟练逐渐变短、消失'],
  NarrativeFocus: ['叙事聚焦', '场景变化更从容；交互完成后观察的时间更长（继续往前走会提前结束）'],
  Reflective: ['回望', '动作之间留白，下一条提示晚一点出现；交互结束后环境声和音乐渐弱；观察时间更长，转场更慢'],
  Climax: ['高潮', '由慢到快推向顶点，场景立即响应；完成的一刻声音突然安静，片刻后恢复'],
};

/** The knobs: name, unit, step, what they do. */
const KNOBS: Record<PaceKnob, { label: string; unit: string; step: number; about: string }> = {
  dataEnterDuration: { label: '数据形成', unit: '秒', step: 0.1, about: '图表从出现到完整形成（数据小人按自己的速度走到位，不会被催快）' },
  dataHoldDuration: { label: '数据停留', unit: '秒', step: 0.1, about: '核心数值完整显示、供阅读的时间；玩家还在看时最多再延长 2.5 秒' },
  dataExitDuration: { label: '数据退场', unit: '秒', step: 0.1, about: '图表消散（数据小人消散至少 1.85 秒）' },
  interactionTempo: { label: '交互节奏', unit: '倍', step: 0.05, about: '大于 1：前几轮更费力、后面越来越快；小于 1：每个动作之后留白，下一条提示晚出现' },
  transformationTempo: { label: '变形节奏', unit: '倍', step: 0.05, about: '场景跟随操作变化、数据开始后恢复的快慢；小于 1 更缓慢、更有层次' },
  narrativeBreathing: { label: '叙事留白', unit: '秒', step: 0.5, about: '交互完成后观察变化的时间（上下黑边、慢走）；玩家继续往前走会提前结束' },
  transitionTempo: { label: '转场节奏', unit: '倍', step: 0.05, about: '离开这段记忆时旧场景下沉、手里物件变化的快慢（按走过的距离）' },
};

const PACE_CHOICES: ChoiceFilter = (key) => key.startsWith('pace:');

const fmt = (v: number | null | undefined, unit = ''): string => (v === null || v === undefined ? '—' : `${Math.round(v * 100) / 100}${unit}`);

/** The value a knob has without the memory's own setting: from its kinds, or as authored. */
function inherited(node: SceneConfig, knob: PaceKnob, kinds: PaceKnobs): string {
  const v = kinds[knob];
  if (v !== undefined) return `${v}`;
  if (knob === 'narrativeBreathing') return `${node.reveal?.duration ?? '原设'}`;
  if (knob.startsWith('data')) return '原设';
  return '1';
}

/** What a memory's pace comes to: its pause, its data show, its tempos. */
function summary(node: SceneConfig, world: GameManager['config']['world']): string {
  const p = resolvePace(node);
  const parts: string[] = [];
  if (node.interaction && node.interaction.type !== 'none') parts.push(`留白 ${fmt(p.breathing ?? node.reveal?.duration ?? world.tuning.revealTime ?? 6.5, ' 秒')}`);
  if (node.dataEvent) {
    const d = dataSeconds(node);
    parts.push(`数据约 ${d.atLeast ? '≥' : ''}${d.seconds.toFixed(1)} 秒`);
  }
  if (p.interactionTempo !== 1) parts.push(`交互 ×${fmt(p.interactionTempo)}`);
  if (p.transformationTempo !== 1) parts.push(`变形 ×${fmt(p.transformationTempo)}`);
  if (p.transitionTempo !== 1) parts.push(`转场 ×${fmt(p.transitionTempo)}`);
  if (p.afterSound) parts.push(p.afterSound === 'drop' ? '完成后突然安静' : '完成后声音渐弱');
  return parts.join(' · ');
}

/** The journey so far, memory by memory, from the game's pace record (game seconds). */
function measured(game: GameManager): HTMLElement {
  const rows: Array<[string, string, string, string, string]> = [];
  const by = new Map<string, Record<string, number>>();
  for (const e of game.paceLog) {
    const m = by.get(e.node) ?? {};
    if (m[e.what] === undefined) m[e.what] = e.t;
    by.set(e.node, m);
  }
  for (const node of game.config.scenes.nodes) {
    const m = by.get(node.id);
    if (!m) continue;
    const span = (a?: number, b?: number) => (a !== undefined && b !== undefined ? `${(b - a).toFixed(1)}` : '—');
    const work = span(m.interacting, m.reveal ?? m.data ?? m.complete);
    const breath = span(m.reveal, m.data ?? m.complete);
    const data = m.data !== undefined ? span(m.data, m.complete) : span(m['data:start'], m['data:end']);
    rows.push([node.id, work, breath, data, span(m.active, m.passed)]);
  }
  if (!rows.length) return note('还没有记录：从主菜单开始或继续旅程，走过的每段记忆都会在这里列出实际用时（游戏时间）。');
  const table = h('table', { class: 'ed-table' }, h('tr', {}, ...['记忆', '交互', '留白', '数据', '整段'].map((t) => h('th', {}, t))));
  for (const r of rows) table.append(h('tr', {}, ...r.map((t) => h('td', {}, t))));
  return table;
}

/**
 * The pacing editor: each memory's kinds of pacing (several may be combined) and its own knobs — data shaping, hold
 * and clearing, the tempo of the work, of the change and of the way out, and the pause to look — kept like the other
 * console choices (this browser, across reloads and releases; exported to be built in), with what the journey so far
 * actually took.
 */
export function paceTab(game: GameManager, refresh: () => void): HTMLElement {
  const c = new Choices(game);
  const wrap = h('div');
  wrap.append(section('节奏模式',
    ...PACE_MODES.map((m) => h('div', { class: 'ed-kv-note' }, h('span', { class: 'ed-badge' }, MODES[m][0]), h('span', { class: 'ed-meta' }, MODES[m][1]))),
    note('每段记忆按内容组合一个或多个模式；模式给出参数的默认值，下面每段记忆里填写的数值优先。清空输入框 = 恢复游戏原设。没有设置节奏的记忆（序章、院子）完全按原样播放。'),
  ));
  wrap.append(section('本次游玩实测（游戏时间，秒）', measured(game), row(button('刷新', refresh))));
  wrap.append(changesSection(c, PACE_CHOICES, '迁徙-节奏修改.json', refresh));
  const list = h('div');
  wrap.append(searchBox(list), list);
  for (const node of game.config.scenes.nodes) list.append(memoryPace(c, node, refresh));
  return wrap;
}

function memoryPace(c: Choices, node: SceneConfig, refresh: () => void): HTMLElement {
  const key = `pace:${node.id}`;
  const world = c.game.config.world;
  const group = h('details', { class: 'ed-group', 'data-group': `${node.id} ${node.title}`.toLowerCase() });
  const modesNow = (): string[] => paceModes(node.pace);
  const meta = h('span', { class: 'ed-meta' });
  const paint = (): void => {
    const names = modesNow().filter((m): m is PaceMode => (PACE_MODES as readonly string[]).includes(m)).map((m) => MODES[m][0]);
    meta.textContent = ` ${names.length ? names.join(' + ') : '原样'} · ${summary(node, world)}`;
  };
  group.append(h('summary', { class: 'ed-summary' }, nodeName(node), meta));

  const kinds = h('div', { class: 'ed-card' });
  kinds.dataset.search = `${node.id} ${node.title}`.toLowerCase();
  const boxes = new Map<PaceMode, HTMLInputElement>();
  const knobInputs: Array<() => void> = [];
  for (const m of PACE_MODES) {
    const box = checkbox(modesNow().includes(m), () => {
      const next = PACE_MODES.filter((k) => boxes.get(k)?.checked);
      c.set(key, 'pacePreset', next.join('+'));
      paint();
      for (const update of knobInputs) update();
    });
    boxes.set(m, box);
    kinds.append(h('label', { class: 'ed-toggle' }, box, h('span', {}, `${MODES[m][0]}（${m}）`)));
  }
  group.append(kinds);

  const knobs = h('div', { class: 'ed-card' });
  knobs.dataset.search = `${node.id} ${node.title}`.toLowerCase();
  for (const knob of PACE_KNOBS) {
    if (knob.startsWith('data') && !node.dataEvent) continue;
    if ((knob === 'interactionTempo' && node.interaction?.type !== 'repeat') || (knob === 'narrativeBreathing' && (!node.interaction || node.interaction.type === 'none'))) continue;
    if (knob === 'transitionTempo' && !node.transitionToNext) continue;
    const info = KNOBS[knob];
    const input = h('input', { type: 'number', step: String(info.step), min: '0', class: 'ed-input' });
    const update = (): void => {
      const own = node.pace?.[knob];
      input.value = typeof own === 'number' ? String(own) : '';
      input.placeholder = `${inherited(node, knob, modeKnobs(modesNow()))}（随模式）`;
      wrap.classList.toggle('changed', c.changed(key, knob));
    };
    input.addEventListener('change', () => {
      const v = input.value.trim() === '' ? null : Number(input.value);
      c.set(key, knob, v === null || !Number.isFinite(v) ? null : Math.round(v * 100) / 100);
      update();
      paint();
    });
    const wrap = h('label', { class: 'ed-field' }, h('span', { class: 'ed-label' }, `${info.label}（${info.unit}）`), input);
    wrap.title = info.about;
    knobInputs.push(update);
    update();
    knobs.append(wrap);
  }
  knobs.append(note('鼠标停在参数名上可以看说明。修改立即生效：交互节奏马上跟随；留白、数据和转场在下一次发生时按新值播放。'));
  group.append(knobs);

  const tools = h('div', { class: 'ed-row' },
    button('跳到这段记忆', () => c.game.devJump(node.id)),
    node.dataEvent ? button('预览数据展示', () => c.game.previewData(node.id), 'primary') : null,
    button('本段恢复原样', () => {
      c.reset((k) => k === key);
      refresh();
    }),
  );
  tools.dataset.search = '';
  group.append(tools);
  paint();
  return group;
}

/** Styles of the pace tab. */
export const PACE_CSS = `
.ed-kv-note { display: flex; gap: 6px; align-items: baseline; margin: 3px 0; }
.ed-kv-note .ed-badge { flex: none; }
.ed-table { width: 100%; border-collapse: collapse; font-variant-numeric: tabular-nums; font-size: 11.5px; }
.ed-table th, .ed-table td { padding: 2px 4px; text-align: right; border-bottom: 1px solid rgba(255,255,255,0.06); }
.ed-table th:first-child, .ed-table td:first-child { text-align: left; }
.ed-table th { color: #ffcf9c; font-weight: 600; }
`;
