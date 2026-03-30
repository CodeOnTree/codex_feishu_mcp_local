import fs from 'fs';
import path from 'path';

export interface SessionMessage {
  role: 'user' | 'assistant';
  content: string;
}

interface SessionRecord {
  previousResponseId?: string;
  workdir?: string;
  model?: string;
  reasoningEffort?: string;
  selectedSkills?: string[];
  history?: SessionMessage[];
  updatedAt: number;
}

interface SessionState {
  sessions: Record<string, SessionRecord>;
}

const EMPTY_STATE: SessionState = { sessions: {} };

export class CodexSessionStore {
  private state: SessionState = { ...EMPTY_STATE };
  private loaded = false;

  constructor(private readonly filePath: string) {}

  private ensureDir() {
    const dir = path.dirname(this.filePath);
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
  }

  private load(): void {
    if (this.loaded) return;
    this.loaded = true;
    if (!fs.existsSync(this.filePath)) {
      this.state = { ...EMPTY_STATE };
      return;
    }
    try {
      const raw = fs.readFileSync(this.filePath, 'utf8');
      const parsed = JSON.parse(raw) as SessionState;
      if (parsed && parsed.sessions && typeof parsed.sessions === 'object') {
        this.state = parsed;
      } else {
        this.state = { ...EMPTY_STATE };
      }
    } catch {
      this.state = { ...EMPTY_STATE };
    }
  }

  private save(): void {
    this.ensureDir();
    fs.writeFileSync(this.filePath, JSON.stringify(this.state, null, 2), 'utf8');
  }

  getPreviousResponseId(sessionKey: string): string | undefined {
    this.load();
    const record = this.state.sessions[sessionKey];
    return record?.previousResponseId;
  }

  setPreviousResponseId(sessionKey: string, responseId: string): void {
    this.load();
    const current = this.state.sessions[sessionKey] || { updatedAt: Date.now() };
    this.state.sessions[sessionKey] = {
      ...current,
      previousResponseId: responseId,
      updatedAt: Date.now(),
    };
    this.save();
  }

  getWorkdir(sessionKey: string): string | undefined {
    this.load();
    return this.state.sessions[sessionKey]?.workdir;
  }

  setWorkdir(sessionKey: string, workdir: string): void {
    this.load();
    const current = this.state.sessions[sessionKey] || { updatedAt: Date.now() };
    this.state.sessions[sessionKey] = {
      ...current,
      workdir,
      updatedAt: Date.now(),
    };
    this.save();
  }

  getModel(sessionKey: string): string | undefined {
    this.load();
    return this.state.sessions[sessionKey]?.model;
  }

  setModel(sessionKey: string, model: string): void {
    this.load();
    const current = this.state.sessions[sessionKey] || { updatedAt: Date.now() };
    this.state.sessions[sessionKey] = {
      ...current,
      model,
      updatedAt: Date.now(),
    };
    this.save();
  }

  clearModel(sessionKey: string): void {
    this.load();
    const current = this.state.sessions[sessionKey];
    if (!current) return;
    delete current.model;
    current.updatedAt = Date.now();
    this.state.sessions[sessionKey] = current;
    this.save();
  }

  getReasoningEffort(sessionKey: string): string | undefined {
    this.load();
    return this.state.sessions[sessionKey]?.reasoningEffort;
  }

  setReasoningEffort(sessionKey: string, reasoningEffort: string): void {
    this.load();
    const current = this.state.sessions[sessionKey] || { updatedAt: Date.now() };
    this.state.sessions[sessionKey] = {
      ...current,
      reasoningEffort,
      updatedAt: Date.now(),
    };
    this.save();
  }

  getSelectedSkills(sessionKey: string): string[] {
    this.load();
    const selectedSkills = this.state.sessions[sessionKey]?.selectedSkills;
    if (!Array.isArray(selectedSkills)) {
      return [];
    }
    return selectedSkills
      .map(item => (typeof item === 'string' ? item.trim() : ''))
      .filter(Boolean);
  }

  setSelectedSkills(sessionKey: string, selectedSkills: string[]): void {
    this.load();
    const normalized = [...new Set(selectedSkills.map(item => item.trim()).filter(Boolean))];
    const current = this.state.sessions[sessionKey] || { updatedAt: Date.now() };
    this.state.sessions[sessionKey] = {
      ...current,
      selectedSkills: normalized,
      updatedAt: Date.now(),
    };
    this.save();
  }

  getHistory(sessionKey: string): SessionMessage[] {
    this.load();
    const history = this.state.sessions[sessionKey]?.history;
    if (!Array.isArray(history)) {
      return [];
    }
    return history
      .map<SessionMessage>(item => ({
        role: item?.role === 'assistant' ? 'assistant' : 'user',
        content: typeof item?.content === 'string' ? item.content.trim() : '',
      }))
      .filter(item => item.content.length > 0);
  }

  setHistory(sessionKey: string, history: SessionMessage[]): void {
    this.load();
    const normalized = history
      .map<SessionMessage>(item => ({
        role: item.role === 'assistant' ? 'assistant' : 'user',
        content: item.content.trim(),
      }))
      .filter(item => item.content.length > 0);
    const current = this.state.sessions[sessionKey] || { updatedAt: Date.now() };
    this.state.sessions[sessionKey] = {
      ...current,
      history: normalized,
      updatedAt: Date.now(),
    };
    this.save();
  }

  clearReasoningEffort(sessionKey: string): void {
    this.load();
    const current = this.state.sessions[sessionKey];
    if (!current) return;
    delete current.reasoningEffort;
    current.updatedAt = Date.now();
    this.state.sessions[sessionKey] = current;
    this.save();
  }

  clearWorkdir(sessionKey: string): void {
    this.load();
    const current = this.state.sessions[sessionKey];
    if (!current) return;
    delete current.workdir;
    current.updatedAt = Date.now();
    this.state.sessions[sessionKey] = current;
    this.save();
  }

  clearSession(sessionKey: string): void {
    this.load();
    delete this.state.sessions[sessionKey];
    this.save();
  }
}
