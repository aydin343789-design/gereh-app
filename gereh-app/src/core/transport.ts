import { bytesToHex, randomBytes, utf8ToBytes } from './encoding';
import { publishWire } from './nostr';
import { nearbyNative } from './nearbyNative';
import type {
  BlindRelayEnvelope,
  BlindRelayNode,
  ContactCard,
  NearbyPeerAnnouncement,
  TransportMode,
} from './types';

const MESH_CHANNEL_NAME = 'gereh_p2p_mesh_bus_v1';
const BLIND_RELAY_POOL_KEY = 'gereh_blind_relay_pool_v1';
const RELAY_TTL_MS = 24 * 60 * 60 * 1000;

export const DEFAULT_RELAYS: BlindRelayNode[] = [
  {
    id: 'relay-local-blind',
    name: 'رله کور محلی (صندوق اشتراکی مرورگر)',
    url: 'blind://local-pool.gereh',
    kind: 'local-blind-pool',
    isPublic: true,
    enabled: true,
    latencyMs: 14,
    storedCount: 0,
    note: 'تحویل واقعی آفلاین بین تب‌های این دستگاه؛ فقط بایت‌های مهرشده را نگه می‌دارد.',
  },
  {
    id: 'relay-nostr-damus',
    name: 'رله عمومی Nostr — damus',
    url: 'wss://relay.damus.io',
    kind: 'websocket',
    isPublic: true,
    enabled: true,
    latencyMs: 120,
    storedCount: 0,
    note: 'شبکه‌ی عمومی Nostr؛ سرور ما نیست. فقط بایت رمزشده و تگ هش‌شده می‌بیند (آدرس IP شما را رله می‌بیند).',
  },
  {
    id: 'relay-nostr-nos',
    name: 'رله عمومی Nostr — nos.lol',
    url: 'wss://nos.lol',
    kind: 'websocket',
    isPublic: true,
    enabled: true,
    latencyMs: 120,
    storedCount: 0,
    note: 'همان شبکه؛ چند رله‌ی هم‌زمان یعنی اگر یکی از دسترس خارج شد پیام می‌رسد.',
  },
  {
    id: 'relay-nostr-primal',
    name: 'رله عمومی Nostr — primal',
    url: 'wss://relay.primal.net',
    kind: 'websocket',
    isPublic: true,
    enabled: true,
    latencyMs: 120,
    storedCount: 0,
    note: 'می‌توانید رله‌های دیگر را در همین بخش اضافه یا حذف کنید.',
  },
  {
    id: 'relay-google-sample',
    name: 'رله گوگل شخصی (Apps Script) — اختیاری',
    url: 'https://script.google.com/macros/s/YOUR-RELAY-ID/exec',
    kind: 'google-apps-script',
    isPublic: false,
    enabled: false,
    latencyMs: 185,
    storedCount: 0,
    note: 'اختیاری و آزمایشی؛ صندوق کوچک در حساب گوگل خودتان.',
  },
];

// =====================================================
// Blind Relay Shared Mailbox Pool (Zero Metadata)
// =====================================================

export function readBlindRelayPool(): BlindRelayEnvelope[] {
  try {
    const raw = localStorage.getItem(BLIND_RELAY_POOL_KEY);
    if (!raw) return [];
    const list = JSON.parse(raw) as BlindRelayEnvelope[];
    const now = Date.now();
    return list.filter((item) => item && item.expiresAt > now);
  } catch {
    return [];
  }
}

function writeBlindRelayPool(items: BlindRelayEnvelope[]): void {
  try {
    // Keep at most 120 recent sealed envelopes so storage stays light
    const trimmed = items.slice(-120);
    localStorage.setItem(BLIND_RELAY_POOL_KEY, JSON.stringify(trimmed));
  } catch {
    // Ignore storage quota overflow without leaking plaintext
  }
}

