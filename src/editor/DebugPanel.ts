import type { GameManager } from '../core/GameManager';
import { button, checkbox, colorInput, field, h, note, row, section, slider, textInput } from './ui';

/**
 * Debug panel: the timeline debugger (jump to any story node by id, scrub
 * memory progress 0–100%, force data/complete/reset) and live tuning of the
 * prototype parameters (speed, text size, transformation intensity, fog,
 * light). Dev-only — players can still only walk forward.
 */
export class DebugPanel {
  private readonly game: GameManager;
  progressLocked = false;
  progressNode = '';
  private progressValue = 0;
  private status: HTMLElement | null = null;
  private intensityTimer = 0;
  private dataTimer = 0;

  constructor(game: GameManager) {
    this.game = game;
  }

  timelineTab(): HTMLElement {
    const g = this.game;
    const wrap = h('div');
    this.status = h('div', { class: 'ed-note' });
    wrap.append(section('当前位置', this.status));

    const jumpRow = row();
    jumpRow.append(button('起点', () => g.devJump('start')));
    for (const node of g.streaming.nodes) jumpRow.append(button(`${node.id} · ${node.cfg.year}`, () => g.devJump(node.id)));
    jumpRow.append(button('终点', () => g.devJump('end')));
    const jumpSelect = h('select', { class: 'ed-input' });
    for (const node of g.streaming.nodes) jumpSelect.append(h('option', { value: node.id }, `${node.id} · ${node.cfg.year} · ${node.cfg.title}`));
    const jumpBySelect = row(jumpSelect, button('跳转', () => g.devJump(jumpSelect.value), 'primary'));
    let typed = '';
    const idInput = textInput('', (v) => { typed = v.trim().toUpperCase(); }, '输入节点编号，如 D03');
    const jumpById = row(idInput, button('跳转', () => {
      const id = (typed || idInput.value.trim().toUpperCase());
      if (g.streaming.byId(id)) g.devJump(id);
      else g.hud.toast(`没有找到节点 ${id}`, 1600);
    }, 'primary'));
    wrap.append(section('跳转到故事节点', jumpBySelect, jumpRow, jumpById, note('调试跳转只在开发模式可用；正常游玩仍然只能沿道路向前。')));
    wrap.append(section('开场与结局预览',
      row(
        button('预览开场黑屏字幕', () => g.previewPrologue()),
        button('预览列车序章', () => g.previewPrelude()),
        button('预览上车与结局', () => g.previewEnding(true)),
        button('只看片尾数据图表', () => g.previewEnding(false)),
      ),
      field('新旅程跳过列车序章', checkbox(g.skipPreludeFlag, (v) => { g.skipPreludeFlag = v; })),
      slider('片尾图表进度', 0, 0, 100, 0.5, (v) => g.seekFinale(v / 100), (v) => `${v.toFixed(1)}%`),
      row(
        button('重播片尾图表', () => g.seekFinale(0)),
        button('暂停 / 继续', () => { g.timeScale = g.timeScale === 0 ? 1 : 0; }),
      ),
      note('列车序章只在新旅程播放（继续游戏不会重播）；勾选“跳过”后新旅程从第一章院子开始，开发地址加 ?prelude=skip 也可跳过。预览时编辑器会先收起（F2 重新打开），片尾播放中再按 F2 可以拖动进度、重播和暂停。字幕时长、白屏和每张图表的时间在 world.json 的 prologue 与 end.finale 里配置（scenes[].timing、pace）；“参数”页的时间流速可以调整播放速度。'),
    ));

    const current = g.streaming.nodeAt(g.player.s) ?? g.streaming.nodes[0];
    this.progressNode = current?.id ?? '';
    const nodeSelect = h('select', { class: 'ed-input' });
    for (const node of g.streaming.nodes) {
      const opt = h('option', { value: node.id }, `${node.id} ${node.cfg.title}`);
      if (node.id === this.progressNode) opt.selected = true;
      nodeSelect.append(opt);
    }
    nodeSelect.addEventListener('change', () => {
      if (this.progressLocked) g.setNodeProgress(this.progressNode, null);
      this.progressNode = nodeSelect.value;
      if (this.progressLocked) g.setNodeProgress(this.progressNode, this.progressValue);
    });
    const lock = checkbox(false, (v) => {
      this.progressLocked = v;
      g.setNodeProgress(this.progressNode, v ? this.progressValue : null);
    });
    const scrub = slider('记忆进度', 0, 0, 100, 1, (v) => {
      this.progressValue = v / 100;
      if (!this.progressLocked) {
        this.progressLocked = true;
        lock.checked = true;
      }
      g.setNodeProgress(this.progressNode, this.progressValue);
    }, (v) => `${Math.round(v)}%`);
    const nodeOps = row(
      button('播放数据阶段', () => g.streaming.byId(this.progressNode)?.forceData()),
      button('完成节点', () => g.streaming.byId(this.progressNode)?.complete()),
      button('重置节点', () => g.streaming.rebuild(this.progressNode), 'danger'),
    );
    wrap.append(section('记忆进度调试', field('节点', nodeSelect), scrub, field('锁定进度', lock), nodeOps,
      note('拖动滑块可以预览 0%–100% 的空间变形；取消锁定后恢复由交互驱动。')));
    return wrap;
  }

