/**
 * Which controls the game opens with: keyboard and mouse, or a phone's (the stick, swipes, taps). Decided by the
 * device itself (its main pointer a finger), or by the page that hosts the game asking for the phone version.
 */

/** The device can take touches at all (its real capability, not its name). */
export function touchCapable(): boolean {
  if (typeof window === 'undefined') return false;
  return (navigator.maxTouchPoints ?? 0) > 0 || window.matchMedia?.('(any-pointer: coarse)').matches === true || 'ontouchstart' in window;
}

/**
 * The platform the host page declares for the game (`?platform=` of the creator's preview: its phone view or its
 * desktop one); null where it says nothing (a direct link, the published page).
 */
export function hostPlatform(): 'mobile' | 'pc' | null {
  if (typeof window === 'undefined') return null;
  const value = (new URLSearchParams(window.location.search).get('platform') ?? '').trim().toLowerCase();
  if (!value) return null;
  if (/mobile|phone|android|ios|h5|touch/.test(value)) return 'mobile';
  if (/pc|desktop|web/.test(value)) return 'pc';
  return null;
}

/** The device's main pointer is a finger (a phone or a tablet). */
function coarsePrimary(): boolean {
  return touchCapable() && window.matchMedia?.('(pointer: coarse)').matches === true;
}

/**
 * The phone's controls are asked for on a device played with a mouse: the creator's phone preview on a desktop. The
 * mouse then plays as a finger (the stick at the lower left, drags to look, clicks as taps), so the phone version can
 * be tried there exactly as it plays. Never on a desktop page that does not ask for it: the PC version stays itself.
 */
export const MOUSE_AS_FINGER: boolean = typeof window !== 'undefined' && hostPlatform() === 'mobile' && !coarsePrimary();

/** A pointer the touch controls take: a finger (or, in the phone preview on a desktop, the mouse playing one). */
export function fingerPointer(e: PointerEvent): boolean {
  return e.pointerType === 'touch' || (MOUSE_AS_FINGER && e.pointerType === 'mouse');
}

/** The phone's controls from the start: a phone or a tablet, or a page that asks for them (`?platform=mobile`, `?touch=1`). */
export function touchPrimary(): boolean {
  if (typeof window === 'undefined') return false;
  if (new URLSearchParams(window.location.search).get('touch') === '1') return true;
  if (hostPlatform() === 'mobile') return true;
  return coarsePrimary();
}
