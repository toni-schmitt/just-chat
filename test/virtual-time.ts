import { type TestContext } from 'node:test';

// Lets the code under test wait without the test waiting. The clock is virtual
// and moves on whenever the code under test has nothing left to do. A test that
// waits for something that never happens is ended by the test runner's timeout.
export function virtualTime(t: TestContext): void {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: Date.now() });
  let next: NodeJS.Immediate | undefined;
  const advance = (): void => {
    t.mock.timers.tick(20);
    next = setImmediate(advance);
  };
  next = setImmediate(advance);
  t.after(() => {
    clearImmediate(next);
  });
}