  paramsTab(): HTMLElement {
    const g = this.game;
    const world = g.config.world;
    const p = world.player;
    const env = world.environment;
    const applyEnv = () => g.env.setBase(world.environment);
    const wrap = h('div');
    wrap.append(section('移动与视角',
      slider('行走速度', p.walkSpeed, 1, 10, 0.1, (v) => { p.walkSpeed = v; }),
      slider('奔跑速度 (Shift)', p.runSpeed, 2, 16, 0.1, (v) => { p.runSpeed = v; }),
      slider('鼠标灵敏度', p.mouseSensitivity * 1000, 0.5, 6, 0.1, (v) => { p.mouseSensitivity = v / 1000; }),
      slider('视野 FOV', p.fov, 45, 100, 1, (v) => { p.fov = v; }),
      slider('道路转向辅助', p.steerAssist, 0, 2, 0.05, (v) => { p.steerAssist = v; }),
      slider('镜头晃动', p.headBob, 0, 2, 0.05, (v) => { p.headBob = v; }),
      slider('时间流速', g.timeScale, 0, 3, 0.05, (v) => { g.timeScale = v; }, (v) => (v === 0 ? '暂停' : `${v.toFixed(2)}×`)),
    ));
    wrap.append(section('文字与变形',
      slider('文字大小', world.tuning.textScale, 0.5, 2, 0.05, (v) => {
        world.tuning.textScale = v;
        g.texts.textScale = v;
        g.texts.relayout();
      }),
      slider('文字透明度', world.tuning.textOpacity ?? 1, 0.2, 1, 0.05, (v) => {
        world.tuning.textOpacity = v;
        g.applySettings();
      }),
      slider('变形强度', world.tuning.transformIntensity, 0, 1.5, 0.05, (v) => {
        world.tuning.transformIntensity = v;
        window.clearTimeout(this.intensityTimer);
        this.intensityTimer = window.setTimeout(() => {
          for (const node of g.streaming.nodes) if (node.built && node.state !== 'passed') g.streaming.rebuild(node.id);
        }, 450);
      }),
      note('变形强度会重建当前节点（复制数量、颜色渐变幅度、视野变化都会随之缩放）。单条文字的位置、大小和透明度在“场景”页的叙事文字里调整。'),
    ));
    wrap.append(this.dataSection());
    wrap.append(section('雾效与光照',
      slider('雾起始距离', env.fogNear, 0, 120, 1, (v) => { env.fogNear = v; applyEnv(); }),
      slider('雾完全距离', env.fogFar, 20, 300, 1, (v) => { env.fogFar = v; applyEnv(); }),
      slider('太阳强度', env.sunIntensity, 0, 5, 0.05, (v) => { env.sunIntensity = v; applyEnv(); }),
      slider('环境光强度', env.hemiIntensity, 0, 3, 0.05, (v) => { env.hemiIntensity = v; applyEnv(); }),
      slider('曝光', env.exposure, 0.4, 2, 0.01, (v) => { env.exposure = v; applyEnv(); }),
      slider('星星可见度', env.starAmount, 0, 1, 0.01, (v) => { env.starAmount = v; applyEnv(); }),
      slider('像素化', world.tuning.pixelate ?? 1, 1, 6, 1, (v) => { world.tuning.pixelate = v; g.refreshResolution(); }, (v) => (v <= 1 ? '关' : `${Math.round(v)}×`)),
      row(
        field('天空', colorInput(env.skyTop, (v) => { env.skyTop = v; applyEnv(); })),
        field('地平线', colorInput(env.skyHorizon, (v) => { env.skyHorizon = v; applyEnv(); })),
        field('雾色', colorInput(env.fogColor, (v) => { env.fogColor = v; applyEnv(); })),
      ),
      slider('阴影质量', g.shadowQuality, 0, 2, 1, (v) => g.setShadowLevel(v), (v) => ['关闭', '标准', '高'][Math.round(v)] ?? ''),
    ));
    return wrap;
  }

