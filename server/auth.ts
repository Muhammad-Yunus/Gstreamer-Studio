import crypto from 'crypto';
import type { Request, Response, NextFunction } from 'express';
import jwt from 'jsonwebtoken';
import { eq, and } from 'drizzle-orm';
import { db } from '../src/db/index.ts';
import { apiKeys, users } from '../src/db/schema.ts';

const RUNTIME_JWT_SECRET =
  process.env.JWT_SECRET && process.env.JWT_SECRET.length >= 16
    ? process.env.JWT_SECRET
    : crypto.randomBytes(32).toString('hex');

export interface AuthenticatedUser {
  id: string;
  email: string;
  name: string;
  role: string;
}

export interface IngestContext {
  apiKeyId: string;
  userId: string;
  keyName: string;
}

declare global {
  namespace Express {
    interface Request {
      user?: AuthenticatedUser;
      ingestAuth?: IngestContext;
    }
  }
}

export function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(password, salt, 64).toString('hex');
  return `${salt}:${derived}`;
}

export function verifyPassword(password: string, storedHash: string): boolean {
  const parts = storedHash.split(':');
  if (parts.length !== 2) return false;
  const [salt, keyHex] = parts;
  if (!salt || !keyHex) return false;
  const keyBuf = Buffer.from(keyHex, 'hex');
  const derived = crypto.scryptSync(password, salt, 64);
  if (keyBuf.length !== derived.length) return false;
  return crypto.timingSafeEqual(keyBuf, derived);
}

export function signUserToken(user: AuthenticatedUser): string {
  return jwt.sign(
    {
      sub: user.id,
      email: user.email,
      name: user.name,
      role: user.role,
    },
    RUNTIME_JWT_SECRET,
    { expiresIn: '7d' }
  );
}

export function verifyUserToken(token: string): AuthenticatedUser | null {
  try {
    const payload = jwt.verify(token, RUNTIME_JWT_SECRET) as jwt.JwtPayload;
    if (!payload.sub || typeof payload.email !== 'string') return null;
    return {
      id: payload.sub,
      email: payload.email,
      name: typeof payload.name === 'string' ? payload.name : 'Operator',
      role: typeof payload.role === 'string' ? payload.role : 'operator',
    };
  } catch {
    return null;
  }
}

export function hashApiKey(rawKey: string): string {
  return crypto.createHash('sha256').update(rawKey).digest('hex');
}

export function generateApiKey(): { rawKey: string; keyPrefix: string; keyHash: string } {
  const secret = crypto.randomBytes(24).toString('hex');
  const rawKey = `gs_live_${secret}`;
  const keyPrefix = rawKey.slice(0, 14);
  const keyHash = hashApiKey(rawKey);
  return { rawKey, keyPrefix, keyHash };
}

function parseCookie(cookieHeader: string | undefined, name: string): string | null {
  if (!cookieHeader) return null;
  const pairs = cookieHeader.split(';');
  for (const pair of pairs) {
    const idx = pair.indexOf('=');
    if (idx === -1) continue;
    const k = pair.slice(0, idx).trim();
    if (k === name) {
      return decodeURIComponent(pair.slice(idx + 1).trim());
    }
  }
  return null;
}

export function setSessionCookie(res: Response, token: string): void {
  res.cookie('gs_session', token, {
    httpOnly: true,
    secure: true,
    sameSite: 'none',
    partitioned: true,
    maxAge: 7 * 24 * 60 * 60 * 1000,
    path: '/',
  });
}

export function clearSessionCookie(res: Response): void {
  res.clearCookie('gs_session', {
    httpOnly: true,
    secure: true,
    sameSite: 'none',
    partitioned: true,
    path: '/',
  });
}

export async function requireUserAuth(
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> {
  const authHeader = req.headers.authorization;
  let token: string | null = null;
  let usedCookie = false;

  if (authHeader && authHeader.startsWith('Bearer ')) {
    token = authHeader.slice(7).trim();
  } else {
    token = parseCookie(req.headers.cookie, 'gs_session');
    usedCookie = Boolean(token);
  }

  if (!token) {
    res.status(401).json({ error: 'Authentication required' });
    return;
  }

  if (usedCookie && ['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method)) {
    const requestedWith = req.headers['x-requested-with'];
    const origin = req.headers.origin;
    const host = req.headers['x-forwarded-host'] || req.headers.host;
    let originMatches = false;
    if (origin && host) {
      try {
        originMatches = new URL(origin).host === String(host);
      } catch {
        originMatches = false;
      }
    }
    if (requestedWith !== 'GstremerStudio' && !originMatches) {
      res.status(403).json({ error: 'CSRF validation failed' });
      return;
    }
  }

  const decoded = verifyUserToken(token);
  if (!decoded) {
    res.status(401).json({ error: 'Invalid or expired session' });
    return;
  }

  const [dbUser] = await db
    .select({
      id: users.id,
      email: users.email,
      name: users.name,
      role: users.role,
    })
    .from(users)
    .where(eq(users.id, decoded.id))
    .limit(1);

  if (!dbUser) {
    res.status(401).json({ error: 'User account not found' });
    return;
  }

  req.user = dbUser;
  next();
}

export async function requireIngestApiKey(
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> {
  const headerKey = req.headers['x-api-key'];
  const authHeader = req.headers.authorization;

  let rawKey = typeof headerKey === 'string' ? headerKey.trim() : '';
  if (!rawKey && authHeader && authHeader.startsWith('ApiKey ')) {
    rawKey = authHeader.slice(7).trim();
  }

  if (!rawKey || !rawKey.startsWith('gs_live_')) {
    res.status(401).json({ error: 'Valid x-api-key header required for ingest API' });
    return;
  }

  const digest = hashApiKey(rawKey);
  const [matched] = await db
    .select({
      id: apiKeys.id,
      userId: apiKeys.userId,
      name: apiKeys.name,
    })
    .from(apiKeys)
    .where(and(eq(apiKeys.keyHash, digest), eq(apiKeys.isActive, true)))
    .limit(1);

  if (!matched) {
    res.status(401).json({ error: 'Invalid or revoked ingest API key' });
    return;
  }

  req.ingestAuth = {
    apiKeyId: matched.id,
    userId: matched.userId,
    keyName: matched.name,
  };

  // Update lastUsedAt asynchronously
  db.update(apiKeys)
    .set({ lastUsedAt: new Date() })
    .where(eq(apiKeys.id, matched.id))
    .catch(() => {});

  next();
}
