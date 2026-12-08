import type { BallApi } from '../shared/types.ts';

declare global {
  interface Window {
    ballApi: BallApi;
  }
}

export {};
