import { Component, createContext, memo, Suspense, useContext, type ComponentProps, type ReactNode } from 'react';
import Markdown, { defaultUrlTransform, type Components, type ExtraProps } from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { numbersOf, settleMarks, sourceOf, type MarkNode } from '@dusk/shared/markdown';
import { markdownLimits, MAX_MARKDOWN_CHARS, pageSteps, TooMuchMarkdown } from '@dusk/shared/markdown-limits';
import { ChunkErrorBoundary } from '@/components/ChunkErrorBoundary';
import { InlineMediaSkeleton } from '@/components/LoadingSkeleton';
import { siteOf } from '@/lib/api';
import { createRetryableLazy } from '@/lib/chunk-recovery';
import { cn } from '@/lib/utils';
import { CodeFrame } from './CodeFrame';
import type CsvTableComponent from './CsvTable';
import type HtmlPreviewComponent from './HtmlPreview';
import { childElements, codeLanguage, hastText, isElement } from './hast';
import { ImageGallery, resolveImage, type RichImage } from './ImageCard';
import { MdTable, MdTbody, MdTd, MdTh, MdThead, MdTr } from './MdTable';
import { localPathFromUrl, remarkInOneDirection, remarkLocalMedia, type MdNode } from './remarkLocalMedia';
import { TABLE_FRAME } from './tableStyles';
import { fileNameOf, looksLikeHtmlDocument } from './text';

export const csvTableChunk = createRetryableLazy(() => import('./CsvTable'), {
  chunkName: 'CsvTable',
  importMetaUrl: import.meta.url,
});
export const htmlPreviewChunk = createRetryableLazy(() => import('./HtmlPreview'), {
  chunkName: 'HtmlPreview',
  importMetaUrl: import.meta.url,
});

const retryCsvTableChunk = (error: unknown) => {
  csvTableChunk.retry(error);
};

const retryHtmlPreviewChunk = (error: unknown) => {
  htmlPreviewChunk.retry(error);
};

function CsvTable(props: ComponentProps<typeof CsvTableComponent>) {
  const LazyCsvTable = csvTableChunk.getComponent();
  return <LazyCsvTable {...props} />;
}

function HtmlPreview(props: ComponentProps<typeof HtmlPreviewComponent>) {
  const LazyHtmlPreview = htmlPreviewChunk.getComponent();
  return <LazyHtmlPreview {...props} />;
}

/** The machine that has the files a message names, or null when they are on this computer, which can show them. */
export const FilesOn = createContext<string | null>(null);

/**
 * Set around words that ask a person to sign in. They stay words: a page or a table in them shows as its text, and a file
 * as its path. Each link says whose page it opens, whatever its own words are.
 */
export const PlainWords = createContext(false);

/**
 * Which addresses survive, and in what form. Web and mail links pass as written. A local
 * absolute path (or a `file://` address to one) comes out as the plain path, decoded from the
 * percent-encoded form Markdown gives an address: the media route decides what it will serve.
 * Everything else (`javascript:`, `data:`, unknown schemes) is dropped by the default rule.
 */
function urlTransform(url: string): string {
  const local = localPathFromUrl(url);
  if (local) return local;
  if (url.startsWith('/') && !url.startsWith('//')) {
    try {
      return decodeURI(url);
    } catch {
      return url;
    }
  }
  return defaultUrlTransform(url);
}

function RawPreviewFallback({ content, kind }: { content: string; kind: string }) {
  return (
    <pre
      data-chunk-raw-fallback={kind}
      className="max-h-80 overflow-auto rounded-lg border border-[var(--hairline)] bg-[var(--surface)] p-2.5 font-mono text-[12px] leading-[18px] text-[var(--ink)]"
    >
      <code>{content}</code>
    </pre>
  );
}

