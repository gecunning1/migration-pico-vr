import * as THREE from 'three';
import { TransformControls } from 'three/examples/jsm/controls/TransformControls.js';
import {
  clearConfigOverride,
  isGameConfig,
  normalizeNode,
  saveConfigOverride,
  validateConfig,
  type GameConfig,
  type PlacedObjectConfig,
  type SceneConfig,
  type TextConfig,
} from '../core/Config';
import type { EditorModule, GameManager } from '../core/GameManager';
import { DEG, deepClone } from '../core/math';
import type { PointerInfo } from '../player/InputManager';
import { DebugPanel } from './DebugPanel';
import { DISPLAY_CSS, dataDisplayTab, packSection, textTab } from './DisplayTabs';
import { HINT_CSS, hintTab } from './HintTab';
import { mapTab } from './MapTab';
import { lookTab } from './LookTab';
import { PACE_CSS, paceTab } from './PaceTab';
import { audioTab, fxTab, modelReviewTab, type EditorHooks } from './ReviewTabs';
import { UI_CSS, closeUiTab, uiTab } from './UiTab';
import { uiTheme } from '../ui/UiTheme';
import { EDITOR_CSS, button, colorInput, download, field, h, note, numberInput, row, section, select, textInput } from './ui';

type Tab = 'timeline' | 'pace' | 'look' | 'ui' | 'texts' | 'hints' | 'show' | 'params' | 'scene' | 'review' | 'map' | 'audio' | 'fx' | 'filter' | 'data' | 'save';
type SelectionKind = 'object' | 'rig';

interface Selection {
  nodeId: string;
  id: string;
  kind: SelectionKind;
}

const TABS: Array<[Tab, string]> = [['timeline', '时间轴'], ['pace', '节奏'], ['look', '光影'], ['ui', '界面'], ['texts', '文本'], ['hints', '提示'], ['show', '数据展示'], ['params', '参数'], ['scene', '场景'], ['review', '模型'], ['map', '地图'], ['audio', '音频'], ['fx', '特效'], ['filter', '滤镜'], ['data', '统计数据'], ['save', '保存']];
const round = (v: number, d = 2) => Math.round(v * 10 ** d) / 10 ** d;
const _ndc = new THREE.Vector2();
const _v = new THREE.Vector3();
const _q = new THREE.Quaternion();
const _e = new THREE.Euler();

/**
 * In-game visual editor (toggle with ` or F2). Everything it changes is the
 * unified JSON configuration: selecting and moving props, editing texts,
 * triggers, data and whole node definitions, then saving locally or
 * exporting the JSON files for src/data. Story nodes such as D04 are authored
 * this way without touching system code. The 文本 and 数据展示 tabs switch the
 * lines and the data shows on and off and rewrite them, 提示 rewrites the hints
 * at the foot of the screen, and 节奏 sets how each
 * memory is paced, kept on their own (DisplayChoices) so they last across
 * reloads and releases. 光影 edits the chapters' emotional looks (see
 * EmotionalVisualSystem, kept on the device the same way). 界面 is the UI's own
 * visual editor: the pause menu's journal, the hourglass and the chapter card,
 * previewed and dragged into place on the running game (see UiTab, UiTheme).
 */
export class SceneEditor implements EditorModule {
  active = false;
  ownsCamera = false;
  private readonly game: GameManager;
  private readonly debug: DebugPanel;
  private readonly panel: HTMLElement;
  private readonly body: HTMLElement;
  private readonly stats: HTMLElement;
  private readonly tabButtons = new Map<Tab, HTMLButtonElement>();
  private tab: Tab = 'timeline';
  private selectMode = false;
  private selection: Selection | null = null;
  private readonly gizmo: TransformControls;
  private readonly gizmoHelper: THREE.Object3D;
  private selBox: THREE.BoxHelper | null = null;
  private triggerDebug: THREE.Group | null = null;
  private editNodeId: string;
  private freeLook = false;
  private camYaw = 0;
  private camPitch = 0;
  private readonly raycaster = new THREE.Raycaster();
  private statsTimer = 0;

