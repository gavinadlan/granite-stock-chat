import { describe, expect, it } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import { AnswerMarkdown } from './AnswerMarkdown';

const renderMd = (text: string) => render(<AnswerMarkdown text={text} />);

describe('AnswerMarkdown', () => {
  it('renders bold as weight 600 without color and lists with muted markers', () => {
    const { container } = renderMd('BBCA **naik tipis** hari ini.\n\n- RSI netral\n- Volume normal');
    const strong = screen.getByText('naik tipis');
    expect(strong.tagName).toBe('STRONG');
    expect(strong).toHaveClass('font-semibold');
    expect(strong.className).not.toMatch(/text-/);
    const list = container.querySelector('ul');
    expect(list).toHaveClass('list-disc', 'marker:text-muted-foreground');
    expect(within(list as HTMLElement).getAllByRole('listitem')).toHaveLength(2);
  });

  it('renders GFM tables compactly: muted header, numbers right-aligned and tabular, scrollable on mobile', () => {
    renderMd('| Saham | Harga | Perubahan |\n|---|---|---|\n| BBCA | Rp9.875 | +0,25% |\n| BBRI | Rp4.120 | -1,10% |');
    const table = screen.getByRole('table');
    expect(table.parentElement).toHaveClass('overflow-x-auto');
    expect(screen.getByRole('columnheader', { name: 'Harga' })).toHaveClass('text-muted-foreground');
    expect(screen.getByRole('cell', { name: 'Rp9.875' })).toHaveClass('text-right', 'tabular-nums');
    expect(screen.getByRole('cell', { name: '+0,25%' })).toHaveClass('text-right');
    expect(screen.getByRole('cell', { name: 'BBCA' })).not.toHaveClass('text-right');
    expect(table.className).not.toMatch(/shadow|even:/);
  });

  it('opens external links in a new tab with rel=noopener and drops unsafe links', () => {
    renderMd('[Yahoo](https://finance.yahoo.com) and [bad](javascript:alert(1))');
    const link = screen.getByRole('link', { name: /Yahoo/ });
    expect(link).toHaveAttribute('target', '_blank');
    expect(link).toHaveAttribute('rel', 'noopener noreferrer');
    expect(screen.getAllByRole('link')).toHaveLength(1);
    expect(screen.getByText('bad').tagName).toBe('SPAN');
  });

  it('never renders raw HTML or images', () => {
    const { container } = renderMd('Hi <script>alert(1)</script><b onclick="x()">bold</b>\n\n<img src=x onerror=alert(1)>\n\n![chart](https://evil.example/x.png)');
    expect(container.querySelector('script, b, img, [onclick]')).toBeNull();
    expect(container.innerHTML).not.toMatch(/onerror|onclick|<script/);
  });

  it('turns answer headings into small condensed headings', () => {
    renderMd('# Ringkasan\n\nTeks.');
    const heading = screen.getByRole('heading', { name: 'Ringkasan' });
    expect(heading.tagName).toBe('H3');
    expect(heading).toHaveClass('font-semibold');
  });

  it('keeps answers to a readable width with ~1.6 line height', () => {
    const { container } = renderMd('Teks.');
    expect(container.firstElementChild).toHaveClass('max-w-[68ch]', 'leading-[1.6]');
  });
});
