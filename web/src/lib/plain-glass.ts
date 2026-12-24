/**
 * Without a graphics card a browser draws WebGL with the processor, as over a remote desktop or in a
 * virtual machine. A button of glass then holds up the whole page. The glass parts have a plain look for
 * a browser that has no WebGL, so such a browser says here that it has none.
 */
const getContext = HTMLCanvasElement.prototype.getContext;

HTMLCanvasElement.prototype.getContext = function (this: HTMLCanvasElement, type: string, options?: object) {
  return getContext.call(this, type, type.startsWith('webgl') ? { ...options, failIfMajorPerformanceCaveat: true } : options);
} as typeof getContext;