  constructor(game: GameManager) {
    this.game = game;
    this.debug = new DebugPanel(game);
    // (V29: the filter tab hands over the filter with the texts and prompts, one package to become the default)
    game.filterEditor.pack = () => packSection(game.display, game.filter);
    this.editNodeId = game.streaming.nodeAt(game.player.s)?.id ?? game.streaming.nodes[0]?.id ?? '';
    if (!document.getElementById('editor-style')) {
      const style = h('style', { id: 'editor-style' });
      style.textContent = EDITOR_CSS + DISPLAY_CSS + HINT_CSS + PACE_CSS + UI_CSS;
      document.head.append(style);
    }
    this.panel = h('div', { class: 'ed-panel hidden', 'data-combos-ui-region': 'modal', 'data-combos-ui-id': 'scene-editor', 'data-combos-ui-critical': 'false' });
    const tabs = h('div', { class: 'ed-tabs', role: 'tablist', 'aria-label': '开发控制台' });
    for (const [id, label] of TABS) {
      const b = h('button', { type: 'button', class: 'ed-tab', role: 'tab', 'data-combos-ui-id': `editor-tab-${id}` }, label);
      b.addEventListener('click', (e) => { e.stopPropagation(); this.showTab(id); });
      this.tabButtons.set(id, b);
      tabs.append(b);
    }
    this.stats = h('div', { class: 'ed-stats' });
    this.body = h('div', { class: 'ed-body' });
    this.panel.append(
      h('div', { class: 'ed-head' }, h('div', { class: 'ed-title' }, '迁徙 · 开发控制台'), this.stats),
      tabs,
      this.body,
    );
    for (const type of ['pointerdown', 'pointermove', 'pointerup', 'wheel', 'keydown'] as const) {
      this.panel.addEventListener(type, (e) => {
        // The editor toggle keys still reach the game (except ` typed into a text field).
        if (e instanceof KeyboardEvent) {
          const typing = e.target instanceof HTMLTextAreaElement || (e.target instanceof HTMLInputElement && !['range', 'checkbox', 'color', 'radio', 'button'].includes(e.target.type)) || (e.target instanceof HTMLElement && e.target.isContentEditable);
          if (e.code === 'Escape' || e.code === 'F2' || (e.code === 'Backquote' && !typing)) {
            e.preventDefault();
            e.stopPropagation();
            if (!e.repeat) void this.game.toggleEditor();
            return;
          }
          if (e.code === 'F4') {
            e.preventDefault();
            e.stopPropagation();
            if (!e.repeat) this.game.toggleFilterEditor();
            return;
          }
        }
        e.stopPropagation();
      });
    }
    game.hud.root.parentElement?.append(this.panel);

    this.gizmo = new TransformControls(game.camera, game.renderer.domElement);
    this.gizmo.setSize(0.8);
    this.gizmoHelper = this.gizmo.getHelper();
    this.gizmoHelper.visible = false;
    game.scene.add(this.gizmoHelper);
    this.gizmo.addEventListener('mouseUp', () => this.commitGizmo());
    this.gizmo.enabled = false;
    this.showTab('timeline');
  }

  toggle(): void {
    this.active = !this.active;
    this.panel.classList.toggle('hidden', !this.active);
    if (!this.active) {
      closeUiTab(this.game);
      this.game.filterEditor.close();
      this.setSelectMode(false);
      this.setFreeCam(false);
      this.select(null);
      this.setTriggerDebug(false);
      if (this.debug.progressLocked) this.game.setNodeProgress(this.debug.progressNode, null);
      this.debug.progressLocked = false;
    } else {
      this.editNodeId = this.game.streaming.nodeAt(this.game.player.s)?.id ?? this.editNodeId;
      this.showTab(this.tab);
    }
    this.game.hud.toast(this.active ? '开发模式：场景编辑器已打开（` 或 F2 关闭）' : '已退出开发模式', 1800);
  }

  // ---- tabs ------------------------------------------------------------------------

  private showTab(tab: Tab): void {
    if (this.tab === 'ui' && tab !== 'ui') closeUiTab(this.game);
    this.tab = tab;
    for (const [id, b] of this.tabButtons) {
      b.classList.toggle('on', id === tab);
      b.setAttribute('aria-selected', String(id === tab));
    }
    this.game.filterEditor.close();
    this.body.innerHTML = '';
    switch (tab) {
      case 'timeline': this.body.append(this.debug.timelineTab(), this.viewSection()); break;
      case 'pace': this.body.append(paceTab(this.game, () => this.refresh())); break;
      case 'look': this.body.append(lookTab(this.game, () => this.refresh())); break;
      case 'ui': this.body.append(uiTab(this.game, () => this.refresh())); break;
      case 'texts': this.body.append(textTab(this.game, () => this.refresh())); break;
      case 'hints': this.body.append(hintTab(this.game, () => this.refresh())); break;
      case 'show': this.body.append(dataDisplayTab(this.game, () => this.refresh())); break;
      case 'params': this.body.append(this.debug.paramsTab()); break;
      case 'scene': this.body.append(this.sceneTab()); break;
      case 'review': this.body.append(modelReviewTab(this.game, this.hooks)); break;
      case 'map': this.body.append(mapTab(this.game, this.hooks)); break;
      case 'audio': this.body.append(audioTab(this.game, this.hooks)); break;
      case 'fx': this.body.append(fxTab(this.game)); break;
      case 'filter': this.game.filterEditor.open(this.body); break;
      case 'data': this.body.append(this.dataTab()); break;
      case 'save': this.body.append(this.saveTab()); break;
    }
  }

  showFilterTab(): void {
    this.setSelectMode(false);
    this.setFreeCam(false);
    this.select(null);
    this.showTab('filter');
  }

  /** What the stage-5 tabs need from the editor (see ReviewTabs). */
  private readonly hooks: EditorHooks = {
    nodeId: () => this.editNodeId,
    setNode: (id) => { this.editNodeId = id; this.select(null); },
    refresh: () => this.refresh(),
    selectObject: (nodeId, id) => {
      this.editNodeId = nodeId;
      this.select({ nodeId, id, kind: 'object' });
      this.showTab('scene');
    },
  };

  private refresh(): void {
    this.showTab(this.tab);
  }