/** A fenced block: a table for CSV, a preview for HTML, the code frame for everything else. */
function Pre({ node }: ComponentProps<'pre'> & ExtraProps) {
  const isPlain = useContext(PlainWords);
  const codeElement = node ? childElements(node, 'code')[0] : undefined;
  const code = (codeElement ? hastText(codeElement) : node ? hastText(node) : '').replace(/\n$/, '');
  const lang = codeLanguage(codeElement);

  if (isPlain) return <CodeFrame code={code} lang={lang} />;
  if (lang === 'csv' || lang === 'tsv') {
    const rawFallback = <RawPreviewFallback content={code} kind={lang} />;
    return (
      <ChunkErrorBoundary
        inline
        inFlow
        label="table preview"
        resetKey={`csv:${lang}:${code.length}`}
        fallback={rawFallback}
        onRetry={retryCsvTableChunk}
      >
        <Suspense fallback={<CodeFrame code={code} lang={lang} />}>
          <CsvTable text={code} lang={lang} />
        </Suspense>
      </ChunkErrorBoundary>
    );
  }
  if (lang === 'html' || lang === 'htm' || lang === 'xhtml' || (!lang && looksLikeHtmlDocument(code))) {
    const rawFallback = <RawPreviewFallback content={code} kind="html" />;
    return (
      <ChunkErrorBoundary
        inline
        inFlow
        label="HTML preview"
        resetKey={`html:${code.length}`}
        fallback={rawFallback}
        onRetry={retryHtmlPreviewChunk}
      >
        <Suspense fallback={<CodeFrame code={code} lang="html" />}>
          <HtmlPreview code={code} />
        </Suspense>
      </ChunkErrorBoundary>
    );
  }
  return <CodeFrame code={code} lang={lang} />;
}

/** A local table or page the message pointed at, shown in place. Any other kind is its path. */
function LocalFileCard({ path, kind }: { path: string; kind: string }) {
  const label = fileNameOf(path);
  if (kind === 'table') {
    const rawFallback = <RawPreviewFallback content={path} kind="table" />;
    return (
      <ChunkErrorBoundary
        inline
        inFlow
        label={label || 'table preview'}
        resetKey={`csv-file:${path}`}
        fallback={rawFallback}
        onRetry={retryCsvTableChunk}
      >
        <Suspense
          fallback={
            <figure className={TABLE_FRAME} aria-busy="true">
              <InlineMediaSkeleton variant="table" label={label} />
            </figure>
          }
        >
          <CsvTable path={path} />
        </Suspense>
      </ChunkErrorBoundary>
    );
  }
  if (kind === 'html') {
    const rawFallback = <RawPreviewFallback content={path} kind="html" />;
    return (
      <ChunkErrorBoundary
        inline
        inFlow
        label={label || 'HTML preview'}
        resetKey={`html-file:${path}`}
        fallback={rawFallback}
        onRetry={retryHtmlPreviewChunk}
      >
        <Suspense
          fallback={
            <figure className={TABLE_FRAME} aria-busy="true">
              <InlineMediaSkeleton variant="html" label={label} />
            </figure>
          }
        >
          <HtmlPreview path={path} />
        </Suspense>
      </ChunkErrorBoundary>
    );
  }
  return (
    <code className="block rounded-lg bg-[var(--surface-subtle)] px-2.5 py-1.5 font-mono text-[12px] break-all text-[var(--ink-secondary)]">
      {path}
    </code>
  );
}

/**
 * Files lifted out of a paragraph. Images that sit together become one gallery (a grid from two
 * up); a table or a page gets its own card. A file of another machine cannot be opened here, so it
 * is its path, and the group says where it is. Reads the tree node, not the rendered children, so
 * each file is built once from what the message said.
 */
function MediaGroup({ node }: ExtraProps) {
  const machine = useContext(FilesOn);
  const isPlain = useContext(PlainWords);
  const blocks: ReactNode[] = [];
  let images: RichImage[] = [];
  let away = 0;
  const flush = () => {
    if (images.length === 0) return;
    blocks.push(<ImageGallery key={`images-${blocks.length}`} images={images} />);
    images = [];
  };
  for (const child of node?.children ?? []) {
    if (!isElement(child)) continue;
    const source = String(child.properties?.src ?? '');
    const isFile = child.tagName === 'local-file' || source.startsWith('/');
    const isPath = isFile && (isPlain || machine !== null);
    if (isFile && machine !== null) away += 1;
    if (child.tagName === 'img' && !isPath) {
      const alt = typeof child.properties?.alt === 'string' ? child.properties.alt : undefined;
      if (isPlain) blocks.push(<p key={`link-${blocks.length}`}><InlineImage src={source} alt={alt} /></p>);
      else images.push({ source, alt });
    } else if (isFile) {
      flush();
      blocks.push(
        <LocalFileCard
          key={`file-${blocks.length}`}
          path={String(child.properties?.dataPath ?? source)}
          kind={isPath ? 'path' : String(child.properties?.dataKind ?? '')}
        />
      );
    }
  }
  flush();
  return (
    <div data-media-group className={cn('flex flex-col gap-2', !isPlain && 'not-typeset')}>
      {blocks}
      {away > 0 && (
        <p data-files-elsewhere className="text-[11.5px] leading-[16px] text-[var(--ink-tertiary)]">
          {away === 1 ? 'This file is' : 'These files are'} on {machine}.
        </p>
      )}
    </div>
  );
}

