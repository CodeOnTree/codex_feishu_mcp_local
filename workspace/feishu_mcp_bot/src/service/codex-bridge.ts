import fs from 'fs';
import path from 'path';
import { CodexSessionStore, SessionMessage } from './codex-session-store';

interface SkillMeta {
  name: string;
  description: string;
  skillFile: string;
  aliases: string[];
  searchText: string;
}

interface CodexBridgeConfig {
  enabled: boolean;
  autoExec: boolean;
  codexHome: string;
  defaultWorkdir: string;
  workdirRoots: string[];
  skillsDir: string;
  ownerOpenId: string;
  apiKey: string;
  baseUrl: string;
  model: string;
  reasoningEffort: string;
  availableModels: string[];
  availableReasoningEfforts: string[];
  timeoutMs: number;
  maxSkills: number;
  maxSkillChars: number;
  maxOutputChars: number;
  maxContextTokens: number;
  sessionFile: string;
}

export interface CodexBridgeAskResult {
  text: string;
  rawText: string;
  responseId?: string;
  usedSkills: string[];
  contextUsedTokens: number;
  maxContextTokens: number;
  model: string;
  reasoningEffort: string;
}

export interface CodexBridgeImageInput {
  dataUrl: string;
  mimeType: string;
  source: string;
}

export interface CodexBridgeProgressUpdate {
  stage: 'prepare' | 'skills' | 'workspace' | 'history' | 'images' | 'request' | 'response';
  summary: string;
}

const FOLLOW_UP_QUERY_PATTERNS = [
  /^(继续|接着|按这个|按刚才|照刚才|同样|一样|类似|顺便|再|这个呢|那这个呢)/i,
  /^(continue|keep going|same|likewise|follow up|again|this one|that one)/i,
];

const SKILL_KEYWORD_ALIASES: Record<string, string[]> = {
  feishu: ['飞书', '桥接', '机器人', 'lark', 'mcp'],
  lark: ['飞书', 'lark'],
  screenshot: ['截图', '屏幕截图'],
  spreadsheet: ['表格', 'excel', 'csv', 'xlsx'],
  mysql: ['数据库', 'mysql'],
  sentry: ['报错', '错误监控', '异常'],
  playwright: ['浏览器', '自动化'],
  zh: ['中文', '乱码', '编码'],
  jupyter: ['notebook', '笔记本'],
  notion: ['知识库', 'notion'],
  ssh: ['ssh', '密钥'],
  openai: ['openai', '模型', 'api'],
};

const MAX_SESSION_HISTORY_MESSAGES = 12;
const MAX_SESSION_HISTORY_CHARS = 12000;

function readBoolEnv(name: string, fallback: boolean): boolean {
  const raw = (process.env[name] || '').trim().toLowerCase();
  if (!raw) return fallback;
  return ['1', 'true', 'yes', 'on'].includes(raw);
}

function readIntEnv(name: string, fallback: number): number {
  const raw = process.env[name];
  if (!raw) return fallback;
  const n = Number(raw);
  if (!Number.isFinite(n) || n <= 0) return fallback;
  return Math.floor(n);
}

function truncateText(input: string, maxChars: number): string {
  if (input.length <= maxChars) return input;
  return input.slice(0, maxChars) + '\n...(truncated)';
}

function extractMatchTokens(input: string): string[] {
  const lowered = input.toLowerCase();
  const baseTokens = lowered
    .split(/[^a-z0-9\u4e00-\u9fff]+/i)
    .map(token => token.trim())
    .filter(Boolean);
  const cjkOnly = lowered.replace(/[^\u4e00-\u9fff]/g, '');
  const cjkFragments: string[] = [];
  for (const size of [2, 3]) {
    for (let index = 0; index <= cjkOnly.length - size; index += 1) {
      cjkFragments.push(cjkOnly.slice(index, index + size));
    }
  }
  return [...new Set([...baseTokens, ...cjkFragments])];
}

