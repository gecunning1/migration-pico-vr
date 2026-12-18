import type { AssetConfig, MemoryLayerConfig, ReviewStatus, SceneConfig, SoundDef } from '../core/Config';
import type { GameManager } from '../core/GameManager';
import { FX } from '../effects/fxTuning';
import { button, checkbox, colorInput, download, field, h, note, numberInput, row, section, select, slider, textInput } from './ui';

/**
 * Three editor tabs of stage 5: model review (every model a node draws, where it comes from, its triangles, its
 * check result; scale, tint and glow; the greybox switch), audio debugging (beds solo, the node's sounds, memory
 * layers, mix settings) and effects debugging (particles, steam, dust, air, lamps, memory strength, filter). They
 * edit the unified configuration like the other tabs: “保存” keeps it in this browser, the export buttons write
 * the JSON files to put into src/data (nothing is written into the source automatically).
 */

export interface EditorHooks {
  nodeId(): string;
  setNode(id: string): void;
  refresh(): void;
  /** Select a placed object of the node (the scene tab's object editor shows it). */
  selectObject(nodeId: string, id: string): void;
}

const STATUS: Array<[ReviewStatus | '', string]> = [['', '未检查'], ['Pass', 'Pass · 通过'], ['NeedsFix', 'NeedsFix · 待修'], ['Replaced', 'Replaced · 已替换'], ['Blocked', 'Blocked · 受阻']];

interface AssetUse {
  id: string;
  where: string[];
  placements: string[];
}

/** Every asset a node draws: placements, interaction props, effect copies, data units, morphs. */
export function nodeAssetUses(node: SceneConfig): AssetUse[] {
  const map = new Map<string, AssetUse>();
  const add = (id: string | undefined, where: string, placement?: string) => {
    if (!id) return;
    let u = map.get(id);
    if (!u) { u = { id, where: [], placements: [] }; map.set(id, u); }
    if (!u.where.includes(where)) u.where.push(where);
    if (placement) u.placements.push(placement);
  };
  for (const o of node.environment.objects) add(o.asset, '场景', o.id);
  for (const r of node.interaction?.rig ?? []) add(r.asset, '交互');
  for (const fx of node.memoryEffects ?? []) {
    const e = fx as unknown as Record<string, unknown>;
    for (const k of ['asset', 'with']) if (typeof e[k] === 'string') add(e[k] as string, `变形:${fx.type}`);
  }
  for (const st of node.dataEvent?.stages ?? []) {
    if (st.stack) add(st.stack.asset, '数据');
    add(st.asset, '数据');
    add(st.assetOn, '数据');
  }
  const morph = node.transitionToNext?.morph;
  if (morph) {
    add(morph.from, '转场');
    add(morph.to, '转场');
    for (const id of morph.eat?.assets ?? []) add(id, '转场');
  }
  add(node.art?.logModel, '草地');
  add(node.art?.stumpModel, '草地');
  return [...map.values()];
}

/** Where an asset's model comes from (the kit file and node, a composite, a generator). */
export function assetSource(def: AssetConfig | undefined): string {
  if (!def) return '（缺失）';
  if (def.type === 'procedural') return `程序建模 ${def.generator ?? ''}`;
  if (def.type === 'gltf') return `${def.url ?? ''}${def.node ? `#${def.node}` : ''}`;
  const nested = (def.parts ?? []).filter((p) => p.asset).map((p) => p.asset);
  return nested.length ? `组合：${[...new Set(nested)].join('、')}` : `简模（${def.parts?.length ?? 0} 个部件）`;
}

// ---- model review ------------------------------------------------------------------------------------------

