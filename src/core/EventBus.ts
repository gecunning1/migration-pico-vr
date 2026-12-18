export type Listener<T> = (payload: T) => void;

/** Minimal typed pub/sub used to decouple systems. */
export class EventBus<Events extends object> {
  private readonly listeners = new Map<keyof Events, Set<Listener<never>>>();

  on<K extends keyof Events>(type: K, listener: Listener<Events[K]>): () => void {
    let set = this.listeners.get(type);
    if (!set) {
      set = new Set();
      this.listeners.set(type, set);
    }
    set.add(listener as Listener<never>);
    return () => set?.delete(listener as Listener<never>);
  }

  emit<K extends keyof Events>(type: K, payload: Events[K]): void {
    const set = this.listeners.get(type);
    if (!set) return;
    for (const listener of [...set]) {
      try {
        (listener as Listener<Events[K]>)(payload);
      } catch (error) {
        console.error(`[EventBus] listener for ${String(type)} failed`, error);
      }
    }
  }

  clear(): void {
    this.listeners.clear();
  }
}

export type NodeState = 'idle' | 'active' | 'interacting' | 'reveal' | 'data' | 'complete' | 'passed';

export interface GameEvents {
  'node:enter': { id: string };
  'node:state': { id: string; state: NodeState };
  'node:complete': { id: string };
  'node:passed': { id: string };
  /** The scene is changing: a word to look about, and where (V18). */
  'node:look': { id: string; text: string; look: number[] | null; tour: number[][] | null; bottom: boolean };
  'interaction:step': { nodeId: string; cycle: number; step: number };
  'interaction:cycle': { nodeId: string; cycle: number; cycles: number };
  'data:start': { nodeId: string };
  'data:stage': { nodeId: string; index: number; type: string };
  'data:end': { nodeId: string };
  'text:shown': { id: string };
  'player:blocked': { reason: 'backtrack' | 'gate' };
  'journey:end': Record<string, never>;
  'config:changed': { scope: 'world' | 'node' | 'statistics' | 'assets' | 'all'; nodeId?: string };
}
