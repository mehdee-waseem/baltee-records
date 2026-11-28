import type { BalteeApi } from '../shared/types';

declare global {
  interface Window {
    baltee: BalteeApi;
  }

  // Chromium "insertable streams" (available in Electron, not yet in lib.dom).
  interface MediaStreamTrackProcessorLike {
    readonly readable: ReadableStream<VideoFrame>;
  }
  interface MediaStreamTrackGeneratorLike extends MediaStreamTrack {
    readonly writable: WritableStream<VideoFrame>;
  }
  var MediaStreamTrackProcessor: {
    new (init: { track: MediaStreamTrack; maxBufferSize?: number }): MediaStreamTrackProcessorLike;
  };
  var MediaStreamTrackGenerator: {
    new (init: { kind: 'video' }): MediaStreamTrackGeneratorLike;
  };
}

export {};
