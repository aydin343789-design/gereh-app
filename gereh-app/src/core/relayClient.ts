import { FRAG_CHARS, MAX_FRAGMENTS, NOSTR_KIND, verifyEvent, type NostrEvent } from './nostr';
import type { BlindRelayNode } from './types';

export interface RelayItem {
  id: string;
  mailboxTag: string;
  wire: string;
}

const SEEN_KEY = 'gereh_relay_seen_v1';
const SUB_ID = 'gereh';
const placeholder = (u: string) => u.includes('YOUR-RELAY-ID') || u.includes('.invalid');

function loadSeen(): string[] {
  try {
    const raw = localStorage.getItem(SEEN_KEY);
    return raw ? (JSON.parse(raw) as string[]) : [];
  } catch {
    return [];
  }
}

interface Conn {
  ws: WebSocket;
  url: string;
  open: boolean;
  tagKey: string;
}
interface Assembly {
  n: number;
  parts: string[];
  got: number;
  tag: string;
  ts: number;
}

/**
 * مشترک رله‌های عمومی Nostr (WebSocket) + polling برای Apps Script.
 * onItem: true = پردازش شد/قبلاً دیده شده، false = نامعتبر، null = برنامه هنوز آماده نیست.
 */
export class RelayClient {
  private conns = new Map<string, Conn>();
  private lastAttempt = new Map<string, number>();
  private lastPoll = new Map<string, number>();
  private fails = new Map<string, number>();
  private frags = new Map<string, Assembly>();
  private tagSet = new Set<string>();
  private seen: Set<string>;
  private stopped = false;

  constructor(
    private onItem: (item: RelayItem) => boolean | null,
    private onStatus?: (relayName: string, online: boolean) => void
  ) {
    this.seen = new Set(loadSeen());
  }

  private persistSeen() {
    try {
      localStorage.setItem(SEEN_KEY, JSON.stringify([...this.seen].slice(-2000)));
    } catch { /* ignore */ }
  }

  private deliver(item: RelayItem) {
    if (!item || typeof item.id !== 'string' || typeof item.wire !== 'string') return;
    if (this.seen.has(item.id)) return;
    let ok: boolean | null = false;
    try { ok = this.onItem(item); } catch { ok = false; }
    if (ok === null) return;
    if (ok) {
      this.seen.add(item.id);
      this.persistSeen();
      return;
    }
    const n = (this.fails.get(item.id) ?? 0) + 1;
    this.fails.set(item.id, n);
    if (n >= 3) {
      this.seen.add(item.id);
      this.persistSeen();
    }
  }

  update(relays: BlindRelayNode[], tags: string[]) {
    if (this.stopped) return;
    this.tagSet = new Set(tags);
    const wanted = relays.filter((r) => r.enabled && r.kind !== 'local-blind-pool' && !placeholder(r.url));
    const tagKey = [...tags].sort().join(',');

    for (const [id, c] of [...this.conns]) {
      const r = wanted.find((w) => w.id === id);
      if (!r || r.url !== c.url) {
        this.conns.delete(id);
        try { c.ws.close(); } catch { /* ignore */ }
      }
    }
    for (const r of wanted) {
      if (r.kind === 'websocket') this.ensureWs(r, tags, tagKey);
      else if (r.kind === 'google-apps-script') void this.poll(r, tags);
    }
  }

  private sendReq(ws: WebSocket, tags: string[]) {
    if (tags.length === 0) return;
    const since = Math.floor(Date.now() / 1000) - 24 * 3600;
    const filters = [];
    for (let i = 0; i < tags.length; i += 50) {
      filters.push({ kinds: [NOSTR_KIND], '#t': tags.slice(i, i + 50), since });
    }
    try { ws.send(JSON.stringify(['REQ', SUB_ID, ...filters])); } catch { /* ignore */ }
  }

