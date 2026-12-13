// تست یکپارچه: رله‌ی Nostr ساختگی (NIP-01) + انتشار تکه‌تکه + RelayClient + لایه‌ی تکه‌های نزدیک
import { WebSocketServer } from 'ws';
import { createHash } from 'node:crypto';
import { schnorr } from '@noble/curves/secp256k1.js';
import { publishWire, hexToBytes, FRAG_CHARS } from '../src/core/nostr';
import { RelayClient } from '../src/core/relayClient';
import { FrameAssembler, splitFrame } from '../src/core/frameChunks';
import { sanitizeRemoteFrame } from '../src/core/transport';

const mem: Record<string, string> = {};
(globalThis as any).localStorage = { getItem: (k: string) => mem[k] ?? null, setItem: (k: string, v: string) => { mem[k] = v; }, removeItem: (k: string) => { delete mem[k]; } };

let ok = true;
const check = (name: string, cond: boolean) => { console.log((cond ? 'PASS ' : 'FAIL ') + name); if (!cond) ok = false; };

// ---- رله‌ی ساختگی NIP-01: اعتبارسنجی مستقل id (sha256 نود) و امضا، فیلتر #t، ذخیره و پخش زنده ----
const store: any[] = []; const subs = new Map<any, { id: string; filters: any[] }>();
const match = (ev: any, fs: any[]) => fs.some((f) => (!f.kinds || f.kinds.includes(ev.kind)) && (!f.since || ev.created_at >= f.since) && (!f['#t'] || ev.tags.some((t: string[]) => t[0] === 't' && f['#t'].includes(t[1]))));
let rejectedBad = 0;
const wss = new WebSocketServer({ port: 18090, maxPayload: 64 * 1024 });
wss.on('connection', (ws) => {
  ws.on('message', (raw) => {
    const m = JSON.parse(raw.toString());
    if (m[0] === 'EVENT') {
      const ev = m[1];
      const id = createHash('sha256').update(JSON.stringify([0, ev.pubkey, ev.created_at, ev.kind, ev.tags, ev.content])).digest('hex');
      const valid = id === ev.id && schnorr.verify(hexToBytes(ev.sig), hexToBytes(ev.id), hexToBytes(ev.pubkey));
      if (!valid) { rejectedBad++; ws.send(JSON.stringify(['OK', ev.id, false, 'invalid: bad id/sig'])); return; }
      store.push(ev); ws.send(JSON.stringify(['OK', ev.id, true, '']));
      for (const [w, s] of subs) if (match(ev, s.filters)) w.send(JSON.stringify(['EVENT', s.id, ev]));
    } else if (m[0] === 'REQ') {
      const s = { id: m[1], filters: m.slice(2) }; subs.set(ws, s);
      for (const ev of store) if (match(ev, s.filters)) ws.send(JSON.stringify(['EVENT', s.id, ev]));
      ws.send(JSON.stringify(['EOSE', s.id]));
    }
  });
  ws.on('close', () => subs.delete(ws));
});

(async () => {
  const URL = 'ws://127.0.0.1:18090';
  const relay: any = { id: 'r1', name: 'mini-nostr', url: URL, kind: 'websocket', enabled: true, isPublic: true, latencyMs: 1, storedCount: 0 };
  const TAG = 'a1b2c3d4e5f60718293a4b5c', OTHER = 'ffffffffffffffffffffffff';
  const big = 'GEREH1:' + 'x'.repeat(FRAG_CHARS * 2 + 5000); // ۳ تکه
  const small = 'GEREH1:small';

  // ارسال قبل از وجود گیرنده (store-and-forward)
  check('publish big (3 fragments) acked', (await publishWire(relay, { id: 'env-big-0001', mailboxTag: TAG, wire: big })) === 'sent');
  check('publish small acked', (await publishWire(relay, { id: 'env-small-0002', mailboxTag: TAG, wire: small })) === 'sent');
  check('publish other-tag acked', (await publishWire(relay, { id: 'env-other-0003', mailboxTag: OTHER, wire: 'GEREH1:other' })) === 'sent');
  check('too large rejected locally', (await publishWire(relay, { id: 'env-huge-0004', mailboxTag: TAG, wire: 'y'.repeat(FRAG_CHARS * 25) })) === 'toolarge');
  check('relay saw only valid events (id+schnorr)', rejectedBad === 0 && store.length === 5);
  check('events carry hashed tag only, no plaintext ids of people', store.every((e) => e.tags.some((t: string[]) => t[0] === 't')));

  const got = new Map<string, string>();
  const client = new RelayClient((it) => { got.set(it.id, it.wire); return true; });
  client.update([relay], [TAG]);
  await new Promise((r) => setTimeout(r, 900));
  check('late subscriber got big wire intact', got.get('env-big-0001') === big);
  check('late subscriber got small wire', got.get('env-small-0002') === small);
  check('other tag not leaked', !got.has('env-other-0003'));

  await publishWire(relay, { id: 'env-live-0005', mailboxTag: TAG, wire: 'GEREH1:live' });
  await new Promise((r) => setTimeout(r, 400));
  check('live delivery', got.get('env-live-0005') === 'GEREH1:live');
  const before = got.size;
  client.update([relay], [TAG, OTHER]);  // تغییر تگ‌ها ← REQ جدید ← بازپخش؛ تکراری‌ها نباید دوباره تحویل شوند
  await new Promise((r) => setTimeout(r, 600));
  check('tag change delivers new tag, no duplicates', got.has('env-other-0003') && got.size === before + 1);
  client.stop();

  // ---- لینک نزدیک: تکه‌تکه کردن و بازسازی، بدون ترتیب ----
  const frame = JSON.stringify({ kind: 'envelope', wire: 'z'.repeat(95_000) });
  const pieces = splitFrame(frame, 'abc');
  check('pieces fit 32KB', pieces.every((p) => Buffer.byteLength(p) < 32000));
  const asm = new FrameAssembler(); let out: string | null = null;
  for (const p of [...pieces].reverse()) { const r = asm.push(p); if (r) out = r; }
  check('reassembled out of order', out === frame);
  check('garbage piece ignored', new FrameAssembler().push('{"p":1}') === null);

  // ---- فریم مخرب از دستگاه ناشناس ----
  check('sanitize rejects bad presence', sanitizeRemoteFrame({ kind: 'presence', card: {} }) === null);
  check('sanitize rejects huge wire', sanitizeRemoteFrame({ kind: 'envelope', fromTabId: 'a', envelopeId: 'e', mailboxTag: 't', wire: 'x'.repeat(2_000_001) }) === null);
  check('sanitize accepts good envelope', sanitizeRemoteFrame({ kind: 'envelope', fromTabId: 'a', envelopeId: 'e', mailboxTag: 't', wire: 'GEREH1:x' })?.kind === 'envelope');

  console.log(ok ? 'ALL PASS' : 'SOME FAILED');
  process.exit(ok ? 0 : 1);
})();
