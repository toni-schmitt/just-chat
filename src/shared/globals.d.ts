// Standard WHATWG URL global available in both Node.js 22+ and Chromium/Electron runtimes.
interface URL {
  readonly href: string;
  readonly origin: string;
  readonly protocol: string;
  readonly username: string;
  readonly password: string;
  readonly hostname: string;
  readonly port: string;
  readonly pathname: string;
  readonly search: string;
  readonly searchParams: { get(name: string): string | null };
  readonly hash: string;
}

declare const URL: {
  new (url: string, base?: string): URL;
  parse(url: string, base?: string): URL | null;
};
