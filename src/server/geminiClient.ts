import { GoogleGenAI, ThinkingLevel } from '@google/genai';
import type { FunctionDeclaration, Content, Part } from '@google/genai';
import {
  inspectAndSanitizeUntrustedText,
  sanitizeModelOutputText,
} from '../services/agents/promptGuard.ts';
import {
  buildGeminiCacheKey,
  readGeminiCache,
  writeGeminiCache,
  retryOnceOnQuota,
} from './geminiCache.ts';

export const ENTERPRISE_GEMINI_MODEL = 'gemini-4-hydrogen';
const DEFAULT_GEMINI_TIMEOUT_MS = 25_000;

export class GeminiUnavailableError extends Error {
  readonly code: 'GEMINI_NOT_CONFIGURED' | 'GEMINI_REQUEST_FAILED';

  constructor(
    code: 'GEMINI_NOT_CONFIGURED' | 'GEMINI_REQUEST_FAILED',
    message: string
  ) {
    super(message);
    this.code = code;
  }
}

export function resolveServerGeminiApiKey(override?: string | null): string | null {
  const candidate =
    override !== undefined ? override : process.env['GEMINI_API_KEY'];
  const cleaned = candidate?.trim();
  if (!cleaned || cleaned === 'MY_GEMINI_API_KEY') return null;
  return cleaned;
}

export function isServerGeminiConfigured(override?: string | null): boolean {
  return Boolean(resolveServerGeminiApiKey(override));
}

export function createServerGeminiClient(apiKeyOverride?: string | null): GoogleGenAI {
  const apiKey = resolveServerGeminiApiKey(apiKeyOverride);
  if (!apiKey) {
    throw new GeminiUnavailableError(
      'GEMINI_NOT_CONFIGURED',
      'Server GEMINI_API_KEY is not configured. Configure GEMINI_API_KEY in Settings > Secrets or Cloud Run Secret Manager.'
    );
  }
  return new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });
}