export function depositToBlindRelay(params: {
  id: string;
  mailboxTag: string;
  relayId: string;
  wire: string;
  previewHex: string;
}): BlindRelayEnvelope {
  const pool = readBlindRelayPool();
  const existing = pool.find((item) => item.id === params.id);
  if (existing) return existing;

  const entry: BlindRelayEnvelope = {
    id: params.id,
    mailboxTag: params.mailboxTag,
    relayId: params.relayId,
    wire: params.wire,
    sizeBytes: utf8ToBytes(params.wire).length,
    storedAt: Date.now(),
    expiresAt: Date.now() + RELAY_TTL_MS,
    previewHex: params.previewHex.slice(0, 64),
  };
  writeBlindRelayPool([...pool, entry]);
  return entry;
}

export function pullFromBlindRelay(
  mailboxTags: string[],
  excludeIds: Set<string>,
  consumeDirectTag?: string
): BlindRelayEnvelope[] {
  const tagSet = new Set(mailboxTags);
  const pool = readBlindRelayPool();
  const matched: BlindRelayEnvelope[] = [];
  const remaining: BlindRelayEnvelope[] = [];

  for (const item of pool) {
    if (tagSet.has(item.mailboxTag) && !excludeIds.has(item.id)) {
      matched.push(item);
      // Direct mailbox items can be dropped from blind queue once collected; group/channel remain for peers
      if (consumeDirectTag && item.mailboxTag === consumeDirectTag) {
        continue;
      }
    }
    remaining.push(item);
  }

  if (remaining.length !== pool.length) {
    writeBlindRelayPool(remaining);
  }
  return matched;
}

export function clearBlindRelayPool(): void {
  try {
    localStorage.removeItem(BLIND_RELAY_POOL_KEY);
  } catch {
    // noop
  }
}

// Optional real external relay push when user explicitly configures an endpoint & grants permission
export async function pushToExternalRelay(
  relay: BlindRelayNode,
  envelope: { id: string; mailboxTag: string; wire: string }
): Promise<boolean> {
  if (relay.kind === 'local-blind-pool') return true;
  if (relay.url.includes('YOUR-RELAY-ID') || relay.url.includes('.invalid')) {
    return false;
  }
  try {
    if (relay.kind === 'google-apps-script' && relay.url.startsWith('https://')) {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 5000);
      const res = await fetch(relay.url, {
        method: 'POST',
        headers: { 'Content-Type': 'text/plain;charset=utf-8' },
        body: JSON.stringify({ action: 'put', ...envelope }),
        signal: controller.signal,
      });
      clearTimeout(timer);
      return res.ok;
    }
    if (relay.kind === 'websocket' && (relay.url.startsWith('wss://') || relay.url.startsWith('ws://'))) {
      const r = await publishWire(relay, envelope);
      // 'toolarge': از این مسیر هرگز نمی‌رود؛ true برمی‌گردد تا صف خروجی برای همیشه تکرارش نکند
      return r === 'sent' || r === 'toolarge';
    }
  } catch {
    return false;
  }
  return false;
}

// =====================================================
// Persistent outbox: بسته‌های رله‌ی خارجی تا موفقیت (یا ۲۴ ساعت) نگه داشته می‌شوند
// =====================================================

const OUTBOX_KEY = 'gereh_relay_outbox_v1';

interface OutboxItem {
  relayId: string;
  id: string;
  mailboxTag: string;
  wire: string;
  expiresAt: number;
}

function readOutbox(): OutboxItem[] {
  try {
    const raw = localStorage.getItem(OUTBOX_KEY);
    if (!raw) return [];
    const now = Date.now();
    return (JSON.parse(raw) as OutboxItem[]).filter((i) => i && i.expiresAt > now);
  } catch {
    return [];
  }
}

function writeOutbox(items: OutboxItem[]): void {
  try {
    localStorage.setItem(OUTBOX_KEY, JSON.stringify(items.slice(-200)));
  } catch {
    // quota
  }
}

export function enqueueOutbox(relayId: string, env: { id: string; mailboxTag: string; wire: string }): void {
  const items = readOutbox();
  if (items.some((i) => i.relayId === relayId && i.id === env.id)) return;
  items.push({ relayId, ...env, expiresAt: Date.now() + RELAY_TTL_MS });
  writeOutbox(items);
}

let flushing = false;