  private viewSection(): HTMLElement {
    return section('视图',
      row(
        button(this.ownsCamera ? '自由相机：开' : '自由相机：关', () => { this.setFreeCam(!this.ownsCamera); this.refresh(); }, this.ownsCamera ? 'on' : ''),
        button(this.triggerDebug ? '触发区域：显示' : '触发区域：隐藏', () => { this.setTriggerDebug(!this.triggerDebug); this.refresh(); }, this.triggerDebug ? 'on' : ''),
      ),
      note('自由相机：WASD 移动、Q/E 升降、Shift 加速、拖动鼠标转向。关闭后回到玩家视角。'),
    );
  }

  private node(): SceneConfig | undefined {
    return this.game.config.scenes.nodes.find((n) => n.id === this.editNodeId);
  }

  private sceneTab(): HTMLElement {
    const g = this.game;
    const wrap = h('div');
    const nodeOptions: Array<[string, string]> = g.config.scenes.nodes.map((n) => [n.id, `${n.id} · ${n.year} · ${n.title}`]);
    wrap.append(section('编辑节点',
      field('节点', select(nodeOptions, this.editNodeId, (v) => { this.editNodeId = v; this.select(null); this.refresh(); })),
      row(
        button('新建节点', () => this.createNode(), 'primary'),
        button('复制为新节点', () => this.createNode(this.node())),
      ),
    ));
    const node = this.node();
    if (!node) return wrap;
    wrap.append(this.nodeFields(node), this.objectSection(node), this.textSection(node), this.jsonSection(node));
    return wrap;
  }

  private nodeFields(node: SceneConfig): HTMLElement {
    const apply = () => this.applyNode(node.id);
    return section('节点设置',
      field('编号', textInput(node.id, (v) => { const old = node.id; node.id = v.trim() || old; this.editNodeId = node.id; this.applyScenes(); })),
      field('年份', numberInput(node.year, (v) => { node.year = Math.round(v); apply(); }, 1)),
      field('标题', textInput(node.title, (v) => { node.title = v; apply(); })),
      field('副标题', textInput(node.subtitle ?? '', (v) => { node.subtitle = v; apply(); })),
      field('起点 s', numberInput(node.pathRange[0], (v) => { node.pathRange = [v, node.pathRange[1]]; this.applyScenes(); }, 1)),
      field('终点 s', numberInput(node.pathRange[1], (v) => { node.pathRange = [node.pathRange[0], v]; this.applyScenes(); }, 1)),
      field('路宽', numberInput(node.roadWidth ?? defaultRoadWidth(this.game), (v) => { node.roadWidth = v; apply(); }, 0.1)),
      row(field('地面色', colorInput(node.groundColor ?? '#cccccc', (v) => { node.groundColor = v; })), button('应用颜色', apply)),
      field('关卡门 s', numberInput(node.gate?.s ?? -1, (v) => { node.gate = v < 0 ? undefined : { s: v, text: node.gate?.text }; apply(); }, 0.5)),
      field('门提示', textInput(node.gate?.text ?? '', (v) => { if (node.gate) { node.gate.text = v; apply(); } })),
      note('s 是沿道路的距离；节点内物体和文字的 s 都相对于节点起点。关卡门为 -1 表示不设门。'),
    );
  }

  private objectSection(node: SceneConfig): HTMLElement {
    const g = this.game;
    const sel = this.selection && this.selection.nodeId === node.id ? this.selection : null;
    const assetOptions: Array<[string, string]> = g.registry.ids().map((id) => [id, `${g.config.assets.assets[id]?.label ?? id} (${id})`]);
    let newAsset = assetOptions[0]?.[0] ?? 'box';
    const wrap = section('物体',
      row(
        button(this.selectMode ? '点选物体：开' : '点选物体：关', () => { this.setSelectMode(!this.selectMode); this.refresh(); }, this.selectMode ? 'on' : ''),
        button('移动', () => this.gizmo.setMode('translate')),
        button('旋转', () => this.gizmo.setMode('rotate')),
        button('缩放', () => this.gizmo.setMode('scale')),
      ),
      row(select(assetOptions, newAsset, (v) => { newAsset = v; }), button('添加到前方', () => this.addObject(node, newAsset))),
      note('开启点选后，在画面中点击物体即可选中，并用坐标轴拖动；松开鼠标后自动写回配置。'),
    );
    if (!sel) return wrap;
    const cfg = this.selectedConfig(node, sel);
    if (!cfg) return wrap;
    const apply = () => this.applyNode(node.id, sel);
    wrap.append(h('div', { class: 'ed-card sel' },
      h('div', { class: 'ed-row' }, h('span', { class: 'ed-badge' }, sel.kind === 'rig' ? '交互物体' : '场景物体'), cfg.id),
      field('资产', select(assetOptions, cfg.asset, (v) => { cfg.asset = v; apply(); })),
      field('s', numberInput(cfg.s, (v) => { cfg.s = v; apply(); })),
      field('x', numberInput(cfg.x, (v) => { cfg.x = v; apply(); })),
      field('h', numberInput(cfg.h ?? 0, (v) => { cfg.h = v; apply(); })),
      field('朝向°', numberInput(cfg.yaw ?? 0, (v) => { cfg.yaw = v; apply(); }, 5)),
      field('缩放', numberInput(typeof cfg.scale === 'number' ? cfg.scale : 1, (v) => { cfg.scale = v; apply(); })),
      row(field('颜色', colorInput(cfg.color ?? '#ffffff', (v) => { cfg.color = v; })), button('应用颜色', apply)),
      field('招牌', textInput(cfg.label ?? '', (v) => { cfg.label = v || undefined; apply(); })),
      field('标签', textInput((cfg.tags ?? []).join(','), (v) => { cfg.tags = v.split(/[,，\s]+/).filter(Boolean); apply(); }, 'building,lamp')),
      row(
        button('复制', () => this.duplicateSelected(node, sel)),
        button('删除', () => this.deleteSelected(node, sel), 'danger'),
        button('取消选择', () => { this.select(null); this.refresh(); }),
      ),
    ));
    return wrap;
  }