/** A local file named where a card cannot go: the words of its link, the path as code, and the other machine that has it. */
function InlineFile({ path, label }: { path: string; label?: string }) {
  const machine = useContext(FilesOn);
  return (
    <span>
      {label && `${label} `}
      <code>{path}</code>
      {machine !== null && ` on ${machine}`}
    </span>
  );
}

/** An image that could not be lifted to a card (inside a heading or a table cell, or after many others): a link to it. */
function InlineImage({ src, alt }: ComponentProps<'img'> & ExtraProps) {
  const machine = useContext(FilesOn);
  const isPlain = useContext(PlainWords);
  const image = resolveImage({ source: String(src ?? ''), alt: alt ?? undefined });
  if ((isPlain || machine !== null) && image.source.startsWith('/')) {
    return <InlineFile path={image.source} label={image.alt === image.name ? undefined : image.alt} />;
  }
  if (!image.src) return <span>{image.alt}</span>;
  if (isPlain) return <NamedLink href={image.src}>{image.alt || image.name}</NamedLink>;
  return (
    <a href={image.src} target="_blank" rel="noopener noreferrer" data-inline-image>
      {image.alt || image.name}
    </a>
  );
}

function InlineLocalFile({ node }: ExtraProps) {
  const { dataPath, dataLabel } = node?.properties ?? {};
  return <InlineFile path={String(dataPath ?? '')} label={dataLabel ? String(dataLabel) : undefined} />;
}

/** The site that a link leads to, or the mail address, and whether its words are only its address. Null when a name stands before its host. */
function whereTo(href: string, words: string): { site: string; isAddress: boolean } | null {
  if (!URL.canParse(href)) return null;
  const to = new URL(href);
  if (to.username || to.password) return null;
  if (!to.host) return { site: to.pathname, isAddress: words.replace(/^mailto:/i, '') === to.pathname };
  const spelled = /^www\./i.test(words) ? `http://${words}` : words;
  return { site: siteOf(to), isAddress: URL.canParse(spelled) && new URL(spelled).href === to.href };
}

/**
 * A link that says whose page it opens. The address of a sign-in page is long, and what it goes on with after the host tells
 * a person nothing. The words and the site always stand together in this order, in whatever direction the text around them is read.
 */
function NamedLink({ href, words = '', children }: { href: string; words?: string; children: ReactNode }) {
  const to = whereTo(href, words);
  if (!to) return <bdi>{children}</bdi>;
  return (
    <a href={href} target="_blank" rel="noopener noreferrer" title={href} dir="ltr" className="[unicode-bidi:isolate]">
      {!to.isAddress && <><bdi>{children}</bdi> </>}
      <bdi dir="ltr">{to.isAddress ? to.site : `(${to.site})`}</bdi>
    </a>
  );
}

/** Links leave the app in a new tab. Anything that is not a web or mail address is plain text. */
function Anchor({ href, node, children }: ComponentProps<'a'> & ExtraProps) {
  const isPlain = useContext(PlainWords);
  if (!href || !/^(https?:\/\/|mailto:)/i.test(href)) return <span>{children}</span>;
  if (isPlain) return <NamedLink href={href} words={node ? hastText(node) : ''}>{children}</NamedLink>;
  return (
    <a href={href} target="_blank" rel="noopener noreferrer">
      {children}
    </a>
  );
}

const COMPONENTS = {
  pre: Pre,
  a: Anchor,
  img: InlineImage,
  table: MdTable,
  thead: MdThead,
  tbody: MdTbody,
  tr: MdTr,
  th: MdTh,
  td: MdTd,
  'media-group': MediaGroup,
  'local-file': InlineLocalFile,
} as unknown as Components;

/** A web address among plain words, without the sign that ends their sentence. Brackets that it opens and closes are part of it. */
const WEB_ADDRESS = /(https?:\/\/(?:[^\s<>"'`()]|\([^\s<>"'`()]*\))*(?:[^\s<>"'`().,:;!?\]}]|\([^\s<>"'`()]*\)))/;

/** A text as it was written, line by line. With `links`, its web addresses open. */
function AsWritten({ text, links = false }: { text: string; links?: boolean }) {
  return (
    <p data-as-written className="whitespace-pre-wrap [overflow-wrap:anywhere]">
      {links ? text.split(WEB_ADDRESS).map((part, i) => (i % 2 ? <Anchor key={i} href={part}>{part}</Anchor> : part)) : text}
    </p>
  );
}

