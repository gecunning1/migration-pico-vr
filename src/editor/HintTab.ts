import type { InteractionStepConfig, SceneConfig } from '../core/Config';
import type { ChoiceFilter } from '../core/DisplayChoices';
import type { GameManager } from '../core/GameManager';
import { Choices, changesSection, nodeName, searchBox } from './DisplayTabs';
import { button, h, note, row, section } from './ui';

/** The prompts every memory shares (world.json `hints`), group by group: [id, what it is, when it shows]. */
const SHARED: Array<[string, Array<[string, string, string]>]> = [
  ['底部提示 · 所有回忆共用', [
    ['approach', '走近要操作的东西之前', '这段回忆没写自己的“走近前提示”时用这一句'],
    ['closer', '离要操作的东西还太远、够不着时', '底部提示与物体旁圆圈都用这一句；在远处点它时也会提示'],
    ['walkOn', '手上的事做完、还要继续走时', '这段回忆没写自己的“继续走提示”时用这一句'],
    ['walkWait', '下一步要先往前走一段时', '这一步没写自己的“先往前走提示”时用这一句'],
    ['reveal', '交互完成、停下来看变化时', '画面上下出现黑边的那几秒'],
    ['gate', '还没完成就走到关卡前', '这段回忆没写自己的“关卡提示”时用这一句'],
    ['order', '先点了后面的东西时', '{hint} 会换成眼前这一步的提示，请保留；某一步写了自己的“顺序提示”时用那一句'],
  ]],
  ['开场教学 · 底部', [
    ['look', '车厢里：观察四周（鼠标）', ''],
    ['lookTouch', '车厢里：观察四周（触屏）', ''],
    ['click', '车厢里：拿信封（鼠标）', ''],
    ['clickTouch', '车厢里：拿信封（触屏）', ''],
    ['drag', '车厢里：抽出相片（鼠标）', ''],
    ['dragTouch', '车厢里：抽出相片（触屏）', ''],
    ['walk', '院子里：开始走路（键盘）', ''],
    ['walkTouch', '院子里：开始走路（触屏）', ''],
  ]],
  ['物体旁边的操作提示 · 圆圈旁的字', [
    ['gesture.click', '点一下的东西（D12 灯绳等）', '鼠标'],
    ['gesture.drag', '要拖到别处的东西（D00 绳头等）', '鼠标'],
    ['gesture.slide', '拿在手里、要推拉的东西', '鼠标'],
    ['gesture.turn', '拿在手里、要转动的东西', '鼠标'],
    ['gesture.press', '要按住的东西', '鼠标'],
    ['gesture.sweep', '要来回移动鼠标的东西（D03 捏褶子）', '鼠标'],
    ['gesture.clickTouch', '点一下的东西', '触屏'],
    ['gesture.dragTouch', '要拖到别处的东西', '触屏'],
    ['gesture.slideTouch', '拿在手里、要推拉的东西', '触屏'],
    ['gesture.turnTouch', '拿在手里、要转动的东西', '触屏'],
    ['gesture.pressTouch', '要按住的东西', '触屏'],
    ['gesture.sweepTouch', '要来回滑动的东西', '触屏'],
  ]],
  ['画面上方', [
    ['backtrack', '想往回走时', '走过的路不能回头'],
  ]],
];

/** A step's prompts, as the step has them: [field, what it is]. */
const STEP_FIELDS: Array<[keyof InteractionStepConfig & string, string]> = [
  ['hint', '操作提示'],
  ['hintShort', '熟练后的短提示（做过几轮以后）'],
  ['approachHint', '离要操作的东西还远时'],
  ['walkHint', '要先往前走一段时'],
  ['orderHint', '先点了后面的东西时'],
  ['sweepHint', '扫地时（{left} 是还剩几堆，请保留）'],
  ['clue', '选错几次以后的提示'],
];

const STEP_TYPES: Record<string, string> = {
  click: '点击', drag: '拖动', rotate: '转动', hold: '按住', trace: '描画', wipe: '擦拭', align: '对准', slide: '推拉', sweep: '扫地',
  retie: '系绳', choose: '挑选', look: '看',
};