  private textSection(node: SceneConfig): HTMLElement {
    const list = h('div', { class: 'ed-list' });
    const apply = () => this.applyNode(node.id);
    node.narrative.forEach((t, index) => {
      const area = h('textarea', { class: 'ed-input' });
      area.value = t.text;
      area.addEventListener('change', () => { t.text = area.value; apply(); });
      const trig = t.trigger ? (t.trigger.type === 'progress' ? `progress:${t.trigger.at ?? 0}` : `${t.trigger.type}:${t.trigger.name ?? ''}`) : '';
      list.append(h('div', { class: 'ed-card' },
        area,
        row(
          field('s', numberInput(t.s, (v) => { t.s = v; apply(); })),
          field('x', numberInput(t.x ?? 0, (v) => { t.x = v; apply(); })),
        ),
        row(
          field('h', numberInput(t.h ?? 2, (v) => { t.h = v; apply(); })),
          field('字号', numberInput(t.size ?? 0, (v) => { t.size = v > 0 ? v : undefined; apply(); }, 0.02)),
          field('透明度', numberInput(t.opacity ?? 1, (v) => { t.opacity = v >= 1 ? undefined : Math.max(0, v); apply(); }, 0.05)),
        ),
        row(
          select([['narrative', '叙事'], ['guide', '引导'], ['title', '标题'], ['year', '年份'], ['label', '标签']], t.style ?? 'narrative', (v) => { t.style = v as TextConfig['style']; apply(); }),
          select([['path', '面向道路'], ['billboard', '始终面向玩家'], ['float', '漂浮'], ['ground', '贴地'], ['wall', '贴墙']], t.mode ?? 'path', (v) => { t.mode = v as TextConfig['mode']; apply(); }),
        ),
        field('触发', textInput(trig, (v) => { t.trigger = parseTrigger(v); apply(); }, '留空=按距离；progress:0.5；event:complete')),
        row(button('删除文字', () => { node.narrative.splice(index, 1); apply(); this.refresh(); }, 'danger')),
      ));
    });
    return section('叙事文字',
      row(button('在玩家前方新增文字', () => {
        const s = round(this.game.player.s - node.pathRange[0] + 6, 1);
        node.narrative.push({ id: `${node.id}-text-${Date.now().toString(36)}`, text: '新的文字', s, h: 2.1 });
        apply();
        this.refresh();
      })),
      note('触发为空：玩家走近时浮现、走过后渐隐。progress:x 在记忆进度达到 x 时出现；event:interact / data / complete 对应交互开始、数据阶段、节点完成。'),
      list,
    );
  }

  private jsonSection(node: SceneConfig): HTMLElement {
    const area = h('textarea', { class: 'ed-input ed-json', spellcheck: 'false' });
    area.value = JSON.stringify(node, null, 2);
    const msg = h('div', { class: 'ed-note' });
    return section('节点 JSON（交互 / 变形 / 数据 全部可配置）',
      area,
      row(
        button('应用 JSON', () => {
          try {
            const parsed = JSON.parse(area.value) as SceneConfig;
            if (!parsed.id || !Array.isArray(parsed.pathRange) || !parsed.environment || !Array.isArray(parsed.narrative)) throw new Error('缺少 id / pathRange / environment / narrative');
            const nodes = this.game.config.scenes.nodes;
            const idx = nodes.findIndex((n) => n.id === node.id);
            nodes[idx] = parsed;
            this.editNodeId = parsed.id;
            this.applyScenes();
            msg.className = 'ed-ok';
            msg.textContent = '已应用';
          } catch (error) {
            msg.className = 'ed-problems';
            msg.textContent = `JSON 无效：${(error as Error).message}`;
          }
        }, 'primary'),
        button('还原', () => { area.value = JSON.stringify(node, null, 2); }),
      ),
      msg,
    );
  }

