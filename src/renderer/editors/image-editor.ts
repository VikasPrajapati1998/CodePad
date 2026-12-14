/*
 * Image viewer for CodePad (kind 'image'): png, jpg, jpeg, gif, webp, bmp, ico, svg, avif.
 *
 * Contract: registers with window.CodePadEditors; create() receives bytes and returns a View. This module never calls
 * IPC: bytes in, nothing out (the view is read-only, never dirty and has nothing to save).
 *
 * The bytes become a data: URL shown by an <img> (the CSP allows img-src data:, not blob:). An SVG is shown the same
 * way, so its scripts never run and it is never inlined into the page. Fit-to-window, zoom buttons, wheel zoom around
 * the pointer, drag to pan and keyboard zoom (+ - 0 F) work on the scaled image inside a scrolling stage.
 */
(() => {
  const registry = window.CodePadEditors;

  const MIME_BY_EXTENSION: Record<string, string> = {
    '.png': 'image/png',
    '.jpg': 'image/jpeg',
    '.jpeg': 'image/jpeg',
    '.gif': 'image/gif',
    '.webp': 'image/webp',
    '.bmp': 'image/bmp',
    '.ico': 'image/x-icon',
    '.svg': 'image/svg+xml',
    '.avif': 'image/avif',
  };
  const MIN_SCALE = 0.02;
  const MAX_SCALE = 32;
  const BUTTON_STEP = 1.25;
  const WHEEL_STEP = 1.1;
  /** Size assumed for a vector image that declares none. */
  const FALLBACK_SIZE = 300;

  const clamp = (value: number, min: number, max: number): number => Math.min(Math.max(value, min), max);

  function extensionOf(name: string): string {
    const dot = name.lastIndexOf('.');
    return dot > 0 ? name.slice(dot).toLowerCase() : '';
  }

  function formatBytes(size: number): string {
    if (size < 1024) {
      return `${size} B`;
    }
    if (size < 1024 * 1024) {
      return `${(size / 1024).toFixed(1)} KB`;
    }
    return `${(size / (1024 * 1024)).toFixed(1)} MB`;
  }

  function button(label: string, title: string, onClick: () => void): HTMLButtonElement {
    const element = document.createElement('button');
    element.type = 'button';
    element.className = 'cp-image-btn';
    element.textContent = label;
    element.title = title;
    element.addEventListener('click', onClick);
    return element;
  }

  /** Loads the data URL into an <img>; rejects when the bytes are not a decodable image. */
  function loadImage(url: string, fileName: string): Promise<HTMLImageElement> {
    return new Promise((resolve, reject) => {
      const image = document.createElement('img');
      image.className = 'cp-image-img';
      image.alt = fileName;
      image.draggable = false;
      image.addEventListener('load', () => resolve(image), { once: true });
      image.addEventListener('error', () => reject(new Error(`"${fileName}" is not a valid image or uses an unsupported format.`)), {
        once: true,
      });
      image.src = url;
    });
  }

  async function create(options: CodePadViewOptions): Promise<CodePadEditorView> {
    const { container, bytes, fileName, filePath, callbacks } = options;
    const mime = MIME_BY_EXTENSION[extensionOf(filePath ?? fileName)];
    if (!bytes || mime === undefined) {
      throw new Error(`"${fileName}" cannot be shown: it is not an image file.`);
    }
    const url = `data:${mime};base64,${registry.util.bytesToBase64(bytes)}`;
    const image = await loadImage(url, fileName);
    const naturalWidth = image.naturalWidth > 0 ? image.naturalWidth : FALLBACK_SIZE;
    const naturalHeight = image.naturalHeight > 0 ? image.naturalHeight : FALLBACK_SIZE;
    const sizeKnown = image.naturalWidth > 0 && image.naturalHeight > 0;

    let fitMode = true;
    let scale = 1;
    let disposed = false;

    const root = document.createElement('div');
    root.className = 'cp-image';
    root.tabIndex = 0;

    const toolbar = document.createElement('div');
    toolbar.className = 'cp-image-toolbar';
    const label = document.createElement('span');
    label.className = 'cp-image-label';
    const info = document.createElement('span');
    info.className = 'cp-image-info';
    const details = `${sizeKnown ? `${naturalWidth} x ${naturalHeight} px` : 'size not declared'} - ${formatBytes(bytes.length)}`;
    info.textContent = details;

    const stage = document.createElement('div');
    stage.className = 'cp-image-stage';
    stage.appendChild(image);

    const fitScale = (): number => {
      const width = stage.clientWidth;
      const height = stage.clientHeight;
      if (width <= 0 || height <= 0) {
        return scale;
      }
      return clamp(Math.min(1, width / naturalWidth, height / naturalHeight), MIN_SCALE, MAX_SCALE);
    };

    const apply = (notify = true): void => {
      if (fitMode) {
        scale = fitScale();
      }
      image.style.width = `${Math.max(1, Math.round(naturalWidth * scale))}px`;
      image.style.height = `${Math.max(1, Math.round(naturalHeight * scale))}px`;
      stage.classList.toggle('cp-image-fit', fitMode);
      label.textContent = `${Math.round(scale * 100)}%`;
      if (notify) {
        callbacks.onChange();
      }
    };

    /** Sets the scale and keeps the image point at (originX, originY) of the stage under that position. */
    const zoomTo = (next: number, originX: number, originY: number): void => {
      const target = clamp(next, MIN_SCALE, MAX_SCALE);
      const before = scale;
      const imageX = (stage.scrollLeft + originX - image.offsetLeft) / before;
      const imageY = (stage.scrollTop + originY - image.offsetTop) / before;
      fitMode = false;
      scale = target;
      apply();
      stage.scrollLeft = image.offsetLeft + imageX * target - originX;
      stage.scrollTop = image.offsetTop + imageY * target - originY;
    };
    const zoomCentered = (factor: number): void => zoomTo(scale * factor, stage.clientWidth / 2, stage.clientHeight / 2);
    const fit = (): void => {
      fitMode = true;
      apply();
      stage.scrollLeft = 0;
      stage.scrollTop = 0;
    };
    const actualSize = (): void => zoomTo(1, stage.clientWidth / 2, stage.clientHeight / 2);

    toolbar.append(
      button('Fit', 'Fit to window (F)', fit),
      button('-', 'Zoom out (-)', () => zoomCentered(1 / BUTTON_STEP)),
      label,
      button('+', 'Zoom in (+)', () => zoomCentered(BUTTON_STEP)),
      button('100%', 'Actual size (0)', actualSize),
      info,
    );

    stage.addEventListener(
      'wheel',
      (event) => {
        event.preventDefault();
        const rect = stage.getBoundingClientRect();
        const factor = event.deltaY < 0 ? WHEEL_STEP : 1 / WHEEL_STEP;
        zoomTo(scale * factor, event.clientX - rect.left, event.clientY - rect.top);
      },
      { passive: false },
    );

    let drag: { id: number; x: number; y: number; left: number; top: number } | null = null;
    stage.addEventListener('pointerdown', (event) => {
      if (event.button !== 0) {
        return;
      }
      drag = { id: event.pointerId, x: event.clientX, y: event.clientY, left: stage.scrollLeft, top: stage.scrollTop };
      stage.setPointerCapture(event.pointerId);
      stage.classList.add('cp-image-dragging');
      root.focus({ preventScroll: true });
    });
    stage.addEventListener('pointermove', (event) => {
      if (drag && drag.id === event.pointerId) {
        stage.scrollLeft = drag.left - (event.clientX - drag.x);
        stage.scrollTop = drag.top - (event.clientY - drag.y);
      }
    });
    const endDrag = (event: PointerEvent): void => {
      if (drag && drag.id === event.pointerId) {
        drag = null;
        stage.classList.remove('cp-image-dragging');
      }
    };
    stage.addEventListener('pointerup', endDrag);
    stage.addEventListener('pointercancel', endDrag);
    stage.addEventListener('dblclick', () => (fitMode ? actualSize() : fit()));

    root.addEventListener('keydown', (event) => {
      if (event.ctrlKey || event.metaKey || event.altKey) {
        return;
      }
      if (event.key === '+' || event.key === '=') {
        zoomCentered(BUTTON_STEP);
      } else if (event.key === '-') {
        zoomCentered(1 / BUTTON_STEP);
      } else if (event.key === '0') {
        actualSize();
      } else if (event.key === 'f' || event.key === 'F') {
        fit();
      } else {
        return;
      }
      event.preventDefault();
    });

    root.append(toolbar, stage);
    container.appendChild(root);

    // The stage has no size until the host is visible; layout() refits then and on every resize.
    apply(false);

    const view: CodePadEditorView = {
      kind: 'image',
      readOnly: true,
      saveMode: 'saveAs',
      saveFilters: [],
      defaultSaveName: fileName,
      getBytes(): Promise<Uint8Array> {
        return Promise.reject(new Error('Images are view-only.'));
      },
      isDirty: () => false,
      markSaved(): void {
        // Nothing to save.
      },
      getSessionState: () => Promise.resolve(null),
      getStatusText: () => `${details} - ${Math.round(scale * 100)}%`,
      layout(): void {
        if (!disposed && fitMode) {
          apply(false);
        }
      },
      focus(): void {
        root.focus({ preventScroll: true });
      },
      dispose(): void {
        disposed = true;
        image.removeAttribute('src');
        root.remove();
      },
    };
    return view;
  }

  registry.register('image', { extensions: Object.keys(MIME_BY_EXTENSION), create });
})();
