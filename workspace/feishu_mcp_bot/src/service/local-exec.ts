import { spawn } from 'child_process';

export type LocalExecMode = 'cmd' | 'powershell';

export interface LocalExecConfig {
  enabled: boolean;
  timeoutMs: number;
  maxOutputChars: number;
}

export interface LocalExecResult {
  ok: boolean;
  mode: LocalExecMode;
  command: string;
  cwd?: string;
  exitCode: number | null;
  timedOut: boolean;
  durationMs: number;
  stdout: string;
  stderr: string;
  truncated: boolean;
}

const DEFAULT_TIMEOUT_MS = 120000;
const DEFAULT_MAX_OUTPUT_CHARS = 1500;

async function killProcessTree(pid: number): Promise<void> {
  if (!pid || pid <= 0) return;
  if (process.platform === 'win32') {
    await new Promise<void>(resolve => {
      const killer = spawn('taskkill', ['/PID', String(pid), '/T', '/F'], {
        windowsHide: true,
        stdio: ['ignore', 'ignore', 'ignore'],
      });
      killer.on('close', () => resolve());
      killer.on('error', () => resolve());
    });
    return;
  }

  try {
    process.kill(-pid, 'SIGKILL');
  } catch {
    try {
      process.kill(pid, 'SIGKILL');
    } catch {
      // ignore
    }
  }
}

function readIntEnv(name: string, fallback: number): number {
  const raw = process.env[name];
  if (!raw) return fallback;
  const n = Number(raw);
  if (!Number.isFinite(n) || n <= 0) return fallback;
  return Math.floor(n);
}

function readBoolEnv(name: string, fallback: boolean): boolean {
  const raw = (process.env[name] || '').trim().toLowerCase();
  if (!raw) return fallback;
  return ['1', 'true', 'yes', 'on'].includes(raw);
}

function clampText(input: string, maxChars: number): { text: string; truncated: boolean } {
  if (input.length <= maxChars) {
    return { text: input, truncated: false };
  }
  return {
    text: input.slice(0, maxChars) + '\n...(truncated)',
    truncated: true,
  };
}

function decodeCandidate(buffer: Buffer, encoding: string): string {
  return new TextDecoder(encoding).decode(buffer).replace(/^\uFEFF/, '');
}

function scoreDecodedText(
  text: string,
  encoding: string,
  options: {
    likelyUtf16Le: boolean;
    hasCliXmlSignature: boolean;
    hasUtf16Bom: boolean;
    printableAsciiRatio: number;
  }
): number {
  let score = 0;

  const replacementCount = (text.match(/\uFFFD/g) || []).length;
  const nullCount = (text.match(/\u0000/g) || []).length;
  const chineseCount = (text.match(/[\u4E00-\u9FFF]/g) || []).length;
  const extensionACharCount = (text.match(/[\u3400-\u4DBF]/g) || []).length;
  const mojibakeCount = (text.match(/[锟�]/g) || []).length;
  const weirdSequenceCount = (text.match(/[ÃÂÐÑÊÔ]/g) || []).length;
  const powershellMarkerCount = (text.match(/CLIXML|CategoryInfo|FullyQualifiedErrorId|ParserError|Exception/gi) || [])
    .length;

  score -= replacementCount * 20;
  score -= nullCount * 25;
  score -= mojibakeCount * 12;
  score -= weirdSequenceCount * 6;
  score -= Math.min(extensionACharCount, 24) * 8;
  score += Math.min(chineseCount, 24) * 2;
  score += powershellMarkerCount * 18;

  if (encoding === 'utf-16le' && !options.likelyUtf16Le && !options.hasUtf16Bom) {
    score -= 90;
  }

  if (encoding === 'utf-16le' && options.printableAsciiRatio > 0.65 && !options.hasUtf16Bom) {
    score -= 60;
  }

  if (encoding === 'utf-16le' && options.likelyUtf16Le) {
    score += 45;
  }

  if (options.hasCliXmlSignature) {
    if (encoding === 'utf-8' || encoding === 'gb18030') {
      score += 40;
    }
    if (encoding === 'utf-16le' && !options.hasUtf16Bom) {
      score -= 45;
    }
  }

  if (text.trim().length > 0) {
    score += 4;
  }

  return score;
}

