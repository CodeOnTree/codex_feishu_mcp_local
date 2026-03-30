import fs from 'fs';
import path from 'path';

export interface PersistedAuthToken {
  accessToken: string;
  refreshToken?: string;
  expiresAt: number;
  refreshTokenExpiresAt?: number;
}

interface AuthStoreShape {
  users: Record<string, PersistedAuthToken>;
}

const EMPTY_STORE: AuthStoreShape = { users: {} };

export class AuthStore {
  private readonly filePath: string;
  private cache: AuthStoreShape | null = null;

  constructor(filePath?: string) {
    this.filePath = filePath || path.join(process.cwd(), 'output', 'lark-auth-store.json');
  }

  private ensureLoaded() {
    if (this.cache) return;
    if (!fs.existsSync(this.filePath)) {
      this.cache = { ...EMPTY_STORE };
      return;
    }
    try {
      const raw = fs.readFileSync(this.filePath, 'utf8');
      const parsed = JSON.parse(raw) as AuthStoreShape;
      this.cache = parsed && parsed.users ? parsed : { ...EMPTY_STORE };
    } catch {
      this.cache = { ...EMPTY_STORE };
    }
  }

  private save() {
    this.ensureLoaded();
    const dir = path.dirname(this.filePath);
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
    fs.writeFileSync(this.filePath, JSON.stringify(this.cache, null, 2), 'utf8');
  }

  get(userId: string): PersistedAuthToken | undefined {
    this.ensureLoaded();
    return this.cache!.users[userId];
  }

  set(userId: string, token: PersistedAuthToken): void {
    this.ensureLoaded();
    this.cache!.users[userId] = token;
    this.save();
  }

  remove(userId: string): void {
    this.ensureLoaded();
    delete this.cache!.users[userId];
    this.save();
  }
}
