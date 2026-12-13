import { schnorr } from '@noble/curves/secp256k1.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex, utf8ToBytes } from './encoding';
import type { BlindRelayNode } from './types';

/**
 * انتقال از طریق رله‌های عمومی Nostr (NIP-01). هیچ سروری مال ما نیست:
 * هر بسته‌ی GEREH1 (که خودش رمزشده است) داخل یک رویداد با کلید امضای یک‌بارمصرف می‌رود.
 * رله فقط تگ صندوق (هش) و بایت‌های رمزشده را می‌بیند.
 */
export const NOSTR_KIND = 30078; // NIP-78: داده‌ی برنامه‌ای (در فید نمایش داده نمی‌شود)
export const FRAG_CHARS = 40_000; // سقف اندازه‌ی رویداد در بیشتر رله‌ها ~۶۴KB است
export const MAX_FRAGMENTS = 24;
const TTL_SEC = 24 * 3600;

export interface NostrEvent {
  id: string;
  pubkey: string;
  created_at: number;
  kind: number;
  tags: string[][];
  content: string;
  sig: string;
}

export const hexToBytes = (h: string): Uint8Array => {
  const out = new Uint8Array(h.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(h.slice(2 * i, 2 * i + 2), 16);
  return out;
};

export function eventId(ev: Pick<NostrEvent, 'pubkey' | 'created_at' | 'kind' | 'tags' | 'content'>): string {
  return bytesToHex(
    sha256(utf8ToBytes(JSON.stringify([0, ev.pubkey, ev.created_at, ev.kind, ev.tags, ev.content])))
  );
}

/** هر رویداد با یک کلید تصادفی امضا می‌شود تا رویدادها به هم/به شما وصل نشوند. */
export function makeEvent(content: string, tags: string[][]): NostrEvent {
  const sk = schnorr.utils.randomSecretKey();
  const pubkey = bytesToHex(schnorr.getPublicKey(sk));
  const base = { pubkey, created_at: Math.floor(Date.now() / 1000), kind: NOSTR_KIND, tags, content };
  const id = eventId(base);
  const sig = bytesToHex(schnorr.sign(hexToBytes(id), sk));
  return { id, ...base, sig };
}

export function verifyEvent(ev: NostrEvent): boolean {
  try {
    if (!ev || typeof ev.content !== 'string' || !Array.isArray(ev.tags)) return false;
    if (eventId(ev) !== ev.id) return false;
    return schnorr.verify(hexToBytes(ev.sig), hexToBytes(ev.id), hexToBytes(ev.pubkey));
  } catch {
    return false;
  }
}

export function buildWireEvents(env: { id: string; mailboxTag: string; wire: string }): NostrEvent[] | null {
  const n = Math.max(1, Math.ceil(env.wire.length / FRAG_CHARS));
  if (n > MAX_FRAGMENTS) return null;
  const exp = String(Math.floor(Date.now() / 1000) + TTL_SEC);
  return Array.from({ length: n }, (_, i) =>
    makeEvent(env.wire.slice(i * FRAG_CHARS, (i + 1) * FRAG_CHARS), [
      ['d', `${env.id}.${i}`],
      ['t', env.mailboxTag],
      ['f', env.id, String(i), String(n)],
      ['expiration', exp],
    ])
  );
}

// ---------- اتصال مشترک برای انتشار ----------
interface PoolConn {
  ws: WebSocket;
  ready: Promise<boolean>;
  waiters: Map<string, (ok: boolean) => void>;
}
const pool = new Map<string, PoolConn>();

function getConn(url: string): PoolConn {
  const ex = pool.get(url);
  if (ex && ex.ws.readyState <= 1) return ex;
  const ws = new WebSocket(url);
  const waiters = new Map<string, (ok: boolean) => void>();
  const ready = new Promise<boolean>((resolve) => {
    const t = setTimeout(() => resolve(false), 8000);
    ws.addEventListener('open', () => { clearTimeout(t); resolve(true); });
    ws.addEventListener('error', () => { clearTimeout(t); resolve(false); });
  });
  const conn: PoolConn = { ws, ready, waiters };
  ws.addEventListener('message', (ev) => {
    try {
      const m = JSON.parse(String(ev.data));
      if (Array.isArray(m) && m[0] === 'OK') {
        const w = waiters.get(m[1]);
        if (w) { waiters.delete(m[1]); w(m[2] === true); }
      }
    } catch { /* ignore */ }
  });
  const drop = () => {
    if (pool.get(url) === conn) pool.delete(url);
    for (const w of waiters.values()) w(false);
    waiters.clear();
  };
  ws.addEventListener('close', drop);
  ws.addEventListener('error', drop);
  pool.set(url, conn);
  return conn;
}

export async function publishEvent(url: string, ev: NostrEvent): Promise<boolean> {
  let conn: PoolConn;
  try { conn = getConn(url); } catch { return false; }
  if (!(await conn.ready)) return false;
  return new Promise<boolean>((resolve) => {
    const t = setTimeout(() => { conn.waiters.delete(ev.id); resolve(false); }, 8000);
    conn.waiters.set(ev.id, (ok) => { clearTimeout(t); resolve(ok); });
    try {
      conn.ws.send(JSON.stringify(['EVENT', ev]));
    } catch {
      clearTimeout(t); conn.waiters.delete(ev.id); resolve(false);
    }
  });
}

/** 'toolarge' یعنی هرگز از این مسیر نمی‌رود؛ صف خروجی آن را رها می‌کند. */
export async function publishWire(
  relay: Pick<BlindRelayNode, 'url'>,
  env: { id: string; mailboxTag: string; wire: string }
): Promise<'sent' | 'fail' | 'toolarge'> {
  const evs = buildWireEvents(env);
  if (!evs) return 'toolarge';
  for (const ev of evs) {
    if (!(await publishEvent(relay.url, ev))) return 'fail';
  }
  return 'sent';
}