  private dataTab(): HTMLElement {
    const g = this.game;
    const wrap = h('div');
    const datasets = g.config.statistics.datasets;
    const apply = () => g.applyConfigChange('statistics');
    for (const [key, ds] of Object.entries(datasets)) {
      const values = h('div');
      for (const k of Object.keys(ds.values)) {
        values.append(h('div', { class: 'ed-kv' },
          textInput(k, (nk) => {
            const v = ds.values[k] ?? 0;
            delete ds.values[k];
            ds.values[nk.trim() || k] = v;
            apply();
            this.refresh();
          }),
          numberInput(ds.values[k] ?? 0, (v) => { ds.values[k] = v; apply(); }, 0.01),
        ));
      }
      wrap.append(section(`${key}`,
        field('名称', textInput(ds.name, (v) => { ds.name = v; apply(); })),
        field('单位', textInput(ds.unit, (v) => { ds.unit = v; apply(); })),
        values,
        row(button('新增数据项', () => { ds.values[`新项${Object.keys(ds.values).length + 1}`] = 0; apply(); this.refresh(); })),
        field('来源', textInput(ds.source ?? '', (v) => { ds.source = v; apply(); })),
      ));
    }
    let newKey = '';
    wrap.append(section('新数据集',
      row(textInput('', (v) => { newKey = v.trim(); }, '数据集编号，例如 rentHangzhou2010'), button('创建', () => {
        if (!newKey || datasets[newKey]) return;
        datasets[newKey] = { name: newKey, unit: '', values: { '2010': 0 }, source: '' };
        apply();
        this.refresh();
      })),
      note('在节点 JSON 的 dataEvent.stages 中通过 dataset 引用。数据阶段类型：crowd（人物数量变化）、proportion（比例）、units（一个单位代表多少：人、集装箱、窗口、刻度…）、bars（柱状图）、dissipate（消散）。'),
    ));
    return wrap;
  }

  private saveTab(): HTMLElement {
    const g = this.game;
    const problems = validateConfig(g.config);
    const report = problems.length ? h('div', { class: 'ed-problems' }, problems.join('\n')) : h('div', { class: 'ed-ok' }, '配置检查通过');
    const fileInput = h('input', { type: 'file', accept: '.json,application/json', class: 'ed-input' });
    fileInput.addEventListener('change', () => {
      const file = fileInput.files?.[0];
      if (!file) return;
      void file.text().then((text) => this.importJson(text));
    });
    const c = g.config;
    return h('div', {},
      section('配置检查', report),
      section('保存',
        row(
          button('保存到本地（自动生效）', () => {
            const ok = saveConfigOverride(c);
            g.hud.toast(ok ? '已保存到本机，下次打开自动使用' : '保存失败：浏览器存储不可用', 2200);
          }, 'primary'),
          button('恢复默认配置', () => {
            clearConfigOverride();
            window.location.reload();
          }, 'danger'),
        ),
        note('保存会把当前全部配置写入本机浏览器；要永久写入项目，请导出 JSON 并替换 src/data 下对应文件。'),
      ),
      section('导出 JSON',
        row(
          button(`当前节点 node.json（${this.editNodeId}）`, () => {
            const node = this.node();
            if (node) download(`${node.id}-node.json`, JSON.stringify(node, null, 2));
          }, 'primary'),
          button('全部节点 scenes.json', () => download('scenes.json', JSON.stringify(c.scenes, null, 2))),
        ),
        row(
          button('statistics.json', () => download('statistics.json', JSON.stringify(c.statistics, null, 2))),
          button('assetRegistry.json', () => download('assetRegistry.json', JSON.stringify(c.assets, null, 2))),
          button('world.json', () => download('world.json', JSON.stringify(c.world, null, 2))),
        ),
        row(
          button('audio.json', () => download('audio.json', JSON.stringify(c.audio, null, 2))),
          button('review.json', () => download('review.json', JSON.stringify(c.review, null, 2))),
          button('ui.json', () => download('ui.json', uiTheme.toJson())),
        ),
        row(button('导出完整配置包', () => download('life-planet-config.json', JSON.stringify(c, null, 2)), 'primary')),
        note('每个节点在项目里是 src/scenes/<编号>/node.json；导出的单个节点文件可直接替换它。scenes.json 是全部节点的合集，可用“导入 JSON”整体载入。'),
      ),
      section('导入 JSON',
        fileInput,
        note('支持完整配置包、单个节点 node.json，或单独的 scenes / statistics / assetRegistry / world 文件。'),
      ),
      section('存档',
        row(button('清除游戏存档', () => { g.saves.clear(); g.hud.toast('存档已清除', 1500); }, 'danger')),
        note('游戏会在进入节点、完成节点、离开节点和每隔几秒时自动存档。'),
      ),
    );
  }

  // ---- config application --------------------------------------------------------

  private applyNode(nodeId: string, reselect?: Selection): void {
    this.select(null);
    this.game.applyConfigChange('node', nodeId);
    if (reselect) this.select(reselect);
  }

  private applyScenes(): void {
    this.select(null);
    this.game.applyConfigChange('scenes');
    this.refresh();
  }

