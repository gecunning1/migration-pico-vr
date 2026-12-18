/**
 * Story node registry. Every node lives in its own directory:
 *
 *   src/scenes/D03/node.json    StoryNode configuration (environment, interaction,
 *                               memory effects, texts, data event, transition)
 *   src/scenes/D03/assets.json  optional scene-specific graybox assets
 *
 * Adding a directory adds a node; nodes are ordered by their path range.
 */

const nodeModules = import.meta.glob('./*/node.json', { eager: true, import: 'default' });
const assetModules = import.meta.glob('./*/assets.json', { eager: true, import: 'default' });

export interface SceneModules {
  nodes: unknown[];
  assets: Record<string, unknown>;
  /** Scene directory per node id (for editor export). */
  dirs: Record<string, string>;
}

export function loadSceneModules(): SceneModules {
  const nodes: unknown[] = [];
  const dirs: Record<string, string> = {};
  for (const [path, mod] of Object.entries(nodeModules)) {
    const node = mod as { id?: string };
    nodes.push(node);
    const dir = path.split('/')[1] ?? '';
    if (node.id) dirs[node.id] = dir;
  }
  const assets: Record<string, unknown> = {};
  for (const mod of Object.values(assetModules)) {
    const registry = mod as { assets?: Record<string, unknown> };
    Object.assign(assets, registry.assets ?? {});
  }
  return { nodes, assets, dirs };
}
