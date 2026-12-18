import type { SceneConfig, TextConfig } from '../core/Config';
import type { ChoiceFilter, ChoiceValue } from '../core/DisplayChoices';
import type { GameManager } from '../core/GameManager';
import { handOver, packageSummary, shippedPackage } from '../core/LookPackage';
import { dataSeconds, resolvePace } from '../core/Pace';
import { button, checkbox, download, h, note, numberInput, row, section, textInput } from './ui';

/** What an event-triggered line waits for, in the console's words. */
const EVENTS: Record<string, string> = {
  arrive: '旅程开始时',
  enter: '进入这段记忆时',
  interact: '开始交互时',
  reveal: '交互完成后',
  data: '数据展示开始时',
  'data-done': '数据展示结束后',
  complete: '这段记忆完成时',
};

const STAGES: Record<string, string> = { crowd: '人群', proportion: '比例', units: '单位', bars: '柱状图', dissipate: '消散', pause: '停顿' };
const CHARTS: Record<string, string> = {
  columns: '柱状图', dots: '点阵', ring: '环形', grid: '方格', area: '面积', bars: '条形', nested: '嵌套', stack: '堆叠',
  growth: '增长', slope: '斜线', kpi: '数字', journey: '行程', cards: '卡片', network: '网络',
  liquid: '水位', bubbles: '面积圆', line: '折线', gauge: '仪表盘', icons: '小人', dumbbell: '哑铃', radial: '同心环', flip: '翻牌', clock: '钟面',
};
/** The words of a data stage that can be rewritten here (shown when the stage has them; the caption always). */
const STAGE_WORDS: Array<[string, string]> = [['caption', '说明'], ['label', '标签'], ['partLabel', '部分标签'], ['legend', '图例'], ['unitLabel', '单位说明'], ['highlightLabel', '高亮标签']];
const SPLIT_WORDS: Array<[string, string]> = [['partLabel', '分组标签'], ['restLabel', '其余标签']];

function when(t: TextConfig): string {
  const trigger = t.trigger;
  if (!trigger) return `走近时出现 · s ${t.s}`;
  if (trigger.type === 'progress') return `记忆进度 ${Math.round((trigger.at ?? 0) * 100)}% 时`;
  if (trigger.type === 'enter') return EVENTS.enter!;
  if (trigger.type === 'manual') return '由程序触发';
  // (the interactions' own moments: a step done, a thing found)
  return EVENTS[trigger.name ?? ''] ?? `交互中「${trigger.name ?? ''}」时`;
}

export function nodeName(node: SceneConfig): string {
  return `${node.id} · ${node.year} · ${node.title}`;
}

/** The console's choices of one tab: set, saved at once, shown at once; the tab's count of changes kept current. */
export class Choices {
  private readonly counters: Array<() => void> = [];

  constructor(readonly game: GameManager) {}

  value(key: string, field: string): ChoiceValue | undefined {
    return this.game.display.value(this.game.config, key, field);
  }

  changed(key: string, field?: string): boolean {
    return this.game.display.changed(key, field);
  }

  set(key: string, field: string, value: ChoiceValue | null): void {
    this.game.display.set(this.game.config, key, field, value);
    this.game.displayChanged(key);
    for (const update of this.counters) update();
    if (!this.game.display.stored) this.game.hud.toast('浏览器存储不可用：修改只在这次打开时有效', 2400);
  }

  /** A line saying how many changes there are (of those `which` picks: this tab's own). */
  status(which: ChoiceFilter): HTMLElement {
    const el = h('div', { class: 'ed-note' });
    const update = (): void => {
      const n = this.game.display.count(which);
      el.textContent = n ? `已修改 ${n} 处 · 自动保存在本机浏览器（游戏更新后仍保留）` : '没有修改 · 一切如游戏原样';
      el.className = n ? 'ed-ok' : 'ed-note';
    };
    update();
    this.counters.push(update);
    return el;
  }

  /** Put the changes `which` picks back as shipped, the running game following. */
  reset(which: ChoiceFilter): void {
    for (const key of this.game.display.reset(this.game.config, which)) this.game.displayChanged(key);
    for (const update of this.counters) update();
  }
}

