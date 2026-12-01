// Replicate client for IBM Granite. Polls until the prediction finishes or `signal` aborts.
// Failures throw LLMError: the status and details are for logs, never for the client.
import { LLMError } from '../llm/types';

interface ReplicatePrediction {
  status?: string;
  output?: unknown;
  urls?: { get?: string };
  metrics?: { input_token_count?: number; output_token_count?: number };
}

export interface PredictionResult {
  text: string;
  inputTokens: number;
  outputTokens: number;
}

export async function runPrediction(
  { apiKey, model, prompt, systemPrompt, maxTokens = 256, temperature = 0.3 }:
  { apiKey: string; model: string; prompt: string; systemPrompt?: string; maxTokens?: number; temperature?: number },
  signal: AbortSignal,
): Promise<PredictionResult> {
  const headers = { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' };
  const input = { prompt, max_tokens: maxTokens, temperature, ...(systemPrompt ? { system_prompt: systemPrompt } : {}) };

  let res = await fetch(`https://api.replicate.com/v1/models/${model}/predictions`, {
    method: 'POST',
    headers: { ...headers, Prefer: 'wait=12' },
    body: JSON.stringify({ input }),
    signal,
  });
  if (!res.ok) throw new LLMError('http', `Replicate error (HTTP ${res.status})`, res.status);
  let prediction = (await res.json()) as ReplicatePrediction;

  while (prediction.status === 'starting' || prediction.status === 'processing') {
    await new Promise((r) => setTimeout(r, 1000));
    res = await fetch(String(prediction.urls?.get), { headers, signal });
    if (!res.ok) throw new LLMError('http', `Replicate error (HTTP ${res.status})`, res.status);
    prediction = (await res.json()) as ReplicatePrediction;
  }
  if (prediction.status !== 'succeeded') throw new LLMError('bad_response', `Replicate prediction ${prediction.status ?? 'unknown'}`);
  return {
    text: Array.isArray(prediction.output) ? prediction.output.join('') : String(prediction.output || ''),
    inputTokens: prediction.metrics?.input_token_count ?? 0,
    outputTokens: prediction.metrics?.output_token_count ?? 0,
  };
}
