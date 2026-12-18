import type { EffectConfig } from '../core/Config';
import { AppearEffect, DriveEffect, ShiftEffect, SpinEffect, ToppleEffect } from './Appear';
import { FlyEffect } from './Fly';
import { InfiniteRepeatEffect, DuplicateEffect } from './InfiniteRepeat';
import { LampLightEffect } from './LampLight';
import { ModelReplaceEffect } from './ModelReplace';
import { ParticleEmitterEffect } from './ParticleEmitter';
import { DigitizeEffect, InkEffect, ScreenLookEffect } from './ScreenLook';
import { SceneBlendEffect } from './SceneBlend';
import { AmbienceEffect, FoldEffect, FovEffect, StretchEffect } from './SpaceDistortion';
import type { MemoryEffect, NodeContext } from './types';

/** Build a memory effect from its JSON description. Unknown types are ignored (and reported by the editor). */
export function createEffect(cfg: EffectConfig, ctx: NodeContext, index: number): MemoryEffect | null {
  try {
    switch (cfg.type) {
      case 'replace': return new ModelReplaceEffect(cfg, ctx);
      case 'duplicate': return new DuplicateEffect(cfg, ctx);
      case 'infinite': return new InfiniteRepeatEffect(cfg, ctx);
      case 'blend': return new SceneBlendEffect(cfg, ctx, index);
      case 'fov': return new FovEffect(cfg, ctx);
      case 'stretch': return new StretchEffect(cfg, ctx);
      case 'particles': return new ParticleEmitterEffect(cfg, ctx);
      case 'appear': return new AppearEffect(cfg, ctx);
      case 'shift': return new ShiftEffect(cfg, ctx);
      case 'spin': return new SpinEffect(cfg, ctx);
      case 'ambience': return new AmbienceEffect(cfg, ctx, index);
      case 'lamps': return new LampLightEffect(cfg, ctx);
      case 'drive': return new DriveEffect(cfg, ctx);
      case 'screen': return new ScreenLookEffect(cfg, ctx);
      case 'digitize': return new DigitizeEffect(cfg, ctx);
      case 'ink': return new InkEffect(cfg, ctx);
      case 'fold': return new FoldEffect(cfg, ctx);
      case 'topple': return new ToppleEffect(cfg, ctx);
      case 'fly': return new FlyEffect(cfg, ctx);
      default: return null;
    }
  } catch (error) {
    console.error(`[effects] failed to build ${cfg.type} in ${ctx.id}`, error);
    return null;
  }
}