/** A switch (checkbox) bound to a choice. `invert`: the field says hidden, the box says shown. */
export function toggle(c: Choices, key: string, field: string, label: string, invert = false, onChange?: (on: boolean) => void): HTMLLabelElement {
  const on = invert ? c.value(key, field) !== true : c.value(key, field) !== false;
  const box = checkbox(on, (v) => {
    c.set(key, field, invert ? !v : v);
    onChange?.(v);
  });
  return h('label', { class: 'ed-toggle' }, box, h('span', {}, label));
}

/** A line's card: shown or not, its words, where it comes from; `hideField` names its hidden switch. */
function lineCard(c: Choices, key: string, badge: string, meta: string, hideField = 'hidden'): HTMLElement {
  const card = h('div', { class: 'ed-card ed-line' });
  const area = h('textarea', { class: 'ed-input', rows: '2', spellcheck: 'false' });
  area.value = String(c.value(key, 'text') ?? '');
  const mark = h('span', { class: 'ed-badge ed-mark' }, '已修改');
  const restore = button('恢复原文', () => {
    c.set(key, 'text', null);
    c.set(key, hideField, null);
    area.value = String(c.value(key, 'text') ?? '');
    box.checked = c.value(key, hideField) !== true;
    paint();
  });
  const box = checkbox(c.value(key, hideField) !== true, (v) => {
    c.set(key, hideField, !v);
    paint();
  });
  const paint = (): void => {
    card.classList.toggle('off', !box.checked);
    const changed = c.changed(key);
    mark.style.display = changed ? '' : 'none';
    restore.style.display = changed ? '' : 'none';
  };
  area.addEventListener('change', () => {
    const text = area.value.replace(/\s+$/u, '');
    // (emptied: back to the original words — to hide a line, untick it)
    c.set(key, 'text', text.trim() ? text : null);
    area.value = String(c.value(key, 'text') ?? '');
    paint();
  });
  card.dataset.search = `${area.value} ${badge} ${key}`.toLowerCase();
  area.addEventListener('input', () => { card.dataset.search = `${area.value} ${badge} ${key}`.toLowerCase(); });
  card.append(
    h('div', { class: 'ed-row' }, h('label', { class: 'ed-toggle' }, box, h('span', {}, '显示')), h('span', { class: 'ed-badge' }, badge), h('span', { class: 'ed-meta' }, meta), mark),
    area,
    row(restore),
  );
  paint();
  return card;
}

/** A text choice (a title, a gate's words; `long`: a caption, a source, in a box of a few lines): empty puts it back. */
function wordField(c: Choices, key: string, field: string, label: string, long = false): HTMLElement {
  const commit = (v: string): void => {
    c.set(key, field, v.trim() ? v.trim() : null);
    input.value = String(c.value(key, field) ?? '');
    wrap.classList.toggle('changed', c.changed(key, field));
  };
  let input: HTMLInputElement | HTMLTextAreaElement;
  if (long) {
    input = h('textarea', { class: 'ed-input', rows: '2', spellcheck: 'false' });
    input.value = String(c.value(key, field) ?? '');
    input.addEventListener('change', () => commit(input.value));
  } else {
    input = textInput(String(c.value(key, field) ?? ''), commit);
  }
  const wrap = h('label', { class: 'ed-field' }, h('span', { class: 'ed-label' }, label), input);
  wrap.classList.toggle('changed', c.changed(key, field));
  wrap.dataset.search = `${input.value} ${key}`.toLowerCase();
  return wrap;
}

/** The changes of a tab: their count, export and putting everything back. */
export function changesSection(c: Choices, which: ChoiceFilter, file: string, refresh: () => void): HTMLElement {
  return section('修改记录',
    c.status(which),
    row(
      button('导出全部修改（JSON）', () => download(file, c.game.display.exportJson())),
      button('本页全部恢复原样', () => {
        if (!window.confirm('把本页的开关和文字都恢复成游戏原样？')) return;
        c.reset(which);
        refresh();
      }, 'danger'),
    ),
    note('修改立即生效，自动保存在这台设备的浏览器里，刷新页面和游戏更新后都还在；换设备或清除浏览器数据会丢失。要让所有玩家看到，点下面的「打包上传」。'),
    packSection(c.game.display, c.game.filter),
  );
}

