import type { GameManager } from '../core/GameManager';
import { uiTheme, type Corner, type JournalFont, type UiLookPatch } from '../ui/UiTheme';
import { button, checkbox, colorInput, download, field, h, note, row, section, select, slider } from './ui';

/** The layout mode's outlines over the game (over the console's panel too: a piece under it can be dragged out). */
export const UI_CSS = `
.ui-drag-layer { position: absolute; inset: 0; z-index: 31; pointer-events: none; }
.ui-drag-box { position: absolute; box-sizing: border-box; border: 1.5px dashed #ffcf9c; border-radius: 8px; background: rgba(255, 190, 120, 0.08); box-shadow: 0 0 0 1px rgba(30, 20, 12, 0.35); cursor: move; pointer-events: auto; touch-action: none; }
.ui-drag-box:hover, .ui-drag-box.dragging { background: rgba(255, 190, 120, 0.18); border-style: solid; }
.ui-drag-box span { position: absolute; left: -1px; top: -22px; padding: 2px 8px; border-radius: 6px 6px 6px 0; background: #e98b5d; color: #24150e; font: 700 11px/16px "PingFang SC", "Microsoft YaHei", sans-serif; white-space: nowrap; }
.ui-drag-box[hidden] { display: none; }
.ed-ui-status { font-size: 11.5px; margin: 4px 0; }
`;

interface DragTarget {
  label: string;
  el(): HTMLElement | null;
  /** Keep the values the drag starts from (the moves are from there, in CSS pixels). */
  begin(): void;
  move(dx: number, dy: number): void;
  wheel(dy: number): void;
}

/**
 * The layout mode: the hourglass, the chapter card and the open journal outlined on the screen, dragged into place
 * (the wheel over one sizes it). What it changes is the UI look's (UiTheme), kept like every other change.
 */
class LayoutDrag {
  private readonly layer: HTMLElement;
  private readonly boxes: Array<{ target: DragTarget; box: HTMLElement }> = [];
  private raf = 0;