function buildSkillAliases(skillName: string): string[] {
  const aliases = new Set<string>();
  const parts = skillName.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
  for (const part of parts) {
    const mapped = SKILL_KEYWORD_ALIASES[part];
    if (!mapped) continue;
    for (const alias of mapped) {
      aliases.add(alias.toLowerCase());
    }
  }
  return [...aliases];
}

function parseFrontmatter(raw: string): { name?: string; description?: string } {
  const m = raw.match(/^---\s*[\r\n]+([\s\S]*?)^[ \t]*---/m);
  if (!m) return {};
  const lines = m[1].split(/\r?\n/);
  const map: Record<string, string> = {};
  for (const line of lines) {
    const idx = line.indexOf(':');
    if (idx <= 0) continue;
    const key = line.slice(0, idx).trim();
    const value = line
      .slice(idx + 1)
      .trim()
      .replace(/^["']|["']$/g, '');
    map[key] = value;
  }
  return { name: map.name, description: map.description };
}

function extractOutputText(responseData: any): string {
  if (typeof responseData?.output_text === 'string' && responseData.output_text.trim()) {
    return responseData.output_text.trim();
  }

  const output = responseData?.output;
  if (!Array.isArray(output)) return '';
  const parts: string[] = [];
  for (const item of output) {
    if (!item || item.type !== 'message' || !Array.isArray(item.content)) continue;
    for (const content of item.content) {
      if (content?.type === 'output_text' && typeof content.text === 'string') {
        parts.push(content.text);
      }
    }
  }
  return parts.join('\n').trim();
}

export class CodexBridgeService {
  private readonly cfg: CodexBridgeConfig;
  private readonly sessionStore: CodexSessionStore;
  private skillCache: SkillMeta[] | null = null;

  constructor(cfg: CodexBridgeConfig) {
    this.cfg = cfg;
    this.sessionStore = new CodexSessionStore(cfg.sessionFile);
  }

  static fromEnv(): CodexBridgeService {
    const homeDir = process.env.USERPROFILE || process.env.HOME || process.cwd();
    const codexHome = process.env.CODEX_HOME || path.join(homeDir, '.codex');
    const skillsDir = process.env.CODEX_BRIDGE_SKILLS_DIR || path.join(codexHome, 'skills');
    const defaultWorkdir = (process.env.CODEX_WORKDIR || process.cwd()).trim();
    const rootsRaw = process.env.CODEX_WORKDIR_ROOTS || `${defaultWorkdir};E:/PhpWorkSpace`;
    const workdirRoots = rootsRaw
      .split(/[;,]/)
      .map(item => item.trim())
      .filter(Boolean);
    const sessionFile =
      process.env.CODEX_BRIDGE_SESSION_FILE ||
      path.join(process.cwd(), 'output', 'codex-bridge-sessions.json');
    const availableModels = (process.env.CODEX_BRIDGE_AVAILABLE_MODELS ||
      `${process.env.CODEX_BRIDGE_MODEL || process.env.OPENAI_MODEL || 'gpt-5.3-codex'};gpt-5.3-codex;gpt-5-codex;gpt-5.4;gpt-5.2`)
      .split(/[;,]/)
      .map(item => item.trim())
      .filter(Boolean);
    const availableReasoningEfforts = (process.env.CODEX_BRIDGE_AVAILABLE_REASONING ||
      'minimal,low,medium,high,xhigh')
      .split(/[;,]/)
      .map(item => item.trim())
      .filter(Boolean);

    return new CodexBridgeService({
      enabled: readBoolEnv('CODEX_BRIDGE_ENABLED', false),
      autoExec: readBoolEnv('CODEX_BRIDGE_AUTO_EXEC', true),
      codexHome,
      defaultWorkdir,
      workdirRoots,
      skillsDir,
      ownerOpenId: (process.env.CODEX_BRIDGE_OWNER_OPEN_ID || '').trim(),
      apiKey: (process.env.CODEX_BRIDGE_API_KEY || process.env.OPENAI_API_KEY || '').trim(),
      baseUrl: (process.env.CODEX_BRIDGE_BASE_URL || process.env.OPENAI_BASE_URL || 'https://api.openai.com/v1').trim(),
      model: (process.env.CODEX_BRIDGE_MODEL || process.env.OPENAI_MODEL || 'gpt-5.3-codex').trim(),
      reasoningEffort: (process.env.CODEX_BRIDGE_REASONING_EFFORT || 'high').trim(),
      availableModels,
      availableReasoningEfforts,
      timeoutMs: readIntEnv('CODEX_BRIDGE_TIMEOUT_MS', 240000),
      maxSkills: readIntEnv('CODEX_BRIDGE_MAX_SKILLS', 4),
      maxSkillChars: readIntEnv('CODEX_BRIDGE_MAX_SKILL_CHARS', 6000),
      maxOutputChars: readIntEnv('CODEX_BRIDGE_MAX_OUTPUT_CHARS', 1500),
      maxContextTokens: readIntEnv(
        'CODEX_BRIDGE_MAX_CONTEXT_TOKENS',
        readIntEnv('OPENAI_MAX_CONTEXT_TOKENS', 1000000)
      ),
      sessionFile,
    });
  }

  get enabled(): boolean {
    return this.cfg.enabled;
  }

  get autoExecEnabled(): boolean {
    return this.cfg.autoExec;
  }

  isOwnerAllowed(userOpenId: string): boolean {
    if (!this.cfg.ownerOpenId) return true;
    return this.cfg.ownerOpenId === userOpenId;
  }

  getHelpText(): string {
    return [
      'Codex Bridge 命令：',
      '- 直接发送普通文本或图片  默认走桥接模式',
      '- /codex <问题>       调用桥接版 Codex',
      '- /codex-model        查看当前模型与推理等级',
      '- /codex-model list   查看可选模型与推理等级',
      '- /codex-model <model> [reasoning] 切换模型配置',
      '- /codex-model reasoning <effort> 只切换推理等级',
      '- /codex-dir <路径>   切换当前会话工作目录',
      '- /codex-dir          查看当前工作目录',
      '- /codex-dir list     查看候选目录',
      '- /codex-dir -list    查看候选目录（别名）',
      '- /codex-dir-reset    恢复默认工作目录',
      '- /codex-reset       清除桥接会话',
      '- /codex-skills      查看可用技能列表',
      '- /codex-help        查看帮助',
      `- auto-exec          ${this.cfg.autoExec ? 'ON' : 'OFF'}`,
    ].join('\n');
  }

  listSkillNames(): string[] {
    const metas = this.getSkillMetas();
    return metas.map(s => s.name).sort((a, b) => a.localeCompare(b));
  }

  getCurrentModel(sessionKey: string): string {
    return this.sessionStore.getModel(sessionKey) || this.cfg.model;
  }

  getCurrentReasoningEffort(sessionKey: string): string {
    return this.sessionStore.getReasoningEffort(sessionKey) || this.cfg.reasoningEffort;
  }

  setModel(sessionKey: string, model: string): string {
    const normalized = model.trim();
    if (!normalized) {
      throw new Error('模型不能为空。');
    }
    this.sessionStore.setModel(sessionKey, normalized);
    return this.getCurrentModel(sessionKey);
  }

  setReasoningEffort(sessionKey: string, reasoningEffort: string): string {
    const normalized = reasoningEffort.trim().toLowerCase();
    if (!normalized) {
      throw new Error('推理等级不能为空。');
    }
    this.sessionStore.setReasoningEffort(sessionKey, normalized);
    return this.getCurrentReasoningEffort(sessionKey);
  }

  resetModelConfig(sessionKey: string): { model: string; reasoningEffort: string } {
    this.sessionStore.clearModel(sessionKey);
    this.sessionStore.clearReasoningEffort(sessionKey);
    return {
      model: this.getCurrentModel(sessionKey),
      reasoningEffort: this.getCurrentReasoningEffort(sessionKey),
    };
  }

  getModelStatusText(sessionKey: string): string {
    return [
      `当前模型：${this.getCurrentModel(sessionKey)}`,
      `当前推理等级：${this.getCurrentReasoningEffort(sessionKey)}`,
      '可用命令：',
      '- /codex-model',
      '- /codex-model list',
      '- /codex-model <model>',
      '- /codex-model reasoning <effort>',
      '- /codex-model <model> <effort>',
      '- /codex-model reset',
    ].join('\n');
  }

  listModelHints(): string {
    return [
      `可选模型：${this.cfg.availableModels.join(', ')}`,
      `可选推理等级：${this.cfg.availableReasoningEfforts.join(', ')}`,
    ].join('\n');
  }

  resetSession(sessionKey: string): void {
    this.sessionStore.clearSession(sessionKey);
  }

  rememberTurn(sessionKey: string, userQuery: string, assistantReply: string): void {
    const nextHistory = this.trimHistory([
      ...this.sessionStore.getHistory(sessionKey),
      { role: 'user', content: userQuery },
      { role: 'assistant', content: assistantReply },
    ]);
    this.sessionStore.setHistory(sessionKey, nextHistory);
  }

  getCurrentWorkdir(sessionKey: string): string {
    return this.sessionStore.getWorkdir(sessionKey) || this.cfg.defaultWorkdir;
  }

  resetWorkdir(sessionKey: string): string {
    this.sessionStore.clearWorkdir(sessionKey);
    return this.getCurrentWorkdir(sessionKey);
  }

  listWorkdirHints(): string[] {
    const result = new Set<string>();
    for (const root of this.cfg.workdirRoots) {
      if (!fs.existsSync(root)) continue;
      try {
        result.add(path.normalize(root));
        const entries = fs.readdirSync(root, { withFileTypes: true });
        for (const entry of entries) {
          if (entry.isDirectory()) {
            result.add(path.join(root, entry.name));
          }
        }
      } catch {
        // ignore unreadable roots
      }
    }
    return [...result].sort((a, b) => a.localeCompare(b)).slice(0, 50);
  }

  resolveAndSetWorkdir(sessionKey: string, input: string): string {
    const resolved = this.resolveWorkdir(input);
    this.sessionStore.setWorkdir(sessionKey, resolved);
    return resolved;
  }

  private resolveWorkdir(input: string): string {
    const raw = input.trim();
    if (!raw) {
      throw new Error('工作目录不能为空。');
    }

    const candidates: string[] = [];
    if (path.isAbsolute(raw)) {
      candidates.push(path.normalize(raw));
    } else {
      candidates.push(path.resolve(this.cfg.defaultWorkdir, raw));
      for (const root of this.cfg.workdirRoots) {
        if (path.basename(root).toLowerCase() === raw.toLowerCase()) {
          candidates.push(path.normalize(root));
        }
        candidates.push(path.join(root, raw));
      }
    }

    for (const candidate of candidates) {
      if (fs.existsSync(candidate) && fs.statSync(candidate).isDirectory()) {
        return path.normalize(candidate);
      }
    }

    throw new Error(`找不到目录：${raw}`);
  }

  async ask(
    sessionKey: string,
    userQuery: string,
    workdir?: string,
    onProgress?: (update: CodexBridgeProgressUpdate) => void | Promise<void>,
    images: CodexBridgeImageInput[] = []
  ): Promise<CodexBridgeAskResult> {
    if (!this.cfg.apiKey) {
      throw new Error('CODEX_BRIDGE_API_KEY/OPENAI_API_KEY is missing.');
    }
    await onProgress?.({
      stage: 'prepare',
      summary: '正在分析请求与当前会话上下文',
    });
    const currentModel = this.getCurrentModel(sessionKey);
    const currentReasoning = this.getCurrentReasoningEffort(sessionKey);
    const currentWorkdir = workdir || this.getCurrentWorkdir(sessionKey);
    const selected = this.selectRelevantSkills(sessionKey, userQuery);
    await onProgress?.({
      stage: 'skills',
      summary:
        selected.length > 0
          ? `已选择 Skills: ${selected.map(skill => skill.name).join(', ')}`
          : '本轮未命中额外 Skills',
    });
    const skillContext = this.loadSkillContext(selected);
    const workspaceContext = this.loadWorkspaceContext(currentWorkdir);
    await onProgress?.({
      stage: 'workspace',
      summary: workspaceContext
        ? '已加载当前工作目录的项目约束'
        : '当前工作目录下未找到额外项目约束文件',
    });
    const sessionHistory = this.sessionStore.getHistory(sessionKey);
    const historyInput = this.buildHistoryInput(sessionHistory);
    await onProgress?.({
      stage: 'history',
      summary:
        sessionHistory.length > 0
          ? `已带入最近 ${sessionHistory.length} 条本地会话记录`
          : '当前是新的桥接会话',
    });
    await onProgress?.({
      stage: 'images',
      summary: images.length > 0 ? `已接入 ${images.length} 张图片供模型分析` : '当前请求不含图片',
    });

    const systemPrompt = [
      'You are Codex bridge for Feishu.',
      'Answer in Chinese unless user requests otherwise.',
      'Use provided local skills as operating guidance when relevant.',
      'When local machine execution is clearly requested, use this exact protocol:',
      'First line must be one of:',
      'EXECUTE_POWERSHELL: <command>',
      'EXECUTE_CMD: <command>',
      'If the command is long, you may continue it on the following lines or inside a fenced code block.',
      'Do not stop the command just because of blank lines inside the script.',
      'If you add explanation, start it with NOTE: on a new line after the command.',
      'If execution is not needed, respond normally without these prefixes.',
      `CODEX_HOME=${this.cfg.codexHome}`,
      `CURRENT_WORKDIR=${currentWorkdir}`,
      'Assume shell commands should run relative to CURRENT_WORKDIR unless absolute paths are required.',
      '',
      '=== Workspace Context ===',
      workspaceContext || '(no workspace guidance found)',
      '',
      '=== Local Skill Context ===',
      skillContext || '(no skill selected)',
    ].join('\n');

    const userContent: Array<{ type: 'input_text'; text: string } | { type: 'input_image'; image_url: string }> = [];
    if (userQuery.trim()) {
      userContent.push({ type: 'input_text', text: userQuery });
    }
    for (const image of images) {
      userContent.push({ type: 'input_image', image_url: image.dataUrl });
    }
    if (userContent.length === 0) {
      throw new Error('桥接请求缺少可发送给模型的用户输入。');
    }

    const requestBody: any = {
      model: currentModel,
      input: [
        {
          role: 'system',
          content: [{ type: 'input_text', text: systemPrompt }],
        },
        ...historyInput,
        {
          role: 'user',
          content: userContent,
        },
      ],
      reasoning: {
        effort: currentReasoning,
      },
    };

    const endpoint = this.cfg.baseUrl.replace(/\/$/, '') + '/responses';
    await onProgress?.({
      stage: 'request',
      summary: `正在请求模型: ${currentModel} (${currentReasoning})`,
    });
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), this.cfg.timeoutMs);
    let resp: Response;
    try {
      resp = await fetch(endpoint, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${this.cfg.apiKey}`,
          'Content-Type': 'application/json',
          'api-key': this.cfg.apiKey,
        },
        body: JSON.stringify(requestBody),
        signal: ac.signal,
      });
    } finally {
      clearTimeout(timer);
    }

    const json = await resp.json();
    if (!resp.ok) {
      const msg = typeof json?.error?.message === 'string' ? json.error.message : JSON.stringify(json);
      throw new Error(`Codex bridge request failed (${resp.status}): ${msg}`);
    }
    await onProgress?.({
      stage: 'response',
      summary: '已收到模型输出，正在整理结果',
    });

    const rawText = extractOutputText(json) || '模型未返回文本输出。';
    const responseId = typeof json?.id === 'string' ? json.id : undefined;
    if (responseId) {
      this.sessionStore.setPreviousResponseId(sessionKey, responseId);
    }
    this.sessionStore.setSelectedSkills(
      sessionKey,
      selected.map(skill => skill.name)
    );

    const text = rawText.startsWith('EXECUTE_POWERSHELL:') || rawText.startsWith('EXECUTE_CMD:')
      ? rawText
      : truncateText(rawText, this.cfg.maxOutputChars);

    return {
      text,
      rawText,
      responseId,
      usedSkills: selected.map(s => s.name),
      contextUsedTokens: Number(json?.usage?.input_tokens || 0),
      maxContextTokens: this.cfg.maxContextTokens,
      model: currentModel,
      reasoningEffort: currentReasoning,
    };
  }

  private getSkillMetas(): SkillMeta[] {
    if (this.skillCache) return this.skillCache;
    if (!fs.existsSync(this.cfg.skillsDir)) {
      this.skillCache = [];
      return this.skillCache;
    }

    const dirs = fs.readdirSync(this.cfg.skillsDir, { withFileTypes: true });
    const metas: SkillMeta[] = [];
    for (const dir of dirs) {
      if (!dir.isDirectory()) continue;
      const skillFile = path.join(this.cfg.skillsDir, dir.name, 'SKILL.md');
      if (!fs.existsSync(skillFile)) continue;
      try {
        const raw = fs.readFileSync(skillFile, 'utf8');
        const fm = parseFrontmatter(raw);
        metas.push({
          name: fm.name || dir.name,
          description: fm.description || '',
          skillFile,
          aliases: buildSkillAliases(fm.name || dir.name),
          searchText: raw.slice(0, Math.max(this.cfg.maxSkillChars, 4000)),
        });
      } catch {
        // ignore broken skill files
      }
    }

    this.skillCache = metas;
    return metas;
  }

  private trimHistory(history: SessionMessage[]): SessionMessage[] {
    const normalized = history
      .map<SessionMessage>(item => ({
        role: item.role === 'assistant' ? 'assistant' : 'user',
        content: truncateText(item.content.trim(), this.cfg.maxOutputChars),
      }))
      .filter(item => item.content.length > 0);

    while (normalized.length > MAX_SESSION_HISTORY_MESSAGES) {
      normalized.shift();
    }

    let totalChars = normalized.reduce((sum, item) => sum + item.content.length, 0);
    while (normalized.length > 1 && totalChars > MAX_SESSION_HISTORY_CHARS) {
      const removed = normalized.shift();
      totalChars -= removed?.content.length || 0;
    }

    return normalized;
  }

  private buildHistoryInput(history: SessionMessage[]): any[] {
    return history.map(item => ({
      role: item.role,
      content: [
        {
          type: item.role === 'assistant' ? 'output_text' : 'input_text',
          text: item.content,
        },
      ],
    }));
  }

  private findNearestWorkspaceFile(workdir: string, fileName: string): string | undefined {
    let current = path.resolve(workdir);
    while (true) {
      const candidate = path.join(current, fileName);
      if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
        return candidate;
      }
      const parent = path.dirname(current);
      if (parent === current) {
        return undefined;
      }
      current = parent;
    }
  }

  private loadWorkspaceContext(workdir: string): string {
    const agentsFile = this.findNearestWorkspaceFile(workdir, 'AGENTS.md');
    if (!agentsFile) {
      return '';
    }

    try {
      const raw = fs.readFileSync(agentsFile, 'utf8');
      return [
        `workdir: ${workdir}`,
        `agents: ${agentsFile}`,
        truncateText(raw, Math.min(this.cfg.maxSkillChars, 4000)),
      ].join('\n');
    } catch {
      return '';
    }
  }

  private getSessionSkills(sessionKey: string, all: SkillMeta[]): SkillMeta[] {
    const previousNames = this.sessionStore.getSelectedSkills(sessionKey);
    if (previousNames.length === 0) {
      return [];
    }
    const previousSet = new Set(previousNames.map(name => name.toLowerCase()));
    return all.filter(skill => previousSet.has(skill.name.toLowerCase()));
  }

  private mergeSkillSets(primary: SkillMeta[], secondary: SkillMeta[]): SkillMeta[] {
    const merged: SkillMeta[] = [];
    const seen = new Set<string>();
    for (const skill of [...primary, ...secondary]) {
      const key = `${skill.name}::${skill.skillFile}`.toLowerCase();
      if (seen.has(key)) {
        continue;
      }
      seen.add(key);
      merged.push(skill);
      if (merged.length >= this.cfg.maxSkills) {
        break;
      }
    }
    return merged;
  }

  private isLikelyFollowUpQuery(query: string): boolean {
    const trimmed = query.trim();
    if (!trimmed || trimmed.length > 40) {
      return false;
    }
    return FOLLOW_UP_QUERY_PATTERNS.some(pattern => pattern.test(trimmed));
  }

  private selectRelevantSkills(sessionKey: string, query: string): SkillMeta[] {
    const all = this.getSkillMetas();
    if (all.length === 0) return [];

    const lowered = query.toLowerCase();
    const mentionMatches = [...lowered.matchAll(/\$([a-z0-9._-]+)/g)].map(m => m[1]);
    if (mentionMatches.length > 0) {
      const selected = all.filter(s =>
        mentionMatches.some(m => m === s.name.toLowerCase() || m === path.basename(path.dirname(s.skillFile)).toLowerCase())
      );
      if (selected.length > 0) {
        return selected.slice(0, this.cfg.maxSkills);
      }
    }

    const sessionSkills = this.getSessionSkills(sessionKey, all);
    const tokens = extractMatchTokens(query);
    const scored = all
      .map(skill => {
        const hay = `${skill.name} ${skill.description} ${skill.searchText}`.toLowerCase();
        let score = lowered.includes(skill.name.toLowerCase()) ? 5 : 0;
        for (const alias of skill.aliases) {
          if (lowered.includes(alias)) {
            score += 3;
          }
        }
        for (const tk of tokens) {
          if (tk.length < 2) continue;
          if (hay.includes(tk)) score += 1;
        }
        return { skill, score };
      })
      .sort((a, b) => b.score - a.score);

    const filtered = scored.filter(s => s.score > 0).map(s => s.skill);
    if (filtered.length > 0) {
      return this.mergeSkillSets(filtered, sessionSkills);
    }

    if (sessionSkills.length > 0 && this.isLikelyFollowUpQuery(query)) {
      return sessionSkills.slice(0, this.cfg.maxSkills);
    }

    const picked = scored.map(s => s.skill).slice(0, this.cfg.maxSkills);
    return picked;
  }

  private loadSkillContext(skills: SkillMeta[]): string {
    if (skills.length === 0) return '';
    const parts: string[] = [];
    for (const skill of skills) {
      try {
        const raw = fs.readFileSync(skill.skillFile, 'utf8');
        parts.push(
          [
            `### Skill: ${skill.name}`,
            `description: ${skill.description}`,
            `path: ${skill.skillFile}`,
            truncateText(raw, this.cfg.maxSkillChars),
          ].join('\n')
        );
      } catch {
        // ignore read error
      }
    }
    return parts.join('\n\n');
  }
}
