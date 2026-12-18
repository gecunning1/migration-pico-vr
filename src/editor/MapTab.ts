import * as THREE from 'three';
import type { GameManager } from '../core/GameManager';
import { CATEGORY_COLOR, CATEGORY_NAME, census, mapItems, projectLocal, skylineOf, type MapCategory } from './mapData';
import type { EditorHooks } from './ReviewTabs';
import { button, h, note, row, section } from './ui';

/**
 * The editor's map tab (stage 6, “全局地图检查”): the whole planet from above (the land's relief, the road coloured by
 * memory, every placed model by kind), the selected node laid out flat along its road (footprints, the interaction,
 * the data chart, the gate, the land rising beside it), and a table of how completely each node's near, middle and
 * far layers are dressed. Click the planet to pick a node; the PNG buttons save either picture.
 */

const W = 560;
const H = 280;
let relief: ImageData | null = null;

function eraColor(year: number): string {
  if (year < 1990) return '#c98f3c';
  if (year < 2000) return '#c8654a';
  if (year < 2010) return '#4f79a8';
  if (year < 2020) return '#5f8a4f';
  return '#8a7fa8';
}

function savePng(canvas: HTMLCanvasElement, name: string): void {
  canvas.toBlob((blob) => {
    if (!blob) return;
    const url = URL.createObjectURL(blob);
    const a = h('a', { href: url, download: name });
    document.body.append(a);
    a.click();
    a.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 2000);
  }, 'image/png');
}

/** Shaded relief of the planet's land (cached: the terrain does not change while the game runs). */
function drawRelief(game: GameManager, ctx: CanvasRenderingContext2D): void {
  if (!relief) {
    relief = ctx.createImageData(W, H);
    const v = new THREE.Vector3();
    for (let py = 0; py < H; py++) {
      const lat = Math.PI / 2 - ((py + 0.5) / H) * Math.PI;
      for (let px = 0; px < W; px++) {
        const lon = ((px + 0.5) / W) * Math.PI * 2 - Math.PI;
        v.set(Math.cos(lat) * Math.cos(lon), Math.sin(lat), -Math.cos(lat) * Math.sin(lon));
        const hgt = game.planet.terrain.heightAt(v);
        const k = Math.min(1, hgt / 14);
        const i = (py * W + px) * 4;
        relief.data[i] = 150 + 60 * k;
        relief.data[i + 1] = 190 + 30 * k;
        relief.data[i + 2] = 140 - 20 * k;
        relief.data[i + 3] = 255;
      }
    }
  }
  ctx.putImageData(relief, 0, 0);
}

function planetCanvas(game: GameManager, hooks: EditorHooks): HTMLCanvasElement {
  const canvas = h('canvas', { width: String(W), height: String(H), class: 'ed-map' });
  canvas.style.width = '100%';
  canvas.style.cursor = 'crosshair';
  const ctx = canvas.getContext('2d')!;
  drawRelief(game, ctx);
  const path = game.path;
  const nodes = game.config.scenes.nodes;
  const def = (id: string) => game.registry.def(id);
  // the road: grey between the memories, each memory in the colour of its decade
  const dot = (p: [number, number], r: number, color: string) => {
    ctx.fillStyle = color;
    ctx.fillRect(p[0] * W - r / 2, p[1] * H - r / 2, r, r);
  };
  for (let s = 0; s < path.length; s += 2) {
    const n = nodes.find((nd) => s >= nd.pathRange[0] && s <= nd.pathRange[1]);
    dot(projectLocal(path, s, 0), n ? 3 : 2, n ? eraColor(n.year) : '#7a7066');
  }
  for (const n of nodes) {
    for (const it of mapItems(n, def)) {
      if (it.cat === 'aux') continue;
      dot(projectLocal(path, it.s, it.x), it.cat === 'building' || it.cat === 'far' ? 2.5 : 1.5, CATEGORY_COLOR[it.cat]);
    }
    const mid = projectLocal(path, (n.pathRange[0] + n.pathRange[1]) / 2, 0);
    ctx.fillStyle = n.id === hooks.nodeId() ? '#b8322a' : '#2b2622';
    ctx.font = n.id === hooks.nodeId() ? 'bold 11px sans-serif' : '10px sans-serif';
    ctx.fillText(n.id, mid[0] * W + 4, mid[1] * H - 4);
  }
  canvas.addEventListener('click', (e) => {
    const r = canvas.getBoundingClientRect();
    const mx = ((e.clientX - r.left) / r.width);
    const my = ((e.clientY - r.top) / r.height);
    let best: string | null = null;
    let bd = Infinity;
    for (const n of nodes) {
      for (let s = n.pathRange[0]; s <= n.pathRange[1]; s += 4) {
        const p = projectLocal(path, s, 0);
        const d = Math.hypot((p[0] - mx) * 2, p[1] - my);
        if (d < bd) { bd = d; best = n.id; }
      }
    }
    if (best && bd < 0.06) { hooks.setNode(best); hooks.refresh(); }
  });
  return canvas;
}