export function decodeOutputBuffer(buffer: Buffer): string {
  if (buffer.length === 0) return '';

  const hasCliXmlSignature =
    buffer.includes(Buffer.from('#< CLIXML', 'ascii')) || buffer.includes(Buffer.from('<Objs Version=', 'ascii'));
  const hasUtf16Bom =
    buffer.length >= 2 &&
    ((buffer[0] === 0xff && buffer[1] === 0xfe) || (buffer[0] === 0xfe && buffer[1] === 0xff));
  const zeroByteCount = [...buffer].filter(byte => byte === 0).length;
  const likelyUtf16Le = zeroByteCount > 0 && zeroByteCount / buffer.length > 0.15;
  const printableAsciiByteCount = [...buffer].filter(
    byte => byte === 9 || byte === 10 || byte === 13 || (byte >= 32 && byte <= 126)
  ).length;
  const printableAsciiRatio = buffer.length > 0 ? printableAsciiByteCount / buffer.length : 0;

  const candidateOrder = hasCliXmlSignature
    ? ['gb18030', 'utf-8', 'utf-16le']
    : likelyUtf16Le
      ? ['utf-16le', 'utf-8', 'gb18030']
      : ['utf-8', 'gb18030', 'utf-16le'];

  const candidates = candidateOrder.map(encoding => ({
    encoding,
    text: decodeCandidate(buffer, encoding),
  }));

  candidates.sort(
    (a, b) =>
      scoreDecodedText(b.text, b.encoding, {
        likelyUtf16Le,
        hasCliXmlSignature,
        hasUtf16Bom,
        printableAsciiRatio,
      }) -
      scoreDecodedText(a.text, a.encoding, {
        likelyUtf16Le,
        hasCliXmlSignature,
        hasUtf16Bom,
        printableAsciiRatio,
      })
  );
  return candidates[0].text;
}

function decodeXmlEntities(text: string): string {
  return text
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'");
}

function normalizeCliXmlText(text: string): string {
  return decodeXmlEntities(text)
    .replace(/_x000D__x000A_/g, '\n')
    .replace(/_x000D_/g, '\r')
    .replace(/_x000A_/g, '\n')
    .trimEnd();
}

function normalizePowerShellOutput(text: string): string {
  const trimmed = text.trim();
  if (!trimmed.startsWith('#< CLIXML')) {
    return text;
  }

  const matches = [...trimmed.matchAll(/<S S="(?:Error|Warning|Verbose)">([\s\S]*?)<\/S>/g)];
  if (matches.length === 0) {
    const toStringMatches = [...trimmed.matchAll(/<ToString>([\s\S]*?)<\/ToString>/g)];
    if (toStringMatches.length === 0) {
      return trimmed;
    }

    const uniqueLines = new Set<string>();
    for (const match of toStringMatches) {
      const normalized = normalizeCliXmlText(match[1]).trim();
      if (normalized) {
        uniqueLines.add(normalized);
      }
    }
    return [...uniqueLines].join('\n').trim();
  }

  return matches
    .map(match => normalizeCliXmlText(match[1]))
    .join('\n')
    .trim();
}

function buildExecArgs(mode: LocalExecMode, command: string): { file: string; args: string[] } {
  if (mode === 'powershell') {
    const wrapped = [
      "$ProgressPreference='SilentlyContinue'",
      '[Console]::InputEncoding=[System.Text.Encoding]::UTF8',
      '[Console]::OutputEncoding=[System.Text.Encoding]::UTF8',
      '$OutputEncoding=[System.Text.Encoding]::UTF8',
      command,
    ].join(';');
    const encoded = Buffer.from(wrapped, 'utf16le').toString('base64');
    return {
      file: 'powershell.exe',
      args: ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', encoded],
    };
  }

  return {
    file: 'cmd.exe',
    args: ['/d', '/s', '/c', command],
  };
}

export class LocalExecService {
  constructor(private readonly cfg: LocalExecConfig) {}

  static fromEnv(): LocalExecService {
    return new LocalExecService({
      enabled: readBoolEnv('LOCAL_EXEC_ENABLED', false),
      timeoutMs: readIntEnv('LOCAL_EXEC_TIMEOUT_MS', DEFAULT_TIMEOUT_MS),
      maxOutputChars: readIntEnv('LOCAL_EXEC_MAX_OUTPUT_CHARS', DEFAULT_MAX_OUTPUT_CHARS),
    });
  }

  get enabled(): boolean {
    return this.cfg.enabled;
  }

