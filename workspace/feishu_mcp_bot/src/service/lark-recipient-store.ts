import fs from 'fs';
import path from 'path';

export interface LarkRecipientRecord {
  openId: string;
  provider: 'feishu';
  chatId?: string;
  name?: string;
  remark?: string;
  approvedAt?: number;
  lastSeenAt: number;
}

interface LarkRecipientState {
  users: Record<string, LarkRecipientRecord>;
}

const EMPTY_STATE: LarkRecipientState = { users: {} };

export class LarkRecipientStore {
  private state: LarkRecipientState = { ...EMPTY_STATE };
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
      const parsed = JSON.parse(raw) as LarkRecipientState;
      if (parsed && parsed.users && typeof parsed.users === 'object') {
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

  get(openId: string): LarkRecipientRecord | undefined {
    this.load();
    return this.state.users[openId];
  }

  isApproved(openId: string): boolean {
    this.load();
    return Boolean(this.state.users[openId]?.approvedAt);
  }

  observeMessage(input: { openId: string; chatId?: string; name?: string }): LarkRecipientRecord {
    this.load();
    const current = this.state.users[input.openId] || {
      openId: input.openId,
      provider: 'feishu' as const,
      lastSeenAt: Date.now(),
    };
    const next: LarkRecipientRecord = {
      ...current,
      openId: input.openId,
      provider: 'feishu',
      chatId: input.chatId || current.chatId,
      name: input.name || current.name,
      lastSeenAt: Date.now(),
    };
    this.state.users[input.openId] = next;
    this.save();
    return next;
  }

  setRemark(openId: string, remark: string): LarkRecipientRecord {
    this.load();
    const current = this.state.users[openId] || {
      openId,
      provider: 'feishu' as const,
      lastSeenAt: Date.now(),
    };
    const next: LarkRecipientRecord = {
      ...current,
      openId,
      provider: 'feishu',
      remark,
      lastSeenAt: current.lastSeenAt || Date.now(),
    };
    this.state.users[openId] = next;
    this.save();
    return next;
  }

  approve(openId: string, input: { chatId?: string; name?: string; remark?: string }): LarkRecipientRecord {
    this.load();
    const current = this.state.users[openId] || {
      openId,
      provider: 'feishu' as const,
      lastSeenAt: Date.now(),
    };
    const next: LarkRecipientRecord = {
      ...current,
      openId,
      provider: 'feishu',
      chatId: input.chatId || current.chatId,
      name: input.name || current.name,
      remark: input.remark || current.remark,
      approvedAt: Date.now(),
      lastSeenAt: current.lastSeenAt || Date.now(),
    };
    this.state.users[openId] = next;
    this.save();
    return next;
  }
}
