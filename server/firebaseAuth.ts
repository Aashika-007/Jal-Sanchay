import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import type express from 'express';
import { initializeApp, getApps } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export interface AuthenticatedUser {
  uid: string;
  email: string | null;
  emailVerified: boolean;
  provider: string;
}

export interface AuthenticatedRequest extends express.Request {
  authUser?: AuthenticatedUser;
}

function resolveFirebaseProjectId(): string {
  const envId = (
    process.env.FIREBASE_PROJECT_ID ||
    process.env.VITE_FIREBASE_PROJECT_ID ||
    process.env.GOOGLE_CLOUD_PROJECT ||
    ''
  ).trim();
  if (envId) return envId;

  const configCandidates = [
    path.resolve(__dirname, '..', 'firebase-applet-config.json'),
    path.resolve(process.cwd(), 'firebase-applet-config.json'),
  ];
  for (const candidate of configCandidates) {
    try {
      if (fs.existsSync(candidate)) {
        const parsed = JSON.parse(fs.readFileSync(candidate, 'utf8')) as { projectId?: string };
        if (parsed?.projectId && typeof parsed.projectId === 'string') {
          return parsed.projectId.trim();
        }
      }
    } catch {
      // continue checking next candidate
    }
  }
  throw new Error('FIREBASE_PROJECT_ID is not configured and firebase-applet-config.json was not found.');
}

let cachedAuth: ReturnType<typeof getAuth> | null = null;

function getFirebaseAdminAuth() {
  if (cachedAuth) return cachedAuth;
  const projectId = resolveFirebaseProjectId();
  const app = getApps().length > 0 ? getApps()[0] : initializeApp({ projectId });
  cachedAuth = getAuth(app);
  return cachedAuth;
}

export function extractBearerToken(req: express.Request): string | null {
  const header = req.headers.authorization;
  if (!header || typeof header !== 'string') return null;
  const parts = header.trim().split(/\s+/);
  if (parts.length !== 2 || parts[0].toLowerCase() !== 'bearer') return null;
  const token = parts[1].trim();
  if (!token || token.length > 8192) return null;
  return token;
}

export async function verifyRequestToken(req: express.Request): Promise<AuthenticatedUser | null> {
  const token = extractBearerToken(req);
  if (!token) return null;
  const decoded = await getFirebaseAdminAuth().verifyIdToken(token);
  const provider =
    typeof decoded.firebase?.sign_in_provider === 'string'
      ? decoded.firebase.sign_in_provider
      : 'unknown';
  return {
    uid: decoded.uid,
    email: typeof decoded.email === 'string' ? decoded.email : null,
    emailVerified: Boolean(decoded.email_verified),
    provider,
  };
}

export async function requireFirebaseAuth(
  req: AuthenticatedRequest,
  res: express.Response,
  next: express.NextFunction
) {
  const token = extractBearerToken(req);
  if (!token) {
    res.status(401).json({
      success: false,
      error: 'Authentication required. Sign in and include a valid Firebase Bearer token.',
    });
    return;
  }

  try {
    const decoded = await getFirebaseAdminAuth().verifyIdToken(token);
    const provider =
      typeof decoded.firebase?.sign_in_provider === 'string'
        ? decoded.firebase.sign_in_provider
        : 'unknown';

    if (provider === 'password' && decoded.email_verified !== true) {
      res.status(403).json({
        success: false,
        error: 'Email verification is required before accessing this endpoint.',
      });
      return;
    }

    req.authUser = {
      uid: decoded.uid,
      email: typeof decoded.email === 'string' ? decoded.email : null,
      emailVerified: Boolean(decoded.email_verified),
      provider,
    };
    next();
  } catch (err: unknown) {
    const code = (err as { code?: string })?.code || '';
    const expired = code === 'auth/id-token-expired';
    res.status(401).json({
      success: false,
      error: expired
        ? 'Your session token has expired. Refresh authentication and retry.'
        : 'Invalid or rejected Firebase authentication token.',
    });
  }
}
