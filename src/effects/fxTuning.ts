/**
 * Global strength of the visual effects (editor “特效调试” × the player's “特效强度”): particle bursts and emitters,
 * steam and dust in particular, the air of each memory (motes, leaves, snow…) and the light of street lamps.
 * Systems multiply their own amounts by these every frame; 1 = as authored.
 */
export const FX = {
  particles: 1,
  steam: 1,
  dust: 1,
  ambient: 1,
  lamps: 1,
};

export type FxTuning = typeof FX;
