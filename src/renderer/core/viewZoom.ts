/**
 * Two-finger pinch (and Ctrl+wheel) zoom shared by the file views. Chromium reports a touchpad pinch as a wheel event
 * with `ctrlKey` set, so the same code serves the pinch gesture, Ctrl+wheel and a Ctrl+two-finger scroll. A view calls
 * `bind` with its own element and applies the returned factor to its content only; the window and the application
 * chrome are never scaled (that stays in the View > Zoom menu).
 */
(() => {
  const MIN_ZOOM = 0.4;
  const MAX_ZOOM = 5;
  /** Smallest |deltaY| (in pixels) treated as one notch of a physical wheel instead of a smooth pinch step. */
  const NOTCH_DELTA = 50;
  const NOTCH_FACTOR = 1.1;
  const PINCH_SENSITIVITY = 0.01;
  /** Largest pinch step taken from one event, so a burst of events cannot jump the zoom. */
  const MAX_PINCH_DELTA = 40;
  const LINE_PX = 16;
  const PAGE_PX = 400;

  /** True for the wheel events that mean "zoom": a pinch or Ctrl held down, never a plain scroll. */
  function isZoomWheel(event: WheelEvent): boolean {
    return event.ctrlKey && !event.shiftKey && !event.altKey;
  }

  /** Keeps a zoom value inside the supported range. */
  function clampZoom(zoom: number): number {
    return Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, zoom));
  }

  /**
   * Turns one zoom wheel event into a multiplier (above 1 zooms in, below 1 zooms out). A physical wheel notch gives
   * a fixed step, a touchpad pinch a small continuous one.
   */
  function wheelFactor(event: WheelEvent): number {
    const unit = event.deltaMode === 1 ? LINE_PX : event.deltaMode === 2 ? PAGE_PX : 1;
    const delta = event.deltaY * unit;
    if (delta === 0) {
      return 1;
    }
    if (Math.abs(delta) >= NOTCH_DELTA) {
      return delta < 0 ? NOTCH_FACTOR : 1 / NOTCH_FACTOR;
    }
    const limited = Math.max(-MAX_PINCH_DELTA, Math.min(MAX_PINCH_DELTA, delta));
    return Math.exp(-limited * PINCH_SENSITIVITY);
  }

  /**
   * Calls `onZoom(factor, event)` for every zoom wheel event over `target` and stops the event from scrolling or
   * zooming anything else. Returns a function that removes the listener.
   */
  function bind(target: HTMLElement, onZoom: (factor: number, event: WheelEvent) => void): () => void {
    const listener = (event: WheelEvent): void => {
      if (!isZoomWheel(event)) {
        return;
      }
      event.preventDefault();
      event.stopPropagation();
      const factor = wheelFactor(event);
      if (factor !== 1) {
        onZoom(factor, event);
      }
    };
    target.addEventListener('wheel', listener, { passive: false, capture: true });
    return () => target.removeEventListener('wheel', listener, { capture: true });
  }

  window.CodePadViewZoom = Object.freeze({ MIN_ZOOM, MAX_ZOOM, isZoomWheel, clampZoom, wheelFactor, bind });
})();
