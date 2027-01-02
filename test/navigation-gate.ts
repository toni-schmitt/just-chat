// A page load that the smoke run starts and finishes itself. The fixture
// server waits here for any address with `hold`, so a check that needs a page
// to stay loading does not have to beat a timer.
let open = false;
const waiting: (() => void)[] = [];

export function navigationHeld(): boolean {
  return waiting.length > 0;
}

export function heldNavigation(): Promise<void> {
  if (open) return Promise.resolve();
  return new Promise(resolve => {
    waiting.push(resolve);
  });
}

export function holdNavigations(): void {
  open = false;
}

export function releaseNavigations(): void {
  open = true;
  for (const resolve of waiting.splice(0)) resolve();
}