  private ensureWs(r: BlindRelayNode, tags: string[], tagKey: string) {
    const existing = this.conns.get(r.id);
    if (existing) {
      if (existing.open && existing.tagKey !== tagKey) {
        existing.tagKey = tagKey;
        this.sendReq(existing.ws, tags);
      }
      return;
    }
    if (!(r.url.startsWith('wss://') || r.url.startsWith('ws://'))) return;
    const now = Date.now();
    if (now - (this.lastAttempt.get(r.id) ?? 0) < 5000) return;
    this.lastAttempt.set(r.id, now);

    let ws: WebSocket;
    try { ws = new WebSocket(r.url); } catch { return; }
    const conn: Conn = { ws, url: r.url, open: false, tagKey };
    this.conns.set(r.id, conn);

    ws.onopen = () => {
      conn.open = true;
      this.sendReq(ws, tags);
      this.onStatus?.(r.name, true);
    };
    ws.onmessage = (ev) => {
      try {
        const m = JSON.parse(String(ev.data));
        if (Array.isArray(m) && m[0] === 'EVENT' && m[1] === SUB_ID && m[2]) this.onEvent(m[2] as NostrEvent);
      } catch { /* ignore */ }
    };
    const drop = () => {
      if (this.conns.get(r.id) === conn) {
        this.conns.delete(r.id);
        if (conn.open) this.onStatus?.(r.name, false);
      }
    };
    ws.onclose = drop;
    ws.onerror = drop;
  }

  private onEvent(ev: NostrEvent) {
    if (!ev || ev.kind !== NOSTR_KIND || typeof ev.content !== 'string' || ev.content.length > FRAG_CHARS + 16) return;
    if (!Array.isArray(ev.tags)) return;
    const f = ev.tags.find((t) => t[0] === 'f');
    const t = ev.tags.find((x) => x[0] === 't');
    if (!f || !t || !this.tagSet.has(t[1])) return;
    const envId = f[1];
    const i = Number(f[2]);
    const n = Number(f[3]);
    if (typeof envId !== 'string' || envId.length > 96) return;
    if (!Number.isInteger(i) || !Number.isInteger(n) || n < 1 || n > MAX_FRAGMENTS || i < 0 || i >= n) return;
    if (this.seen.has(envId)) return;
    if (!verifyEvent(ev)) return;

    let a = this.frags.get(envId);
    if (!a) {
      if (this.frags.size >= 60) {
        const oldest = [...this.frags.entries()].sort((x, y) => x[1].ts - y[1].ts)[0];
        if (oldest) this.frags.delete(oldest[0]);
      }
      a = { n, parts: new Array<string>(n), got: 0, tag: t[1], ts: Date.now() };
      this.frags.set(envId, a);
    }
    if (a.n !== n || a.tag !== t[1]) return;
    if (a.parts[i] === undefined) {
      a.parts[i] = ev.content;
      a.got += 1;
    }
    if (a.got === a.n) {
      this.frags.delete(envId);
      this.deliver({ id: envId, mailboxTag: a.tag, wire: a.parts.join('') });
    }
  }

  private async poll(r: BlindRelayNode, tags: string[]) {
    if (!r.url.startsWith('https://')) return;
    const now = Date.now();
    if (now - (this.lastPoll.get(r.id) ?? 0) < 20_000) return;
    this.lastPoll.set(r.id, now);
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), 9000);
    try {
      const res = await fetch(r.url, {
        method: 'POST',
        headers: { 'Content-Type': 'text/plain;charset=utf-8' },
        body: JSON.stringify({ action: 'get', tags }),
        signal: ctl.signal,
      });
      const j = await res.json();
      if (j && j.ok && Array.isArray(j.items)) {
        for (const it of j.items) this.deliver({ id: it.id, mailboxTag: it.mailboxTag, wire: it.wire });
      }
    } catch { /* ignore */ } finally {
      clearTimeout(timer);
    }
  }

  stop() {
    this.stopped = true;
    for (const c of this.conns.values()) {
      try { c.ws.close(); } catch { /* ignore */ }
    }
    this.conns.clear();
  }
}
