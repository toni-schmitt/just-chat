export interface StepLog {
  // Ends the step in progress and begins the next.
  readonly start: (name: string) => void;
  readonly end: (failed: boolean) => void;
}

// Prints each part of the smoke run as it ends, with its duration, so a failure
// names what was being checked and a slow part is visible in the log. A part
// that is still running after a minute is named too, so a run that hangs says where.
export function createStepLog(print: (line: string) => void): StepLog {
  const began = Date.now();
  const finished: { readonly name: string; readonly seconds: number }[] = [];
  let current: { readonly name: string; readonly at: number } | undefined;
  const seconds = (value: number): string => `${value.toFixed(1).padStart(6)}s`;
  const watch = setInterval(() => {
    if (!current) return;
    const running = (Date.now() - current.at) / 1000;
    if (running >= 60) print(`… ${seconds(running)}  still in: ${current.name}`);
  }, 60_000);
  watch.unref();
  const close = (failed: boolean): void => {
    if (!current) return;
    const step = { name: current.name, seconds: (Date.now() - current.at) / 1000 };
    finished.push(step);
    print(`${failed ? '✖' : '✔'} ${seconds(step.seconds)}  ${step.name}`);
    current = undefined;
  };
  return {
    start(name) {
      close(false);
      current = { name, at: Date.now() };
    },
    end(failed) {
      clearInterval(watch);
      const last = current?.name;
      close(failed);
      print(`${String(finished.length)} steps in ${seconds((Date.now() - began) / 1000).trim()}`);
      const slowest = [...finished].sort((a, b) => b.seconds - a.seconds).slice(0, 10);
      for (const step of slowest) print(`  ${seconds(step.seconds)}  ${step.name}`);
      if (failed && last) print(`Failed in: ${last}`);
    },
  };
}