/** تلاش برای ارسال صف خروجی به رله‌های خارجی؛ تعداد بسته‌های ارسال‌شده را برمی‌گرداند. */
export async function flushOutbox(relays: BlindRelayNode[]): Promise<number> {
  if (flushing) return 0;
  flushing = true;
  try {
    const sent = new Set<string>();
    for (const item of readOutbox()) {
      const relay = relays.find((r) => r.id === item.relayId);
      if (!relay || !relay.enabled) continue;
      const ok = await pushToExternalRelay(relay, { id: item.id, mailboxTag: item.mailboxTag, wire: item.wire });
      if (ok) sent.add(item.relayId + '|' + item.id);
    }
    if (sent.size > 0) {
      writeOutbox(
        readOutbox().filter((i) => !sent.has(i.relayId + '|' + i.id) && relays.some((r) => r.id === i.relayId))
      );
    }
    return sent.size;
  } finally {
    flushing = false;
  }
}

// =====================================================
// Pluggable Nearby / Mesh Broadcast Bus (Live P2P Tabs)
// =====================================================

type BusFrame =
  | {
      kind: 'presence';
      tabId: string;
      card: ContactCard;
      mailboxTag: string;
      medium: 'wifi-direct' | 'bluetooth-le';
      sentAt: number;
    }
  | {
      kind: 'presence-query';
      tabId: string;
    }
  | {
      kind: 'envelope';
      fromTabId: string;
      envelopeId: string;
      mailboxTag: string;
      wire: string;
      transport: TransportMode;
    }
  | {
      kind: 'ack';
      fromTabId: string;
      envelopeId: string;
    };

export interface TransportBusHandlers {
  onPeerAnnouncement: (peer: NearbyPeerAnnouncement) => void;
  onSameIdentityDetected: (otherTabId: string) => void;
  onIncomingEnvelope: (frame: {
    envelopeId: string;
    mailboxTag: string;
    wire: string;
    transport: TransportMode;
  }) => void;
  onDeliveryAck: (envelopeId: string) => void;
  onPresenceQuery: () => void;
  onNativePeers?: (count: number) => void;
}

const isStr = (v: unknown, max = 512): v is string => typeof v === 'string' && v.length <= max;

/** فریم‌های رسیده از دستگاه‌های ناشناس را قبل از پردازش اعتبارسنجی می‌کند. */
export function sanitizeRemoteFrame(o: unknown): BusFrame | null {
  if (!o || typeof o !== 'object') return null;
  const f = o as Record<string, unknown>;
  if (f.kind === 'presence') {
    const c = f.card as Record<string, unknown> | undefined;
    if (!c || !isStr(f.tabId, 32) || !isStr(f.mailboxTag, 64)) return null;
    if (!isStr(c.displayName, 80) || !isStr(c.handle, 80) || !isStr(c.avatarColor, 32)) return null;
    if (!isStr(c.ed25519Public, 64) || !isStr(c.x25519Public, 64)) return null;
    return {
      kind: 'presence',
      tabId: f.tabId,
      card: {
        v: 1,
        displayName: c.displayName,
        handle: c.handle,
        avatarColor: c.avatarColor,
        ed25519Public: c.ed25519Public,
        x25519Public: c.x25519Public,
      },
      mailboxTag: f.mailboxTag,
      medium: f.medium === 'bluetooth-le' ? 'bluetooth-le' : 'wifi-direct',
      sentAt: Date.now(),
    };
  }
  if (f.kind === 'presence-query') return isStr(f.tabId, 32) ? { kind: 'presence-query', tabId: f.tabId } : null;
  if (f.kind === 'envelope') {
    if (!isStr(f.fromTabId, 32) || !isStr(f.envelopeId, 96) || !isStr(f.mailboxTag, 64)) return null;
    if (typeof f.wire !== 'string' || f.wire.length > 2_000_000) return null;
    const t = f.transport === 'mesh' ? 'mesh' : 'nearby';
    return { kind: 'envelope', fromTabId: f.fromTabId, envelopeId: f.envelopeId, mailboxTag: f.mailboxTag, wire: f.wire, transport: t };
  }
  if (f.kind === 'ack') {
    return isStr(f.fromTabId, 32) && isStr(f.envelopeId, 96)
      ? { kind: 'ack', fromTabId: f.fromTabId, envelopeId: f.envelopeId }
      : null;
  }
  return null;
}