/** The hint tab's changes: the shared prompts and each memory's own (its gate's words are also on the 文本 tab). */
const HINT_CHOICES: ChoiceFilter = (key) => key === 'hints' || /^(interaction|step|finalstep|why|lookgate|cue|gate):/.test(key);

/** Whether the words shown are these words (a {placeholder} stands for anything: the step's hint, the piles left). */
function shows(words: string, shown: string): boolean {
  if (!words || !shown) return false;
  if (words === shown) return true;
  if (!words.includes('{')) return false;
  const pattern = words.split(/\{[\w.]+(?:\|[^{}]+)?\}/).map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('.*?');
  return new RegExp(`^${pattern}$`, 'su').test(shown);
}

/** One prompt's card: what it is and when, its words (saved as soon as they are changed), and back as shipped. */
function hintCard(c: Choices, key: string, field: string, label: string, meta: string): HTMLElement {
  const card = h('div', { class: 'ed-card ed-hint' });
  const area = h('textarea', { class: 'ed-input', rows: '2', spellcheck: 'false' });
  const mark = h('span', { class: 'ed-badge ed-mark' }, '已修改');
  const live = h('span', { class: 'ed-badge ed-live' }, '正在显示');
  const read = (): string => String(c.value(key, field) ?? '');
  const paint = (): void => {
    const changed = c.changed(key, field);
    mark.style.display = changed ? '' : 'none';
    restore.style.display = changed ? '' : 'none';
    card.dataset.words = area.value;
    card.dataset.search = `${area.value} ${label} ${meta} ${key}`.toLowerCase();
  };
  const restore = button('恢复原文', () => {
    c.set(key, field, null);
    area.value = read();
    paint();
  });
  area.value = read();
  area.addEventListener('change', () => {
    const text = area.value.replace(/\s+$/u, '');
    // (emptied: back to the words as shipped)
    c.set(key, field, text.trim() ? text : null);
    area.value = read();
    paint();
  });
  area.addEventListener('input', () => { card.dataset.search = `${area.value} ${label} ${meta} ${key}`.toLowerCase(); });
  card.append(h('div', { class: 'ed-row' }, h('span', { class: 'ed-badge' }, label), live, mark));
  if (meta) card.append(h('div', { class: 'ed-meta' }, meta));
  card.append(area, row(restore));
  paint();
  return card;
}

/** Every prompt of one memory: before, during and after its work, its look, its gate. */
function memoryHints(c: Choices, node: SceneConfig): HTMLElement[] {
  const cards: HTMLElement[] = [];
  const i = node.interaction;
  if (i?.approachHint !== undefined) cards.push(hintCard(c, `interaction:${node.id}`, 'approachHint', '走近之前 / 交互开始前', '还没走到要操作的东西跟前时'));
  const steps = (list: InteractionStepConfig[] | undefined, kind: 'step' | 'finalstep', prefix: string): void => {
    (list ?? []).forEach((step, n) => {
      const what = `${prefix}第 ${n + 1} 步 · ${STEP_TYPES[step.type] ?? step.type}`;
      for (const [field, label] of STEP_FIELDS) {
        if (typeof step[field] !== 'string') continue;
        cards.push(hintCard(c, `${kind}:${node.id}:${n}`, field, label, what));
      }
      if (kind === 'step' && step.why) {
        for (const choice of Object.keys(step.why)) cards.push(hintCard(c, `why:${node.id}:${n}`, choice, choice === '*' ? '选错时' : `选了 ${choice} 时`, what));
      }
    });
  };
  const cycles = i?.cycles ?? 1;
  steps(i?.steps, 'step', cycles > 1 ? `每一轮（共 ${cycles} 轮）· ` : '');
  steps(i?.finale, 'finalstep', '全部做完后 · ');
  if (i?.walkHint !== undefined) cards.push(hintCard(c, `interaction:${node.id}`, 'walkHint', '手上的事做完、继续走时', ''));
  if (node.lookGate?.hint) cards.push(hintCard(c, `lookgate:${node.id}`, 'hint', '停下看一看', '要先看一眼才能继续走'));
  (node.lookCues ?? []).forEach((cue, n) => {
    cards.push(hintCard(c, `cue:${node.id}:${n}`, 'text', cue.bottom ? '场景变化 · 画面下方' : '场景变化 · 画面上方', `记忆进度 ${Math.round(cue.at * 100)}% 时，提醒玩家看一看`));
  });
  if (node.gate?.text) cards.push(hintCard(c, `gate:${node.id}`, 'text', '关卡提示', '还没完成就走到关卡前时（“文本”页里的同一条）'));
  return cards;
}

