import crypto from 'node:crypto';

const COOKIE_NAME = 'pcbuild_session';
const SESSION_TTL_SECONDS = 12 * 60 * 60;
const COOKIE_PATH = process.env.APP_BASE_PATH || '/';

function safeEqual(left, right) {
  const a = Buffer.from(String(left));
  const b = Buffer.from(String(right));
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

function signature(payload, secret) {
  return crypto.createHmac('sha256', secret).update(payload).digest('base64url');
}

export function authEnabled() {
  return Boolean(process.env.APP_PASSWORD);
}

export function verifyPassword(candidate) {
  const expected = process.env.APP_PASSWORD;
  return Boolean(expected && safeEqual(candidate ?? '', expected));
}

export function createSessionCookie() {
  const secret = process.env.SESSION_SECRET || process.env.APP_PASSWORD;
  const expiresAt = Math.floor(Date.now() / 1000) + SESSION_TTL_SECONDS;
  const payload = String(expiresAt);
  const token = `${payload}.${signature(payload, secret)}`;
  const secure = process.env.NODE_ENV === 'production' ? '; Secure' : '';
  return `${COOKIE_NAME}=${token}; HttpOnly; SameSite=Strict; Path=${COOKIE_PATH}; Max-Age=${SESSION_TTL_SECONDS}${secure}`;
}

export function clearSessionCookie() {
  const secure = process.env.NODE_ENV === 'production' ? '; Secure' : '';
  return `${COOKIE_NAME}=; HttpOnly; SameSite=Strict; Path=${COOKIE_PATH}; Max-Age=0${secure}`;
}

export function hasValidSession(request) {
  if (!authEnabled()) return true;
  const cookieHeader = request.headers.cookie || '';
  const cookie = cookieHeader.split(';').map((value) => value.trim()).find((value) => value.startsWith(`${COOKIE_NAME}=`));
  if (!cookie) return false;

  const token = cookie.slice(COOKIE_NAME.length + 1);
  const separator = token.indexOf('.');
  if (separator < 1) return false;

  const payload = token.slice(0, separator);
  const suppliedSignature = token.slice(separator + 1);
  const expiresAt = Number(payload);
  if (!Number.isFinite(expiresAt) || expiresAt <= Math.floor(Date.now() / 1000)) return false;

  const secret = process.env.SESSION_SECRET || process.env.APP_PASSWORD;
  return safeEqual(suppliedSignature, signature(payload, secret));
}
