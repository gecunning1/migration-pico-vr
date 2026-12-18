/**
 * V23: how many models have arrived after the object they belong to was made (AssetRegistry: a model file still
 * loading when its prop was created, the stand-in swapped for it later). Effects that keep a hold on an object's
 * materials (SceneBlend: colour, glow, opacity) look again when this changes, so a model that came late is not left
 * out of them — D09's factories kept their windows lit when the memory was built before their file arrived.
 */
export const modelArrivals = { count: 0 };