  private importJson(text: string): void {
    const g = this.game;
    try {
      const data = JSON.parse(text) as Record<string, unknown>;
      if (isGameConfig(data)) {
        const pathChanged = JSON.stringify(data.world.path) !== JSON.stringify(g.config.world.path) || data.world.planet.radius !== g.config.world.planet.radius;
        Object.assign(g.config, data);
        if (pathChanged) {
          saveConfigOverride(g.config);
          window.location.reload();
          return;
        }
        g.applyConfigChange('all');
      } else if (Array.isArray((data as { nodes?: unknown }).nodes)) {
        g.config.scenes = data as unknown as GameConfig['scenes'];
        g.applyConfigChange('scenes');
      } else if (typeof data.id === 'string' && Array.isArray(data.pathRange) && data.environment) {
        // A single node.json: replace the node with the same id, or add it.
        const node = normalizeNode(data as Parameters<typeof normalizeNode>[0]);
        const nodes = g.config.scenes.nodes;
        const idx = nodes.findIndex((n) => n.id === node.id);
        if (idx >= 0) nodes[idx] = node;
        else nodes.push(node);
        nodes.sort((a, b) => a.pathRange[0] - b.pathRange[0]);
        this.editNodeId = node.id;
        g.applyConfigChange('scenes');
      } else if (data.datasets) {
        g.config.statistics = data as unknown as GameConfig['statistics'];
        g.applyConfigChange('statistics');
      } else if (data.assets) {
        g.config.assets = data as unknown as GameConfig['assets'];
        g.applyConfigChange('assets');
      } else if (data.planet && data.path) {
        g.config.world = data as unknown as GameConfig['world'];
        saveConfigOverride(g.config);
        window.location.reload();
        return;
      } else {
        throw new Error('无法识别的配置文件');
      }
      g.hud.toast('配置已导入', 1800);
      this.refresh();
    } catch (error) {
      g.hud.toast(`导入失败：${(error as Error).message}`, 2600);
    }
  }

  /** New node after the last one; the road (and ending) is extended when needed. */
  private createNode(source?: SceneConfig): void {
    const g = this.game;
    const nodes = g.config.scenes.nodes;
    const last = nodes[nodes.length - 1];
    const start = Math.ceil((last?.pathRange[1] ?? 40) + 10);
    const length = source ? source.pathRange[1] - source.pathRange[0] : 60;
    // The prologue (P0) is not a D-node: number after the highest existing Dxx, never reusing an id.
    let n = 1;
    for (const node of nodes) {
      const m = /^D(\d+)$/.exec(node.id);
      if (m) n = Math.max(n, Number(m[1]) + 1);
    }
    const id = `D${String(n).padStart(2, '0')}`;
    const year = (last?.year ?? 2004) + 2;
    const fresh: SceneConfig = source
      ? { ...deepClone(source), id, year, title: `${source.title}（副本）`, pathRange: [start, start + length] }
      : {
          id, year, title: '新的回忆', subtitle: '', pathRange: [start, start + length], roadWidth: 4.6, groundColor: '#d7d3c4', groundWidth: 20,
          environment: { objects: [{ id: `${id.toLowerCase()}-arch`, asset: 'memoryArch', s: 1, x: 0, label: String(year) }] },
          narrative: [{ id: `${id.toLowerCase()}-t1`, text: `${year}年，……`, s: 8, h: 2.1 }],
          interaction: { type: 'walk', from: 6, to: 40, counterLabel: '回忆' },
          memoryEffects: [{ type: 'blend', target: 'env', colors: { skyTop: '#c9b8e0' }, from: 0, to: 1 }],
        };
    nodes.push(fresh);
    const world = g.config.world;
    const needed = fresh.pathRange[1] + 26;
    if (needed > g.path.length) {
      world.path.turns = round(world.path.turns * (needed / g.path.length) + 0.01, 3);
      world.end.s = fresh.pathRange[1] + 12;
      const endText = world.texts.find((t) => t.style === 'title');
      if (endText) endText.s = fresh.pathRange[1] + 7;
      saveConfigOverride(g.config);
      g.hud.toast(`已新建 ${id}，道路已延长，正在重新加载…`, 2200);
      window.setTimeout(() => window.location.reload(), 900);
      return;
    }
    this.editNodeId = id;
    this.applyScenes();
    g.hud.toast(`已新建节点 ${id}`, 1600);
  }

  private selectedConfig(node: SceneConfig, sel: Selection): PlacedObjectConfig | undefined {
    const list = sel.kind === 'rig' ? node.interaction?.rig ?? [] : node.environment.objects;
    return list.find((o) => o.id === sel.id);
  }

  private addObject(node: SceneConfig, asset: string): void {
    const s = round(this.game.player.s - node.pathRange[0] + 4, 1);
    const id = `${node.id.toLowerCase()}-${asset}-${Date.now().toString(36)}`;
    node.environment.objects.push({ id, asset, s, x: round(this.game.player.x + 1.5, 2) });
    const sel: Selection = { nodeId: node.id, id, kind: 'object' };
    this.applyNode(node.id, sel);
    this.refresh();
  }

  private duplicateSelected(node: SceneConfig, sel: Selection): void {
    const cfg = this.selectedConfig(node, sel);
    if (!cfg || sel.kind === 'rig') return;
    const copy = { ...deepClone(cfg), id: `${cfg.id}-copy-${Date.now().toString(36)}`, s: cfg.s + 3 };
    node.environment.objects.push(copy);
    this.applyNode(node.id, { nodeId: node.id, id: copy.id, kind: 'object' });
    this.refresh();
  }

