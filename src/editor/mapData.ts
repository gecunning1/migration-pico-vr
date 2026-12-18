import * as THREE from 'three';
import type { AssetConfig, HorizonConfig, PlacedObjectConfig, ReviewConfig, SceneConfig } from '../core/Config';
import type { PlanetPath } from '../player/PlanetPath';

/**
 * The planet map's data (stage 6): every placed object of every node with its kind, footprint and place, and a
 * census of each node's layers (near / middle / far), shared by the editor's map tab (src/editor/MapTab.ts) and the
 * offline planet map (tools/map/planet_map.ts).
 */

export type MapCategory = 'building' | 'npc' | 'prop' | 'nature' | 'far' | 'aux';

export const CATEGORY_NAME: Record<MapCategory, string> = {
  building: '建筑', npc: '人物', prop: '道具', nature: '植物/石头', far: '远景剪影', aux: '辅助（光、雾、碰撞）',
};

export const CATEGORY_COLOR: Record<MapCategory, string> = {
  building: '#c8654a', npc: '#4f79a8', prop: '#d8a845', nature: '#5f8a4f', far: '#8a7fa8', aux: '#9a9488',
};

const NPC = /Passenger|Worker|Student|Freshman|Pupil|Towns|Grandma|Farmer|Vendor|Keeper|Villager|Colleague|PhoneUser|OfficeMan|Leaver|person|people/i;
const NATURE = /Tree|Bush|Rock|Log|Stump|Haystack|Plant|Poplar|Grass|Flower|Fern|Bamboo|Reed/i;
const AUX = /lightShaft|mistSheet|routeGlow|Block$|Glow|groundArrow|branchPath|roadStrip|crosswalk|field$|cementSlab|platformEdge|trackBed/i;
const BUILDING_WORD = /楼|房|店|厂|站|校门|门楼|院墙|墙|壁|车厢|铺|宿舍|大厅|候车|厢房|农舍|小学|图书馆|食堂|体育馆|塔|雨棚|闸机|大门|值班室|牌坊/;

export interface MapItem {
  node: string;
  id: string;
  asset: string;
  cat: MapCategory;
  /** Absolute arc length and lateral offset of the placement. */
  s: number;
  x: number;
  /** Footprint along the road (s) and across it (x), metres, after the placement's yaw and scale. */
  ls: number;
  lx: number;
}

export function footprintOf(def: AssetConfig | undefined): [number, number] {
  if (def?.footprint) return [def.footprint[0] ?? 2, def.footprint[1] ?? 2];
  const c = def?.collider;
  if (c?.type === 'box' && c.size) return [c.size[0] ?? 1, c.size[2] ?? 1];
  if (c?.type === 'sphere') return [2 * (c.radius ?? 0.5), 2 * (c.radius ?? 0.5)];
  return [1.2, 1.2];
}

export function classify(o: PlacedObjectConfig, def: AssetConfig | undefined): MapCategory {
  if (o.ground === 'land' || o.tags?.includes('far')) return 'far';
  const label = def?.label ?? '';
  if (AUX.test(o.asset)) return 'aux';
  if ((def?.url ?? '').includes('geo_people') || NPC.test(o.asset) || /的人|男人|女人|路人|行人|农民|乘客|工人|学生|职员|奶奶|妈妈|宿管|旅客|新生|同事|孩/.test(label)) return 'npc';
  if (NATURE.test(o.asset) || /树|灌木|石|草垛|竹|花/.test(label)) return 'nature';
  const [w, d] = footprintOf(def);
  if (w * d >= 24 || BUILDING_WORD.test(label)) return 'building';
  return 'prop';
}

/**
 * A placement's extent along the road (s) and across it (x): the footprint's w lies along the model's x, which is
 * the road's right at yaw 0 (PlanetPath.quaternionAt), d along its z; turned by the yaw, scaled.
 */
export function extentOf(o: PlacedObjectConfig, def: AssetConfig | undefined): [number, number] {
  const [w, d] = footprintOf(def);
  const sx = typeof o.scale === 'number' ? o.scale : Array.isArray(o.scale) ? (o.scale[0] ?? 1) : 1;
  const sz = typeof o.scale === 'number' ? o.scale : Array.isArray(o.scale) ? (o.scale[2] ?? 1) : 1;
  const yaw = ((o.yaw ?? 0) * Math.PI) / 180;
  const c = Math.abs(Math.cos(yaw));
  const sn = Math.abs(Math.sin(yaw));
  return [sn * w * sx + c * d * sz, c * w * sx + sn * d * sz];
}