/**
 * V29: 打包上传 — the texts, prompts and switches and the screen filter, as this device shows them, in one package
 * handed over to become the default for everyone (see core/LookPackage handOver).
 */
export function packSection(display: GameManager['display'], filter: GameManager['filter']): HTMLElement {
  const out = h('textarea', { class: 'ed-input ed-json', spellcheck: 'false', readonly: 'true', placeholder: '点「打包上传」后，包的内容会出现在这里' });
  out.style.minHeight = '70px';
  const status = h('div', { class: 'ed-note' });
  const pack = button('打包上传（文字＋提示＋滤镜）', () => {
    const pkg = { ...shippedPackage(), savedAt: null, filter: { ...filter.settings }, changes: display.allChanges() };
    const { id } = handOver(pkg, (text) => { out.value = text; });
    const n = packageSummary(pkg);
    status.className = 'ed-ok';
    status.textContent = `已打包上传（编号 ${id}）：${n.texts} 处文字和开关、${n.filter} 项滤镜参数。已复制并下载；告诉开发者"已打包上传"，即可设为所有玩家的默认。`;
  }, 'primary');
  pack.setAttribute('data-combos-ui-id', 'look-package-upload');
  return section('打包上传为默认', row(pack), status, out,
    note('把这台设备上的全部文字、提示、开关和滤镜打成一个包，同时复制、下载，并上传到平台的运行日志，开发者据此把它设为所有玩家的默认。'));
}

/** Filter the cards of a tab by words or ids; groups with nothing left are hidden, matching ones opened. */
export function searchBox(list: HTMLElement): HTMLElement {
  const input = h('input', { type: 'search', class: 'ed-input', placeholder: '搜索文字内容或编号，如 奶奶、D03、g-01' });
  input.addEventListener('input', () => {
    const q = input.value.trim().toLowerCase();
    for (const group of list.querySelectorAll<HTMLElement>('[data-group]')) {
      let any = false;
      for (const item of group.querySelectorAll<HTMLElement>('[data-search]')) {
        const hit = !q || (item.dataset.search ?? '').includes(q) || (group.dataset.group ?? '').includes(q);
        item.style.display = hit ? '' : 'none';
        any ||= hit;
      }
      group.style.display = any ? '' : 'none';
      if (q && group instanceof HTMLDetailsElement) group.open = any;
    }
  });
  return input;
}

// ---- 文本 -----------------------------------------------------------------------------------------------------------

/** The text tab's changes: the words and the switches of lines and titles. */
const TEXT_CHOICES: ChoiceFilter = (key, field) => (key === 'display' ? field === 'texts' || field === 'titles' : key === 'prologue' || key === 'finale' || /^(text|node|line|bridge|gate):/.test(key));

/** A memory's own words (its title, its lines, its bridge, its gate). */
function memoryWords(id: string): ChoiceFilter {
  return (key) => key === `node:${id}` || key === `bridge:${id}` || key === `gate:${id}` || key.startsWith(`line:${id}:`);
}

/**
 * The text editor: every word the player reads in the world — the title card's line, the road's lines, each memory's
 * title, its lines, the bridge to the next memory and the words of its gate, the end's title — switched on or off and
 * rewritten in place, with the switches for all lines, the title card's words and the memories' titles.
 */