  private deleteSelected(node: SceneConfig, sel: Selection): void {
    if (sel.kind === 'rig') {
      this.game.hud.toast('交互物体被步骤引用，请在节点 JSON 中修改', 2200);
      return;
    }
    node.environment.objects = node.environment.objects.filter((o) => o.id !== sel.id);
    this.applyNode(node.id);
    this.refresh();
  }

  // ---- selection & gizmo -------------------------------------------------------------

  private setSelectMode(on: boolean): void {
    this.selectMode = on;
    if (!on) this.select(null);
  }

  private findObject(sel: Selection): THREE.Object3D | null {
    const node = this.game.streaming.byId(sel.nodeId);
    if (!node?.built) return null;
    if (sel.kind === 'rig') return node.rig?.get(sel.id)?.object ?? null;
    return node.objectById(sel.id)?.object ?? null;
  }

  private select(sel: Selection | null): void {
    this.selection = sel;
    if (this.selBox) {
      this.game.scene.remove(this.selBox);
      this.selBox.geometry.dispose();
      this.selBox = null;
    }
    this.gizmo.detach();
    this.gizmoHelper.visible = false;
    this.gizmo.enabled = false;
    if (!sel) return;
    const obj = this.findObject(sel);
    if (!obj) return;
    obj.matrixAutoUpdate = true;
    obj.traverse((o) => { o.matrixAutoUpdate = true; });
    this.selBox = new THREE.BoxHelper(obj, 0xffb070);
    this.game.scene.add(this.selBox);
    this.gizmo.attach(obj);
    this.gizmo.enabled = true;
    this.gizmoHelper.visible = true;
  }

  private commitGizmo(): void {
    const sel = this.selection;
    if (!sel) return;
    const obj = this.findObject(sel);
    const node = this.game.config.scenes.nodes.find((n) => n.id === sel.nodeId);
    if (!obj || !node) return;
    const cfg = this.selectedConfig(node, sel);
    if (!cfg) return;
    const path = this.game.path;
    obj.getWorldPosition(_v);
    const local = path.worldToLocal(_v, node.pathRange[0] + cfg.s);
    cfg.s = round(local.s - node.pathRange[0]);
    cfg.x = round(local.x);
    cfg.h = round(Math.max(-1, local.h));
    path.quaternionAt(local.s, local.x, 0, _q);
    _q.invert().multiply(obj.quaternion);
    _e.setFromQuaternion(_q, 'YXZ');
    cfg.yaw = round(_e.y / DEG, 1);
    const sc = obj.scale;
    cfg.scale = Math.abs(sc.x - sc.y) < 0.01 && Math.abs(sc.x - sc.z) < 0.01 ? round(sc.x) : [round(sc.x), round(sc.y), round(sc.z)];
    this.applyNode(sel.nodeId, sel);
    if (this.tab === 'scene') this.refresh();
  }

  private pick(info: PointerInfo): Selection | null {
    const g = this.game;
    _ndc.set(info.ndcX, info.ndcY);
    this.raycaster.setFromCamera(_ndc, g.camera);
    const roots: THREE.Object3D[] = [];
    for (const node of g.streaming.nodes) if (node.built) roots.push(node.group);
    const hits = this.raycaster.intersectObjects(roots, true);
    for (const hit of hits) {
      let o: THREE.Object3D | null = hit.object;
      while (o) {
        if (o.userData.placedId) return { nodeId: o.userData.nodeId as string, id: o.userData.placedId as string, kind: 'object' };
        if (o.userData.rigObjectId) return { nodeId: o.userData.nodeId as string, id: o.userData.rigObjectId as string, kind: 'rig' };
        o = o.parent;
      }
    }
    return null;
  }

  // ---- trigger zone overlay ---------------------------------------------------------

  private setTriggerDebug(on: boolean): void {
    const g = this.game;
    if (this.triggerDebug) {
      g.scene.remove(this.triggerDebug);
      this.triggerDebug.traverse((o) => {
        const m = o as THREE.Mesh;
        if (m.isMesh) { m.geometry.dispose(); (m.material as THREE.Material).dispose(); }
      });
      this.triggerDebug = null;
    }
    if (!on) return;
    const group = new THREE.Group();
    const colors: Record<string, string> = { zone: '#6fa8ff', data: '#ff9b5c', end: '#c48bff' };
    for (const z of g.triggers.list()) {
      const kind = z.id.endsWith(':data') ? 'data' : z.owner === 'end' ? 'end' : 'zone';
      const s1 = Math.min(z.s1, g.path.length);
      const half = g.streaming.walkHalfWidth((z.s0 + s1) / 2) + 0.3;
      const x0 = z.x0 ?? -half;
      const x1 = z.x1 ?? half;
      const steps = Math.max(2, Math.ceil((s1 - z.s0) / 1));
      const pos: number[] = [];
      const idx: number[] = [];
      for (let i = 0; i <= steps; i++) {
        const s = z.s0 + ((s1 - z.s0) * i) / steps;
        for (const x of [x0, x1]) {
          g.path.localToWorld(s, x, kind === 'zone' ? 0.08 : 0.12, _v);
          pos.push(_v.x, _v.y, _v.z);
        }
        if (i < steps) { const k = i * 2; idx.push(k, k + 1, k + 2, k + 1, k + 3, k + 2); }
      }
      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
      geo.setIndex(idx);
      const mesh = new THREE.Mesh(geo, new THREE.MeshBasicMaterial({ color: colors[kind], transparent: true, opacity: 0.22, depthWrite: false, side: THREE.DoubleSide }));
      mesh.renderOrder = 9;
      group.add(mesh);
    }
    this.triggerDebug = group;
    g.scene.add(group);
  }

