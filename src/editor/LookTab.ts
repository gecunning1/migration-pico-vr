import type { GameManager } from '../core/GameManager';
import { EMOTION_KNOBS, type EmotionChapter, type EmotionLook, type KnobDef } from '../systems/EmotionalVisualSystem';
import { button, checkbox, colorInput, download, field, h, note, row, section, select, slider } from './ui';

const GROUPS: Array<[KnobDef['group'], string]> = [['light', '主光与环境光'], ['shadow', '阴影'], ['grade', '调色'], ['air', '雾与天空'], ['line', '轮廓线']];

/** Each knob's name in the editor and what it does (shown on hover). */
const KNOB_TEXT: Record<KnobDef['key'], [string, string]> = {
  keyColor: ['主光颜色', '照在场景物体上的主光（太阳、窗光）的颜色'],
  keyIntensity: ['主光强度', '主光亮度倍数'],
  sunElevation: ['主光高度°', '太阳高度（低 = 长阴影）；留空 = 按章节原设'],
  sunAzimuth: ['主光方位°', '太阳方位（0 = 道路正前方，正值偏右）；留空 = 按章节原设'],
  ambient: ['环境光强度', '天空与地面的补光；越低阴影越深'],
  ambientFloor: ['暗部底光', '只为场景补光，不改变数据小人的照明'],
  ambientColor: ['环境光颜色', '补光颜色：暖光下的冷色阴影由它而来'],
  lampColor: ['灯光颜色', '路灯、工业灯、屏幕光等局部灯的颜色'],
  shadowDepth: ['阴影浓度', '阴影面的暗度（色块明暗的反差）'],
  shadowTint: ['阴影颜色', '阴影面的颜色倾向'],
  shadowEdge: ['阴影边缘', '明暗交界的软硬：小 = 清晰的图形化色块，大 = 柔和渐变'],
  contact: ['接触阴影', '墙脚、物体底部贴近地面处变暗'],
  rim: ['轮廓光', '物体边缘的亮边'],
  exposure: ['曝光', '画面曝光（档）'],
  contrast: ['对比度', '明暗对比'],
  saturation: ['饱和度', '整体饱和度（强调色另算）'],
  temperature: ['色温', '冷（负）↔ 暖（正）'],
  tint: ['色调', '绿（负）↔ 品红（正）'],
  shadowColor: ['暗部色调', '压进暗部的颜色（分离色调）'],
  shadowAmount: ['暗部色调强度', ''],
  highlightColor: ['亮部色调', '亮部的颜色倾向'],
  highlightAmount: ['亮部色调强度', ''],
  accent: ['强调色', '画面里接近这个色相的颜色保持饱和、略微提亮（局部强调）'],
  accentAmount: ['强调色强度', ''],
  vignette: ['暗角', '画面四角压暗（叠加在复古滤镜的暗角之上）'],
  fogColor: ['雾色', '远处空气的颜色'],
  fogAmount: ['雾色强度', '雾色混入章节原有雾色的比例'],
  fogScale: ['雾距离', '小于 1：雾更近更浓，远处被统一色调吞没'],
  skyColor: ['天色', '天空的颜色倾向'],
  skyAmount: ['天色强度', ''],
  outline: ['轮廓线', '建筑、人物、道路边缘的细暗线（远处自动淡出）'],
  outlineColor: ['轮廓线颜色', ''],
};

/** Which look of a chapter is being edited: its base, or the key at a memory progress. */
type Layer = { kind: 'base' } | { kind: 'key'; index: number } | { kind: 'defaults' };

let editing = '';
let layer: Layer = { kind: 'base' };
let drive = false;
let saveTimer = 0;

const fmt = (v: number, step = 0.01): string => (step >= 1 ? String(Math.round(v)) : v.toFixed(2));

/**
 * The look editor (V10): every chapter's emotional look — main light, fill, shadows, grade, air, outline — at its
 * base and at keys along its memory's progress, shown live while it is edited (the progress can be scrubbed without
 * playing the memory), kept on this device across reloads, exported as src/data/emotion.json. Also the two ways of
 * looking at the picture: the final retro look, or Art Preview (no scanlines and pixels) to judge light and colour.
 */
