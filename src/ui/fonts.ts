/** Load the bundled Chinese serif subset (Noto Serif SC, OFL). Falls back to system fonts on failure. */
export async function loadFonts(signal: AbortSignal): Promise<void> {
  if (typeof FontFace === 'undefined' || !('fonts' in document)) return;
  const url = new URL('fonts/LifeSerif.woff2', document.baseURI).href;
  const face = new FontFace('LifeSerif', `url("${url}") format("woff2")`, { weight: '100 900', display: 'swap' });
  let timer = 0;
  try {
    await Promise.race([
      face.load(),
      new Promise((_, reject) => {
        timer = window.setTimeout(() => reject(new Error('font timeout')), 8000);
        signal.addEventListener('abort', () => reject(new DOMException('Startup cancelled', 'AbortError')), { once: true });
      }),
    ]);
    document.fonts.add(face);
  } catch (error) {
    if (signal.aborted) throw error;
    console.warn('[fonts] bundled font unavailable, using system fonts', error);
  } finally {
    window.clearTimeout(timer);
  }
}

/** Languages whose characters the handwriting's base subset lacks: their own subset is loaded with them. */
const HAND_EXTRA = new Set(['zh-TW', 'ja', 'ko']);
let handBase: Promise<void> | null = null;
let handExtra: Promise<void> | null = null;

async function addFace(family: string, path: string): Promise<void> {
  if (typeof FontFace === 'undefined' || !('fonts' in document)) return;
  const face = new FontFace(family, `url("${new URL(path, document.baseURI).href}") format("woff2")`, { display: 'swap' });
  try {
    await face.load();
    document.fonts.add(face);
  } catch (error) {
    console.warn(`[fonts] ${family} unavailable, the journal writes in the serif`, error);
  }
}

/**
 * The journal's handwriting (LifeHand: LXGW WenKai Medium, OFL; scripts/collect-hand-chars.ts): Simplified Chinese,
 * Latin and Cyrillic, and for 繁體中文, 日本語 and 한국어 the characters they add (LifeHandX). Not needed to play: loaded
 * once the game is playable, the serif standing in until then.
 */
export function loadHandFont(lang: string): Promise<void> {
  handBase ??= addFace('LifeHand', 'fonts/LifeHand.woff2');
  if (HAND_EXTRA.has(lang)) handExtra ??= addFace('LifeHandX', 'fonts/LifeHandX.woff2');
  // (V22: the sticky note with the controls is written in a brush hand of its own in Simplified Chinese)
  if (lang === 'zh-CN') noteFace ??= addFace('LifeNote', 'fonts/LifeNote.woff2');
  return Promise.all([handBase, handExtra, noteFace]).then(() => undefined);
}

/**
 * The controls' sticky note in the journal (V22, the user: "只把这里的ui字体改成龙藏体，其余的不动"): Long Cang (OFL),
 * subset to the note's own words in Simplified Chinese (LifeNote: its rows in src/ui/Screens.ts controlsHelp); every
 * other language keeps the journal's hand.
 */
let noteFace: Promise<void> | null = null;
