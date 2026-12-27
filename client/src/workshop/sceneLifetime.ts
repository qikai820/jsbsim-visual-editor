import type { Scene, WebGLRenderer } from 'three';
import type { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';

export function watchSize(signal: AbortSignal, element: HTMLElement, resize: () => void) {
  const observer = new ResizeObserver(resize);
  observer.observe(element);
  signal.addEventListener('abort', () => observer.disconnect(), { once: true });
}

// The document survives project changes. Release the old GPU context as soon
// as the scene is detached, including when switching during a demo.
export function ownScene(signal: AbortSignal, renderer: WebGLRenderer, controls: OrbitControls, scene: Scene) {
  signal.addEventListener('abort', () => {
    controls.dispose();
    scene.environment?.dispose();
    renderer.dispose();
    renderer.forceContextLoss();
    renderer.domElement.remove();
  }, { once: true });
}