export function lookTab(game: GameManager, refresh: () => void): HTMLElement {
  const emo = game.emotion;
  const wrap = h('div');
  if (!editing || (!emo.chapter(editing) && editing !== '*')) editing = emo.current || game.config.scenes.nodes[0]?.id || 'P0';
  const persist = (): void => {
    window.clearTimeout(saveTimer);
    saveTimer = window.setTimeout(() => emo.save(), 250);
  };

  // ---- the picture ---------------------------------------------------------------------------------------------
  const modeRow = row(
    button(emo.stored.artPreview ? '正式画面 Final Look' : '正式画面 Final Look ✓', () => { emo.stored.artPreview = false; emo.save(); refresh(); }, emo.stored.artPreview ? '' : 'on'),
    button(emo.stored.artPreview ? '模型预览 Model Preview ✓' : '模型预览 Model Preview', () => { emo.stored.artPreview = true; emo.save(); refresh(); }, emo.stored.artPreview ? 'on' : ''),
  );
  const switches = row(
    h('label', { class: 'ed-field' }, h('span', { class: 'ed-label' }, '情绪光影'), checkbox(emo.enabled, (v) => { emo.enabled = v; refresh(); })),
    h('label', { class: 'ed-field' }, h('span', { class: 'ed-label' }, '轮廓线'), checkbox(!emo.stored.noOutline, (v) => { emo.stored.noOutline = !v; emo.save(); })),
  );
  wrap.append(section('画面模式', modeRow, switches,
    note('Art Preview 暂时关闭扫描线、像素化、色阶、噪点与色差，只看光照、材质和颜色；Final Look 是玩家看到的正式复古画面（发布版始终如此）。关闭“情绪光影”可以对比 V10 之前的画面。'),
  ));

  // ---- the chapter -------------------------------------------------------------------------------------------------
  const options: Array<[string, string]> = [['*', '统一规范（所有章节的默认值）'], ...game.config.scenes.nodes.map((n): [string, string] => [n.id, `${n.id} · ${n.title}${emo.chapter(n.id)?.mood ? ` — ${emo.chapter(n.id)!.mood}` : ''}`])];
  const chapterSel = select(options, editing, (v) => { editing = v; layer = v === '*' ? { kind: 'defaults' } : { kind: 'base' }; refresh(); });
  const top = section('章节', field('编辑', chapterSel));
  wrap.append(top);
  if (editing === '*') layer = { kind: 'defaults' };
  const ch = editing === '*' ? null : emo.chapter(editing);
  if (editing !== '*') {
    top.append(row(
      button('跟随当前位置', () => { editing = emo.current || editing; layer = { kind: 'base' }; refresh(); }),
      button('跳到这段记忆', () => game.devJump(editing)),
    ));
    if (ch?.mood) top.append(note(`情绪：${ch.mood}`));
    const own = (): EmotionChapter => emo.editChapter(editing);
    top.append(slider('情绪变化程度', ch?.memory ?? 1, 0, 1, 0.01, (v) => { own().memory = v; emo.save(); }, (v) => `${Math.round(v * 100)}%`));
    top.append(slider('预设过渡时长', ch?.transition ?? 1.2, 0.1, 6, 0.1, (v) => { own().transition = v; emo.save(); }, (v) => `${v.toFixed(1)} 秒`));

    // ---- the memory's progress ---------------------------------------------------------------------------------
    const now = emo.preview?.id === editing ? emo.preview.progress : emo.current === editing ? emo.currentProgress : 0;
    const progress = slider('情绪变化进度（预览）', now, 0, 1, 0.01, (v) => {
      emo.preview = { id: editing, progress: v };
      if (drive) game.setNodeProgress(editing, v);
    }, (v) => `${Math.round(v * 100)}%`);
    wrap.append(section('情绪变化进度', progress,
      row(
        h('label', { class: 'ed-field' }, h('span', { class: 'ed-label' }, '同时推进记忆本身'), checkbox(drive, (v) => { drive = v; if (!v) game.setNodeProgress(editing, null); })),
        button('跟随游戏', () => { emo.preview = null; game.setNodeProgress(editing, null); refresh(); }),
      ),
      note('拖动预览这段记忆在不同进度时的光影（只改画面，不推进交互）；勾选后记忆里的变形、复制等效果也会一起变化。'),
    ));

    // ---- which look --------------------------------------------------------------------------------------------
    const keys = ch?.keys ?? [];
    const layers: Array<[string, string]> = [['base', '基础（进度 0）'], ...keys.map((k, i): [string, string] => [`k${i}`, `关键帧 · 进度 ${Math.round(k.at * 100)}%`])];
    if (layer.kind === 'key' && !keys[layer.index]) layer = { kind: 'base' };
    const cur = layer.kind === 'key' ? `k${layer.index}` : 'base';
    wrap.append(section('编辑层',
      field('层', select(layers, cur, (v) => { layer = v === 'base' ? { kind: 'base' } : { kind: 'key', index: Number(v.slice(1)) }; refresh(); })),
      row(
        button('在预览进度加关键帧', () => {
          const at = Math.round((emo.preview?.id === editing ? emo.preview.progress : emo.currentProgress) * 100) / 100;
          const c = own();
          c.keys = [...(c.keys ?? []), { at: Math.max(0.01, at), look: {} }].sort((p, q) => p.at - q.at);
          layer = { kind: 'key', index: c.keys.findIndex((k) => k.at === Math.max(0.01, at)) };
          emo.save();
          refresh();
        }),
        layer.kind === 'key' ? button('删除此关键帧', () => {
          const c = own();
          if (layer.kind === 'key') c.keys?.splice(layer.index, 1);
          layer = { kind: 'base' };
          emo.save();
          refresh();
        }, 'danger') : null,
      ),
      note('关键帧只写它要改变的参数，其余沿用前一层；记忆进度在两层之间时平滑过渡。'),
    ));
  }

  // ---- the knobs ---------------------------------------------------------------------------------------------------
  const look = (): EmotionLook => {
    if (layer.kind === 'defaults') return (emo.stored.defaults ??= { ...emo.data.defaults });
    const c = emo.editChapter(editing);
    if (layer.kind === 'key') return c.keys![layer.index]!.look;
    return (c.base ??= {});
  };
  const shown = (k: KnobDef): number | string => {
    const pick = (l: EmotionLook | undefined): number | string | undefined => l?.[k.key as keyof EmotionLook];
    if (layer.kind === 'defaults') return pick(emo.data.defaults) ?? k.neutral;
    const c = emo.chapter(editing);
    if (layer.kind === 'key') {
      for (let i = layer.index; i >= 0; i--) {
        const v = pick(c?.keys?.[i]?.look);
        if (v !== undefined) return v;
      }
    }
    return pick(c?.base) ?? pick(emo.data.defaults) ?? k.neutral;
  };
  const own = (k: KnobDef): boolean => {
    if (layer.kind === 'defaults') return emo.data.defaults[k.key as keyof EmotionLook] !== undefined;
    const c = emo.chapter(editing);
    const l = layer.kind === 'key' ? c?.keys?.[layer.index]?.look : c?.base;
    return l?.[k.key as keyof EmotionLook] !== undefined;
  };
  for (const [group, title] of GROUPS) {
    const sec = section(title);
    for (const k of EMOTION_KNOBS.filter((d) => d.group === group)) {
      const value = shown(k);
      const [label, about] = KNOB_TEXT[k.key];
      const clear = button('×', () => {
        delete (look() as Record<string, unknown>)[k.key];
        emo.save();
        refresh();
      });
      clear.title = '清除这一层的设置（沿用上一层）';
      if (typeof k.neutral === 'string') {
        const input = colorInput(String(value), (v) => {
          (look() as Record<string, unknown>)[k.key] = v;
          emo.touch();
          persist();
        });
        const line = row(h('span', { class: 'ed-label' }, `${label}${own(k) ? ' ●' : ''}`), input, clear);
        line.title = about;
        sec.append(line);
      } else {
        const num = typeof value === 'number' && Number.isFinite(value) ? value : (k.min ?? 0) + ((k.max ?? 1) - (k.min ?? 0)) / 2;
        const s = slider(`${label}${own(k) ? ' ●' : ''}`, num, k.min ?? 0, k.max ?? 1, k.step ?? 0.01, (v) => {
          (look() as Record<string, unknown>)[k.key] = v;
          emo.touch();
          persist();
        }, (v) => (Number.isFinite(value as number) || own(k) ? fmt(v, k.step) : '原设'));
        s.title = about;
        s.append(clear);
        sec.append(s);
      }
    }
    wrap.append(sec);
  }

  // ---- keep and hand over --------------------------------------------------------------------------------------
  const io = h('textarea', { class: 'ed-input ed-json', spellcheck: 'false', placeholder: '粘贴导出的 emotion.json，再点“导入”' });
  io.style.minHeight = '80px';
  const edited = Object.keys(emo.stored.chapters).length + (emo.stored.defaults ? 1 : 0);
  wrap.append(section('保存与导出',
    h('div', { class: edited ? 'ed-ok' : 'ed-note' }, edited ? `本机已修改 ${edited} 处 · 自动保存（刷新后仍在）` : '没有修改 · 一切如游戏原样'),
    row(
      button('导出 emotion.json', () => download('emotion.json', emo.exportJson()), 'primary'),
      button('导入', () => { if (emo.importJson(io.value)) refresh(); else io.value = '格式不对：请粘贴“导出 emotion.json”得到的内容。'; }),
    ),
    row(
      editing !== '*' ? button('本章恢复默认', () => { emo.resetChapter(editing); refresh(); }) : null,
      button('全部恢复默认', () => { emo.resetChapter(null); delete emo.stored.defaults; emo.save(); refresh(); }, 'danger'),
    ),
    io,
    note('● = 这一层自己设置的参数。修改立即生效并保存在这台设备上；导出的 emotion.json 替换 src/data/emotion.json 即交付到项目。'),
  ));
  return wrap;
}
