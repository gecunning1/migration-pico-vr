import { startGamePhases } from './startup';
import { installCombosTemplateContracts } from './template-contracts';
import {
  installSurfaceTemplate,
  reportGameReadyAfterFirstInteractivePaint,
  type SurfaceProfile,
  type SurfaceSize,
} from './surface-template';
import { GameManager } from './src/core/GameManager';
import { loadFonts } from './src/ui/fonts';
import { initI18n, t } from './src/i18n';

const SURFACE: SurfaceProfile = 'pc';
const REFERENCE_SIZE: Readonly<SurfaceSize> | null = null;

const surfaceTemplate = installSurfaceTemplate({
  surface: SURFACE,
  referenceSize: REFERENCE_SIZE,
});
const templateContracts = installCombosTemplateContracts({
  profile: SURFACE,
  surfaceTemplate: surfaceTemplate.api,
});

let game: GameManager | null = null;

function showBootError(): void {
  const boot = document.getElementById('boot-loading');
  if (!boot) return;
  boot.classList.add('error');
  const text = boot.querySelector('.boot-text');
  if (text) text.textContent = t('星球没能生成。请确认浏览器支持 WebGL，然后刷新页面重试。');
}

const startup = startGamePhases({
  // The first scene is procedural; only the bundled text font and the texts of
  // the player's language must be ready before the first 3D text is drawn.
  critical: [loadFonts, initI18n],
  initializeInteractiveScene: async (signal) => {
    game = new GameManager({
      root: surfaceTemplate.api.root,
      surface: surfaceTemplate.api,
      gameplay: templateContracts.gameplay,
    });
    await game.init(signal);
  },
  reportPlayable: reportGameReadyAfterFirstInteractivePaint,
  // The painted skylines on the horizon load once the game is playable, then the carriage of a new journey's prelude
  // (a saved journey continues in its memory: the train loads only if a new one is begun); between them the planet's
  // own growth (the towers, the viaduct) on the land between the turns of the road.
  // The journal's handwriting and paper come first (a pause should open at once), with the memories in miniature on
  // the title screen's planet (V19); then the skylines.
  deferred: [async () => { await game?.preloadUi(); }, async () => { await game?.miniature.prepare(); }, async () => { await game?.horizon.prepare(); }, async () => { await game?.development.prepare(); }, async () => { if (game?.preludeLikely) await game.prelude.prepare(); }],
});
void startup.ready.catch((error) => {
  console.error('Game startup failed', error);
  templateContracts.gameplay.reportState({ phase: 'error' });
  showBootError();
});

if (import.meta.hot) {
  import.meta.hot.dispose(() => {
    startup.dispose();
    game?.dispose();
    templateContracts.dispose();
    surfaceTemplate.dispose();
  });
}
