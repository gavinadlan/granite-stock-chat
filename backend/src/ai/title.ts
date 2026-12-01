// Conversation titles: at most 6 words from the model after the first answer, else the first 40 characters of
// the question. The model call is short and optional: any failure (busy, slow, odd output) uses the fallback.
import type { LLMProvider, LLMUsage } from '../llm/types';
import type { Language } from './guardrails';

const MAX_WORDS = 6;
const MAX_CHARS = 60;
const FALLBACK_CHARS = 40;

/** First 40 characters of the question, whitespace collapsed, "…" when cut. */
export function fallbackTitle(question: string): string {
  const text = question.replace(/\s+/g, ' ').trim();
  return text.length <= FALLBACK_CHARS ? text : `${text.slice(0, FALLBACK_CHARS).trimEnd()}…`;
}

/** Model output as a title: first line, no "Title:" label, quotes, markdown or trailing dot; <= 6 words. Null if empty. */
export function cleanTitle(raw: string | undefined): string | null {
  const line = (raw ?? '').trim().split('\n')[0] ?? '';
  const text = line
    .replace(/^(title|judul)\s*:\s*/i, '')
    .replace(/[*_`#"“”'‘’]/g, '')
    .replace(/[.!?:;,]+$/, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!text) return null;
  const words = text.split(' ').slice(0, MAX_WORDS).join(' ');
  return words.length > MAX_CHARS ? `${words.slice(0, MAX_CHARS - 1).trimEnd()}…` : words;
}

const LANGUAGE_NAME: Record<Language, string> = { id: 'Indonesian', en: 'English' };

export async function generateTitle({
  llm, question, answer, language, model, signal,
}: {
  llm: LLMProvider;
  question: string;
  answer: string;
  language: Language;
  /** Start with the model that just answered (it was not busy). */
  model?: string;
  signal?: AbortSignal;
}): Promise<{ title: string; usage: LLMUsage; generated: boolean }> {
  const none = { inputTokens: 0, outputTokens: 0 };
  try {
    const r = await llm.chat({
      system: `Write a title of at most ${MAX_WORDS} words in ${LANGUAGE_NAME[language]} for the conversation below. Reply with the title only.`,
      messages: [{ role: 'user', content: `Question: ${question.slice(0, 500)}\nAnswer: ${answer.slice(0, 500)}` }],
      maxTokens: 20,
      temperature: 0,
      model,
      signal,
    });
    const title = cleanTitle(r.text);
    return title ? { title, usage: r.usage, generated: true } : { title: fallbackTitle(question), usage: r.usage, generated: false };
  } catch {
    return { title: fallbackTitle(question), usage: none, generated: false };
  }
}
