import { currentLanguage, tr } from '../i18n';
import { el } from './Hud';
import { createTitleMark, titleSubline, type TitleTone } from './TitleMark';

/**
 * The game's name as its title mark (TitleMark), the words under it and the name as text for those who cannot see
 * the mark (`host` is emptied first). `draw`: the strokes are drawn in; `float`: the characters drift with the mouse.
 */
export function titleBlock(host: HTMLElement, title: string, tone: TitleTone, draw: boolean, float = false): void {
  host.textContent = '';
  const name = tr(title);
  host.appendChild(createTitleMark({ tone, draw, float }));
  el('span', 'title-sub', host, { 'aria-hidden': 'true' }).textContent = titleSubline(name, title, currentLanguage());
  el('span', 'title-label', host).textContent = name;
}