/** The marks a text leaves open, closed as one line of it closes them. */
const remarkSettledMarks = () => (tree: MarkNode, file: { value: unknown }) => { settleMarks(tree, String(file.value)); };

/** An item of a list keeps the number that was written before it, where the browser would count another one. */
const remarkWrittenNumbers = () => (tree: MarkNode, file: { value: unknown }) => {
  const source = String(file.value);
  const visit = (node: MarkNode) => {
    if (node.type === 'list' && node.ordered) {
      const numbers = numbersOf(node, source);
      node.children?.forEach((item: MdNode, index) => {
        if (index > 0 && numbers[index] !== numbers[index - 1] + 1) item.data = { ...item.data, hProperties: { value: numbers[index] } };
      });
    }
    node.children?.forEach(visit);
  };
  visit(tree);
};

/** Ends the drawing of a text that takes too much. It has to be the last plugin, see `markdownLimits`. */
const remarkLimits = (length: number) =>
  function (this: { data: () => object }): void {
    const { text, tree } = markdownLimits(pageSteps(length));
    const data = this.data() as { micromarkExtensions?: object[]; fromMarkdownExtensions?: object[] };
    (data.micromarkExtensions ??= []).push(text);
    (data.fromMarkdownExtensions ??= []).unshift(tree);
  };

const PLUGINS = [remarkGfm, remarkSettledMarks, remarkWrittenNumbers, remarkLocalMedia];
/** For `PlainWords`. A mark that nothing closes stays there as it is, since the address of a link can stand behind it. */
const PLAIN_PLUGINS = [remarkGfm, remarkInOneDirection, remarkWrittenNumbers, remarkLocalMedia];

/** A text read as Markdown, or null when that takes too much. */
export function readMarkdown(source: string, isPlain = false): ReactNode {
  if (source.length > MAX_MARKDOWN_CHARS) return null;
  try {
    // A plain function: called here, what it throws is caught here.
    return Markdown({
      children: source, remarkPlugins: [...(isPlain ? PLAIN_PLUGINS : PLUGINS), remarkLimits(source.length)], components: COMPONENTS, urlTransform,
    });
  } catch (error) {
    if (error instanceof TooMuchMarkdown) return null;
    throw error;
  }
}

/** A component of its own, so that `MessageBoundary` catches what fails in it. */
function MarkdownOrAsWritten({ source, text }: { source: string; text: string }) {
  return readMarkdown(source, useContext(PlainWords)) ?? <AsWritten text={text} />;
}

/**
 * Keeps an error in the drawing of one message inside that message, which then shows as it was
 * written. Without this, React takes the whole page away, and a message is there again after a reload.
 */
export class MessageBoundary extends Component<{ text: string; children: ReactNode }, { failed: boolean }> {
  state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  componentDidCatch(error: unknown) {
    console.error('[RichContent]', error);
  }

  componentDidUpdate(before: { text: string }, { failed }: { failed: boolean }) {
    if (failed && before.text !== this.props.text) this.setState({ failed: false });
  }

  render() {
    return this.state.failed ? <AsWritten text={this.props.text} /> : this.props.children;
  }
}

export interface RichContentProps {
  content: string;
  className?: string;
  /** Tighter type for previews and side panels. */
  compact?: boolean;
  /** Words that were never Markdown, such as an error. They show as they were written, and their links open. */
  asWritten?: boolean;
}

/**
 * Agent and contact messages as rich content: GitHub-flavoured Markdown with tables in the
 * Fluid table, fenced CSV as a sortable table, images and local image paths as cards with a
 * viewer, code in the code frame and HTML in a locked preview. Raw HTML in a message is never
 * rendered: it shows as the text it is. So does a whole message that is too much for Markdown.
 */
export const RichContent = memo(function RichContent({ content, className, compact = false, asWritten = false }: RichContentProps) {
  const text = content.replace(/\r\n?/g, '\n');
  return (
    <div
      data-rich-content
      className={cn('typeset ci-prose min-w-0', compact && 'typeset-compact ci-prose-compact', className)}
    >
      <MessageBoundary text={text}>
        {asWritten ? <AsWritten text={text} links /> : <MarkdownOrAsWritten source={sourceOf(text)} text={text} />}
      </MessageBoundary>
    </div>
  );
});

export default RichContent;
