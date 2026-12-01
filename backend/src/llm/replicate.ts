// Fallback chat provider: IBM Granite on Replicate. No native tool calling there, so tools use the
// JSON protocol from tool-calls.ts and the conversation is flattened into one prompt.
import { runPrediction } from '../providers/replicate';
import { completeWithJsonTools } from './tool-calls';
import { LLMError, type LLMMessage, type LLMProvider } from './types';

/** Plain-text transcript; tool results keep their delimiters from the orchestrator. */
export function transcript(messages: LLMMessage[]): string {
  const lines = messages.map((m) => {
    if (m.role === 'user') return `User: ${m.content}`;
    if (m.role === 'tool') return `Tool result (${m.name}):\n${m.content}`;
    const calls = m.toolCalls?.length
      ? JSON.stringify({ tool_calls: m.toolCalls.map((c) => ({ name: c.name, arguments: c.arguments })) })
      : '';
    return `Assistant: ${[m.content, calls].filter(Boolean).join('\n')}`;
  });
  return `${lines.join('\n\n')}\n\nAssistant:`;
}

export function createReplicate({ apiKey, model }: { apiKey: string; model: string }): LLMProvider {
  return {
    name: 'replicate',
    model,
    chat: async (req) => ({
      model,
      ...(await completeWithJsonTools(async (system, messages) => {
        const signal = req.signal ?? new AbortController().signal;
        try {
          const r = await runPrediction(
            { apiKey, model, prompt: transcript(messages), systemPrompt: system, maxTokens: req.maxTokens, temperature: req.temperature },
            signal,
          );
          return { text: r.text, usage: { inputTokens: r.inputTokens, outputTokens: r.outputTokens } };
        } catch (err) {
          if (err instanceof LLMError) throw err;
          if (err instanceof Error && (err.name === 'AbortError' || err.name === 'TimeoutError')) {
            throw new LLMError('timeout', 'Replicate request aborted (deadline)');
          }
          throw new LLMError('http', `Replicate request failed: ${err instanceof Error ? err.message : 'unknown error'}`);
        }
      }, req)),
    }),
  };
}
