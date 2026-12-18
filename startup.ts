/** Bounded startup phases. Readiness belongs to the game's real interactive
 * frame; download completion or the deferred queue can never promote it. */
export type StartupTask = (signal: AbortSignal) => Promise<void>;
export interface GameStartup {
  critical: readonly StartupTask[];
  initializeInteractiveScene: StartupTask;
  reportPlayable: (signal: AbortSignal) => void | Promise<void>;
  deferred?: readonly StartupTask[];
  onDeferredError?: (error: unknown) => void;
}

export function startGamePhases(options: GameStartup): { ready: Promise<void>; dispose: () => void } {
  const controller = new AbortController();
  const signal = controller.signal;
  const optionalFailure = (error: unknown) => { try { options.onDeferredError?.(error); } catch { /* Optional diagnostics cannot break gameplay. */ } };
  const check = () => { if (signal.aborted) throw new DOMException('Startup cancelled', 'AbortError'); };
  async function drain(tasks: readonly StartupTask[], deferred: boolean): Promise<void> {
    let cursor = 0;
    const worker = async () => {
      while (cursor < tasks.length) {
        check();
        if (deferred && typeof document !== 'undefined' && document.visibilityState === 'hidden') {
          await new Promise<void>((resolve, reject) => {
            const clear = () => { document.removeEventListener('visibilitychange', visible); signal.removeEventListener('abort', abort); };
            const visible = () => { if (document.visibilityState !== 'hidden') { clear(); resolve(); } };
            const abort = () => { clear(); reject(new DOMException('Startup cancelled', 'AbortError')); };
            document.addEventListener('visibilitychange', visible);
            signal.addEventListener('abort', abort, { once: true });
            if (signal.aborted) abort(); else visible();
          });
        }
        check();
        const task = tasks[cursor++];
        if (!task) return;
        try { await task(signal); }
        catch (error) {
          if (!deferred) { controller.abort(); throw error; }
          if (!signal.aborted) optionalFailure(error);
        }
      }
    };
    await Promise.all(Array.from({ length: Math.min(2, tasks.length) }, worker));
  }
  const ready = (async () => {
    await drain(options.critical, false);
    check();
    await options.initializeInteractiveScene(signal);
    // The reporter resolves only after the real interactive paint. Reuse the
    // template's existing two-frame handshake instead of adding another one.
    await options.reportPlayable(signal);
    check();
    // Rejections from optional work are explicitly observed. They never revoke
    // an already interactive scene, nor delay the ready promise.
    void drain(options.deferred ?? [], true).catch(error => {
      if (!signal.aborted) optionalFailure(error);
    });
  })().catch(error => { controller.abort(); throw error; });
  return { ready, dispose: () => controller.abort() };
}