export function mapItems(node: SceneConfig, def: (id: string) => AssetConfig | undefined): MapItem[] {
  const out: MapItem[] = [];
  // the scene's props and the interaction's own models where they stand in the world (a colleague, a lathe)
  const rig = (node.interaction?.anchor ?? 'world') === 'world' ? node.interaction?.rig ?? [] : [];
  for (const o of [...node.environment.objects, ...rig]) {
    const d = def(o.asset);
    const [ls, lx] = extentOf(o, d);
    out.push({ node: node.id, id: o.id, asset: o.asset, cat: classify(o, d), s: node.pathRange[0] + o.s, x: o.x, ls, lx });
  }
  return out;
}

/** Walls close beside the road on both sides along most of the scene: a room, a corridor, a carriage. */
function walled(items: MapItem[], node: SceneConfig): boolean {
  const len = node.pathRange[1] - node.pathRange[0];
  const cover = (side: number): number => {
    let m = 0;
    for (const it of items) if (it.cat === 'building' && Math.sign(it.x) === side && Math.abs(it.x) < 4.5) m += it.ls;
    return m;
  };
  return cover(1) > len * 0.5 && cover(-1) > len * 0.5;
}

export interface NodeCensus {
  id: string;
  year: number;
  title: string;
  start: number;
  end: number;
  /** Placements by distance from the road: 0-6 m, 6-16 m, beyond 16 m (far silhouettes included). */
  near: number;
  mid: number;
  far: number;
  counts: Record<MapCategory, number>;
  /** Interaction props (world-anchored) and the data chart's anchor, node-relative s / x. */
  rig: Array<{ s: number; x: number }>;
  data: { s: number; x: number } | null;
  gate: number | null;
  /** Silhouettes of the painted horizon the scene names (src/world/Horizon.ts): its far layer beyond the land. */
  skyline: number;
  /** Assets the review marks NeedsFix / Blocked. */
  issues: string[];
  /** 0-100: how completely the near, middle and far layers are dressed (interiors judged on their near layer). */
  score: number;
  interior: boolean;
}

export function census(node: SceneConfig, def: (id: string) => AssetConfig | undefined, review?: ReviewConfig, skyline = 0): NodeCensus {
  const items = mapItems(node, def);
  const counts: Record<MapCategory, number> = { building: 0, npc: 0, prop: 0, nature: 0, far: 0, aux: 0 };
  let near = 0;
  let mid = 0;
  let far = 0;
  for (const it of items) {
    counts[it.cat]++;
    if (it.cat === 'aux') continue;
    const ax = Math.abs(it.x);
    if (ax <= 6) near++;
    else if (ax <= 16) mid++;
    else far++;
  }
  const interior = (['tile', 'wood', 'carpet'].includes(node.roadStyle ?? '') && counts.building + counts.far < 6) || walled(items, node);
  const part = (v: number, full: number) => Math.min(1, v / full);
  const score = Math.round(100 * (interior
    ? 0.7 * part(near, 25) + 0.3 * part(mid + far, 6)
    : 0.3 * part(near, 15) + 0.25 * part(mid, 8) + 0.25 * part(far + skyline, 6) + 0.1 * part(counts.npc, 2) + 0.1 * part(counts.nature, 4)));
  const issues: string[] = [];
  for (const it of items) {
    const st = review?.assets[it.asset]?.status;
    if ((st === 'NeedsFix' || st === 'Blocked') && !issues.includes(it.asset)) issues.push(it.asset);
  }
  const anchor = node.dataEvent?.anchor;
  return {
    id: node.id, year: node.year, title: node.title, start: node.pathRange[0], end: node.pathRange[1],
    near, mid, far, counts, skyline,
    rig: (node.interaction?.anchor ?? 'world') === 'world' ? (node.interaction?.rig ?? []).map((r) => ({ s: r.s, x: r.x })) : [],
    data: anchor && !anchor.follow ? { s: anchor.s, x: anchor.x } : null,
    gate: node.gate ? node.gate.s : null,
    issues, score, interior,
  };
}

/** How many kinds of era silhouette (hills aside) the scene's painted horizon shows. */
export function skylineOf(node: SceneConfig, horizon: HorizonConfig | undefined): number {
  const items = node.horizon ? horizon?.profiles[node.horizon] ?? [] : [];
  return items.filter((it) => !/Hill/.test(it.asset)).length;
}

/** Equirectangular map position (0..1, 0..1) of a world direction: longitude across, latitude down. */
export function project(dir: THREE.Vector3): [number, number] {
  const lon = Math.atan2(-dir.z, dir.x);
  const lat = Math.asin(Math.max(-1, Math.min(1, dir.y)));
  return [(lon + Math.PI) / (2 * Math.PI), (Math.PI / 2 - lat) / Math.PI];
}

const _v = new THREE.Vector3();

/** Map position of a road-local point. */
export function projectLocal(path: PlanetPath, s: number, x: number): [number, number] {
  return project(path.localToWorld(s, x, 0, _v).normalize());
}