export function modelReviewTab(game: GameManager, hooks: EditorHooks): HTMLElement {
  const wrap = h('div');
  const nodes = game.config.scenes.nodes;
  const node = nodes.find((n) => n.id === hooks.nodeId()) ?? nodes[0];
  wrap.append(section('模型审查',
    field('节点', select(nodes.map((n) => [n.id, `${n.id} · ${n.year} · ${n.title}`]), node?.id ?? '', (v) => { hooks.setNode(v); hooks.refresh(); })),
    row(
      button(game.registry.greybox ? '显示：灰盒' : '显示：正式模型', () => {
        game.registry.greybox = !game.registry.greybox;
        game.applyConfigChange('assets');
        hooks.refresh();
      }, game.registry.greybox ? 'on' : ''),
      button('导出 review.json', () => download('review.json', JSON.stringify(game.config.review, null, 2)), 'primary'),
    ),
    note('灰盒：模型资产换成按模型实际尺寸的灰色方块（或它的备用简模），用来核对比例、碰撞与遮挡。状态保存在 review.json（保存标签页可存到本机；导出后替换 src/data/review.json 才会进项目）。'),
  ));
  if (!node) return wrap;
  const reg = game.registry;
  const review = game.config.review.assets;
  const list = h('div', { class: 'ed-list' });
  for (const use of nodeAssetUses(node)) {
    const def = reg.def(use.id);
    const tris = reg.triangleCount(use.id);
    const status = review[use.id]?.status ?? '';
    const card = h('div', { class: 'ed-card' },
      h('div', { class: 'ed-row' }, h('span', { class: 'ed-badge' }, status || '未检查'), `${def?.label ?? use.id}`),
      h('div', { class: 'ed-note' }, `${use.id} · ${assetSource(def)} · ${tris > 0 ? `${(tris / 1000).toFixed(1)}k 三角面` : '—'} · ${use.where.join('/')} · ${use.placements.length} 处`),
      row(
        select(STATUS as Array<[string, string]>, status, (v) => {
          if (v) review[use.id] = { ...(review[use.id] ?? {}), status: v as ReviewStatus };
          else delete review[use.id];
          hooks.refresh();
        }),
        textInput(review[use.id]?.note ?? '', (v) => { if (review[use.id]) review[use.id]!.note = v || undefined; }, '备注'),
      ),
    );
    if (def) {
      const apply = () => game.applyConfigChange('assets');
      const extra = h('div', { class: 'ed-row' });
      if (def.type === 'gltf') {
        extra.append(
          field('整体缩放', numberInput(def.scale ?? 1, (v) => { def.scale = v; apply(); }, 0.02)),
          field('按摆放颜色染色', checkbox(Boolean(def.tintModel), (v) => { def.tintModel = v || undefined; apply(); })),
        );
        const glow = def.glow ?? ['#ffffff', 0];
        extra.append(
          field('自发光', colorInput(glow[0], (v) => { def.glow = [v, def.glow?.[1] ?? 0.3]; apply(); })),
          field('强度', numberInput(glow[1], (v) => { def.glow = v > 0 ? [def.glow?.[0] ?? glow[0], v] : undefined; apply(); }, 0.05)),
        );
      }
      card.append(extra);
    }
    if (use.placements.length) {
      card.append(row(...use.placements.slice(0, 6).map((pid) => button(`选中 ${pid}`, () => hooks.selectObject(node.id, pid)))));
    }
    list.append(card);
  }
  wrap.append(section(`${node.id} 用到的模型（${nodeAssetUses(node).length}）`, list,
    note('“选中”后切到“场景”标签页调整这一处的位置、比例和颜色；这里的缩放、染色和自发光改的是资产本身（所有摆放一起变）。'),
  ));
  return wrap;
}

// ---- audio ---------------------------------------------------------------------------------------------

