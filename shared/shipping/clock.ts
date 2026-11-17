export interface TimerApi<Id = unknown> {
  setInterval: (callback: () => void, ms: number) => Id;
  clearInterval: (id: Id) => void;
}

/**
 * Calls `onTick(Date.now())` every `ms` while `isAlive()` holds, and stops itself the first tick it doesn't.
 *
 * Why: checkout runs extension code inside `with (realmGlobal)`. When the host tears a realm down (the
 * shipping step re-mounts after an address change), it sets every realm global — `shopify`, `setInterval`,
 * `clearInterval` — to `undefined`. An interval that outlives that re-renders into a dead realm and throws
 * "Cannot read properties of undefined (reading 'i18n')" on every tick. So the timer functions are captured
 * up front, and liveness is checked before each tick.
 *
 * Returns the stop function (for a `useEffect` cleanup).
 */
export function startClock<Id>(
  onTick: (now: number) => void,
  ms: number,
  isAlive: () => boolean,
  timers: TimerApi<Id>,
): () => void {
  const {setInterval: set, clearInterval: clear} = timers;
  let stopped = false;
  const stop = () => {
    if (stopped) return;
    stopped = true;
    clear(id);
  };
  const id = set(() => {
    if (!isAlive()) return stop();
    onTick(Date.now());
  }, ms);
  return stop;
}