async function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<T>((_resolve, reject) => {
        timer = setTimeout(() => {
          reject(new Error(`Gemini request timed out after ${ms}ms.`));
        }, ms);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export function sanitizeForPrompt(text: string, maxLength = 2400): string {
  const inspected = inspectAndSanitizeUntrustedText(text, maxLength);
  return inspected.sanitizedText;
}

export async function generateGeminiStructuredJson<T>(params: {
  systemInstruction: string;
  userPrompt: string;
  responseSchema: Record<string, unknown>;
  thinkingLevel?: ThinkingLevel;
  timeoutMs?: number;
  apiKeyOverride?: string | null;
}): Promise<T> {
  const ai = createServerGeminiClient(params.apiKeyOverride);
  const userPrompt = params.userPrompt.length > 16000
    ? `${params.userPrompt.slice(0, 16000)}\n[truncated for length]`
    : params.userPrompt;
  const cacheKey = buildGeminiCacheKey([
    ENTERPRISE_GEMINI_MODEL,
    params.systemInstruction,
    userPrompt,
    JSON.stringify(params.responseSchema ?? {}),
  ]);
  const cached = readGeminiCache<T>(cacheKey);
  if (cached !== null) return cached;
  try {
    const response = await retryOnceOnQuota(() =>
      withTimeout(
        ai.models.generateContent({
          model: ENTERPRISE_GEMINI_MODEL,
          contents: [{ role: 'user', parts: [{ text: userPrompt }] }],
          config: {
            systemInstruction: params.systemInstruction,
            responseMimeType: 'application/json',
            responseSchema: params.responseSchema,
            thinkingConfig: {
              thinkingLevel: params.thinkingLevel ?? ThinkingLevel.LOW,
            },
          },
        }),
        params.timeoutMs ?? DEFAULT_GEMINI_TIMEOUT_MS
      )
    );
    const rawText = (response.text ?? '').trim();
    if (!rawText) {
      throw new Error('Empty JSON response returned by Gemini.');
    }
    const parsed = JSON.parse(rawText) as T;
    writeGeminiCache(cacheKey, parsed);
    return parsed;
  } catch (err) {
    if (err instanceof GeminiUnavailableError) throw err;
    const msg =
      err instanceof Error ? err.message : 'Gemini structured generation failed.';
    throw new GeminiUnavailableError(
      'GEMINI_REQUEST_FAILED',
      sanitizeModelOutputText(msg, 400)
    );
  }
}

export interface GeminiToolExecutor {
  (name: string, args: Record<string, unknown>): Promise<Record<string, unknown>>;
}

export interface GeminiToolChatResult {
  text: string;
  toolsUsed: string[];
}

export async function runGeminiToolChat(params: {
  systemInstruction: string;
  history: Array<{ role: 'user' | 'assistant'; content: string }>;
  userMessage: string;
  functionDeclarations: FunctionDeclaration[];
  executeTool: GeminiToolExecutor;
  maxToolRounds?: number;
  thinkingLevel?: ThinkingLevel;
  timeoutMs?: number;
  apiKeyOverride?: string | null;
}): Promise<GeminiToolChatResult> {
  const ai = createServerGeminiClient(params.apiKeyOverride);
  const maxRounds = Math.min(Math.max(params.maxToolRounds ?? 4, 1), 6);
  const toolsUsed = new Set<string>();

  const contents: Content[] = params.history.slice(-14).map((turn) => ({
    role: turn.role === 'assistant' ? 'model' : 'user',
    parts: [{ text: sanitizeForPrompt(turn.content, 2000) }],
  }));
  contents.push({
    role: 'user',
    parts: [{ text: sanitizeForPrompt(params.userMessage, 3000) }],
  });

  const tools =
    params.functionDeclarations.length > 0
      ? [{ functionDeclarations: params.functionDeclarations }]
      : undefined;

  try {
    for (let round = 0; round < maxRounds; round += 1) {
      const response = await retryOnceOnQuota(() =>
        withTimeout(
          ai.models.generateContent({
            model: ENTERPRISE_GEMINI_MODEL,
            contents,
            config: {
              systemInstruction: params.systemInstruction,
              tools,
              thinkingConfig: {
                thinkingLevel: params.thinkingLevel ?? ThinkingLevel.LOW,
              },
            },
          }),
          params.timeoutMs ?? DEFAULT_GEMINI_TIMEOUT_MS
        )
      );

      const candidateContent = response.candidates?.[0]?.content;
      const calls = response.functionCalls;

      if (!calls || calls.length === 0) {
        const finalText = (response.text ?? '').trim();
        if (!finalText) {
          throw new Error('Gemini did not return a text response.');
        }
        return {
          text: sanitizeModelOutputText(finalText, 12000),
          toolsUsed: Array.from(toolsUsed),
        };
      }

      if (!candidateContent) {
        break;
      }
      contents.push(candidateContent);

      const responseParts: Part[] = [];
      for (const call of calls) {
        const toolName = String(call.name ?? '').trim();
        if (!toolName) continue;
        toolsUsed.add(toolName);
        let toolOutput: Record<string, unknown>;
        try {
          toolOutput = await params.executeTool(
            toolName,
            (call.args ?? {}) as Record<string, unknown>
          );
        } catch (toolErr) {
          toolOutput = {
            error:
              toolErr instanceof Error
                ? toolErr.message
                : 'Tool execution failed.',
          };
        }
        responseParts.push({
          functionResponse: {
            id: call.id,
            name: toolName,
            response: toolOutput,
          },
        });
      }

      contents.push({
        role: 'user',
        parts: responseParts,
      });
    }

    // Final synthesis turn if tool rounds completed without direct text
    const finalResp = await withTimeout(
      ai.models.generateContent({
        model: ENTERPRISE_GEMINI_MODEL,
        contents,
        config: {
          systemInstruction: params.systemInstruction,
          thinkingConfig: {
            thinkingLevel: params.thinkingLevel ?? ThinkingLevel.LOW,
          },
        },
      }),
      params.timeoutMs ?? DEFAULT_GEMINI_TIMEOUT_MS
    );

    const text = (finalResp.text ?? '').trim();
    if (!text) {
      throw new Error('Gemini did not produce a final response after tool calls.');
    }
    return {
      text: sanitizeModelOutputText(text, 12000),
      toolsUsed: Array.from(toolsUsed),
    };
  } catch (err) {
    if (err instanceof GeminiUnavailableError) throw err;
    const msg = err instanceof Error ? err.message : 'Gemini chat request failed.';
    throw new GeminiUnavailableError(
      'GEMINI_REQUEST_FAILED',
      sanitizeModelOutputText(msg, 400)
    );
  }
}