/** The node laid out flat: s across (the node and 6 m either side), x down (±36 m). */
function nodeCanvas(game: GameManager, nodeId: string): HTMLCanvasElement {
  const canvas = h('canvas', { width: String(W), height: '240', class: 'ed-map' });
  canvas.style.width = '100%';
  const ctx = canvas.getContext('2d')!;
  const node = game.config.scenes.nodes.find((n) => n.id === nodeId);
  if (!node) return canvas;
  const [a, b] = node.pathRange;
  const s0 = a - 6;
  const s1 = b + 6;
  const XR = 36;
  const toX = (s: number) => ((s - s0) / (s1 - s0)) * W;
  const toY = (x: number) => (0.5 + x / (2 * XR)) * 240;
  // the land: flat where the scene is, rising into hills beyond it
  const v = new THREE.Vector3();
  for (let py = 0; py < 240; py += 4) {
    for (let px = 0; px < W; px += 4) {
      const s = s0 + (px / W) * (s1 - s0);
      const x = (py / 240 - 0.5) * 2 * XR;
      const hgt = game.planet.terrain.heightAt(game.path.localToWorld(s, x, 0, v).normalize());
      const k = Math.min(1, hgt / 12);
      ctx.fillStyle = `rgb(${200 - 50 * k}, ${222 - 30 * k}, ${190 - 60 * k})`;
      ctx.fillRect(px, py, 4, 4);
    }
  }
  ctx.fillStyle = '#e6dbc2';
  ctx.fillRect(0, toY(-2.1), W, toY(2.1) - toY(-2.1));
  for (const it of mapItems(node, (id) => game.registry.def(id))) {
    if (it.cat === 'aux') continue;
    ctx.fillStyle = CATEGORY_COLOR[it.cat];
    ctx.globalAlpha = it.cat === 'far' ? 0.7 : 0.85;
    const w = Math.max(2, (it.ls / (s1 - s0)) * W);
    const hh = Math.max(2, (it.lx / (2 * XR)) * 240);
    ctx.fillRect(toX(it.s) - w / 2, toY(it.x) - hh / 2, w, hh);
  }
  ctx.globalAlpha = 1;
  const c = census(node, (id) => game.registry.def(id), game.config.review, skylineOf(node, game.config.world.horizon));
  ctx.fillStyle = '#b8322a';
  for (const r of c.rig) {
    ctx.beginPath();
    ctx.arc(toX(a + r.s), toY(r.x), 4, 0, Math.PI * 2);
    ctx.fill();
  }
  if (c.gate !== null) {
    ctx.strokeStyle = '#b8322a';
    ctx.setLineDash([4, 3]);
    ctx.beginPath();
    ctx.moveTo(toX(a + c.gate), toY(-6));
    ctx.lineTo(toX(a + c.gate), toY(6));
    ctx.stroke();
    ctx.setLineDash([]);
  }
  ctx.strokeStyle = '#2b2622';
  ctx.strokeRect(toX(a), 0.5, toX(b) - toX(a), 239);
  ctx.fillStyle = '#2b2622';
  ctx.font = '11px sans-serif';
  ctx.fillText(`${node.id} · ${node.year} · ${node.title}（横向：沿路 ${Math.round(b - a)} 米；纵向：路两侧各 ${XR} 米）`, 6, 14);
  return canvas;
}

