import {afterEach, beforeEach, describe, expect, test, vi} from 'vitest';
import {startClock, type TimerApi} from './clock';

describe('startClock', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  const realTimers = (): TimerApi<ReturnType<typeof setInterval>> => ({
    setInterval: (callback, ms) => setInterval(callback, ms),
    clearInterval: (id) => clearInterval(id),
  });

  test('ticks every interval while the realm is alive', () => {
    const onTick = vi.fn();
    startClock(onTick, 30000, () => true, realTimers());
    vi.advanceTimersByTime(90000);
    expect(onTick).toHaveBeenCalledTimes(3);
  });

  test('stops on the first tick after the realm is torn down, and never ticks again', () => {
    let alive = true;
    const onTick = vi.fn();
    const timers = realTimers();
    const clear = vi.spyOn(timers, 'clearInterval');
    startClock(onTick, 30000, () => alive, timers);

    vi.advanceTimersByTime(30000);
    alive = false;
    vi.advanceTimersByTime(120000);

    expect(onTick).toHaveBeenCalledTimes(1);
    expect(clear).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
  });

  test('uses the timer functions captured at start, even if the globals are wiped later', () => {
    // The host sets the realm's clearInterval to undefined on teardown; the clock must not look it up again.
    let alive = true;
    const onTick = vi.fn();
    const timers = realTimers();
    startClock(onTick, 1000, () => alive, timers);
    (timers as Partial<TimerApi<ReturnType<typeof setInterval>>>).clearInterval = undefined;
    alive = false;
    expect(() => vi.advanceTimersByTime(1000)).not.toThrow();
    expect(vi.getTimerCount()).toBe(0);
  });

  test('the returned stop function clears the interval once (useEffect cleanup)', () => {
    const onTick = vi.fn();
    const timers = realTimers();
    const clear = vi.spyOn(timers, 'clearInterval');
    const stop = startClock(onTick, 1000, () => true, timers);
    stop();
    stop();
    vi.advanceTimersByTime(5000);
    expect(onTick).not.toHaveBeenCalled();
    expect(clear).toHaveBeenCalledTimes(1);
  });
});
