// Chromium remembers the last clicked control. Give the next native Tab a
// starting point without adding a permanent stop or moving the viewport.
export function startTabAt(element: HTMLElement): void {
  const temporary = !element.hasAttribute('tabindex');
  if (temporary) element.tabIndex = -1;
  element.focus({ preventScroll: true });
  if (temporary) element.removeAttribute('tabindex');
}

export function enterWidgetDocument(): void {
  if (document.hasFocus() && document.activeElement === document.body)
    startTabAt(document.documentElement);
}
