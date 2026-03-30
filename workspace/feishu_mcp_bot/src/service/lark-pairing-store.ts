import fs from 'fs';
import path from 'path';

export interface LarkPendingPairing {
  provider: 'feishu';
  code: string;
  openId: string;
  chatId: string;
  status: 'pending' | 'approved';
  remark?: string;
  createdAt: number;
  approvedAt?: number;
  expiresAt: number;
}

interface LarkPairingState {
  pairings: Record<string, LarkPendingPairing>;
}

const EMPTY_STATE: LarkPairingState = { pairings: {} };
const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

function randomCode(length: number): string {
  let result = '';
  for (let i = 0; i < length; i += 1) {
    result += CODE_ALPHABET[Math.floor(Math.random() * CODE_ALPHABET.length)];
  }
  return result;
}

export class LarkPairingStore {
  private state: LarkPairingState = { ...EMPTY_STATE };
  private loaded = false;

  constructor(
    private readonly filePath: string,
    private readonly ttlMs: number = 24 * 60 * 60 * 1000
  ) {}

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
      const parsed = JSON.parse(raw) as LarkPairingState;
      if (parsed && parsed.pairings && typeof parsed.pairings === 'object') {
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

  private pruneExpired(now: number) {
    for (const [code, pairing] of Object.entries(this.state.pairings)) {
      if (pairing.status === 'pending' && pairing.expiresAt <= now) {
        delete this.state.pairings[code];
      }
    }
  }

  private generateUniqueCode(): string {
    let code = randomCode(8);
    while (this.state.pairings[code]) {
      code = randomCode(8);
    }
    return code;
  }

  createOrRefresh(openId: string, chatId: string): LarkPendingPairing {
    this.load();
    const now = Date.now();
    this.pruneExpired(now);
    for (const pairing of Object.values(this.state.pairings)) {
      if (
        pairing.status === 'pending' &&
        pairing.openId === openId &&
        pairing.chatId === chatId &&
        pairing.expiresAt > now
      ) {
        this.save();
        return pairing;
      }
    }

    const code = this.generateUniqueCode();
    const pairing: LarkPendingPairing = {
      provider: 'feishu',
      code,
      openId,
      chatId,
      status: 'pending',
      createdAt: now,
      expiresAt: now + this.ttlMs,
    };
    this.state.pairings[code] = pairing;
    this.save();
    return pairing;
  }

  getPending(code: string): LarkPendingPairing | undefined {
    this.load();
    const now = Date.now();
    this.pruneExpired(now);
    const pairing = this.state.pairings[code.trim().toUpperCase()];
    if (!pairing || pairing.status !== 'pending' || pairing.expiresAt <= now) {
      this.save();
      return undefined;
    }
    return pairing;
  }

  approve(code: string, remark?: string): LarkPendingPairing | undefined {
    this.load();
    const pairing = this.getPending(code);
    if (!pairing) return undefined;
    const normalizedCode = code.trim().toUpperCase();
    const next: LarkPendingPairing = {
      ...pairing,
      status: 'approved',
      remark: remark || pairing.remark,
      approvedAt: Date.now(),
    };
    this.state.pairings[normalizedCode] = next;
    this.save();
    return next;
  }
}
