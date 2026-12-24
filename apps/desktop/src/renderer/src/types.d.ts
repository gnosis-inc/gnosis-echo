import type { EchoApi } from '../../preload/index.ts';

declare global {
  interface Window {
    echo: EchoApi;
  }
}