  async execute(mode: LocalExecMode, command: string, cwd?: string): Promise<LocalExecResult> {
    const trimmed = command.trim();
    if (!trimmed) {
      return {
        ok: false,
        mode,
        command: command,
        cwd,
        exitCode: null,
        timedOut: false,
        durationMs: 0,
        stdout: '',
        stderr: 'Command is empty.',
        truncated: false,
      };
    }

    const { file, args } = buildExecArgs(mode, trimmed);
    const startedAt = Date.now();

    return await new Promise<LocalExecResult>((resolve, reject) => {
      const child = spawn(file, args, {
        windowsHide: true,
        cwd: cwd || process.cwd(),
        stdio: ['ignore', 'pipe', 'pipe'],
      });

      const stdoutChunks: Buffer[] = [];
      const stderrChunks: Buffer[] = [];
      let stderr = '';
      let killedByTimeout = false;
      let settled = false;
      let forceResolveTimer: NodeJS.Timeout | undefined;

      const finish = (result: LocalExecResult) => {
        if (settled) return;
        settled = true;
        if (forceResolveTimer) clearTimeout(forceResolveTimer);
        clearTimeout(timer);
        resolve(result);
      };

      const timer = setTimeout(async () => {
        killedByTimeout = true;
        const timeoutMsg = `Process timed out after ${this.cfg.timeoutMs}ms`;
        stderr = stderr ? `${stderr}\n${timeoutMsg}` : timeoutMsg;
        await killProcessTree(child.pid ?? 0);

        // 防止子进程树未及时触发 close 导致 Promise 永远不结束
        // Ensure promise completes even when close event never arrives after timeout
        forceResolveTimer = setTimeout(() => {
          const durationMs = Date.now() - startedAt;
          const stdout = mode === 'powershell'
            ? normalizePowerShellOutput(decodeOutputBuffer(Buffer.concat(stdoutChunks)))
            : decodeOutputBuffer(Buffer.concat(stdoutChunks));
          const stderrText = stderr || (mode === 'powershell'
            ? normalizePowerShellOutput(decodeOutputBuffer(Buffer.concat(stderrChunks)))
            : decodeOutputBuffer(Buffer.concat(stderrChunks)));
          const out = clampText(stdout.trim(), this.cfg.maxOutputChars);
          const err = clampText(stderrText.trim(), this.cfg.maxOutputChars);
          finish({
            ok: false,
            mode,
            command: trimmed,
            cwd,
            exitCode: null,
            timedOut: true,
            durationMs,
            stdout: out.text,
            stderr: err.text,
            truncated: out.truncated || err.truncated,
          });
        }, 3000);
      }, this.cfg.timeoutMs);

      child.stdout.on('data', chunk => {
        stdoutChunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
      });
      child.stderr.on('data', chunk => {
        stderrChunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
      });

      child.on('error', err => {
        if (forceResolveTimer) clearTimeout(forceResolveTimer);
        clearTimeout(timer);
        reject(err);
      });

      child.on('close', code => {
        const durationMs = Date.now() - startedAt;
        const stdout = mode === 'powershell'
          ? normalizePowerShellOutput(decodeOutputBuffer(Buffer.concat(stdoutChunks)))
          : decodeOutputBuffer(Buffer.concat(stdoutChunks));
        const stderrText = stderr || (mode === 'powershell'
          ? normalizePowerShellOutput(decodeOutputBuffer(Buffer.concat(stderrChunks)))
          : decodeOutputBuffer(Buffer.concat(stderrChunks)));
        const out = clampText(stdout.trim(), this.cfg.maxOutputChars);
        const err = clampText(stderrText.trim(), this.cfg.maxOutputChars);
        finish({
          ok: !killedByTimeout && code === 0,
          mode,
          command: trimmed,
          cwd,
          exitCode: code,
          timedOut: killedByTimeout,
          durationMs,
          stdout: out.text,
          stderr: err.text,
          truncated: out.truncated || err.truncated,
        });
      });
    });
  }
}

export function formatLocalExecResult(result: LocalExecResult): string {
  const status = result.ok ? 'SUCCESS' : 'FAILED';
  const lines: string[] = [
    `Local Exec ${status}`,
    `mode=${result.mode}, exit=${result.exitCode}, timeout=${result.timedOut}, duration_ms=${result.durationMs}`,
    `cwd: ${result.cwd || process.cwd()}`,
    `command: ${result.command}`,
  ];

  if (result.stdout) {
    lines.push('stdout:');
    lines.push(result.stdout);
  }

  if (result.stderr) {
    lines.push('stderr:');
    lines.push(result.stderr);
  }

  if (!result.stdout && !result.stderr) {
    lines.push('(no output)');
  }

  if (result.truncated) {
    lines.push('note: output was truncated');
  }

  return lines.join('\n');
}