export function mapTab(game: GameManager, hooks: EditorHooks): HTMLElement {
  const wrap = h('div');
  const planet = planetCanvas(game, hooks);
  const flat = nodeCanvas(game, hooks.nodeId());
  const legend = h('div', { class: 'ed-note' }, ...(Object.keys(CATEGORY_NAME) as MapCategory[]).filter((k) => k !== 'aux')
    .map((k) => h('span', { style: `color:${CATEGORY_COLOR[k]};margin-right:10px` }, `■ ${CATEGORY_NAME[k]}`)));
  wrap.append(section('星球地图',
    planet,
    legend,
    note('点一下路上的某一段，切换到那个节点。底色深的地方是路两侧隆起的山丘；路的颜色是年代（80 年代橙、90 年代红、00 年代蓝、10 年代绿、20 年代紫），点是摆放的模型。'),
    row(button('导出星球地图 PNG', () => savePng(planet, 'planet-map.png'))),
  ));
  wrap.append(section('节点平面', flat, note('红点：交互道具；红色虚线：本节点的门槛；浅色带：道路；色块：模型的占地（远景剪影半透明）。'),
    row(button('导出节点平面 PNG', () => savePng(flat, `${hooks.nodeId()}-plan.png`)))));
  const table = h('table', { class: 'ed-table' });
  table.append(h('tr', {}, ...['节点', '近', '中', '远', '天际线', '建筑', '人物', '道具', '植物', '远景', '待修', '完成度', ''].map((t) => h('th', {}, t))));
  for (const n of game.config.scenes.nodes) {
    const c = census(n, (id) => game.registry.def(id), game.config.review, skylineOf(n, game.config.world.horizon));
    const bar = h('div', { style: `width:60px;height:8px;background:#ddd;display:inline-block` },
      h('div', { style: `width:${Math.round(c.score * 0.6)}px;height:8px;background:${c.score >= 70 ? '#5f8a4f' : c.score >= 45 ? '#d8a845' : '#c8654a'}` }));
    table.append(h('tr', { style: n.id === hooks.nodeId() ? 'background:#f3e6c8' : '' },
      h('td', {}, `${n.id} ${n.year} ${n.title}`), h('td', {}, String(c.near)), h('td', {}, String(c.mid)), h('td', {}, String(c.far)), h('td', {}, String(c.skyline)),
      h('td', {}, String(c.counts.building)), h('td', {}, String(c.counts.npc)), h('td', {}, String(c.counts.prop)), h('td', {}, String(c.counts.nature)),
      h('td', {}, String(c.counts.far)), h('td', { title: c.issues.join('、') }, String(c.issues.length)),
      h('td', {}, bar, ` ${c.score}${c.interior ? '（室内）' : ''}`),
      h('td', {}, button('查看', () => { hooks.setNode(n.id); hooks.refresh(); }), button('跳到', () => game.devJump(n.id)))));
  }
  wrap.append(section('完成情况', table,
    note('近：离路 6 米以内的模型（交互道具也算）；中：6–16 米；远：16 米以外（含山丘上的远景剪影）；天际线：本节点天边画着的年代剪影有几种。完成度按近、中、远三层和人物、植物是否齐全粗略打分，室内节点（房间、走廊、车厢）主要看近景；“待修”是模型审查里标成 NeedsFix / Blocked 的资产。')));
  return wrap;
}
