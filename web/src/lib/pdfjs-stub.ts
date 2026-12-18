// Local stand-in for `pdfjs-dist`, wired through the `pdfjs-dist` alias in vite.config.ts and
// tsconfig.json. Command Inbox does not draw PDF first pages: the real library adds a chunk above
// the 500 kB limit and loads its worker from a third-party CDN. FileThumbnail catches the
// rejection below and shows its document glyph, and the file still uploads as an attachment.

interface PdfViewport {
  width: number;
  height: number;
}

interface PdfPage {
  getViewport(options: { scale: number }): PdfViewport;
  render(options: { canvas: HTMLCanvasElement; viewport: PdfViewport }): { promise: Promise<void> };
}

interface PdfDocument {
  getPage(pageNumber: number): Promise<PdfPage>;
}

export const version = 'stub';

// A non-empty value, so the caller never points the worker at a CDN.
export const GlobalWorkerOptions = { workerSrc: 'disabled' };

export function getDocument(_source: { data: ArrayBuffer | Uint8Array }): { promise: Promise<PdfDocument> } {
  return { promise: Promise.reject(new Error('PDF preview is not bundled')) };
}