export function audioTab(game: GameManager, hooks: EditorHooks): HTMLElement {
  const wrap = h('div');
  const cfg = game.config.audio;
  const audio = game.audio;
  const apply = () => game.applyConfigChange('audio');
  const nodes = game.config.scenes.nodes;
  const node = nodes.find((n) => n.id === hooks.nodeId()) ?? nodes[0];
  audio.unlock();

  const levels = h('pre', { class: 'ed-note' });
  const showLevels = () => { levels.textContent = JSON.stringify(audio.levels(), null, 1); };
  showLevels();
  wrap.append(section('当前播放', levels, row(button('刷新', showLevels))));

  // Beds: solo any of them.
  const beds = new Set<string>();
  for (const list of Object.values(cfg.profiles)) for (const b of list) beds.add(b.sample);
  for (const n of Object.values(cfg.nodes)) for (const b of n.beds ?? []) beds.add(b.sample);
  for (const n of Object.values(cfg.nodes)) for (const l of n.memory ?? []) if (l.sample?.startsWith('amb-')) beds.add(l.sample);
  wrap.append(section('环境音（单独试听）',
    row(...[...beds].sort().map((k) => button(k.replace('amb-', ''), () => audio.setSolo(k)))),
    row(button('停止试听，回到当前混音', () => audio.setSolo(null), 'primary')),
  ));

  if (node) {
    const ncfg = (cfg.nodes[node.id] ??= {});
    const names = new Set<string>([...Object.keys(ncfg.sounds ?? {}), 'click', 'pick', 'snap', 'step', 'reveal', 'complete', 'gather', 'unit', 'stack']);
    const list = h('div', { class: 'ed-list' });
    for (const name of names) {
      const def = audio.resolve(name, node.id);
      const own = ncfg.sounds?.[name];
      const ownDef: SoundDef | undefined = typeof own === 'string' ? { samples: [own] } : own;
      list.append(h('div', { class: 'ed-card' },
        h('div', { class: 'ed-row' }, h('span', { class: 'ed-badge' }, own ? '本节点' : '全局'), name, ' → ', (def?.samples ?? []).join(' / ') || `合成:${def?.proc ?? name}`),
        row(
          button('试听', () => audio.play(name, { node: node.id }), 'primary'),
          field('音量', numberInput(ownDef?.gain ?? def?.gain ?? 1, (v) => {
            ncfg.sounds ??= {};
            ncfg.sounds[name] = { ...(ownDef ?? def ?? {}), gain: v };
            apply();
          }, 0.05)),
          field('最短间隔 s', numberInput(ownDef?.minInterval ?? def?.minInterval ?? 0.05, (v) => {
            ncfg.sounds ??= {};
            ncfg.sounds[name] = { ...(ownDef ?? def ?? {}), minInterval: v };
            apply();
          }, 0.01)),
        ),
      ));
    }
    wrap.append(section(`${node.id} 的交互与数据音效`, list, note('“本节点”是这个回忆自己的录音；“全局”是所有节点共用的。改音量后自动生效。')));

    const layers = h('div', { class: 'ed-list' });
    (ncfg.memory ?? []).forEach((l: MemoryLayerConfig, i) => {
      layers.append(h('div', { class: 'ed-card' },
        h('div', { class: 'ed-row' }, `#${i} ${l.sample ?? `合成:${l.proc}`}`),
        row(
          field('音量', numberInput(l.gain ?? 0.5, (v) => { l.gain = v; apply(); }, 0.02)),
          field('从进度', numberInput(l.from, (v) => { l.from = v; apply(); }, 0.05)),
          field('到进度', numberInput(l.to, (v) => { l.to = v; apply(); }, 0.05)),
          field('混响', numberInput(l.reverb ?? 0, (v) => { l.reverb = v; apply(); }, 0.05)),
        ),
      ));
    });
    wrap.append(section(`${node.id} 的记忆变化音（跟随变形进度）`, layers,
      field('整体混响', numberInput(ncfg.reverb ?? 0, (v) => { ncfg.reverb = v; apply(); }, 0.05)),
      note('在“时间轴”标签页拖动记忆进度，可以听到这些层随进度渐入渐出。'),
    ));
  }

  wrap.append(section('混音',
    field('环境音过渡时间 s', numberInput(cfg.crossfade, (v) => { cfg.crossfade = v; apply(); }, 0.1)),
    field('合成环境层', numberInput(cfg.procedural, (v) => { cfg.procedural = v; apply(); }, 0.05)),
    field('同时最多音效', numberInput(cfg.voices, (v) => { cfg.voices = Math.max(4, Math.round(v)); apply(); }, 1)),
    field('3D 衰减起点 m', numberInput(cfg.spatial.ref, (v) => { cfg.spatial.ref = v; apply(); }, 0.1)),
    field('3D 最远距离 m', numberInput(cfg.spatial.max, (v) => { cfg.spatial.max = v; apply(); }, 1)),
    field('3D 衰减速度', numberInput(cfg.spatial.rolloff, (v) => { cfg.spatial.rolloff = v; apply(); }, 0.05)),
    row(button('导出 audio.json', () => download('audio.json', JSON.stringify(cfg, null, 2)), 'primary')),
    note('玩家自己的主音量 / 环境音 / 交互音效 / 音乐在游戏“设置”里。导出的 audio.json 替换 src/data/audio.json 后进项目。'),
  ));
  return wrap;
}

// ---- effects --------------------------------------------------------------------------------------------

export function fxTab(game: GameManager): HTMLElement {
  const world = game.config.world;
  const fx = (world.fx ??= {});
  const apply = () => game.applyConfigChange('world');
  const knob = (label: string, key: keyof typeof FX) => slider(label, fx[key] ?? 1, 0, 2, 0.05, (v) => { fx[key] = v; apply(); }, (v) => `${Math.round(v * 100)}%`);
  return h('div', {},
    section('特效强度（全局）',
      knob('粒子（爆发与发射器）', 'particles'),
      knob('蒸汽', 'steam'),
      knob('灰尘', 'dust'),
      knob('空气粒子（光点、落叶、柳絮…）', 'ambient'),
      knob('路灯灯光', 'lamps'),
      slider('记忆变形强度', world.tuning.transformIntensity, 0, 1.5, 0.05, (v) => { world.tuning.transformIntensity = v; apply(); }, (v) => `${Math.round(v * 100)}%`),
      row(
        button(FX.particles > 0 ? '关闭全部粒子' : '打开粒子', () => { fx.particles = FX.particles > 0 ? 0 : 1; apply(); }),
        button('画面滤镜编辑器（F4）', () => game.toggleFilterEditor()),
      ),
      note('与玩家“设置 → 特效强度”相乘。保存在 world.json 的 fx 一项（保存标签页可导出 world.json）。'),
    ),
  );
}
