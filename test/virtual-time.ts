import { type TestContext } from 'node:test';

// Lets code under test wait without the test waiting. Timers and Date.now()
// advance together, 20 ms on each turn of the event loop, so polling loops and
// deadlines run in the same order as in real time and finish at once.
export function virtualTime(t: TestContext): void {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: Date.now() });
  let running = true;
  const advance = (): void => {
    if (!running) return;
    t.mock.timers.tick(20);
    setImmediate(advance);
  };
  setImmediate(advance);
  t.after(() => {
    running = false;
  });
}