  // ---- free camera ------------------------------------------------------------------

  private setFreeCam(on: boolean): void {
    this.ownsCamera = on;
    this.game.player.enabled = !on;
    if (on) {
      const cam = this.game.camera;
      const up = _v.copy(cam.position).normalize();
      const fwd = cam.getWorldDirection(new THREE.Vector3());
      this.camPitch = Math.asin(Math.max(-1, Math.min(1, fwd.dot(up))));
      this.camYaw = 0;
    }
  }

  update(dt: number): void {
    if (!this.active) return;
    this.statsTimer -= dt;
    if (this.statsTimer <= 0) {
      this.statsTimer = 0.5;
      const info = this.game.renderer.info;
      this.stats.textContent = `${Math.round(this.game.fps)} FPS · ${info.render.calls} draw · ${Math.round(info.render.triangles / 1000)}k tri`;
      this.debug.updateStatus();
    }
    this.selBox?.update();
    if (!this.ownsCamera) return;
    const g = this.game;
    const cam = g.camera;
    const input = g.input;
    const up = new THREE.Vector3().copy(cam.position).normalize();
    const fwd = cam.getWorldDirection(new THREE.Vector3());
    const flat = fwd.clone().addScaledVector(up, -fwd.dot(up)).normalize();
    const right = new THREE.Vector3().crossVectors(flat, up).normalize();
    const speed = (input.isDown('ShiftLeft') || input.isDown('ShiftRight') ? 30 : 10) * dt;
    const move = new THREE.Vector3();
    if (input.isDown('KeyW')) move.add(flat);
    if (input.isDown('KeyS')) move.sub(flat);
    if (input.isDown('KeyD')) move.add(right);
    if (input.isDown('KeyA')) move.sub(right);
    if (input.isDown('KeyE')) move.add(up);
    if (input.isDown('KeyQ')) move.sub(up);
    if (move.lengthSq() > 0) cam.position.addScaledVector(move.normalize(), speed);
    const minR = g.config.world.planet.radius + 0.4;
    if (cam.position.length() < minR) cam.position.setLength(minR);
    const newUp = new THREE.Vector3().copy(cam.position).normalize();
    const heading = flat.clone().addScaledVector(newUp, -flat.dot(newUp)).normalize();
    heading.applyAxisAngle(newUp, this.camYaw);
    this.camYaw = 0;
    const look = heading.multiplyScalar(Math.cos(this.camPitch)).addScaledVector(newUp, Math.sin(this.camPitch));
    cam.up.copy(newUp);
    cam.lookAt(cam.position.clone().add(look));
  }

  // ---- input routing -------------------------------------------------------------------

  handlePointerDown(info: PointerInfo): boolean {
    if (!this.active) return false;
    if (this.gizmo.enabled && this.gizmo.axis !== null) return true;
    if (this.selectMode && info.button === 0) {
      const hit = this.pick(info);
      if (hit) {
        if (hit.nodeId !== this.editNodeId) this.editNodeId = hit.nodeId;
        this.select(hit);
        if (this.tab !== 'scene') this.showTab('scene'); else this.refresh();
        return true;
      }
    }
    if (this.ownsCamera) {
      this.freeLook = true;
      return true;
    }
    return false;
  }

  handlePointerMove(info: PointerInfo): boolean {
    if (!this.active) return false;
    if (this.gizmo.dragging) return true;
    if (this.ownsCamera && this.freeLook) {
      this.camYaw -= info.dx * 0.003;
      this.camPitch = Math.max(-1.4, Math.min(1.4, this.camPitch - info.dy * 0.003));
      return true;
    }
    return false;
  }

  handlePointerUp(_info: PointerInfo): boolean {
    if (!this.active) return false;
    this.freeLook = false;
    return this.gizmo.dragging;
  }

  capturesKey(code: string): boolean {
    if (!this.active) return false;
    if (code === 'Delete' && this.selection) {
      const node = this.node();
      if (node) this.deleteSelected(node, this.selection);
      return true;
    }
    if (this.ownsCamera && ['KeyW', 'KeyA', 'KeyS', 'KeyD', 'KeyQ', 'KeyE', 'Space'].includes(code)) return true;
    return false;
  }
}

function defaultRoadWidth(game: GameManager): number {
  return game.config.world.road.width;
}

function parseTrigger(text: string): TextConfig['trigger'] {
  const t = text.trim();
  if (!t) return undefined;
  const [type, arg] = t.split(':', 2);
  if (type === 'progress') return { type: 'progress', at: Math.max(0, Math.min(1, Number(arg) || 0)) };
  if (type === 'event') return { type: 'event', name: arg ?? 'complete' };
  if (type === 'enter') return { type: 'enter' };
  return undefined;
}
