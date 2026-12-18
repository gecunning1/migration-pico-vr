import { t, type Vars } from '../i18n';

/**
 * V24: the words of the prompts that are not one memory's own (world.json `hints`, the console's 提示 tab): the
 * hints along the foot of the screen that every memory shares (walk up to the glowing thing, look about once it is
 * done, the gate still shut…), the lessons of the opening, the word beside a thing being worked and the note when
 * the player tries to walk back. Each is read where it is shown, so a word rewritten in the console shows at once.
 */
let source: () => Record<string, string> | undefined = () => undefined;

/** Where the words are kept (the configuration's `world.hints`, read afresh each time: the console rewrites it). */
export function bindHints(get: () => Record<string, string> | undefined): void {
  source = get;
}

/**
 * A prompt in the current language: as the configuration has it (rewritten in the console, or as shipped), else as
 * the code says it. Words rewritten in the console have no translation and show as written in every language.
 */
export function hint(id: string, fallback: string, vars?: Vars): string {
  const text = source()?.[id];
  return t(text && text.trim() ? text : fallback, vars);
}
