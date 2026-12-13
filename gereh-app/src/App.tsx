import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  createChannelKeyPair,
  createSenderKey,
  decodeWirePacket,
  deriveFingerprint,
  deriveMailboxTag,
  generateIdentity,
  identityToCard,
  initDoubleRatchet,
  sealDirectMessage,
  sealGroupMessage,
  sealLocalNoteProof,
  signChannelPost,
  unsealDirectMessage,
  unsealGroupMessage,
  verifyChannelPost,
} from './core/crypto';
import { bytesToHex, makeHandle, pickAvatarColor, randomBytes } from './core/encoding';
import { buildInitialState, craftPeerReplyText } from './core/seed';
import {
  clearBlindRelayPool,
  depositToBlindRelay,
  enqueueOutbox,
  flushOutbox,
  PluggableTransportBus,
  pullFromBlindRelay,
  readBlindRelayPool,
} from './core/transport';
import { RelayClient } from './core/relayClient';
import type {
  BlindRelayEnvelope,
  BlindRelayNode,
  ChannelInvitePayload,
  Chat,
  ChatMessage,
  Contact,
  ContactCard,
  GerehAppState,
  GroupInvitePayload,
  LocalIdentity,
  MediaAttachment,
  MessageReplyRef,
  NearbyPeerAnnouncement,
  TransportConfig,
  TransportMode,
} from './core/types';
import {
  enableIsolatedDeviceTab,
  inspectVaultStatus,
  isIsolatedDeviceTab,
  loadVault,
  saveVault,
  wipeVaultCompletely,
} from './core/vault';
import { AddContactModal } from './components/AddContactModal';
import { ChatInfoDrawer } from './components/ChatInfoDrawer';
import { ChatWindow } from './components/ChatWindow';
import { CreateGroupChannelModal } from './components/CreateGroupChannelModal';
import { EnvelopeInspectorModal } from './components/EnvelopeInspectorModal';
import { IdentityModal } from './components/IdentityModal';
import { ImageLightbox } from './components/ImageLightbox';
import { LockScreen } from './components/LockScreen';
import { ManualPacketModal } from './components/ManualPacketModal';
import { NavDrawer } from './components/NavDrawer';
import { Onboarding } from './components/Onboarding';
import { PrivacyVaultModal } from './components/PrivacyVaultModal';
import { SecurityTestsModal } from './components/SecurityTestsModal';
import { Sidebar } from './components/Sidebar';
import { TransportRelayModal } from './components/TransportRelayModal';

function checkDeviceQueryFlag(): boolean {
  if (typeof window === 'undefined') return false;
  const params = new URLSearchParams(window.location.search);
  if (params.get('device') === '2' || params.get('isolated') === '1') {
    enableIsolatedDeviceTab();
    return true;
  }
  return isIsolatedDeviceTab();
}

