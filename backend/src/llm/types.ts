// Provider-neutral chat types. The orchestrator talks only to LLMProvider, so watsonx and
// Replicate (or a scripted fake in tests) are interchangeable.

/** Tool offered to the model; `parameters` is a JSON Schema object. */
export interface ToolSpec {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
}

export interface ToolCall {
  id: string;
  name: string;
  arguments: Record<string, unknown>;
}

export type LLMMessage =
  | { role: 'user'; content: string }
  | { role: 'assistant'; content: string; toolCalls?: ToolCall[] }
  | { role: 'tool'; toolCallId: string; name: string; content: string };

export interface LLMRequest {
  system: string;
  messages: LLMMessage[];
  tools?: ToolSpec[];
  maxTokens: number;
  temperature: number;
  signal?: AbortSignal;
}

export interface LLMUsage {
  inputTokens: number;
  outputTokens: number;
}

export interface LLMResponse {
  text?: string;
  toolCalls?: ToolCall[];
  usage: LLMUsage;
}

export interface LLMProvider {
  name: 'watsonx' | 'replicate' | 'fake';
  model: string;
  chat(req: LLMRequest): Promise<LLMResponse>;
}

/**
 * Provider failure. `message` and `status` are for logs only: handlers turn this into a
 * friendly error without technical detail (a 402 from the provider never reaches the user).
 */
export class LLMError extends Error {
  constructor(
    readonly reason: 'config' | 'timeout' | 'http' | 'bad_response',
    message: string,
    readonly status?: number,
  ) {
    super(message);
    this.name = 'LLMError';
  }
}
