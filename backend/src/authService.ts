import * as crypto from 'crypto';
import { DatabaseService, UserDbRow } from './dbService';

export interface UserProfile {
  id: string;
  email: string;
  name: string;
  role: 'admin' | 'operator' | 'viewer';
  createdAt: string;
  telegramChatId?: string;
}

export interface AuthResponse {
  success: boolean;
  user?: UserProfile;
  token?: string;
  error?: string;
}

export class AuthService {
  private jwtSecret: string;
  public readonly ready: Promise<void>;

  constructor(private db: DatabaseService) {
    this.jwtSecret = process.env.JWT_SECRET || crypto.randomBytes(32).toString('hex');
    this.ready = db ? db.ready.then(() => this.seedDefaultAdmin()) : Promise.resolve();
  }

  // Ensure default administrator account exists in database
  private async seedDefaultAdmin(): Promise<void> {
    try {
      const existing = await this.db.findUserByEmail('admin@uptimepulse.io');
      if (!existing) {
        const salt = crypto.randomBytes(16).toString('hex');
        const passwordHash = this.hashPassword('bsuir2026', salt);
        const adminUser: UserDbRow = {
          id: 'usr_admin_default',
          email: 'admin@uptimepulse.io',
          password_hash: passwordHash,
          salt: salt,
          name: 'System Administrator',
          role: 'admin',
          created_at: new Date().toISOString(),
          telegram_chat_id: process.env.TELEGRAM_CHAT_ID || undefined
        };
        await this.db.createUser(adminUser);
        console.log('[Auth] Default administrator account seeded into PostgreSQL users table.');
      }
    } catch (err: any) {
      console.warn('[Auth] Admin account verification note:', err.message);
    }
  }

  // Password hashing using Node.js crypto PBKDF2 with SHA-512
  private hashPassword(password: string, salt: string): string {
    return crypto.pbkdf2Sync(password, salt, 10000, 64, 'sha512').toString('hex');
  }

  // Issue HMAC-SHA256 signed JWT token
  private createToken(user: UserProfile): string {
    const header = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');
    const payload = Buffer.from(JSON.stringify({
      sub: user.id,
      email: user.email,
      name: user.name,
      role: user.role,
      tg: user.telegramChatId || '',
      exp: Math.floor(Date.now() / 1000) + (7 * 24 * 3600) // 7 days expiration
    })).toString('base64url');

    const signature = crypto.createHmac('sha256', this.jwtSecret)
      .update(`${header}.${payload}`)
      .digest('base64url');

    return `${header}.${payload}.${signature}`;
  }

  // Verify and decode JWT token
  public verifyToken(token: string): UserProfile | null {
    try {
      const parts = token.split('.');
      if (parts.length !== 3) return null;

      const [header, payload, signature] = parts;
      const expectedSignature = crypto.createHmac('sha256', this.jwtSecret)
        .update(`${header}.${payload}`)
        .digest('base64url');

      if (signature !== expectedSignature) return null;

      const decodedPayload = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
      if (decodedPayload.exp && decodedPayload.exp < Math.floor(Date.now() / 1000)) {
        return null;
      }

      return {
        id: decodedPayload.sub,
        email: decodedPayload.email,
        name: decodedPayload.name,
        role: decodedPayload.role,
        telegramChatId: decodedPayload.tg || undefined,
        createdAt: ''
      };
    } catch {
      return null;
    }
  }

  public async getProfile(userId: string): Promise<UserProfile | null> {
    const row = await this.db.findUserById(userId);
    if (!row) return null;
    return {
      id: row.id,
      email: row.email,
      name: row.name,
      role: row.role,
      createdAt: row.created_at,
      telegramChatId: row.telegram_chat_id || undefined
    };
  }

  public async updateProfile(userId: string, name?: string, telegramChatId?: string): Promise<{ success: boolean; user?: UserProfile; error?: string }> {
    const user = await this.db.findUserById(userId);
    if (!user) return { success: false, error: 'User not found' };

    await this.db.updateUserProfile(userId, name, telegramChatId);
    const updated = await this.getProfile(userId);
    return { success: true, user: updated || undefined };
  }

  // Register new user directly into PostgreSQL database
  public async register(email: string, password: string, name: string): Promise<AuthResponse> {
    if (!email || !password || password.length < 6) {
      return { success: false, error: 'Password must be at least 6 characters' };
    }

    const cleanEmail = email.toLowerCase().trim();
    const existing = await this.db.findUserByEmail(cleanEmail);
    if (existing) {
      return { success: false, error: 'User with this email is already registered' };
    }

    const salt = crypto.randomBytes(16).toString('hex');
    const passwordHash = this.hashPassword(password, salt);
    const userId = `usr_${Date.now()}_${Math.random().toString(36).substring(2, 6)}`;
    const userRole = 'operator';
    const createdAt = new Date().toISOString();

    const newUser: UserDbRow = {
      id: userId,
      email: cleanEmail,
      password_hash: passwordHash,
      salt,
      name: (name || 'DevOps Operator').trim(),
      role: userRole,
      created_at: createdAt
    };

    await this.db.createUser(newUser);

    const profile: UserProfile = {
      id: userId,
      email: cleanEmail,
      name: newUser.name,
      role: userRole,
      createdAt
    };

    const token = this.createToken(profile);
    return { success: true, user: profile, token };
  }

  // Authenticate user against PostgreSQL credentials
  public async login(email: string, password: string): Promise<AuthResponse> {
    const cleanEmail = (email || '').toLowerCase().trim();
    if (!cleanEmail || !password) {
      return { success: false, error: 'Email and password are required' };
    }

    const row = await this.db.findUserByEmail(cleanEmail);
    if (!row) {
      return { success: false, error: 'User with this email not found' };
    }

    const hash = this.hashPassword(password, row.salt);
    if (hash !== row.password_hash) {
      return { success: false, error: 'Invalid password' };
    }

    const profile: UserProfile = {
      id: row.id,
      email: row.email,
      name: row.name,
      role: row.role,
      createdAt: row.created_at,
      telegramChatId: row.telegram_chat_id || undefined
    };

    const token = this.createToken(profile);
    return { success: true, user: profile, token };
  }
}
