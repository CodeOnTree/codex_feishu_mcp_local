function estimateTokensFromText(text: string): number {
  const cjkMatches = text.match(/[\u3400-\u9fff]/g);
  const cjkCount = cjkMatches ? cjkMatches.length : 0;
  const otherCount = Math.max(0, text.length - cjkCount);
  return Math.ceil(cjkCount * 1.2 + otherCount / 4);
}

function estimateTokensFromUnknown(value: unknown): number {
  if (value === null || value === undefined) return 0;
  if (typeof value === 'string') return estimateTokensFromText(value);
  if (typeof value === 'number' || typeof value === 'boolean') {
    return estimateTokensFromText(String(value));
  }
  if (Array.isArray(value)) {
    return value.reduce<number>((sum, item) => sum + estimateTokensFromUnknown(item), 0);
  }
  if (typeof value === 'object') {
    const obj = value as Record<string, unknown>;
    let sum = 0;
    for (const [k, v] of Object.entries(obj)) {
      if (k === 'type' || k === 'role' || k === 'id' || k === 'name') continue;
      sum += estimateTokensFromUnknown(v);
    }
    if (sum > 0) return sum;
    try {
      return estimateTokensFromText(JSON.stringify(obj));
    } catch {
      return 0;
    }
  }
  return 0;
}

export function estimateTokensFromMessages(messages: unknown[]): number {
  return messages.reduce<number>((sum, m) => sum + estimateTokensFromUnknown(m), 0);
}

interface ContextFooterOptions {
  model?: string;
  reasoning?: string;
}

function formatK(tokens: number): string {
  const k = Math.max(0, tokens) / 1000;
  if (k >= 100) return `${Math.round(k)}k`;
  return `${k.toFixed(1).replace(/\.0$/, '')}k`;
}

export function formatContextUsageFooter(
  usedTokens: number,
  maxTokens: number,
  options: ContextFooterOptions = {}
): string {
  const used = Math.max(0, Math.floor(usedTokens || 0));
  const max = Math.max(used, Math.floor(maxTokens || 0));
  const extras: string[] = [];
  if (options.model) {
    extras.push(`model ${options.model}`);
  }
  if (options.reasoning) {
    extras.push(`reasoning ${options.reasoning}`);
  }
  const suffix = extras.length > 0 ? `  ${extras.join('  ')}` : '';
  return `[context used ${formatK(used)}  max ${formatK(max)}${suffix}]`;
}
