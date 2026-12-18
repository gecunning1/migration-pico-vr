/**
 * The very first thing the page runs: the loading screen and the page itself in the player's language, before the
 * brand intro and the game (whose catalogs load with it). Only the title and the loading line, in every language.
 */
import { createTitleMark, titleSubline } from '../ui/TitleMark';
import { detectLanguage, languageInfo, type Lang } from './languages';

const BOOT: Record<Lang, [title: string, loading: string]> = {
  en: ['Migration', 'Shaping the planet…'],
  'zh-CN': ['迁徙', '正在生成星球……'],
  'zh-TW': ['遷徙', '正在生成星球……'],
  ja: ['移住', '星を生成しています…'],
  ko: ['이주', '행성을 만드는 중…'],
  id: ['Merantau', 'Membentuk planet…'],
  th: ['ย้ายถิ่น', 'กำลังสร้างดาวเคราะห์…'],
  vi: ['Di cư', 'Đang tạo hành tinh…'],
  ms: ['Merantau', 'Membentuk planet…'],
  fil: ['Paglipat', 'Binubuo ang planeta…'],
  ar: ['هجرة', 'جارٍ تشكيل الكوكب…'],
  tr: ['Göç', 'Gezegen oluşturuluyor…'],
  fa: ['کوچ', 'در حال ساختن سیاره…'],
  he: ['נדודים', 'יוצרים את כוכב הלכת…'],
  es: ['Migración', 'Creando el planeta…'],
  'pt-BR': ['Migração', 'Criando o planeta…'],
  fr: ['Migration', 'Façonnage de la planète…'],
  de: ['Migration', 'Der Planet entsteht …'],
  it: ['Migrazione', 'Creazione del pianeta…'],
  ru: ['Миграция', 'Создаём планету…'],
  pl: ['Migracja', 'Tworzenie planety…'],
  nl: ['Migratie', 'De planeet wordt gevormd…'],
};

function boot(): void {
  const { lang } = detectLanguage();
  const info = languageInfo(lang);
  const root = document.documentElement;
  root.lang = lang;
  root.dir = info.dir;
  root.dataset.script = info.script;
  root.style.setProperty('--serif', info.serif);
  root.style.setProperty('--sans', info.sans);
  const [title, loading] = BOOT[lang];
  document.title = title;
  const screen = document.getElementById('boot-loading');
  const titleEl = screen?.querySelector('.boot-title');
  const textEl = screen?.querySelector('.boot-text');
  if (titleEl) {
    // the title mark (the brush logotype) with the name under it where the name is not Chinese
    titleEl.textContent = '';
    titleEl.appendChild(createTitleMark({ tone: 'light', label: title }));
    const sub = document.createElement('span');
    sub.className = 'title-sub';
    sub.textContent = titleSubline(title, BOOT['zh-CN'][0], lang);
    titleEl.appendChild(sub);
  }
  if (textEl && !screen?.classList.contains('error')) textEl.textContent = loading;
}

boot();