  /** Data chart placement and timing for the node the player is in (or the next one). */
  private dataSection(): HTMLElement {
    const g = this.game;
    const node = g.streaming.nodeAt(g.player.s) ?? g.streaming.nodes.find((n) => n.start > g.player.s);
    const data = node?.cfg.dataEvent;
    if (!node || !data) return section('数据图表', note('当前位置附近没有数据事件。'));
    const restart = () => {
      window.clearTimeout(this.dataTimer);
      this.dataTimer = window.setTimeout(() => {
        g.applyConfigChange('node', node.id);
        g.streaming.byId(node.id)?.forceData();
      }, 400);
    };
    const total = data.stages.reduce((sum, st) => sum + st.duration, 0);
    let scale = 1;
    const base = data.stages.map((st) => st.duration);
    return section(`数据图表 · ${node.id}`,
      slider(data.anchor.follow ? '图表距离（玩家前方）' : '图表位置 s（节点内）', data.anchor.s, 0, data.anchor.follow ? 20 : node.end - node.start, 0.5, (v) => { data.anchor.s = v; restart(); }),
      slider('左右偏移 x', data.anchor.x, -8, 8, 0.1, (v) => { data.anchor.x = v; restart(); }),
      slider('动画时长倍率', 1, 0.4, 2.5, 0.05, (v) => {
        scale = v;
        data.stages.forEach((st, i) => { st.duration = Math.round((base[i] ?? st.duration) * scale * 10) / 10; });
        restart();
      }, (v) => `${v.toFixed(2)}×（共 ${(total * v).toFixed(0)} 秒）`),
      row(button('播放数据阶段', () => g.streaming.byId(node.id)?.forceData())),
      note('拖动后会立即重播该节点的数据阶段；在“保存”页可导出 node.json。'),
    );
  }

  updateStatus(): void {
    if (!this.status) return;
    const g = this.game;
    const node = g.streaming.nodeAt(g.player.s);
    const tr = g.transitions.state;
    const save = g.saves.lastSaved;
    const parts = [
      `阶段 ${g.phase}　s = ${g.player.s.toFixed(1)} / ${g.path.length.toFixed(0)}　x = ${g.player.x.toFixed(2)}`,
      node ? `${node.id} · ${node.state} · 记忆 ${Math.round(node.progress * 100)}%${g.data.playing ? ' · 数据播放中' : ''}` : '道路上',
      tr.from ? `过渡 ${tr.from} → ${tr.to} ${Math.round(tr.t * 100)}%（${tr.kinds.join(' / ')}）` : '过渡：无',
      `检查点 ${g.player.checkpointS.toFixed(1)}　已完成 ${[...g.completed].join(' ') || '—'}`,
      save ? `最近存档 ${save.label ?? save.currentNode ?? ''} · ${save.reason}` : '最近存档：无',
    ];
    this.status.textContent = parts.join('\n');
    this.status.style.whiteSpace = 'pre-line';
  }
}
