import { type JustChatBridge } from '../shared/ipc.ts';

declare global {
  interface Window {
    readonly justChat: JustChatBridge;
  }

  interface WebviewNavigationEvent extends Event {
    readonly isMainFrame: boolean;
  }

  interface WebviewElement extends HTMLElement {
    addEventListener(
      type: 'did-start-navigation',
      listener: (event: WebviewNavigationEvent) => void,
    ): void;
    addEventListener(
      type: string,
      listener: EventListenerOrEventListenerObject,
      options?: boolean | AddEventListenerOptions,
    ): void;
  }

  interface HTMLElementTagNameMap {
    webview: WebviewElement;
  }
}
