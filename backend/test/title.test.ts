import { describe, expect, it, vi } from 'vitest';
import { cleanTitle, fallbackTitle, generateTitle } from '../src/ai/title';
import { LLMError, type LLMProvider, type LLMRequest } from '../src/llm/types';

const llm = (chat: LLMProvider['chat']): LLMProvider => ({ name: 'fake', model: 'm', chat });
const usage = { inputTokens: 5, outputTokens: 3 };

describe('titles', () => {
  it('fallbackTitle: first 40 characters, whitespace collapsed', () => {
    expect(fallbackTitle('  harga   BBCA  ')).toBe('harga BBCA');
    expect(fallbackTitle('bandingkan kinerja BBCA dan BBRI selama satu bulan terakhir ya')).toBe('bandingkan kinerja BBCA dan BBRI selama…');
  });

  it('cleanTitle: first line, no label, quotes, markdown or end punctuation, at most 6 words', () => {
    expect(cleanTitle('Title: "Harga Saham BBCA Hari Ini."')).toBe('Harga Saham BBCA Hari Ini');
    expect(cleanTitle('**Perbandingan BBCA dan BBRI**\nextra line')).toBe('Perbandingan BBCA dan BBRI');
    expect(cleanTitle('one two three four five six seven eight')).toBe('one two three four five six');
    expect(cleanTitle('  ""  ')).toBeNull();
    expect(cleanTitle(undefined)).toBeNull();
  });

  it('asks the model in the answer language, starting at the model that answered', async () => {
    const chat = vi.fn(async (req: LLMRequest) => {
      void req;
      return { text: 'Harga BBCA Hari Ini', usage, model: 'meta-llama/llama-3-3-70b-instruct' };
    });
    const r = await generateTitle({ llm: llm(chat), question: 'harga BBCA', answer: 'BBCA di Rp9.875.', language: 'id', model: 'meta-llama/llama-3-3-70b-instruct' });
    expect(r).toEqual({ title: 'Harga BBCA Hari Ini', usage, generated: true });
    expect(chat.mock.calls[0][0]).toMatchObject({ maxTokens: 20, temperature: 0, model: 'meta-llama/llama-3-3-70b-instruct' });
    expect(chat.mock.calls[0][0].system).toContain('at most 6 words in Indonesian');
    expect(chat.mock.calls[0][0].tools).toBeUndefined();
  });

  it('falls back to the question on any failure or an empty title', async () => {
    const busy = llm(async () => { throw new LLMError('busy', 'all models busy'); });
    expect(await generateTitle({ llm: busy, question: 'harga BBCA', answer: 'a', language: 'id' })).toEqual({
      title: 'harga BBCA', usage: { inputTokens: 0, outputTokens: 0 }, generated: false,
    });
    const empty = llm(async () => ({ text: '""', usage, model: 'm' }));
    expect(await generateTitle({ llm: empty, question: 'harga BBCA', answer: 'a', language: 'id' })).toMatchObject({ title: 'harga BBCA', generated: false });
  });
});
