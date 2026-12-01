import { Children, isValidElement, type ReactNode } from 'react';
import ReactMarkdown, { type Components } from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { cn } from '@/lib/utils';

/** Plain text of rendered children, to decide whether a table cell holds a number. */
function textOf(node: ReactNode): string {
  return Children.toArray(node)
    .map((child) => (typeof child === 'string' || typeof child === 'number' ? String(child) : isValidElement<{ children?: ReactNode }>(child) ? textOf(child.props.children) : ''))
    .join('');
}

// "Rp6.075", "$164.45", "+2,10%", "-0.5", "143 jt", "1.2M": numbers line up on the right.
const NUMERIC_CELL = /^[+\-−]?\s*(Rp|\$|US\$)?\s*[\d.,]+\s*(%|[kKmMbBtT]|rb|jt|juta|M|B|T|miliar|triliun)?$/;

const isExternal = (href?: string) => !!href && /^https?:\/\//i.test(href);

// Granite tokens, not a prose plugin: body size, ~1.6 line height, muted markers, thin rules, no zebra or shadow.
const components: Components = {
  p: ({ children }) => <p>{children}</p>,
  strong: ({ children }) => <strong className="font-semibold">{children}</strong>,
  ul: ({ children }) => <ul className="list-disc space-y-1 pl-5 marker:text-[0.85em] marker:text-muted-foreground">{children}</ul>,
  ol: ({ children }) => <ol className="list-decimal space-y-1 pl-5 marker:text-[0.85em] marker:text-muted-foreground">{children}</ol>,
  // Answer headings sit below the page and card headings and are only a little larger than body text.
  h1: ({ children }) => <h3 className="text-[1.0625rem] font-semibold leading-snug">{children}</h3>,
  h2: ({ children }) => <h3 className="text-[1.0625rem] font-semibold leading-snug">{children}</h3>,
  h3: ({ children }) => <h3 className="text-[1.0625rem] font-semibold leading-snug">{children}</h3>,
  h4: ({ children }) => <h4 className="font-condensed font-semibold">{children}</h4>,
  h5: ({ children }) => <h4 className="font-condensed font-semibold">{children}</h4>,
  h6: ({ children }) => <h4 className="font-condensed font-semibold">{children}</h4>,
  a: ({ href, children }) =>
    isExternal(href) ? (
      <a href={href} target="_blank" rel="noopener noreferrer" className="underline underline-offset-4 hover:text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
        {children}
        <span className="sr-only"> (opens in a new tab)</span>
      </a>
    ) : (
      <span>{children}</span>
    ),
  blockquote: ({ children }) => <blockquote className="border-l-2 pl-3 text-muted-foreground">{children}</blockquote>,
  code: ({ children }) => <code className="rounded-sm bg-muted px-1 py-0.5 text-[0.9em]">{children}</code>,
  pre: ({ children }) => <pre className="overflow-x-auto rounded-control bg-muted p-3 text-sm [&>code]:bg-transparent [&>code]:p-0">{children}</pre>,
  hr: () => <hr className="border-border" />,
  table: ({ children }) => (
    <div className="max-w-full overflow-x-auto">
      <table className="w-full border-collapse text-sm">{children}</table>
    </div>
  ),
  th: ({ children, style }) => (
    <th style={style} className="whitespace-nowrap border-b px-2 py-1.5 text-left font-medium text-muted-foreground first:pl-0">
      {children}
    </th>
  ),
  td: ({ children, style }) => {
    const numeric = NUMERIC_CELL.test(textOf(children).trim());
    return (
      <td style={style} className={cn('border-b border-border/60 px-2 py-1.5 first:pl-0', numeric && 'whitespace-nowrap text-right tabular-nums')}>
        {children}
      </td>
    );
  },
};

/**
 * Assistant answer as GitHub-flavoured markdown. Raw HTML and images are dropped; only http(s) links render as
 * links and open in a new tab. Shared with the streaming chat UI (S2c).
 */
export function AnswerMarkdown({ text, className }: { text: string; className?: string }) {
  return (
    <div className={cn('max-w-[68ch] space-y-3 leading-[1.6] [overflow-wrap:anywhere]', className)}>
      <ReactMarkdown remarkPlugins={[remarkGfm]} skipHtml disallowedElements={['img']} components={components}>
        {text}
      </ReactMarkdown>
    </div>
  );
}