export function App() {
  const [isolatedMode, setIsolatedMode] = useState<boolean>(() => checkDeviceQueryFlag());
  const [locked, setLocked] = useState<boolean>(() => inspectVaultStatus().locked);
  const [state, setState] = useState<GerehAppState | null>(() => {
    const status = inspectVaultStatus();
    if (!status.exists || status.locked) return null;
    return loadVault();
  });

  const activePasscodeRef = useRef<string | undefined>(undefined);
  const stateRef = useRef<GerehAppState | null>(state);
  stateRef.current = state;

  const [activeChatId, setActiveChatId] = useState<string | null>(null);
  const activeChatIdRef = useRef<string | null>(activeChatId);
  activeChatIdRef.current = activeChatId;

  const [mobileShowChat, setMobileShowChat] = useState(false);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [infoOpen, setInfoOpen] = useState(false);
  const [identityOpen, setIdentityOpen] = useState(false);
  const [addContactOpen, setAddContactOpen] = useState(false);
  const [createMode, setCreateMode] = useState<'group' | 'channel' | null>(null);
  const [transportOpen, setTransportOpen] = useState(false);
  const [manualPacketOpen, setManualPacketOpen] = useState(false);
  const [testsOpen, setTestsOpen] = useState(false);
  const [privacyOpen, setPrivacyOpen] = useState(false);
  const [inspectedMsg, setInspectedMsg] = useState<ChatMessage | null>(null);
  const [lightboxItem, setLightboxItem] = useState<{
    media: MediaAttachment;
    caption: string;
  } | null>(null);

  const [nearbyPeers, setNearbyPeers] = useState<NearbyPeerAnnouncement[]>([]);
  const [relayPool, setRelayPool] = useState<BlindRelayEnvelope[]>(() => readBlindRelayPool());
  const [typingChatIds, setTypingChatIds] = useState<Record<string, boolean>>({});
  const [duplicateTabDetected, setDuplicateTabDetected] = useState(false);
  const [toast, setToast] = useState<string | null>(null);

  const busRef = useRef<PluggableTransportBus | null>(null);
  const toastTimerRef = useRef<number | null>(null);

  const notify = useCallback((msg: string) => {
    setToast(msg);
    if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current);
    toastTimerRef.current = window.setTimeout(() => setToast(null), 3200);
  }, []);

  // Select initial chat smoothly on desktop
  useEffect(() => {
    if (state && !activeChatId && state.chats.length > 0) {
      setActiveChatId(state.chats[0].id);
    }
  }, [state, activeChatId]);

  // Apply light/dark Telegram theme attribute
  useEffect(() => {
    const theme = state?.theme || 'light';
    document.documentElement.setAttribute('data-theme', theme);
  }, [state?.theme]);

  // Persist entire app state encrypted via ChaCha20-Poly1305
  useEffect(() => {
    if (state && state.identity && !locked) {
      try {
        saveVault(state, activePasscodeRef.current);
      } catch {
        notify('فضای ذخیره محلی مرورگر پر شده است؛ لطفاً فایل‌های قدیمی‌تر را پاک کنید.');
      }
    }
  }, [state, locked, notify]);

  const refreshRelayPoolView = useCallback(() => {
    setRelayPool(readBlindRelayPool());
  }, []);

  // Core envelope ingestion used identically by Nearby Mesh, Blind Relay, Simulated Peer, and Manual Input
  const ingestWireEnvelope = useCallback(
    (
      wire: string,
      transport: TransportMode,
      options?: { isManualOrTest?: boolean; sendAck?: boolean }
    ): { ok: boolean; detail: string; chatId?: string } => {
      const current = stateRef.current;
      if (!current || !current.identity) {
        return { ok: false, detail: 'هویت محلی هنوز آماده نیست.' };
      }

      const env = decodeWirePacket(wire);
      if (!env) {
        return { ok: false, detail: 'قالب بسته GEREH1 معتبر نیست.' };
      }

      const seenSet = new Set(current.seenEnvelopeIds);

      // 1. Direct message (Sealed Sender + Double Ratchet)
      if (env.t === 'dm') {
        const res = unsealDirectMessage({
          recipient: current.identity,
          wireOrEnvelope: wire,
          contacts: current.contacts,
          seenEnvelopeIds: seenSet,
          transport,
        });

        if (!res.ok) {
          // Only bump rejection counters when explicitly injected or addressed to our mailbox
          const relevant = options?.isManualOrTest || env.mb === current.identity.mailboxTag;
          if (relevant) {
            setState((prev) => {
              if (!prev) return prev;
              const nextRej = { ...prev.rejectedCount };
              if (res.code === 'REPLAY_ATTACK') nextRej.replayed += 1;
              else if (res.code === 'UNKNOWN_SENDER') nextRej.unknownSender += 1;
              else if (
                res.code === 'TAMPERED_ENVELOPE' ||
                res.code === 'TAMPERED_SIGNATURE' ||
                res.code === 'RATCHET_DECRYPT_FAILED' ||
                res.code === 'MEDIA_HASH_MISMATCH'
              ) {
                nextRej.tampered += 1;
              }
              return { ...prev, rejectedCount: nextRej };
            });
          }
          return { ok: false, detail: `${res.code}: ${res.reason}` };
        }

        const { contact, nextRatchet, msgId, timestamp, text, replyTo, media, proof, envelopeId } =
          res.data;
        const chatId = `dm-${contact.id}`;
        const isViewing = activeChatIdRef.current === chatId;

        const newMsg: ChatMessage = {
          id: msgId,
          chatId,
          senderId: contact.id,
          senderName: contact.displayName,
          senderColor: contact.avatarColor,
          outgoing: false,
          text,
          media,
          replyTo,
          timestamp,
          status: 'delivered',
          transport,
          proof,
        };

        setState((prev) => {
          if (!prev) return prev;
          const contacts = prev.contacts.map((c) =>
            c.id === contact.id
              ? {
                  ...c,
                  ratchet: nextRatchet,
                  lastSeenAt: Date.now(),
                  isNearbyOnline: transport === 'nearby' ? true : c.isNearbyOnline,
                }
              : c
          );
          const hasChat = prev.chats.some((ch) => ch.id === chatId);
          const chats = hasChat
            ? prev.chats.map((ch) =>
                ch.id === chatId
                  ? {
                      ...ch,
                      lastMessageAt: Math.max(ch.lastMessageAt, timestamp),
                      unreadCount: isViewing ? 0 : ch.unreadCount + 1,
                    }
                  : ch
              )
            : [
                {
                  id: chatId,
                  kind: 'direct' as const,
                  title: contact.displayName,
                  subtitle: contact.handle,
                  avatarColor: contact.avatarColor,
                  contactId: contact.id,
                  unreadCount: isViewing ? 0 : 1,
                  lastMessageAt: timestamp,
                },
                ...prev.chats,
              ];

          return {
            ...prev,
            contacts,
            chats,
            messages: {
              ...prev.messages,
              [chatId]: [...(prev.messages[chatId] || []), newMsg],
            },
            seenEnvelopeIds: [...prev.seenEnvelopeIds.slice(-450), envelopeId],
          };
        });

        if (options?.sendAck) {
          busRef.current?.sendAck(envelopeId);
        }

        return {
          ok: true,
          detail: `پیام از «${contact.displayName}» رمزگشایی و تأیید امضا شد.`,
          chatId,
        };
      }

      // 2. Group message (Sender Keys)
      if (env.t === 'group') {
        const groupChat = current.chats.find(
          (c) => c.kind === 'group' && deriveMailboxTag(`group:${c.id}`) === env.mb
        );
        if (!groupChat || !groupChat.senderKey) {
          return { ok: false, detail: 'گروه متناظر با این بسته روی دستگاه شما عضو نیست.' };
        }
        const res = unsealGroupMessage({
          groupId: groupChat.id,
          senderKey: groupChat.senderKey,
          wireOrEnvelope: wire,
          seenEnvelopeIds: seenSet,
          transport,
        });
        if (!res.ok) {
          setState((prev) => {
            if (!prev) return prev;
            const nextRej = { ...prev.rejectedCount };
            if (res.code === 'REPLAY_ATTACK') nextRej.replayed += 1;
            else nextRej.tampered += 1;
            return { ...prev, rejectedCount: nextRej };
          });
          return { ok: false, detail: `${res.code}: ${res.reason}` };
        }

        const data = res.data;
        const isViewing = activeChatIdRef.current === groupChat.id;
        const incoming: ChatMessage = {
          id: data.msgId,
          chatId: groupChat.id,
          senderId: data.senderId,
          senderName: data.senderName,
          senderColor: data.senderColor,
          outgoing: data.senderId === current.identity.id,
          text: data.text,
          media: data.media,
          replyTo: data.replyTo,
          timestamp: data.timestamp,
          status: 'delivered',
          transport,
          proof: data.proof,
        };

        setState((prev) => {
          if (!prev) return prev;
          return {
            ...prev,
            chats: prev.chats.map((ch) =>
              ch.id === groupChat.id
                ? {
                    ...ch,
                    senderKey: data.nextSenderKey,
                    lastMessageAt: Math.max(ch.lastMessageAt, data.timestamp),
                    unreadCount: isViewing ? 0 : ch.unreadCount + 1,
                  }
                : ch
            ),
            messages: {
              ...prev.messages,
              [groupChat.id]: [...(prev.messages[groupChat.id] || []), incoming],
            },
            seenEnvelopeIds: [...prev.seenEnvelopeIds.slice(-450), data.envelopeId],
          };
        });
        if (options?.sendAck) {
          busRef.current?.sendAck(data.envelopeId);
        }
        return {
          ok: true,
          detail: `پیام گروه «${groupChat.title}» با Sender Key بازگشایی شد.`,
          chatId: groupChat.id,
        };
      }

      // 3. Channel signed post (Ed25519 publisher broadcast)
      if (env.t === 'channel') {
        const channelChat = current.chats.find(
          (c) =>
            c.kind === 'channel' &&
            c.channelId &&
            deriveMailboxTag(`channel:${c.channelId}`) === env.mb
        );
        if (!channelChat || !channelChat.channelPubKey) {
          return { ok: false, detail: 'در کانال مرتبط با این بسته عضو نیستید.' };
        }
        const res = verifyChannelPost({
          expectedPubKey: channelChat.channelPubKey,
          wireOrEnvelope: wire,
          seenEnvelopeIds: seenSet,
          transport,
        });
        if (!res.ok) {
          setState((prev) => {
            if (!prev) return prev;
            const nextRej = { ...prev.rejectedCount };
            if (res.code === 'REPLAY_ATTACK') nextRej.replayed += 1;
            else nextRej.tampered += 1;
            return { ...prev, rejectedCount: nextRej };
          });
          return { ok: false, detail: `${res.code}: ${res.reason}` };
        }

        const data = res.data;
        const isViewing = activeChatIdRef.current === channelChat.id;
        const post: ChatMessage = {
          id: data.msgId,
          chatId: channelChat.id,
          senderId: channelChat.channelId!,
          senderName: channelChat.title,
          outgoing: false,
          text: data.text,
          media: data.media,
          timestamp: data.timestamp,
          status: 'delivered',
          transport,
          views: 1,
          proof: data.proof,
        };

        setState((prev) => {
          if (!prev) return prev;
          return {
            ...prev,
            chats: prev.chats.map((ch) =>
              ch.id === channelChat.id
                ? {
                    ...ch,
                    lastMessageAt: Math.max(ch.lastMessageAt, data.timestamp),
                    unreadCount: isViewing ? 0 : ch.unreadCount + 1,
                  }
                : ch
            ),
            messages: {
              ...prev.messages,
              [channelChat.id]: [...(prev.messages[channelChat.id] || []), post],
            },
            seenEnvelopeIds: [...prev.seenEnvelopeIds.slice(-450), data.envelopeId],
          };
        });
        return {
          ok: true,
          detail: `پست جدید کانال «${channelChat.title}» با امضای Ed25519 تأیید شد.`,
          chatId: channelChat.id,
        };
      }

      return { ok: false, detail: 'نوع بسته پشتیبانی نمی‌شود.' };
    },
    []
  );

  // Deliver a sealed direct message to a genuine local simulated peer (e.g. Arash) and encrypt their reply
  const processSimulatedPeerDelivery = useCallback(
    (contactId: string, wire: string, viaRelay: boolean) => {
      const current = stateRef.current;
      if (!current || !current.identity) return;
      const peerSecrets = current.simPeers[contactId];
      if (!peerSecrets) return;
      const myIdentity = current.identity;

      const meAsContact: Contact = {
        id: myIdentity.id,
        displayName: myIdentity.displayName,
        handle: myIdentity.handle,
        avatarColor: myIdentity.avatarColor,
        ed25519Public: myIdentity.ed25519Public,
        x25519Public: myIdentity.x25519Public,
        mailboxTag: myIdentity.mailboxTag,
        verified: true,
        addedAt: myIdentity.createdAt,
        ratchet: peerSecrets.ratchet,
      };

      const opened = unsealDirectMessage({
        recipient: peerSecrets.identity,
        wireOrEnvelope: wire,
        contacts: [meAsContact],
        seenEnvelopeIds: new Set(peerSecrets.seenNonces),
        transport: viaRelay ? 'relay' : 'nearby',
      });

      if (!opened.ok) return;

      // Mark user's outgoing message as delivered (double check) and persist peer's updated ratchet
      const chatId = `dm-${contactId}`;
      const openedEnvId = opened.data.envelopeId;
      const peerRatchetAfterRecv = opened.data.nextRatchet;

      setState((prev) => {
        if (!prev) return prev;
        const peer = prev.simPeers[contactId];
        if (!peer) return prev;
        return {
          ...prev,
          simPeers: {
            ...prev.simPeers,
            [contactId]: {
              ...peer,
              ratchet: peerRatchetAfterRecv,
              seenNonces: [...peer.seenNonces.slice(-200), openedEnvId],
            },
          },
          messages: {
            ...prev.messages,
            [chatId]: (prev.messages[chatId] || []).map((m) =>
              m.proof?.envelopeId === openedEnvId ? { ...m, status: 'delivered' } : m
            ),
          },
        };
      });

      setTypingChatIds((prev) => ({ ...prev, [chatId]: true }));

      window.setTimeout(() => {
        setTypingChatIds((prev) => ({ ...prev, [chatId]: false }));
        const latest = stateRef.current;
        if (!latest || !latest.identity) return;
        const latestPeer = latest.simPeers[contactId];
        if (!latestPeer) return;

        const replyText = craftPeerReplyText(
          opened.data.text,
          opened.data.media?.kind,
          viaRelay,
          latestPeer.ratchet.sendCount + 1
        );

        // Kick off DH ratchet once if both peers are still on their initial static DH pubkeys;
        // every subsequent turn rotates automatically inside performDhRatchet on receive.
        const needsInitialDhKick =
          latestPeer.ratchet.dhSendPub === latestPeer.identity.x25519Public;
        const sealedReply = sealDirectMessage({
          sender: latestPeer.identity,
          recipientX25519Pub: latest.identity.x25519Public,
          ratchet: latestPeer.ratchet,
          msgId: `msg-${bytesToHex(randomBytes(6))}`,
          timestamp: Date.now(),
          text: replyText,
          transport: viaRelay ? 'relay' : 'nearby',
          rotateDhBeforeSend: needsInitialDhKick,
        });

        setState((prev) => {
          if (!prev) return prev;
          const p = prev.simPeers[contactId];
          if (!p) return prev;
          return {
            ...prev,
            simPeers: {
              ...prev.simPeers,
              [contactId]: {
                ...p,
                ratchet: sealedReply.nextRatchet,
              },
            },
          };
        });

        if (latest.transport.online) {
          ingestWireEnvelope(sealedReply.wirePacket, viaRelay ? 'relay' : 'nearby');
        } else {
          depositToBlindRelay({
            id: sealedReply.envelope.id,
            mailboxTag: sealedReply.envelope.mb,
            relayId: 'relay-local-blind',
            wire: sealedReply.wirePacket,
            previewHex: sealedReply.proof.ciphertextPreviewHex,
          });
          refreshRelayPoolView();
        }
      }, 950);
    },
    [ingestWireEnvelope, refreshRelayPoolView]
  );

  // Pull pending sealed envelopes from shared blind relay pool (for offline delivery)
  const syncBlindRelay = useCallback(
    (showToast = false) => {
      const current = stateRef.current;
      if (!current || !current.identity) return;
      if (!current.transport.online || !current.transport.relayEnabled) {
        if (showToast) {
          notify('برای همگام‌سازی رله کور، حالت آنلاین و رله باید فعال باشند.');
        }
        return;
      }

      const myTags = [current.identity.mailboxTag];
      for (const ch of current.chats) {
        if (ch.kind === 'group') myTags.push(deriveMailboxTag(`group:${ch.id}`));
        if (ch.kind === 'channel' && ch.channelId && !ch.isOwner) {
          myTags.push(deriveMailboxTag(`channel:${ch.channelId}`));
        }
      }

      const seenSet = new Set(current.seenEnvelopeIds);
      const pulled = pullFromBlindRelay(myTags, seenSet, current.identity.mailboxTag);
      let deliveredCount = 0;
      for (const item of pulled) {
        const res = ingestWireEnvelope(item.wire, 'relay', { sendAck: true });
        if (res.ok) deliveredCount += 1;
      }

      // Also wake up simulated local peers to collect any messages queued while offline
      let simDelivered = 0;
      for (const peer of Object.values(current.simPeers)) {
        const peerQueued = pullFromBlindRelay(
          [peer.identity.mailboxTag],
          new Set(peer.seenNonces),
          peer.identity.mailboxTag
        );
        for (const item of peerQueued) {
          simDelivered += 1;
          processSimulatedPeerDelivery(peer.contactId, item.wire, true);
        }
      }

      refreshRelayPoolView();
      if (showToast) {
        if (deliveredCount > 0 || simDelivered > 0) {
          notify(
            `همگام‌سازی انجام شد: ${deliveredCount} بسته دریافتی و ${simDelivered} بسته تحویل‌داده‌شده از صف رله کور.`
          );
        } else {
          notify('صندوق رله کور بررسی شد؛ بسته جدیدی در صف نبود.');
        }
      }
    },
    [ingestWireEnvelope, notify, processSimulatedPeerDelivery, refreshRelayPoolView]
  );

  // Mark an outgoing envelope as delivered (double check) upon ACK from another tab
  const markEnvelopeDelivered = useCallback((envelopeId: string) => {
    setState((prev) => {
      if (!prev) return prev;
      let changed = false;
      const nextMessages: Record<string, ChatMessage[]> = {};
      for (const [cid, list] of Object.entries(prev.messages)) {
        nextMessages[cid] = list.map((m) => {
          if (m.proof?.envelopeId === envelopeId && m.status !== 'delivered') {
            changed = true;
            return { ...m, status: 'delivered' };
          }
          return m;
        });
      }
      return changed ? { ...prev, messages: nextMessages } : prev;
    });
  }, []);

  // Setup PluggableTransportBus (BroadcastChannel for live multi-tab P2P) + relay pool storage watcher
  useEffect(() => {
    const bus = new PluggableTransportBus({
      onPeerAnnouncement: (peer) => {
        setNearbyPeers((prev) => {
          const filtered = prev.filter((p) => p.tabId !== peer.tabId);
          return [...filtered, peer];
        });
        setState((prev) => {
          if (!prev) return prev;
          const idx = prev.contacts.findIndex((c) => c.ed25519Public === peer.card.ed25519Public);
          if (idx === -1) return prev;
          const contacts = [...prev.contacts];
          contacts[idx] = { ...contacts[idx], isNearbyOnline: true, lastSeenAt: Date.now() };
          return { ...prev, contacts };
        });
      },
      onSameIdentityDetected: () => {
        if (!isIsolatedDeviceTab()) {
          setDuplicateTabDetected(true);
        }
      },
      onIncomingEnvelope: (frame) => {
        const current = stateRef.current;
        if (!current || !current.transport.online) return;
        if (frame.transport === 'nearby' && !current.transport.nearbyEnabled) return;
        if (frame.transport === 'mesh' && !current.transport.meshVolunteerEnabled) return;
        const res = ingestWireEnvelope(frame.wire, frame.transport, { sendAck: true });
        if (res.ok) {
          refreshRelayPoolView();
        }
      },
      onDeliveryAck: (envelopeId) => {
        markEnvelopeDelivered(envelopeId);
      },
      onNativePeers: (count) => {
        const cur = stateRef.current;
        if (count > 0 && cur?.identity) {
          bus.announcePresence(identityToCard(cur.identity), cur.identity.mailboxTag);
          notify(`${count} دستگاه نزدیک وصل شد (بدون اینترنت).`);
        }
      },
      onPresenceQuery: () => {
        const current = stateRef.current;
        if (!current?.identity || !current.transport.online || !current.transport.nearbyEnabled) {
          return;
        }
        bus.announcePresence(identityToCard(current.identity), current.identity.mailboxTag);
      },
    });
    busRef.current = bus;

    const onStorage = (ev: StorageEvent) => {
      if (ev.key === 'gereh_blind_relay_pool_v1') {
        refreshRelayPoolView();
        const cur = stateRef.current;
        if (cur?.transport.online && cur.transport.relayEnabled) {
          syncBlindRelay(false);
        }
      }
    };
    window.addEventListener('storage', onStorage);

    const heartbeat = window.setInterval(() => {
      const cur = stateRef.current;
      if (cur?.identity && cur.transport.online && cur.transport.nearbyEnabled) {
        bus.setMyEdPub(cur.identity.ed25519Public);
        bus.announcePresence(identityToCard(cur.identity), cur.identity.mailboxTag);
      }
      const cutoff = Date.now() - 12_000;
      setNearbyPeers((prev) => prev.filter((p) => p.seenAt > cutoff));
    }, 3500);

    return () => {
      window.clearInterval(heartbeat);
      window.removeEventListener('storage', onStorage);
      bus.close();
      busRef.current = null;
    };
  }, [ingestWireEnvelope, markEnvelopeDelivered, refreshRelayPoolView, syncBlindRelay, notify]);

  // لینک نزدیک بومی (بلوتوث/Wi‑Fi Direct) با روشن‌بودن «نزدیک» فعال می‌شود
  useEffect(() => {
    if (!state?.identity || locked) return;
    if (state.transport.online && state.transport.nearbyEnabled) {
      busRef.current?.startNative().then((r) => {
        if (r.ok || r.reason === 'unsupported') return;
        if (r.reason === 'no-play-services') notify('لینک نزدیک به Google Play Services نیاز دارد؛ در این گوشی نیست.');
        else if (r.reason === 'permission-denied') notify('مجوز بلوتوث/مکان برای لینک نزدیک داده نشد.');
        else notify('راه‌اندازی لینک نزدیک ناموفق بود.');
      });
    } else {
      busRef.current?.stopNative();
    }
  }, [state?.identity?.id, state?.transport.online, state?.transport.nearbyEnabled, locked, notify]);

  // Announce presence & pull relay envelopes whenever identity becomes active or goes back online
  useEffect(() => {
    if (!state?.identity || locked) return;
    busRef.current?.setMyEdPub(state.identity.ed25519Public);
    if (state.transport.online && state.transport.nearbyEnabled) {
      busRef.current?.announcePresence(identityToCard(state.identity), state.identity.mailboxTag);
      busRef.current?.queryNearbyPeers();
    }
    if (state.transport.online && state.transport.relayEnabled) {
      syncBlindRelay(false);
    }
  }, [state?.identity?.id, state?.transport.online, state?.transport.nearbyEnabled, state?.transport.relayEnabled, locked, syncBlindRelay]);

  // رله‌ی واقعی: اتصال WebSocket / polling و تحویل بسته‌ها به همان مسیر ingest
  const ingestRef = useRef(ingestWireEnvelope);
  useEffect(() => {
    ingestRef.current = ingestWireEnvelope;
  }, [ingestWireEnvelope]);

  useEffect(() => {
    const client = new RelayClient(
      (item) => {
        const cur = stateRef.current;
        if (!cur?.identity) return null;
        if (cur.seenEnvelopeIds.includes(item.id)) return true;
        return ingestRef.current(item.wire, 'relay', { sendAck: false }).ok;
      },
      (name, online) => {
        if (online) notify(`به رله «${name}» وصل شدید.`);
      }
    );
    const tick = () => {
      const cur = stateRef.current;
      const allowed =
        !!cur?.identity &&
        cur.transport.online &&
        cur.transport.relayEnabled &&
        cur.transport.internetPermissionGranted;
      if (!cur || !cur.identity || !allowed) {
        client.update([], []);
        return;
      }
      const tags = [cur.identity.mailboxTag];
      for (const ch of cur.chats) {
        if (ch.kind === 'group') tags.push(deriveMailboxTag(`group:${ch.id}`));
        if (ch.kind === 'channel' && ch.channelId && !ch.isOwner) {
          tags.push(deriveMailboxTag(`channel:${ch.channelId}`));
        }
      }
      client.update(cur.relays, tags);
      flushOutbox(cur.relays).catch(() => {});
    };
    tick();
    const timer = window.setInterval(tick, 6000);
    const onVisible = () => {
      if (document.visibilityState === 'visible') tick();
    };
    document.addEventListener('visibilitychange', onVisible);
    window.addEventListener('online', tick);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisible);
      window.removeEventListener('online', tick);
      client.stop();
    };
  }, [notify]);

  const activeChat = useMemo(
    () => state?.chats.find((c) => c.id === activeChatId) || null,
    [state?.chats, activeChatId]
  );

  const activeContact = useMemo(() => {
    if (!activeChat?.contactId || !state) return undefined;
    return state.contacts.find((c) => c.id === activeChat.contactId);
  }, [activeChat, state]);

  const handleCompleteOnboarding = (identity: LocalIdentity) => {
    const initial = buildInitialState(identity);
    setState(initial);
    setActiveChatId(initial.chats[0]?.id || null);
    notify(`هویت محلی ${identity.handle} ساخته شد.`);
  };

  const handleUnlock = (passcode: string): boolean => {
    const loaded = loadVault(passcode);
    if (!loaded) return false;
    activePasscodeRef.current = passcode;
    setState(loaded);
    setLocked(false);
    setActiveChatId(loaded.chats[0]?.id || null);
    return true;
  };

  const handleSelectChat = (chatId: string) => {
    setActiveChatId(chatId);
    setMobileShowChat(true);
    setState((prev) => {
      if (!prev) return prev;
      return {
        ...prev,
        chats: prev.chats.map((ch) => (ch.id === chatId ? { ...ch, unreadCount: 0 } : ch)),
      };
    });
  };

  const dispatchToRelays = (
    env: { id: string; mailboxTag: string; wire: string; previewHex: string },
    relays: BlindRelayNode[],
    transport: TransportConfig
  ): boolean => {
    let stored = false;
    let hasExternal = false;
    for (const relay of relays) {
      if (!relay.enabled) continue;
      if (relay.kind === 'local-blind-pool') {
        depositToBlindRelay({
          id: env.id,
          mailboxTag: env.mailboxTag,
          relayId: relay.id,
          wire: env.wire,
          previewHex: env.previewHex,
        });
        stored = true;
      } else {
        // رله‌ی خارجی: ابتدا در صف خروجی ماندگار؛ اگر آنلاین نیستیم بعداً ارسال می‌شود
        enqueueOutbox(relay.id, { id: env.id, mailboxTag: env.mailboxTag, wire: env.wire });
        hasExternal = true;
        stored = true;
      }
    }
    if (hasExternal && transport.online && transport.internetPermissionGranted) {
      flushOutbox(relays).catch(() => {});
    }
    if (stored) refreshRelayPoolView();
    return stored;
  };

  const handleSendMessage = (payload: {
    text: string;
    media?: MediaAttachment;
    replyTo?: MessageReplyRef;
  }) => {
    if (!state || !state.identity || !activeChat) return;
    const identity = state.identity;
    const msgId = `msg-${bytesToHex(randomBytes(6))}`;
    const timestamp = Date.now();
    const { text, media, replyTo } = payload;

    // Saved local notes (never transmitted)
    if (activeChat.kind === 'saved') {
      const noteMsg: ChatMessage = {
        id: msgId,
        chatId: activeChat.id,
        senderId: identity.id,
        senderName: 'پیام‌های ذخیره‌شده',
        outgoing: true,
        text,
        media,
        replyTo,
        timestamp,
        status: 'delivered',
        transport: 'manual',
        proof: sealLocalNoteProof(text, media),
      };
      setState((prev) =>
        prev
          ? {
              ...prev,
              chats: prev.chats.map((c) =>
                c.id === activeChat.id ? { ...c, lastMessageAt: timestamp } : c
              ),
              messages: {
                ...prev.messages,
                [activeChat.id]: [...(prev.messages[activeChat.id] || []), noteMsg],
              },
            }
          : prev
      );
      return;
    }

    // Direct 1:1 message (Sealed Sender + Double Ratchet)
    if (activeChat.kind === 'direct' && activeContact) {
      const useDirectNearby =
        state.transport.online && state.transport.nearbyEnabled && activeContact.isNearbyOnline;
      const chosenTransport: TransportMode = useDirectNearby
        ? 'nearby'
        : state.transport.relayEnabled
          ? 'relay'
          : state.transport.meshVolunteerEnabled
            ? 'mesh'
            : 'manual';

      const sealed = sealDirectMessage({
        sender: identity,
        recipientX25519Pub: activeContact.x25519Public,
        ratchet: activeContact.ratchet,
        msgId,
        timestamp,
        text,
        replyTo,
        media,
        transport: chosenTransport,
      });

      const isSim = Boolean(state.simPeers[activeContact.id]);
      const depositedToRelay =
        (!useDirectNearby || !isSim) && state.transport.relayEnabled
          ? dispatchToRelays(
              {
                id: sealed.envelope.id,
                mailboxTag: sealed.envelope.mb,
                wire: sealed.wirePacket,
                previewHex: sealed.proof.ciphertextPreviewHex,
              },
              state.relays,
              state.transport
            )
          : false;

      if (!isSim && state.transport.online && (state.transport.nearbyEnabled || state.transport.meshVolunteerEnabled)) {
        busRef.current?.broadcastEnvelope(
          sealed.envelope.id,
          sealed.envelope.mb,
          sealed.wirePacket,
          useDirectNearby ? 'nearby' : 'mesh'
        );
      }

      const outgoingMsg: ChatMessage = {
        id: msgId,
        chatId: activeChat.id,
        senderId: identity.id,
        senderName: identity.displayName,
        senderColor: identity.avatarColor,
        outgoing: true,
        text,
        media,
        replyTo,
        timestamp,
        status: depositedToRelay || state.transport.online ? 'relayed' : 'queued',
        transport: chosenTransport,
        proof: sealed.proof,
      };

      setState((prev) =>
        prev
          ? {
              ...prev,
              contacts: prev.contacts.map((c) =>
                c.id === activeContact.id ? { ...c, ratchet: sealed.nextRatchet } : c
              ),
              chats: prev.chats.map((ch) =>
                ch.id === activeChat.id ? { ...ch, lastMessageAt: timestamp } : ch
              ),
              messages: {
                ...prev.messages,
                [activeChat.id]: [...(prev.messages[activeChat.id] || []), outgoingMsg],
              },
              seenEnvelopeIds: [...prev.seenEnvelopeIds.slice(-450), sealed.envelope.id],
            }
          : prev
      );

      if (isSim) {
        if (state.transport.online) {
          window.setTimeout(() => {
            processSimulatedPeerDelivery(activeContact.id, sealed.wirePacket, !useDirectNearby);
          }, 260);
        } else {
          // Ensure message waits in blind relay pool until user returns online
          dispatchToRelays(
            {
              id: sealed.envelope.id,
              mailboxTag: sealed.envelope.mb,
              wire: sealed.wirePacket,
              previewHex: sealed.proof.ciphertextPreviewHex,
            },
            state.relays,
            state.transport
          );
          notify('بسته مهر شد و در صف رله کور منتظر آنلاین‌شدن قرار گرفت.');
        }
      }
      return;
    }

    // Group message (Sender Keys)
    if (activeChat.kind === 'group' && activeChat.senderKey) {
      const chosenTransport: TransportMode =
        state.transport.online && state.transport.meshVolunteerEnabled ? 'mesh' : 'relay';
      const sealed = sealGroupMessage({
        groupId: activeChat.id,
        senderKey: activeChat.senderKey,
        sender: identity,
        msgId,
        timestamp,
        text,
        replyTo,
        media,
        transport: chosenTransport,
      });

      if (state.transport.online && (state.transport.nearbyEnabled || state.transport.meshVolunteerEnabled)) {
        busRef.current?.broadcastEnvelope(
          sealed.envelope.id,
          sealed.envelope.mb,
          sealed.wirePacket,
          chosenTransport
        );
      }
      if (state.transport.relayEnabled) {
        dispatchToRelays(
          {
            id: sealed.envelope.id,
            mailboxTag: sealed.envelope.mb,
            wire: sealed.wirePacket,
            previewHex: sealed.proof.ciphertextPreviewHex,
          },
          state.relays,
          state.transport
        );
      }

      const outgoing: ChatMessage = {
        id: msgId,
        chatId: activeChat.id,
        senderId: identity.id,
        senderName: identity.displayName,
        senderColor: identity.avatarColor,
        outgoing: true,
        text,
        media,
        replyTo,
        timestamp,
        status: state.transport.online ? 'delivered' : 'relayed',
        transport: chosenTransport,
        proof: sealed.proof,
      };

      setState((prev) =>
        prev
          ? {
              ...prev,
              chats: prev.chats.map((ch) =>
                ch.id === activeChat.id
                  ? { ...ch, senderKey: sealed.nextSenderKey, lastMessageAt: timestamp }
                  : ch
              ),
              messages: {
                ...prev.messages,
                [activeChat.id]: [...(prev.messages[activeChat.id] || []), outgoing],
              },
              seenEnvelopeIds: [...prev.seenEnvelopeIds.slice(-450), sealed.envelope.id],
            }
          : prev
      );
      return;
    }

    // Channel broadcast (Ed25519 publisher signature)
    if (
      activeChat.kind === 'channel' &&
      activeChat.isOwner &&
      activeChat.channelId &&
      activeChat.channelPubKey &&
      activeChat.channelPrivKey
    ) {
      const chosenTransport: TransportMode = state.transport.relayEnabled ? 'relay' : 'mesh';
      const signed = signChannelPost({
        channelId: activeChat.channelId,
        channelPubKey: activeChat.channelPubKey,
        channelPrivKey: activeChat.channelPrivKey,
        msgId,
        timestamp,
        text,
        media,
        transport: chosenTransport,
      });

      if (state.transport.online && (state.transport.nearbyEnabled || state.transport.meshVolunteerEnabled)) {
        busRef.current?.broadcastEnvelope(
          signed.envelope.id,
          signed.envelope.mb,
          signed.wirePacket,
          'mesh'
        );
      }
      if (state.transport.relayEnabled) {
        dispatchToRelays(
          {
            id: signed.envelope.id,
            mailboxTag: signed.envelope.mb,
            wire: signed.wirePacket,
            previewHex: signed.proof.ciphertextPreviewHex,
          },
          state.relays,
          state.transport
        );
      }

      const post: ChatMessage = {
        id: msgId,
        chatId: activeChat.id,
        senderId: activeChat.channelId,
        senderName: activeChat.title,
        outgoing: true,
        text,
        media,
        timestamp,
        status: state.transport.online ? 'delivered' : 'relayed',
        transport: chosenTransport,
        views: 1,
        proof: signed.proof,
      };

      setState((prev) =>
        prev
          ? {
              ...prev,
              chats: prev.chats.map((ch) =>
                ch.id === activeChat.id ? { ...ch, lastMessageAt: timestamp } : ch
              ),
              messages: {
                ...prev.messages,
                [activeChat.id]: [...(prev.messages[activeChat.id] || []), post],
              },
              seenEnvelopeIds: [...prev.seenEnvelopeIds.slice(-450), signed.envelope.id],
            }
          : prev
      );
    }
  };

  const handleAddContactCard = (card: ContactCard, verified = false) => {
    if (!state?.identity) return;
    const existing = state.contacts.find((c) => c.ed25519Public === card.ed25519Public);
    if (existing) {
      handleSelectChat(`dm-${existing.id}`);
      notify(`${existing.displayName} قبلاً در مخاطبان شما وجود دارد.`);
      return;
    }
    const id = deriveFingerprint(card.ed25519Public);
    const ratchet = initDoubleRatchet(state.identity, card.ed25519Public, card.x25519Public);
    const isNear = nearbyPeers.some((p) => p.card.ed25519Public === card.ed25519Public);
    const newContact: Contact = {
      id,
      displayName: card.displayName,
      handle: card.handle,
      avatarColor: card.avatarColor,
      ed25519Public: card.ed25519Public,
      x25519Public: card.x25519Public,
      mailboxTag: deriveMailboxTag(card.x25519Public),
      verified,
      isNearbyOnline: isNear,
      lastSeenAt: isNear ? Date.now() : undefined,
      addedAt: Date.now(),
      ratchet,
    };
    const chatId = `dm-${id}`;
    const newChat: Chat = {
      id: chatId,
      kind: 'direct',
      title: card.displayName,
      subtitle: card.handle,
      avatarColor: card.avatarColor,
      contactId: id,
      unreadCount: 0,
      lastMessageAt: Date.now(),
    };
    const sysMsg: ChatMessage = {
      id: `sys-${bytesToHex(randomBytes(5))}`,
      chatId,
      senderId: 'system',
      senderName: 'سیستم',
      outgoing: false,
      isSystem: true,
      text: verified
        ? `گفتگوی امن با ${card.displayName} از نزدیک برقرار شد (کد ۴ نمادی تأییدشده)`
        : `کلیدهای ${card.displayName} اضافه شدند و جلسه Double Ratchet مقداردهی شد`,
      timestamp: Date.now(),
      status: 'delivered',
      transport: isNear ? 'nearby' : 'manual',
    };

    setState((prev) =>
      prev
        ? {
            ...prev,
            contacts: [newContact, ...prev.contacts],
            chats: [newChat, ...prev.chats],
            messages: { ...prev.messages, [chatId]: [sysMsg] },
          }
        : prev
    );
    setActiveChatId(chatId);
    setMobileShowChat(true);
    notify(`${card.displayName} به مخاطبان اضافه شد.`);
  };

  const handleCreateDemoPeer = (name: string) => {
    if (!state?.identity) return;
    const peerId = generateIdentity(name);
    const myRatchet = initDoubleRatchet(state.identity, peerId.ed25519Public, peerId.x25519Public);
    const peerRatchet = initDoubleRatchet(peerId, state.identity.ed25519Public, state.identity.x25519Public);

    const newContact: Contact = {
      id: peerId.id,
      displayName: peerId.displayName,
      handle: peerId.handle,
      avatarColor: peerId.avatarColor,
      ed25519Public: peerId.ed25519Public,
      x25519Public: peerId.x25519Public,
      mailboxTag: peerId.mailboxTag,
      verified: false,
      isSimulatedPeer: true,
      isNearbyOnline: true,
      lastSeenAt: Date.now(),
      addedAt: Date.now(),
      ratchet: myRatchet,
    };
    const chatId = `dm-${peerId.id}`;
    const newChat: Chat = {
      id: chatId,
      kind: 'direct',
      title: peerId.displayName,
      subtitle: peerId.handle,
      avatarColor: peerId.avatarColor,
      contactId: peerId.id,
      unreadCount: 0,
      lastMessageAt: Date.now(),
    };
    const sysMsg: ChatMessage = {
      id: `sys-${bytesToHex(randomBytes(5))}`,
      chatId,
      senderId: 'system',
      senderName: 'سیستم',
      outgoing: false,
      isSystem: true,
      text: `همتای آزمایشی ${peerId.displayName} (${peerId.handle}) با جفت‌کلید Ed25519/X25519 مستقل ساخته شد`,
      timestamp: Date.now(),
      status: 'delivered',
      transport: 'nearby',
    };

    setState((prev) =>
      prev
        ? {
            ...prev,
            contacts: [newContact, ...prev.contacts],
            chats: [newChat, ...prev.chats],
            simPeers: {
              ...prev.simPeers,
              [peerId.id]: {
                contactId: peerId.id,
                identity: peerId,
                ratchet: peerRatchet,
                seenNonces: [],
              },
            },
            messages: { ...prev.messages, [chatId]: [sysMsg] },
          }
        : prev
    );
    setActiveChatId(chatId);
    setMobileShowChat(true);
    notify(`همتای رمزشده «${peerId.displayName}» ساخته شد.`);
  };

  const handleCreateGroup = (params: {
    title: string;
    description: string;
    avatarColor: string;
    memberIds: string[];
    inviteApproval: boolean;
  }) => {
    if (!state?.identity) return;
    const identity = state.identity;
    const groupId = `grp-${bytesToHex(randomBytes(6))}`;
    const senderKey = createSenderKey(identity.displayName, 1);
    const now = Date.now();
    const members = [
      {
        id: identity.id,
        displayName: identity.displayName,
        handle: identity.handle,
        avatarColor: identity.avatarColor,
        ed25519Public: identity.ed25519Public,
        x25519Public: identity.x25519Public,
        role: 'owner' as const,
        joinedAt: now,
      },
      ...state.contacts
        .filter((c) => params.memberIds.includes(c.id))
        .map((c) => ({
          id: c.id,
          displayName: c.displayName,
          handle: c.handle,
          avatarColor: c.avatarColor,
          ed25519Public: c.ed25519Public,
          x25519Public: c.x25519Public,
          role: 'member' as const,
          joinedAt: now,
        })),
    ];

    const chat: Chat = {
      id: groupId,
      kind: 'group',
      title: params.title,
      description: params.description,
      avatarColor: params.avatarColor,
      unreadCount: 0,
      lastMessageAt: now,
      members,
      senderKey,
      inviteApproval: params.inviteApproval,
      isOwner: true,
    };
    const sysMsg: ChatMessage = {
      id: `sys-${bytesToHex(randomBytes(5))}`,
      chatId: groupId,
      senderId: 'system',
      senderName: 'سیستم',
      outgoing: false,
      isSystem: true,
      text: `گروه «${params.title}» ساخته شد · کلید گروهی Sender Key (${senderKey.keyId} · v1)`,
      timestamp: now,
      status: 'delivered',
      transport: 'mesh',
    };

    setState((prev) =>
      prev
        ? {
            ...prev,
            chats: [chat, ...prev.chats],
            messages: { ...prev.messages, [groupId]: [sysMsg] },
          }
        : prev
    );
    setActiveChatId(groupId);
    setMobileShowChat(true);
    notify(`گروه «${params.title}» با Sender Key ساخته شد.`);
  };

  const handleJoinGroupInvite = (invite: GroupInvitePayload) => {
    if (!state?.identity) return;
    const identity = state.identity;
    const existing = state.chats.find((c) => c.id === invite.groupId);
    if (existing) {
      handleSelectChat(existing.id);
      notify(`قبلاً عضو گروه «${existing.title}» هستید.`);
      return;
    }
    const now = Date.now();
    const hasMe = invite.members.some((m) => m.id === identity.id);
    const members = hasMe
      ? invite.members
      : [
          ...invite.members,
          {
            id: identity.id,
            displayName: identity.displayName,
            handle: identity.handle,
            avatarColor: identity.avatarColor,
            ed25519Public: identity.ed25519Public,
            x25519Public: identity.x25519Public,
            role: 'member' as const,
            joinedAt: now,
          },
        ];

    const chat: Chat = {
      id: invite.groupId,
      kind: 'group',
      title: invite.title,
      description: invite.description,
      avatarColor: invite.avatarColor || pickAvatarColor(invite.groupId),
      unreadCount: 0,
      lastMessageAt: now,
      members,
      senderKey: invite.senderKey,
      inviteApproval: invite.inviteApproval,
      isOwner: false,
    };
    const sysMsg: ChatMessage = {
      id: `sys-${bytesToHex(randomBytes(5))}`,
      chatId: invite.groupId,
      senderId: 'system',
      senderName: 'سیستم',
      outgoing: false,
      isSystem: true,
      text: `با لینک دعوت به گروه پیوستید (Sender Key v${invite.senderKey.version})`,
      timestamp: now,
      status: 'delivered',
      transport: 'relay',
    };

    setState((prev) =>
      prev
        ? {
            ...prev,
            chats: [chat, ...prev.chats],
            messages: { ...prev.messages, [invite.groupId]: [sysMsg] },
          }
        : prev
    );
    setActiveChatId(invite.groupId);
    setMobileShowChat(true);
    notify(`عضویت در گروه «${invite.title}» انجام شد.`);
    window.setTimeout(() => syncBlindRelay(false), 120);
  };

  const handleCreateChannel = (params: {
    title: string;
    handle: string;
    description: string;
    avatarColor: string;
  }) => {
    if (!state?.identity) return;
    const keys = createChannelKeyPair();
    const now = Date.now();
    const chat: Chat = {
      id: keys.channelId,
      kind: 'channel',
      title: params.title,
      channelHandle: params.handle || undefined,
      description: params.description,
      avatarColor: params.avatarColor,
      channelId: keys.channelId,
      channelPubKey: keys.publicKey,
      channelPrivKey: keys.privateKey,
      isOwner: true,
      estimatedSubscribers: 1,
      unreadCount: 0,
      lastMessageAt: now,
    };
    const sysMsg: ChatMessage = {
      id: `sys-${bytesToHex(randomBytes(5))}`,
      chatId: keys.channelId,
      senderId: 'system',
      senderName: 'سیستم',
      outgoing: false,
      isSystem: true,
      text: 'کانال ساخته شد · تمام پست‌های شما با کلید خصوصی Ed25519 این دستگاه امضا می‌شوند',
      timestamp: now,
      status: 'delivered',
      transport: 'relay',
    };

    setState((prev) =>
      prev
        ? {
            ...prev,
            chats: [chat, ...prev.chats],
            messages: { ...prev.messages, [keys.channelId]: [sysMsg] },
          }
        : prev
    );
    setActiveChatId(keys.channelId);
    setMobileShowChat(true);
    notify(`کانال امضاشده «${params.title}» ساخته شد.`);
  };

  const handleJoinChannelInvite = (invite: ChannelInvitePayload) => {
    if (!state?.identity) return;
    const existing = state.chats.find((c) => c.id === invite.channelId);
    if (existing) {
      handleSelectChat(existing.id);
      notify(`قبلاً عضو کانال «${existing.title}» هستید.`);
      return;
    }
    const now = Date.now();
    const chat: Chat = {
      id: invite.channelId,
      kind: 'channel',
      title: invite.title,
      channelHandle: invite.channelHandle,
      description: invite.description,
      avatarColor: invite.avatarColor || pickAvatarColor(invite.channelId),
      channelId: invite.channelId,
      channelPubKey: invite.channelPubKey,
      isOwner: false,
      estimatedSubscribers: invite.estimatedSubscribers + 1,
      unreadCount: 0,
      lastMessageAt: now,
    };
    const sysMsg: ChatMessage = {
      id: `sys-${bytesToHex(randomBytes(5))}`,
      chatId: invite.channelId,
      senderId: 'system',
      senderName: 'سیستم',
      outgoing: false,
      isSystem: true,
      text: 'عضویت انجام شد · امضای Ed25519 هر پست پیش از نمایش بررسی می‌شود',
      timestamp: now,
      status: 'delivered',
      transport: 'relay',
    };

    setState((prev) =>
      prev
        ? {
            ...prev,
            chats: [chat, ...prev.chats],
            messages: { ...prev.messages, [invite.channelId]: [sysMsg] },
          }
        : prev
    );
    setActiveChatId(invite.channelId);
    setMobileShowChat(true);
    notify(`عضو کانال «${invite.title}» شدید.`);
    window.setTimeout(() => syncBlindRelay(false), 120);
  };

  const handleRotateGroupKey = (chatId: string) => {
    if (!state?.identity) return;
    const target = state.chats.find((c) => c.id === chatId && c.kind === 'group');
    if (!target || !target.senderKey) return;
    const nextVersion = target.senderKey.version + 1;
    const freshKey = createSenderKey(state.identity.displayName, nextVersion);
    const sysMsg: ChatMessage = {
      id: `sys-${bytesToHex(randomBytes(5))}`,
      chatId,
      senderId: 'system',
      senderName: 'سیستم',
      outgoing: false,
      isSystem: true,
      text: `کلید گروهی به نسخه ${nextVersion} (${freshKey.keyId}) چرخانده شد · کلید قبلی باطل است`,
      timestamp: Date.now(),
      status: 'delivered',
      transport: 'mesh',
    };
    setState((prev) =>
      prev
        ? {
            ...prev,
            chats: prev.chats.map((c) =>
              c.id === chatId ? { ...c, senderKey: freshKey, lastMessageAt: Date.now() } : c
            ),
            messages: {
              ...prev.messages,
              [chatId]: [...(prev.messages[chatId] || []), sysMsg],
            },
          }
        : prev
    );
    notify(`کلید گروهی «${target.title}» به نسخه ${nextVersion} چرخید.`);
  };

  const handleAddMemberToGroup = (chatId: string, contactId: string) => {
    if (!state) return;
    const contact = state.contacts.find((c) => c.id === contactId);
    if (!contact) return;
    const now = Date.now();
    const sysMsg: ChatMessage = {
      id: `sys-${bytesToHex(randomBytes(5))}`,
      chatId,
      senderId: 'system',
      senderName: 'سیستم',
      outgoing: false,
      isSystem: true,
      text: `${contact.displayName} به گروه اضافه شد و کلید گروهی برای او ثبت گردید`,
      timestamp: now,
      status: 'delivered',
      transport: 'mesh',
    };
    setState((prev) =>
      prev
        ? {
            ...prev,
            chats: prev.chats.map((c) =>
              c.id === chatId
                ? {
                    ...c,
                    lastMessageAt: now,
                    members: [
                      ...(c.members || []),
                      {
                        id: contact.id,
                        displayName: contact.displayName,
                        handle: contact.handle,
                        avatarColor: contact.avatarColor,
                        ed25519Public: contact.ed25519Public,
                        x25519Public: contact.x25519Public,
                        role: 'member',
                        joinedAt: now,
                      },
                    ],
                  }
                : c
            ),
            messages: {
              ...prev.messages,
              [chatId]: [...(prev.messages[chatId] || []), sysMsg],
            },
          }
        : prev
    );
    notify(`${contact.displayName} به گروه اضافه شد.`);
  };

  const handleRemoveMemberFromGroup = (chatId: string, memberId: string) => {
    if (!state?.identity) return;
    const target = state.chats.find((c) => c.id === chatId);
    const removed = target?.members?.find((m) => m.id === memberId);
    if (!target || !removed || !target.senderKey) return;
    const nextVersion = target.senderKey.version + 1;
    const freshKey = createSenderKey(state.identity.displayName, nextVersion);
    const now = Date.now();
    const sysMsg: ChatMessage = {
      id: `sys-${bytesToHex(randomBytes(5))}`,
      chatId,
      senderId: 'system',
      senderName: 'سیستم',
      outgoing: false,
      isSystem: true,
      text: `${removed.displayName} حذف شد و کلید گروهی خودکار به نسخه ${nextVersion} چرخید`,
      timestamp: now,
      status: 'delivered',
      transport: 'mesh',
    };
    setState((prev) =>
      prev
        ? {
            ...prev,
            chats: prev.chats.map((c) =>
              c.id === chatId
                ? {
                    ...c,
                    senderKey: freshKey,
                    lastMessageAt: now,
                    members: (c.members || []).filter((m) => m.id !== memberId),
                  }
                : c
            ),
            messages: {
              ...prev.messages,
              [chatId]: [...(prev.messages[chatId] || []), sysMsg],
            },
          }
        : prev
    );
    notify(`${removed.displayName} حذف شد و کلید گروهی عوض شد.`);
  };

  const handleDeleteMessage = (chatId: string, msgId: string) => {
    setState((prev) =>
      prev
        ? {
            ...prev,
            messages: {
              ...prev.messages,
              [chatId]: (prev.messages[chatId] || []).filter((m) => m.id !== msgId),
            },
          }
        : prev
    );
    notify('پیام از حافظه محلی حذف شد.');
  };

  const handleToggleReaction = (chatId: string, msgId: string, emoji: string) => {
    if (!state?.identity) return;
    const myId = state.identity.id;
    setState((prev) =>
      prev
        ? {
            ...prev,
            messages: {
              ...prev.messages,
              [chatId]: (prev.messages[chatId] || []).map((m) => {
                if (m.id !== msgId) return m;
                const current = { ...(m.reactions || {}) };
                const list = current[emoji] || [];
                current[emoji] = list.includes(myId)
                  ? list.filter((u) => u !== myId)
                  : [...list, myId];
                if (current[emoji].length === 0) delete current[emoji];
                return { ...m, reactions: current };
              }),
            },
          }
        : prev
    );
  };

  const handleSetPasscode = (newPasscode: string | null) => {
    if (!state) return;
    if (newPasscode) {
      activePasscodeRef.current = newPasscode;
      const updated = { ...state, passcodeEnabled: true };
      saveVault(updated, newPasscode);
      setState(updated);
      notify('قفل رمز عبور انبار فعال و کلید محلی بازرمزنگاری شد.');
    } else {
      activePasscodeRef.current = undefined;
      const updated = { ...state, passcodeEnabled: false };
      saveVault(updated, undefined);
      setState(updated);
      notify('رمز عبور برداشته شد و رمزنگاری به کلید دستگاه برگشت.');
    }
  };

  const handleWipeAll = () => {
    wipeVaultCompletely();
    activePasscodeRef.current = undefined;
    setState(null);
    setLocked(false);
    setActiveChatId(null);
    setInfoOpen(false);
    setPrivacyOpen(false);
    notify('تمامی کلیدها و پیام‌های محلی پاک شدند.');
  };

  const handleSwitchToSecondDeviceHere = () => {
    enableIsolatedDeviceTab();
    setIsolatedMode(true);
    setDuplicateTabDetected(false);
    activePasscodeRef.current = undefined;
    const existing = loadVault();
    if (existing) {
      setState(existing);
      setActiveChatId(existing.chats[0]?.id || null);
    } else {
      setState(null);
      setActiveChatId(null);
    }
  };

  const handleOpenSecondDeviceTab = () => {
    const url = new URL(window.location.href);
    url.searchParams.set('device', '2');
    const win = window.open(url.toString(), '_blank');
    if (!win) {
      notify('مرورگر پنجره جدید را بست؛ می‌توانید همین نشانی را با ‎?device=2‎ در تب جدید باز کنید.');
    }
  };

  // Locked screen
  if (locked) {
    return <LockScreen onUnlock={handleUnlock} onWipe={handleWipeAll} />;
  }

  // First-run local key generation onboarding
  if (!state || !state.identity) {
    return (
      <Onboarding
        isolatedMode={isolatedMode}
        onComplete={handleCompleteOnboarding}
      />
    );
  }

  const identity = state.identity;

  return (
    <div
      className="h-full w-full flex overflow-hidden relative"
      style={{ backgroundColor: 'var(--tg-bg)', color: 'var(--tg-text)' }}
      dir="rtl"
    >
      {/* Left/Right in RTL: Chat list column */}
      <div className={`${mobileShowChat ? 'hidden md:flex' : 'flex'} w-full md:w-auto h-full shrink-0`}>
        <Sidebar
          chats={state.chats}
          contacts={state.contacts}
          messages={state.messages}
          activeChatId={activeChatId}
          transport={state.transport}
          nearbyCount={nearbyPeers.length}
          relayQueuedCount={relayPool.length}
          duplicateTabDetected={duplicateTabDetected}
          isolatedMode={isolatedMode}
          onSelectChat={handleSelectChat}
          onOpenDrawer={() => setDrawerOpen(true)}
          onOpenTransport={() => {
            refreshRelayPoolView();
            setTransportOpen(true);
          }}
          onOpenAddContact={() => {
            busRef.current?.queryNearbyPeers();
            setAddContactOpen(true);
          }}
          onOpenCreateGroup={() => setCreateMode('group')}
          onOpenCreateChannel={() => setCreateMode('channel')}
          onOpenManualPacket={() => setManualPacketOpen(true)}
          onSwitchToSecondDevice={handleSwitchToSecondDeviceHere}
          onDismissDuplicateBanner={() => setDuplicateTabDetected(false)}
        />
      </div>

      {/* Main Chat Pane */}
      <div className={`${mobileShowChat ? 'flex' : 'hidden md:flex'} flex-1 min-w-0 h-full`}>
        <ChatWindow
          identity={identity}
          chat={activeChat}
          contact={activeContact}
          messages={activeChat ? state.messages[activeChat.id] || [] : []}
          transport={state.transport}
          isPeerTyping={Boolean(activeChat && typingChatIds[activeChat.id])}
          onBack={() => {
            setMobileShowChat(false);
            setInfoOpen(false);
          }}
          onSendMessage={handleSendMessage}
          onInspectMessage={(msg) => setInspectedMsg(msg)}
          onDeleteMessage={handleDeleteMessage}
          onToggleReaction={handleToggleReaction}
          onOpenInfo={() => setInfoOpen((v) => !v)}
          onToggleMute={(cid) =>
            setState((prev) =>
              prev
                ? {
                    ...prev,
                    chats: prev.chats.map((c) => (c.id === cid ? { ...c, muted: !c.muted } : c)),
                  }
                : prev
            )
          }
          onTogglePin={(cid) =>
            setState((prev) =>
              prev
                ? {
                    ...prev,
                    chats: prev.chats.map((c) => (c.id === cid ? { ...c, pinned: !c.pinned } : c)),
                  }
                : prev
            )
          }
          onClearHistory={(cid) => {
            setState((prev) =>
              prev
                ? {
                    ...prev,
                    messages: { ...prev.messages, [cid]: [] },
                  }
                : prev
            );
            notify('تاریخچه محلی این گفتگو پاک شد.');
          }}
          onRotateGroupKey={handleRotateGroupKey}
          onPreviewImage={(media, caption) => setLightboxItem({ media, caption })}
          onNotify={notify}
        />

        <ChatInfoDrawer
          open={infoOpen}
          identity={identity}
          chat={activeChat}
          contact={activeContact}
          allContacts={state.contacts}
          onClose={() => setInfoOpen(false)}
          onToggleVerifyContact={(contactId) => {
            setState((prev) =>
              prev
                ? {
                    ...prev,
                    contacts: prev.contacts.map((c) =>
                      c.id === contactId ? { ...c, verified: !c.verified } : c
                    ),
                  }
                : prev
            );
            notify('وضعیت تأیید کد ۴ نمادی به‌روزرسانی شد.');
          }}
          onToggleMute={(cid) =>
            setState((prev) =>
              prev
                ? {
                    ...prev,
                    chats: prev.chats.map((c) => (c.id === cid ? { ...c, muted: !c.muted } : c)),
                  }
                : prev
            )
          }
          onRotateGroupKey={handleRotateGroupKey}
          onAddMemberToGroup={handleAddMemberToGroup}
          onRemoveMemberFromGroup={handleRemoveMemberFromGroup}
          onNotify={notify}
        />
      </div>

      {/* Navigation Drawer */}
      <NavDrawer
        open={drawerOpen}
        identity={identity}
        theme={state.theme}
        online={state.transport.online}
        relayPoolCount={relayPool.length}
        nearbyCount={nearbyPeers.length}
        passcodeEnabled={state.passcodeEnabled}
        onClose={() => setDrawerOpen(false)}
        onToggleTheme={() =>
          setState((prev) =>
            prev ? { ...prev, theme: prev.theme === 'light' ? 'dark' : 'light' } : prev
          )
        }
        onCopyHandle={() => {
          navigator.clipboard?.writeText(identity.handle);
          notify(`شناسه ${identity.handle} کپی شد.`);
        }}
        onOpenIdentity={() => setIdentityOpen(true)}
        onOpenAddContact={() => {
          busRef.current?.queryNearbyPeers();
          setAddContactOpen(true);
        }}
        onOpenCreateGroup={() => setCreateMode('group')}
        onOpenCreateChannel={() => setCreateMode('channel')}
        onOpenTransport={() => {
          refreshRelayPoolView();
          setTransportOpen(true);
        }}
        onOpenManualPacket={() => setManualPacketOpen(true)}
        onOpenTests={() => setTestsOpen(true)}
        onOpenPrivacy={() => setPrivacyOpen(true)}
        onLockNow={() => {
          activePasscodeRef.current = undefined;
          setLocked(true);
          setState(null);
        }}
      />

      {/* Modals */}
      <IdentityModal
        open={identityOpen}
        identity={identity}
        onClose={() => setIdentityOpen(false)}
        onUpdateDisplayName={(newName) =>
          setState((prev) =>
            prev?.identity
              ? {
                  ...prev,
                  identity: {
                    ...prev.identity,
                    displayName: newName,
                    handle: makeHandle(newName, prev.identity.id),
                  },
                }
              : prev
          )
        }
        onOpenSecondDeviceTab={handleOpenSecondDeviceTab}
        onNotify={notify}
      />

      <AddContactModal
        open={addContactOpen}
        identity={identity}
        contacts={state.contacts}
        nearbyPeers={nearbyPeers}
        onClose={() => setAddContactOpen(false)}
        onScanNearby={() => {
          busRef.current?.announcePresence(identityToCard(identity), identity.mailboxTag);
          busRef.current?.queryNearbyPeers();
        }}
        onAddContactCard={handleAddContactCard}
        onJoinGroupInvite={handleJoinGroupInvite}
        onJoinChannelInvite={handleJoinChannelInvite}
        onCreateDemoPeer={handleCreateDemoPeer}
      />

      <CreateGroupChannelModal
        mode={createMode}
        contacts={state.contacts}
        onClose={() => setCreateMode(null)}
        onCreateGroup={handleCreateGroup}
        onCreateChannel={handleCreateChannel}
      />

      <EnvelopeInspectorModal
        message={inspectedMsg}
        onClose={() => setInspectedMsg(null)}
        onTestReplay={(wire) => ingestWireEnvelope(wire, 'manual', { isManualOrTest: true })}
        onNotify={notify}
      />

      <TransportRelayModal
        open={transportOpen}
        transport={state.transport}
        relays={state.relays}
        relayPool={relayPool}
        nearbyCount={nearbyPeers.length}
        onClose={() => setTransportOpen(false)}
        onUpdateTransport={(patch) =>
          setState((prev) =>
            prev ? { ...prev, transport: { ...prev.transport, ...patch } } : prev
          )
        }
        onToggleRelay={(relayId) =>
          setState((prev) =>
            prev
              ? {
                  ...prev,
                  relays: prev.relays.map((r) =>
                    r.id === relayId ? { ...r, enabled: !r.enabled } : r
                  ),
                }
              : prev
          )
        }
        onAddRelay={(relay) => {
          setState((prev) =>
            prev
              ? {
                  ...prev,
                  relays: [
                    ...prev.relays,
                    {
                      id: `relay-${bytesToHex(randomBytes(4))}`,
                      ...relay,
                      enabled: true,
                      latencyMs: 120,
                      storedCount: 0,
                    },
                  ],
                }
              : prev
          );
          notify(`رله «${relay.name}» اضافه شد.`);
        }}
        onRemoveRelay={(relayId) =>
          setState((prev) =>
            prev ? { ...prev, relays: prev.relays.filter((r) => r.id !== relayId) } : prev
          )
        }
        onSyncNow={() => syncBlindRelay(true)}
        onClearPool={() => {
          clearBlindRelayPool();
          refreshRelayPoolView();
          notify('صندوق رله کور محلی خالی شد.');
        }}
        onNotify={notify}
      />

      <ManualPacketModal
        open={manualPacketOpen}
        onClose={() => setManualPacketOpen(false)}
        onImportWire={(wire) => ingestWireEnvelope(wire, 'manual', { isManualOrTest: true })}
        onOpenChat={(cid) => handleSelectChat(cid)}
      />

      <SecurityTestsModal
        open={testsOpen}
        rejectedCount={state.rejectedCount}
        onClose={() => setTestsOpen(false)}
      />

      <PrivacyVaultModal
        open={privacyOpen}
        passcodeEnabled={state.passcodeEnabled}
        onClose={() => setPrivacyOpen(false)}
        onSetPasscode={handleSetPasscode}
        onWipeAll={handleWipeAll}
        onNotify={notify}
      />

      <ImageLightbox item={lightboxItem} onClose={() => setLightboxItem(null)} />

      {/* Subtle Telegram floating toast */}
      {toast && (
        <div className="fixed bottom-6 left-1/2 -translate-x-1/2 z-[60] pointer-events-none px-4">
          <div className="px-4 py-2.5 rounded-2xl text-xs font-semibold text-white bg-slate-900/92 shadow-xl backdrop-blur-xs text-center anim-modal">
            {toast}
          </div>
        </div>
      )}
    </div>
  );
}

export default App;