  constructor(private readonly game: GameManager, private readonly onChanged: () => void) {
    const root = game.hud.root.parentElement ?? document.body;
    this.layer = h('div', { class: 'ui-drag-layer', 'data-combos-ui-critical': 'false' });
    root.append(this.layer);
    const look = () => uiTheme.look;
    let start = { x: 0, y: 0, size: 0, scale: 1 };
    const hg = game.hud.hourglass;
    const targets: DragTarget[] = [
      {
        label: '沙漏',
        el: () => hg.root,
        begin: () => { start = { ...start, x: look().hourglass.x, y: look().hourglass.y, size: look().hourglass.size }; },
        move: (dx, dy) => {
          const corner = (hg.root.dataset.corner ?? 'top-right') as Corner;
          const x = corner.endsWith('right') ? start.x - dx : start.x + dx;
          const y = corner.startsWith('top') ? start.y + dy : start.y - dy;
          uiTheme.set({ hourglass: { x: Math.round(Math.max(0, x)), y: Math.round(Math.max(0, y)) } });
        },
        wheel: (dy) => uiTheme.set({ hourglass: { size: Math.round(Math.min(180, Math.max(32, look().hourglass.size - Math.sign(dy) * 4))) } }),
      },
      {
        label: '章节标题',
        el: () => game.hud.root.querySelector<HTMLElement>('.chapter'),
        begin: () => { start = { ...start, x: look().chapter.x, y: look().chapter.y }; },
        move: (dx, dy) => {
          const rtl = document.documentElement.dir === 'rtl';
          uiTheme.set({ chapter: { x: Math.round(Math.max(0, start.x + (rtl ? -dx : dx))), y: Math.round(Math.max(0, start.y + dy)) } });
        },
        wheel: () => undefined,
      },
      {
        label: '手帐',
        el: () => (game.screens.journal.active ? game.screens.journal.root.querySelector<HTMLElement>('.journal-book') : null),
        begin: () => { start = { ...start, x: look().journal.offsetX, y: look().journal.offsetY, scale: look().journal.scale }; },
        move: (dx, dy) => uiTheme.set({ journal: { offsetX: Math.round(start.x + dx), offsetY: Math.round(start.y + dy) } }),
        wheel: (dy) => uiTheme.set({ journal: { scale: Math.round(Math.min(1.3, Math.max(0.5, look().journal.scale - Math.sign(dy) * 0.03)) * 100) / 100 } }),
      },
    ];
    for (const target of targets) {
      const box = h('div', { class: 'ui-drag-box' }, h('span', {}, target.label));
      box.addEventListener('pointerdown', (e) => {
        e.preventDefault();
        e.stopPropagation();
        box.setPointerCapture(e.pointerId);
        box.classList.add('dragging');
        target.begin();
        const x0 = e.clientX;
        const y0 = e.clientY;
        const move = (ev: PointerEvent) => target.move(ev.clientX - x0, ev.clientY - y0);
        const up = () => {
          box.classList.remove('dragging');
          box.removeEventListener('pointermove', move);
          box.removeEventListener('pointerup', up);
          box.removeEventListener('pointercancel', up);
          this.onChanged();
        };
        box.addEventListener('pointermove', move);
        box.addEventListener('pointerup', up);
        box.addEventListener('pointercancel', up);
      });
      box.addEventListener('wheel', (e) => {
        e.preventDefault();
        e.stopPropagation();
        target.wheel(e.deltaY);
      }, { passive: false });
      box.addEventListener('dblclick', (e) => e.stopPropagation());
      this.layer.append(box);
      this.boxes.push({ target, box });
    }
    // The pieces stay on screen while they are placed: the hourglass, and the chapter card of where the player is.
    hg.pinned = true;
    const node = game.streaming.nodeAt(game.player.s) ?? game.streaming.nodes.find((n) => n.cfg.interaction) ?? game.streaming.nodes[0];
    if (node) game.hud.showChapter(node.cfg.label ?? node.id, node.cfg.year, node.cfg.title, [node.cfg.location, node.cfg.subtitle].filter(Boolean).join(' · ') || undefined);
    game.hud.pinChapter(true);
    const tick = () => {
      this.raf = requestAnimationFrame(tick);
      const base = this.layer.getBoundingClientRect();
      for (const { target, box } of this.boxes) {
        const el = target.el();
        const r = el?.getBoundingClientRect();
        const shown = r && r.width > 2 && r.height > 2 && el && getComputedStyle(el).opacity !== '0';
        box.hidden = !shown;
        if (!shown || !r) continue;
        box.style.left = `${(r.left - base.left - 6).toFixed(1)}px`;
        box.style.top = `${(r.top - base.top - 6).toFixed(1)}px`;
        box.style.width = `${(r.width + 12).toFixed(1)}px`;
        box.style.height = `${(r.height + 12).toFixed(1)}px`;
      }
    };
    tick();
  }

  dispose(): void {
    cancelAnimationFrame(this.raf);
    this.layer.remove();
    this.game.hud.hourglass.pinned = false;
    this.game.hud.pinChapter(false);
  }
}

let drag: LayoutDrag | null = null;

/** Leaving the tab or closing the console: the previews let go, the layout mode ends. */
export function closeUiTab(game: GameManager): void {
  drag?.dispose();
  drag = null;
  game.hud.hourglass.preview = null;
  game.hud.hourglass.pinned = false;
}

/**
 * 界面 (V14): the UI's look edited on the running game — the pause menu's journal (open it at any page, its size,
 * place, tilt, colours, writing, photograph, note, how fast it opens and turns), the hourglass (its corner,
 * size, sand, how it turns; its sand held at a share, turned over at will), the chapter card's place, and a layout
 * mode to drag them where they belong. Every change is seen at once and kept on this device (UiTheme); 导出 ui.json
 * makes it the project's (src/data/ui.json).
 */