export class PluggableTransportBus {
  readonly tabId: string;
  private channel: BroadcastChannel | null = null;
  private myEdPub: string | null = null;
  private handlers: TransportBusHandlers;

  constructor(handlers: TransportBusHandlers) {
    this.tabId = bytesToHex(randomBytes(6));
    this.handlers = handlers;

    if (typeof BroadcastChannel !== 'undefined') {
      this.channel = new BroadcastChannel(MESH_CHANNEL_NAME);
      this.channel.onmessage = (ev: MessageEvent<BusFrame>) => {
        this.handleFrame(ev.data);
      };
    }
    // لینک واقعی نزدیک (فقط در APK): بلوتوث / Wi‑Fi Direct بدون اینترنت
    nearbyNative.attach(this, {
      onFrame: (raw) => {
        try {
          const f = sanitizeRemoteFrame(JSON.parse(raw));
          if (f) this.handleFrame(f);
        } catch { /* ignore malformed */ }
      },
      onPeers: (count) => this.handlers.onNativePeers?.(count),
    });
  }

  startNative(): Promise<{ ok: boolean; reason?: string }> {
    return nearbyNative.start();
  }

  stopNative(): void {
    void nearbyNative.stop();
  }

  setMyEdPub(edPub: string | null) {
    this.myEdPub = edPub;
  }

  private post(frame: BusFrame) {
    try {
      this.channel?.postMessage(frame);
    } catch {
      // Channel might be closed
    }
    try {
      nearbyNative.send(JSON.stringify(frame));
    } catch {
      // native link unavailable
    }
  }

  announcePresence(card: ContactCard, mailboxTag: string, medium: 'wifi-direct' | 'bluetooth-le' = 'wifi-direct') {
    this.post({
      kind: 'presence',
      tabId: this.tabId,
      card,
      mailboxTag,
      medium,
      sentAt: Date.now(),
    });
  }

  queryNearbyPeers() {
    this.post({ kind: 'presence-query', tabId: this.tabId });
  }

  broadcastEnvelope(
    envelopeId: string,
    mailboxTag: string,
    wire: string,
    transport: TransportMode
  ) {
    this.post({
      kind: 'envelope',
      fromTabId: this.tabId,
      envelopeId,
      mailboxTag,
      wire,
      transport,
    });
  }

  sendAck(envelopeId: string) {
    this.post({
      kind: 'ack',
      fromTabId: this.tabId,
      envelopeId,
    });
  }

  private handleFrame(frame: BusFrame) {
    if (!frame || typeof frame !== 'object') return;
    if (frame.kind === 'presence') {
      if (frame.tabId === this.tabId) return;
      if (this.myEdPub && frame.card.ed25519Public === this.myEdPub) {
        this.handlers.onSameIdentityDetected(frame.tabId);
        return;
      }
      this.handlers.onPeerAnnouncement({
        tabId: frame.tabId,
        card: frame.card,
        mailboxTag: frame.mailboxTag,
        medium: frame.medium,
        signalDbm: -42 - (parseInt(frame.tabId.slice(0, 2), 16) % 24),
        seenAt: Date.now(),
      });
    } else if (frame.kind === 'presence-query') {
      if (frame.tabId === this.tabId) return;
      this.handlers.onPresenceQuery();
    } else if (frame.kind === 'envelope') {
      if (frame.fromTabId === this.tabId) return;
      this.handlers.onIncomingEnvelope({
        envelopeId: frame.envelopeId,
        mailboxTag: frame.mailboxTag,
        wire: frame.wire,
        transport: frame.transport,
      });
    } else if (frame.kind === 'ack') {
      if (frame.fromTabId === this.tabId) return;
      this.handlers.onDeliveryAck(frame.envelopeId);
    }
  }

  close() {
    nearbyNative.detach(this);
    this.channel?.close();
    this.channel = null;
  }
}