/**
 * V24 (the user: "给我在控制台添加一个下面提示的文字编辑器方便我调整"): the words of the hints along the foot of the
 * screen, and of the prompts beside things and the note at the top, each rewritten in place and shown at once: the
 * ones every memory shares, then each memory's own, step by step. Which one is on the screen now is marked and can be
 * found. Kept in this browser like the 文本 tab's changes, and exported the same way.
 */
export function hintTab(game: GameManager, refresh: () => void): HTMLElement {
  const c = new Choices(game);
  const wrap = h('div');
  const now = h('div', { class: 'ed-note ed-now' });
  const list = h('div');
  const find = button('在下面找到这条', () => {
    const shown = game.hud.currentHint;
    const card = [...list.querySelectorAll<HTMLElement>('.ed-hint')].find((el) => shows(el.dataset.words ?? '', shown));
    if (!card) {
      game.hud.toast('这条提示由程序拼出，下面没有单独的一条', 1800);
      return;
    }
    const group = card.closest('details');
    if (group) group.open = true;
    card.scrollIntoView({ block: 'center' });
    card.querySelector('textarea')?.focus();
  });
  const update = (): void => {
    const shown = game.hud.currentHint;
    now.textContent = shown ? `现在画面下方显示：「${shown}」` : '现在画面下方没有提示';
    find.style.display = shown ? '' : 'none';
    for (const card of list.querySelectorAll<HTMLElement>('.ed-hint')) card.classList.toggle('live', shows(card.dataset.words ?? '', shown));
  };
  wrap.append(section('画面下方的提示',
    row(now, find),
    note('这里是画面最下面那一行提示文字（走近、操作、继续走、关卡、开场教学），以及物体旁边圆圈里的操作字和画面上方的“不能回头”。改完点到别处即生效，正在显示的那条会标出“正在显示”。清空一条等于恢复原文。'),
    note('{hint}、{left} 这类花括号是程序填进去的内容，请保留。改过的文字在其他语言下也照这里写的显示（没有现成的翻译）。'),
  ));
  wrap.append(changesSection(c, HINT_CHOICES, '迁徙-提示修改.json', refresh));
  wrap.append(searchBox(list), list);

  for (const [title, hints] of SHARED) {
    const group = h('details', { class: 'ed-group', 'data-group': title.toLowerCase() });
    group.append(h('summary', { class: 'ed-summary' }, title, h('span', { class: 'ed-meta' }, ` ${hints.length} 条`)));
    for (const [id, label, meta] of hints) group.append(hintCard(c, 'hints', id, label, meta));
    list.append(group);
  }
  for (const node of game.config.scenes.nodes) {
    const cards = memoryHints(c, node);
    if (!cards.length) continue;
    const group = h('details', { class: 'ed-group', 'data-group': `${node.id} ${node.title}`.toLowerCase() });
    const changes = game.display.count((key) => HINT_CHOICES(key, '') && (key.split(':')[1] ?? '') === node.id);
    group.append(h('summary', { class: 'ed-summary' }, nodeName(node), h('span', { class: 'ed-meta' }, ` ${cards.length} 条${changes ? ` · 已改 ${changes} 处` : ''}`)));
    group.append(...cards);
    const jump = h('div', { class: 'ed-row' }, button('跳到这段记忆', () => game.devJump(node.id)));
    jump.dataset.search = '';
    group.append(jump);
    list.append(group);
  }
  update();
  const timer = window.setInterval(() => { if (!wrap.isConnected) window.clearInterval(timer); else update(); }, 400);
  return wrap;
}

/** Styles of the tab (added to the editor's own). */
export const HINT_CSS = `
.ed-live { display: none; background: rgba(120,200,140,0.3); color: #c9f2cf; }
.ed-hint.live { border-color: rgba(140,220,150,0.7); }
.ed-hint.live .ed-live { display: inline-block; }
.ed-now { flex: 1 1 100%; color: #ffe2c4; opacity: 0.9; }
`;