export function textTab(game: GameManager, refresh: () => void): HTMLElement {
  const c = new Choices(game);
  const world = game.config.world;
  const wrap = h('div');
  wrap.append(section('文字总开关',
    toggle(c, 'display', 'texts', '场景中的文字（道路、记忆里的叙事文字和记忆之间的过渡文字）'),
    toggle(c, 'prologue', 'hidden', '开场黑屏字幕的文字（关闭后黑屏照常播放，只是不显示文字）', true),
    toggle(c, 'display', 'titles', '记忆标题（进入一段记忆时左上角的年份和标题）'),
    note('数据展示里的数字和标签属于数据展示，在“数据展示”页控制。'),
  ));
  wrap.append(changesSection(c, TEXT_CHOICES, '迁徙-显示修改.json', refresh));

  const list = h('div');
  wrap.append(searchBox(list), list);

  const opening = h('section', { class: 'ed-section', 'data-group': '开场 prologue' }, h('h3', { class: 'ed-h3' }, '开场黑屏字幕'));
  const prologueArea = h('textarea', { class: 'ed-input', rows: '2', spellcheck: 'false' });
  prologueArea.value = String(c.value('prologue', 'text') ?? '');
  prologueArea.addEventListener('change', () => {
    c.set('prologue', 'text', prologueArea.value.trim() ? prologueArea.value.trim() : null);
    prologueArea.value = String(c.value('prologue', 'text') ?? '');
  });
  const prologueCard = h('div', { class: 'ed-card' }, prologueArea, row(
    button('预览开场黑屏字幕', () => game.previewPrologue()),
    button('恢复原文', () => { c.set('prologue', 'text', null); prologueArea.value = String(c.value('prologue', 'text') ?? ''); }),
  ));
  prologueCard.dataset.search = `${prologueArea.value} prologue`.toLowerCase();
  opening.append(prologueCard);
  list.append(opening);

  const road = h('section', { class: 'ed-section', 'data-group': '道路 world' }, h('h3', { class: 'ed-h3' }, `道路文字（${world.texts.length}）`));
  for (const t of world.texts) road.append(lineCard(c, `text:${t.id}`, t.id, when(t)));
  list.append(road);

  for (const node of game.config.scenes.nodes) {
    const lines = node.narrative.length + (node.transitionToNext?.text ? 1 : 0);
    if (!lines && !node.gate?.text) continue;
    const group = h('details', { class: 'ed-group', 'data-group': `${node.id} ${node.title}`.toLowerCase() });
    const changes = c.game.display.count(memoryWords(node.id));
    group.append(h('summary', { class: 'ed-summary' }, nodeName(node), h('span', { class: 'ed-meta' }, ` ${lines} 条${changes ? ` · 已改 ${changes} 处` : ''}`)));
    const titles = h('div', { class: 'ed-card' });
    titles.dataset.search = `${node.title} ${node.location ?? ''} ${node.subtitle ?? ''} ${node.id}`.toLowerCase();
    titles.append(wordField(c, `node:${node.id}`, 'title', '标题'), wordField(c, `node:${node.id}`, 'location', '地点'), wordField(c, `node:${node.id}`, 'subtitle', '副标题'));
    group.append(titles);
    for (const t of node.narrative) group.append(lineCard(c, `line:${node.id}:${t.id}`, t.id, when(t)));
    if (node.transitionToNext?.text) group.append(lineCard(c, `bridge:${node.id}`, '过渡', '走向下一段记忆的路上', 'textHidden'));
    if (node.gate?.text) {
      const gate = h('div', { class: 'ed-card' }, wordField(c, `gate:${node.id}`, 'text', '关卡提示'), note('还没完成这段记忆、走到关卡前时底部显示的提示。'));
      gate.dataset.search = `${node.gate.text} gate ${node.id}`.toLowerCase();
      group.append(gate);
    }
    const jump = h('div', { class: 'ed-row' }, button('跳到这段记忆', () => game.devJump(node.id)));
    jump.dataset.search = '';
    group.append(jump);
    list.append(group);
  }

  const finale = world.end.finale;
  if (finale) {
    const end = h('section', { class: 'ed-section', 'data-group': '结局 finale' }, h('h3', { class: 'ed-h3' }, '结局'));
    const card = h('div', { class: 'ed-card' }, wordField(c, 'finale', 'title', '片尾标题'));
    card.dataset.search = `${finale.title} finale`.toLowerCase();
    end.append(card);
    list.append(end);
  }
  return wrap;
}

// ---- 数据展示 ---------------------------------------------------------------------------------------------------------

/** The data tab's changes: the shows, their stages, the end's charts, and their switches. */
const DATA_CHOICES: ChoiceFilter = (key, field) => (key === 'display' ? field === 'data' || field === 'charts' : /^(data|stage|split|chart):/.test(key));

/**
 * The data visualization editor: whether the memories show their data at all, and each memory's show (switched on
 * or off, previewed, its title, source, and each stage's length and words); whether the end plays its charts, and
 * each chart. A show switched off while it plays ends there; a memory without its show goes straight on.
 */
