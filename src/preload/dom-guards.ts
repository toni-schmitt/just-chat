// Cross-realm DOM type guards that work identically in Chromium, iframes, and linkedom.

function isNode(value: unknown): value is Node {
  return (
    typeof value === 'object' &&
    value !== null &&
    'nodeType' in value &&
    typeof value.nodeType === 'number'
  );
}

export function isElement(value: unknown): value is Element {
  return isNode(value) && value.nodeType === 1;
}

export function isTextNode(value: unknown): value is Text {
  return isNode(value) && value.nodeType === 3;
}

export function isHTMLElement(node: Element): node is HTMLElement {
  return 'style' in node && 'innerText' in node;
}

export function isHTMLInputElement(node: Element): node is HTMLInputElement {
  return node.localName === 'input';
}

export function isHTMLTextAreaElement(node: Element): node is HTMLTextAreaElement {
  return node.localName === 'textarea';
}

export function isHTMLSelectElement(node: Element): node is HTMLSelectElement {
  return node.localName === 'select';
}

function isHTMLButtonElement(node: Element): node is HTMLButtonElement {
  return node.localName === 'button';
}

export function isHTMLAnchorElement(node: Element): node is HTMLAnchorElement {
  return node.localName === 'a';
}

export function anchorDestination(node: HTMLAnchorElement): string | undefined {
  const raw = node.getAttribute('href')?.trim();
  // Some provider buttons have a placeholder href and handle the click themselves.
  if (node.matches('[role="button"]') && /^(?:#|javascript:void\(0\);?)$/i.test(raw ?? '')) {
    return undefined;
  }
  return node.href || raw;
}

export function isHTMLIFrameElement(node: Element): node is HTMLIFrameElement {
  return node.localName === 'iframe';
}

export function isHTMLCanvasElement(node: Element): node is HTMLCanvasElement {
  return node.localName === 'canvas';
}

export function isHTMLImageElement(node: Element): node is HTMLImageElement {
  return node.localName === 'img';
}

export function isHTMLOptionElement(node: Element): node is HTMLOptionElement {
  return node.localName === 'option';
}

export function isHTMLLabelElement(node: Element): node is HTMLLabelElement {
  return node.localName === 'label';
}

export function isHTMLSlotElement(node: Element): node is HTMLSlotElement {
  return node.localName === 'slot';
}

export function isHTMLDialogElement(node: Element): node is HTMLDialogElement {
  return node.localName === 'dialog';
}

export function isDisabledElement(node: Element): boolean {
  return (
    (isHTMLButtonElement(node) ||
      isHTMLInputElement(node) ||
      isHTMLSelectElement(node) ||
      isHTMLTextAreaElement(node) ||
      isHTMLOptionElement(node)) &&
    node.disabled
  );
}

export function getElementTitle(node: Element): string {
  return node.getAttribute('title') ?? '';
}

export function getElementInnerText(node: Element): string {
  if ('innerText' in node && typeof node.innerText === 'string') return node.innerText;
  return node.textContent;
}

export function hasCheckVisibility(node: Element): node is Element & {
  checkVisibility(options?: { visibilityProperty?: boolean; opacityProperty?: boolean }): boolean;
} {
  return 'checkVisibility' in node && typeof node.checkVisibility === 'function';
}

interface ClickableElement {
  click(): void;
}

function isClickableElement(node: Element): node is Element & ClickableElement {
  return 'click' in node && typeof node.click === 'function';
}

export function tryClickElement(node: Element): boolean {
  if (!isClickableElement(node)) return false;
  node.click();
  return true;
}

interface FocusableElement {
  focus(options?: FocusOptions): void;
}

function isFocusableElement(node: Element): node is Element & FocusableElement {
  return 'focus' in node && typeof node.focus === 'function';
}

export function tryFocusElement(node: Element, options?: FocusOptions): void {
  if (isFocusableElement(node)) node.focus(options);
}

interface PopoverElement {
  showPopover(): void;
  hidePopover(): void;
}

function isShowPopoverElement(
  node: Element,
): node is Element & Pick<PopoverElement, 'showPopover'> {
  return 'showPopover' in node && typeof node.showPopover === 'function';
}

function isHidePopoverElement(
  node: Element,
): node is Element & Pick<PopoverElement, 'hidePopover'> {
  return 'hidePopover' in node && typeof node.hidePopover === 'function';
}

export function tryShowPopover(node: Element): void {
  if (isShowPopoverElement(node)) node.showPopover();
}

export function tryHidePopover(node: Element): void {
  if (isHidePopoverElement(node)) node.hidePopover();
}

interface InsertTextCommandDocument {
  execCommand(commandId: 'insertText' | 'delete', showUI: boolean, value: string): boolean;
}

function isInsertTextCommandDocument(value: unknown): value is InsertTextCommandDocument {
  return (
    typeof value === 'object' &&
    value !== null &&
    'execCommand' in value &&
    typeof value.execCommand === 'function'
  );
}

export function tryInsertTextCommand(doc: unknown, value: string): boolean {
  if (!isInsertTextCommandDocument(doc)) return false;
  // Deleting the selection leaves the empty editor ready for the next insert.
  return doc.execCommand(value ? 'insertText' : 'delete', false, value);
}

export function getFirstSelectedOption(selectEl: unknown): HTMLOptionElement | undefined {
  if (typeof selectEl !== 'object' || selectEl === null || !('selectedOptions' in selectEl)) {
    return undefined;
  }
  const selected = selectEl.selectedOptions;
  if (typeof selected !== 'object' || selected === null || !('0' in selected)) {
    return undefined;
  }
  const first = selected[0];
  return isElement(first) && isHTMLOptionElement(first) ? first : undefined;
}
