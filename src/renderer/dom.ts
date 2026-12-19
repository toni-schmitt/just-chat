// Repeated provider snapshots often leave the visible UI unchanged. Preserve
// existing nodes, text selections and accessibility announcements in that case.
export function setText(element: Element, value: string): void {
  if (element.textContent !== value) element.textContent = value;
}

export function setAttribute(element: Element, name: string, value: string): void {
  if (element.getAttribute(name) !== value) element.setAttribute(name, value);
}