export function dataDisplayTab(game: GameManager, refresh: () => void): HTMLElement {
  const c = new Choices(game);
  const world = game.config.world;
  const wrap = h('div');
  const live = h('div', { class: 'ed-note' });
  const updateLive = (): void => {
    const id = game.data.currentNode;
    live.textContent = id ? `正在播放：${id} 的数据展示` : '现在没有数据展示在播放';
    stop.style.display = id ? '' : 'none';
  };
  const stop = button('立即结束当前数据展示', () => { game.data.endNow(); updateLive(); });
  wrap.append(section('数据展示总开关',
    toggle(c, 'display', 'data', '记忆中的数据展示（每段记忆完成后的数据小人、柱状图和说明）', false, updateLive),
    toggle(c, 'display', 'charts', '结局的数据图表（上车后白屏里的动态图表；关闭后白屏直接出现片名）'),
    row(live, stop),
    note('关闭后，记忆完成交互就直接结束，不播放数据展示和引出它的那句文字。单段的开关在下面；正在播放的数据展示被关闭时会立即结束。'),
  ));
  updateLive();
  const timer = window.setInterval(() => { if (!wrap.isConnected) window.clearInterval(timer); else updateLive(); }, 500);
  wrap.append(changesSection(c, DATA_CHOICES, '迁徙-显示修改.json', refresh));

  const list = h('div');
  wrap.append(searchBox(list), list);
  for (const node of game.config.scenes.nodes) {
    const data = node.dataEvent;
    if (!data) continue;
    list.append(memoryData(c, node));
  }

  const finale = world.end.finale;
  if (finale) {
    const end = h('section', { class: 'ed-section', 'data-group': '结局 片尾 finale' }, h('h3', { class: 'ed-h3' }, `结局的数据图表（${finale.scenes.length}）`));
    finale.scenes.forEach((scene, i) => {
      const key = `chart:${i}`;
      const card = h('div', { class: 'ed-card ed-line' });
      const box = toggle(c, key, 'enabled', '播放', false, (on) => card.classList.toggle('off', !on));
      card.classList.toggle('off', c.value(key, 'enabled') === false);
      const node = game.config.scenes.nodes.find((n) => n.id === scene.node);
      const sets = scene.data.map((d) => game.config.statistics.datasets[d.dataset]?.name ?? d.dataset).join('、');
      card.dataset.search = `${scene.title ?? ''} ${sets} ${scene.node} ${scene.chart}`.toLowerCase();
      card.append(
        h('div', { class: 'ed-row' }, box, h('span', { class: 'ed-badge' }, `第 ${i + 1} 张`), h('span', { class: 'ed-meta' }, `${scene.node}${node ? ` ${node.title}` : ''} · ${CHARTS[scene.chart] ?? scene.chart}`)),
        h('div', { class: 'ed-meta' }, sets),
        wordField(c, key, 'title', '标题'),
      );
      end.append(card);
    });
    end.append(row(
      button('预览结局的数据图表', () => game.previewEnding(false)),
      button('预览上车与结局', () => game.previewEnding(true)),
    ));
    list.append(end);
  }
  return wrap;
}

