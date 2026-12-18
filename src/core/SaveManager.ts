export type SaveReason = 'pre-entry' | 'complete' | 'passed' | 'checkpoint' | 'pause' | 'menu';

export interface SaveData {
  version: 2;
  contentVersion: number;
  /** Backtrack floor: the player can never walk behind this. */
  checkpointS: number;
  /** Safe resume position on the road centre (never inside a transformed object). */
  resumeS: number;
  maxS: number;
  completed: string[];
  currentNode: string | null;
  /** Short label for the continue button (e.g. “1998 · 一张通知书”). */
  label?: string;
  reason: SaveReason;
  /** Lessons of the opening already done in this journey (TutorialGuide). */
  tutorial?: string[];
  savedAt: number;
}

const KEY = 'life-planet.save.v2';
const LEGACY_KEY = 'life-planet.save.v1';

/**
 * Autosave to localStorage. Saves are checkpoints written before a memory is
 * entered, after it is completed and when it is passed; resuming always
 * restarts from a safe road position and never re-opens completed areas.
 */
export class SaveManager {
  private lastWrite = 0;
  /** Last successful write (debug panel). */
  lastSaved: SaveData | null = null;

  load(contentVersion: number): SaveData | null {
    try {
      const raw = window.localStorage.getItem(KEY);
      if (!raw) return null;
      const data = JSON.parse(raw) as SaveData;
      if (data.version !== 2 || data.contentVersion !== contentVersion || typeof data.resumeS !== 'number' || typeof data.checkpointS !== 'number') return null;
      return data;
    } catch {
      return null;
    }
  }

  save(data: Omit<SaveData, 'version' | 'savedAt'>, force = false): boolean {
    const now = performance.now();
    if (!force && now - this.lastWrite < 1500) return false;
    this.lastWrite = now;
    try {
      const full: SaveData = { ...data, version: 2, savedAt: Date.now() };
      window.localStorage.setItem(KEY, JSON.stringify(full));
      window.localStorage.removeItem(LEGACY_KEY);
      this.lastSaved = full;
      return true;
    } catch {
      return false;
    }
  }

  clear(): void {
    try {
      window.localStorage.removeItem(KEY);
      window.localStorage.removeItem(LEGACY_KEY);
    } catch {
      /* storage unavailable */
    }
    this.lastSaved = null;
  }
}