export function uiTab(game: GameManager, refresh: () => void): HTMLElement {
  const look = uiTheme.look;
  const j = look.journal;
  const hg = look.hourglass;
  const set = (patch: UiLookPatch) => uiTheme.set(patch);
  const wrap = h('div');
  const hourglass = game.hud.hourglass;

  // ---- preview ----
  let held = hourglass.preview !== null;
  const progress = slider('沙漏进度', Math.round((hourglass.preview ?? 0.35) * 100), 0, 100, 1, (v) => {
    held = true;
    hold.checked = true;
    hourglass.preview = v / 100;
    hourglass.pinned = true;
  }, (v) => `${Math.round(v)}%`);
  const hold = checkbox(held, (v) => {
    held = v;
    hourglass.preview = v ? Number((progress.querySelector('input') as HTMLInputElement).value) / 100 : null;
    hourglass.pinned = v || drag !== null;
  });
  wrap.append(section('预览',
    row(
      button('打开手帐', () => game.previewJournal('pause'), 'primary'),
      button('设置页', () => game.previewJournal('settings')),
      button('语言页', () => game.previewJournal('languages')),
      button('致谢页', () => game.previewJournal('credits')),
      button('合上', () => game.previewJournal(null)),
    ),
    row(
      button('翻转沙漏', () => { hourglass.pinned = true; hourglass.flip(); }),
      button(drag ? '拖动布局：开' : '拖动布局：关', () => {
        if (drag) closeUiTab(game);
        else drag = new LayoutDrag(game, refresh);
        refresh();
      }, drag ? 'on' : ''),
    ),
    progress,
    field('锁定进度', hold),
    note('打开手帐会先暂停游戏（继续 / Esc 回到路上）。拖动布局：在画面上拖动沙漏、章节标题和打开的手帐，在框上滚动滚轮调整沙漏与手帐的大小；每次改动立即生效。'),
  ));

  // ---- the journal ----
  const fonts: Array<[JournalFont, string]> = [['hand', '手写体（霞鹜文楷）'], ['serif', '宋体（与叙事文字相同）'], ['sans', '黑体']];
  wrap.append(section('手帐 · 外观',
    field('字体', select(fonts, j.font, (v) => set({ journal: { font: v as JournalFont } }))),
    slider('文字大小', j.textScale, 0.75, 1.4, 0.01, (v) => set({ journal: { textScale: v } }), (v) => `${Math.round(v * 100)}%`),
    slider('手帐大小', j.scale, 0.5, 1.3, 0.01, (v) => set({ journal: { scale: v } }), (v) => `${Math.round(v * 100)}%`),
    slider('倾斜', j.tilt, -6, 6, 0.1, (v) => set({ journal: { tilt: v } }), (v) => `${v.toFixed(1)}°`),
    slider('水平位置', j.offsetX, -500, 500, 1, (v) => set({ journal: { offsetX: v } }), (v) => `${Math.round(v)} px`),
    slider('垂直位置', j.offsetY, -400, 400, 1, (v) => set({ journal: { offsetY: v } }), (v) => `${Math.round(v)} px`),
    row(
      field('墨水', colorInput(j.ink, (v) => set({ journal: { ink: v } }))),
      field('马克笔', colorInput(j.accent, (v) => set({ journal: { accent: v } }))),
    ),
    row(
      field('封面色', colorInput(j.coverTint, (v) => set({ journal: { coverTint: v } }))),
      field('纸张色', colorInput(j.paperTint, (v) => set({ journal: { paperTint: v } }))),
    ),
    slider('背景变暗', j.dim, 0, 0.9, 0.01, (v) => set({ journal: { dim: v } }), (v) => `${Math.round(v * 100)}%`),
    slider('背景模糊', j.blur, 0, 16, 0.5, (v) => set({ journal: { blur: v } }), (v) => `${v} px`),
    note('封面色与纸张色会与原图相乘（白色 = 原样）。'),
  ));
  wrap.append(section('手帐 · 照片与便利贴',
    field('开场照片', checkbox(j.photo, (v) => set({ journal: { photo: v } }))),
    slider('照片倾斜', j.photoTilt, -12, 12, 0.5, (v) => set({ journal: { photoTilt: v } }), (v) => `${v}°`),
    slider('照片做旧', j.photoAge, 0, 1, 0.01, (v) => set({ journal: { photoAge: v } }), (v) => (v <= 0 ? '原色' : `${Math.round(v * 100)}%`)),
    field('操作便利贴', checkbox(j.stickyNote, (v) => set({ journal: { stickyNote: v } }))),
    field('便利贴颜色', colorInput(j.noteColor, (v) => set({ journal: { noteColor: v } }))),
    slider('便利贴倾斜', j.noteTilt, -10, 10, 0.5, (v) => set({ journal: { noteTilt: v } }), (v) => `${v}°`),
    note('照片是开场信封里那张院门照片（public/ui/journal/photo.webp），玩家点一下它会慢慢恢复颜色。手帐上不放贴纸图片（V15.2：铅笔、胶带等 2D 贴纸已按创作者要求去掉）。'),
  ));
  wrap.append(section('手帐 · 动效',
    slider('打开时长', j.openMs, 240, 2400, 10, (v) => set({ journal: { openMs: v } }), (v) => `${Math.round(v)} ms`),
    slider('翻页时长', j.flipMs, 200, 2000, 10, (v) => set({ journal: { flipMs: v } }), (v) => `${Math.round(v)} ms`),
    slider('合上时长', j.closeMs, 240, 2000, 10, (v) => set({ journal: { closeMs: v } }), (v) => `${Math.round(v)} ms`),
    field('纸张音效', checkbox(j.sounds, (v) => set({ journal: { sounds: v } }))),
    note('系统开启“减少动态效果”时，手帐只做淡入淡出。'),
  ));

  // ---- the hourglass ----
  const corners: Array<[Corner, string]> = [['top-right', '右上'], ['top-left', '左上'], ['bottom-right', '右下'], ['bottom-left', '左下']];
  wrap.append(section('沙漏',
    field('显示', checkbox(hg.visible, (v) => set({ hourglass: { visible: v } }))),
    field('位置', select(corners, hg.corner, (v) => set({ hourglass: { corner: v as Corner } }))),
    slider('离边 x', hg.x, 0, 400, 1, (v) => set({ hourglass: { x: v } }), (v) => `${Math.round(v)} px`),
    slider('离边 y', hg.y, 0, 300, 1, (v) => set({ hourglass: { y: v } }), (v) => `${Math.round(v)} px`),
    slider('大小', hg.size, 32, 180, 1, (v) => set({ hourglass: { size: v } }), (v) => `${Math.round(v)} px`),
    slider('不透明度', hg.opacity, 0.2, 1, 0.01, (v) => set({ hourglass: { opacity: v } }), (v) => `${Math.round(v * 100)}%`),
    row(
      field('写出名称', checkbox(hg.label, (v) => set({ hourglass: { label: v } }))),
      field('写出进度', checkbox(hg.value, (v) => set({ hourglass: { value: v } }))),
    ),
    row(
      field('上层沙', colorInput(hg.sandTop, (v) => set({ hourglass: { sandTop: v } }))),
      field('下层沙', colorInput(hg.sandBottom, (v) => set({ hourglass: { sandBottom: v } }))),
    ),
    slider('翻转时长', hg.flipMs, 200, 3000, 10, (v) => set({ hourglass: { flipMs: v } }), (v) => `${Math.round(v)} ms`),
    slider('翻转后停留', hg.linger, 0, 10, 0.1, (v) => set({ hourglass: { linger: v } }), (v) => `${v.toFixed(1)} 秒`),
    note('沙子随当前回忆的进度从上往下流；回忆完成（没有操作的回忆在走出它时）沙漏翻转一次，满的一头回到上面，等下一段回忆。手机上沙漏自动避开右上角的宿主按钮。'),
  ));
  wrap.append(section('章节标题',
    slider('离左边', look.chapter.x, 0, 600, 1, (v) => set({ chapter: { x: v } }), (v) => `${Math.round(v)} px`),
    slider('离顶边', look.chapter.y, 0, 400, 1, (v) => set({ chapter: { y: v } }), (v) => `${Math.round(v)} px`),
  ));

  // ---- keeping it ----
  const fileInput = h('input', { type: 'file', accept: '.json,application/json', class: 'ed-input' });
  fileInput.addEventListener('change', () => {
    const file = fileInput.files?.[0];
    if (!file) return;
    void file.text().then((text) => {
      try {
        uiTheme.replace(JSON.parse(text));
        game.hud.toast('界面配置已导入', 1600);
        refresh();
      } catch (error) {
        game.hud.toast(`导入失败：${(error as Error).message}`, 2400);
      }
    });
  });
  wrap.append(section('保存',
    h('div', { class: `ed-ui-status ${uiTheme.changed ? 'ed-problems' : 'ed-ok'}` }, uiTheme.changed ? '本机有改动（已自动保存在这台设备上）' : '与项目默认（src/data/ui.json）一致'),
    row(
      button('导出 ui.json', () => download('ui.json', uiTheme.toJson()), 'primary'),
      button('恢复默认', () => { uiTheme.reset(); refresh(); }, 'danger'),
    ),
    fileInput,
    note('改动即时生效并保存在本机浏览器；要写进项目，导出 ui.json 替换 src/data/ui.json。'),
  ));
  return wrap;
}