/** One memory's data show: its switch, preview, title and source, and each stage's length and words. */
function memoryData(c: Choices, node: SceneConfig): HTMLElement {
  const data = node.dataEvent!;
  const key = `data:${node.id}`;
  const group = h('details', { class: 'ed-group', 'data-group': `${node.id} ${node.title} ${data.title}`.toLowerCase() });
  const total = data.stages.reduce((sum, st) => sum + (st.skip ? 0 : st.duration), 0);
  const paced = resolvePace(node).dataEnter !== null;
  const paceLength = dataSeconds(node);
  const summary = h('summary', { class: 'ed-summary' }, nodeName(node));
  const paint = (): void => {
    group.classList.toggle('off', c.value(key, 'enabled') === false);
  };
  group.append(summary);
  const head = h('div', { class: 'ed-card' });
  head.dataset.search = `${data.title} ${data.source ?? ''} ${node.id}`.toLowerCase();
  head.append(
    h('div', { class: 'ed-row' },
      toggle(c, key, 'enabled', '展示这段数据', false, paint),
      h('span', { class: 'ed-meta' }, `${data.trigger === 'enter' ? `走进记忆 ${data.at ?? 0} 米处开始` : '完成交互后开始'} · ${data.stages.length} 个阶段 · ${paced ? `按“节奏”页的时长，约 ${paceLength.atLeast ? '≥' : ''}${paceLength.seconds.toFixed(1)} 秒` : `约 ${Math.round(total)} 秒`}`),
    ),
    wordField(c, key, 'title', '标题'),
    wordField(c, key, 'source', '来源', true),
    row(button('预览这段数据展示', () => c.game.previewData(node.id), 'primary')),
  );
  group.append(head);
  data.stages.forEach((stage, i) => {
    const sk = `stage:${node.id}:${i}`;
    const card = h('div', { class: 'ed-card' });
    const ds = stage.dataset ? c.game.config.statistics.datasets[stage.dataset]?.name ?? stage.dataset : '';
    card.dataset.search = `${stage.caption ?? ''} ${stage.label ?? ''} ${ds} ${stage.type}`.toLowerCase();
    const length = numberInput(Number(c.value(sk, 'duration') ?? stage.duration), (v) => {
      c.set(sk, 'duration', v > 0 ? Math.round(v * 10) / 10 : null);
      length.value = String(c.value(sk, 'duration') ?? stage.duration);
    }, 0.5);
    card.classList.add('ed-line');
    card.classList.toggle('off', c.value(sk, 'skip') === true);
    card.append(
      h('div', { class: 'ed-row' },
        toggle(c, sk, 'skip', '播放', true, (on) => card.classList.toggle('off', !on)),
        h('span', { class: 'ed-badge' }, `阶段 ${i + 1}`), h('span', { class: 'ed-meta' }, `${STAGES[stage.type] ?? stage.type}${ds ? ` · ${ds}` : ''}`)),
      h('label', { class: 'ed-field' }, h('span', { class: 'ed-label' }, paced && stage.type !== 'pause' ? '原时长（秒）' : '时长（秒）'), length),
    );
    if (paced && stage.type !== 'pause') card.append(note(stage.asset || stage.type === 'bars' || stage.type === 'dissipate' ? '这段记忆按“节奏”页的数据形成 / 停留 / 退场时长播放，原时长不再起作用。' : '数据小人的入场、走位按原时长的节奏不变；何时结束按“节奏”页的停留 / 退场时长。'));
    for (const [field, label] of STAGE_WORDS) {
      if (field !== 'caption' && (stage as unknown as Record<string, unknown>)[field] === undefined) continue;
      card.append(wordField(c, sk, field, label, field === 'caption'));
    }
    if (stage.split) for (const [field, label] of SPLIT_WORDS) if (stage.split[field as 'partLabel' | 'restLabel'] !== undefined) card.append(wordField(c, `split:${node.id}:${i}`, field, label));
    group.append(card);
  });
  group.append(note('说明和标签里的 {value}、{key}、{part} 等是数字的占位，请保留。关掉“播放”的阶段会被跳过（数据和文字都保留，随时可以打开）。改动在这段数据展示下一次播放时生效。'));
  paint();
  return group;
}

/** Styles of the two tabs (added to the editor's own). */
export const DISPLAY_CSS = `
.ed-toggle { display: flex; align-items: flex-start; gap: 7px; margin: 5px 0; cursor: pointer; }
.ed-toggle .ed-check { margin-top: 2px; flex: none; }
.ed-meta { opacity: 0.62; font-size: 11px; }
.ed-mark { background: rgba(233,139,93,0.28); color: #ffd2b8; }
.ed-line.off textarea, .ed-line.off .ed-field { opacity: 0.45; }
.ed-line.off .ed-badge { text-decoration: line-through; }
.ed-group { margin: 0 0 8px; border-radius: 8px; background: rgba(0,0,0,0.16); padding: 2px 8px 6px; }
.ed-group > .ed-card { margin: 6px 0; }
.ed-summary { cursor: pointer; padding: 7px 0 5px; font-weight: 700; color: #ffe2c4; }
.ed-group.off > .ed-summary { color: #a59a8c; }
.ed-group.off > .ed-summary::after { content: '  · 已关闭'; font-weight: 400; font-size: 11px; color: #ffb3aa; }
.ed-field.changed .ed-label { color: #ffcf9c; }
.ed-field.changed .ed-label::after { content: ' *'; }
`;
