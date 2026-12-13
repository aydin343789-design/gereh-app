import {
  createChannelKeyPair,
  createSenderKey,
  generateIdentity,
  initDoubleRatchet,
  sealDirectMessage,
  sealGroupMessage,
  sealLocalNoteProof,
  signChannelPost,
  unsealDirectMessage,
} from './crypto';
import { bytesToHex, randomBytes } from './encoding';
import { DEFAULT_RELAYS } from './transport';
import type {
  Chat,
  ChatMessage,
  Contact,
  GerehAppState,
  LocalIdentity,
  MessageMediaKind,
  SimulatedPeerSecrets,
} from './types';

export function buildInitialState(identity: LocalIdentity): GerehAppState {
  const now = Date.now();
  const seenEnvelopeIds: string[] = [];
  const seenSet = new Set<string>();

  // 1. Real interactive peer: Arash Rad (has his own genuine Ed25519 + X25519 keypair & Double Ratchet)
  const arashId = generateIdentity('آرش راد');
  const maryamId = generateIdentity('مریم کریمی');

  let myArashRatchet = initDoubleRatchet(identity, arashId.ed25519Public, arashId.x25519Public);
  let arashMyRatchet = initDoubleRatchet(arashId, identity.ed25519Public, identity.x25519Public);

  const arashContact: Contact = {
    id: arashId.id,
    displayName: arashId.displayName,
    handle: arashId.handle,
    avatarColor: arashId.avatarColor,
    ed25519Public: arashId.ed25519Public,
    x25519Public: arashId.x25519Public,
    mailboxTag: arashId.mailboxTag,
    verified: false,
    isSimulatedPeer: true,
    isNearbyOnline: true,
    lastSeenAt: now - 40_000,
    addedAt: now - 3600_000,
    ratchet: myArashRatchet,
  };

  const dmChatId = `dm-${arashId.id}`;
  const dmMessages: ChatMessage[] = [];

  const introLines = [
    {
      ts: now - 1000 * 60 * 14,
      text: `سلام ${identity.displayName}! من روی جفت‌کلید محلی خودم هستم (${arashId.handle}). این گفتگو بدون سرور مرکزی با فرستنده مخفی (Sealed Sender)، Double Ratchet و ChaCha20-Poly1305 رمزنگاری می‌شود.`,
    },
    {
      ts: now - 1000 * 60 * 13,
      text: 'همین الان هر پیام، عکس، فایل یا ویسی بفرستی واقعاً روی مرورگر مهر می‌شود و روی هر حباب می‌توانی دکمه سپر (بازرسی بسته) را بزنی و بایت‌های تصادفیِ دید رله را ببینی.',
    },
  ];

  for (let i = 0; i < introLines.length; i++) {
    const sealed = sealDirectMessage({
      sender: arashId,
      recipientX25519Pub: identity.x25519Public,
      ratchet: arashMyRatchet,
      msgId: `seed-dm-${i + 1}`,
      timestamp: introLines[i].ts,
      text: introLines[i].text,
      transport: 'nearby',
    });
    arashMyRatchet = sealed.nextRatchet;

    const opened = unsealDirectMessage({
      recipient: identity,
      wireOrEnvelope: sealed.wirePacket,
      contacts: [{ ...arashContact, ratchet: myArashRatchet }],
      seenEnvelopeIds: seenSet,
      transport: 'nearby',
    });
    if (opened.ok) {
      myArashRatchet = opened.data.nextRatchet;
      seenSet.add(opened.data.envelopeId);
      seenEnvelopeIds.push(opened.data.envelopeId);
      dmMessages.push({
        id: opened.data.msgId,
        chatId: dmChatId,
        senderId: arashId.id,
        senderName: arashId.displayName,
        senderColor: arashId.avatarColor,
        outgoing: false,
        text: opened.data.text,
        timestamp: opened.data.timestamp,
        status: 'delivered',
        transport: 'nearby',
        proof: opened.data.proof,
      });
    }
  }

  arashContact.ratchet = myArashRatchet;

  const simPeers: Record<string, SimulatedPeerSecrets> = {
    [arashId.id]: {
      contactId: arashId.id,
      identity: arashId,
      ratchet: arashMyRatchet,
      seenNonces: [],
    },
  };

  // 2. Group with real Sender Keys (Stage 3)
  const groupId = `grp-${bytesToHex(randomBytes(6))}`;
  let senderKey = createSenderKey(identity.displayName, 1);

  const gMsg1 = sealGroupMessage({
    groupId,
    senderKey,
    sender: arashId,
    msgId: 'seed-grp-1',
    timestamp: now - 1000 * 60 * 48,
    text: 'کلید گروهی (Sender Key v1) بین اعضا ساخته شد. هیچ سروری فهرست اعضا یا متن پیام‌ها را نمی‌بیند.',
    transport: 'mesh',
  });
  senderKey = gMsg1.nextSenderKey;
  seenEnvelopeIds.push(gMsg1.envelope.id);

  const gMsg2 = sealGroupMessage({
    groupId,
    senderKey,
    sender: maryamId,
    msgId: 'seed-grp-2',
    timestamp: now - 1000 * 60 * 42,
    text: 'از بالای گفتگو می‌توانی وارد اطلاعات گروه شوی، عضو اضافه یا حذف کنی و کلید گروهی را بچرخانی تا اعضای قبلی دیگر پیام جدید را نخوانند.',
    transport: 'mesh',
  });
  senderKey = gMsg2.nextSenderKey;
  seenEnvelopeIds.push(gMsg2.envelope.id);

  const groupMessages: ChatMessage[] = [
    {
      id: 'seed-grp-sys',
      chatId: groupId,
      senderId: 'system',
      senderName: 'سیستم',
      outgoing: false,
      isSystem: true,
      text: `گروه با رمزنگاری Sender Key (${senderKey.keyId} · نسخه ۱) ساخته شد`,
      timestamp: now - 1000 * 60 * 50,
      status: 'delivered',
      transport: 'mesh',
    },
    {
      id: 'seed-grp-1',
      chatId: groupId,
      senderId: arashId.id,
      senderName: arashId.displayName,
      senderColor: arashId.avatarColor,
      outgoing: false,
      text: 'کلید گروهی (Sender Key v1) بین اعضا ساخته شد. هیچ سروری فهرست اعضا یا متن پیام‌ها را نمی‌بیند.',
      timestamp: now - 1000 * 60 * 48,
      status: 'delivered',
      transport: 'mesh',
      proof: gMsg1.proof,
    },
    {
      id: 'seed-grp-2',
      chatId: groupId,
      senderId: maryamId.id,
      senderName: maryamId.displayName,
      senderColor: maryamId.avatarColor,
      outgoing: false,
      text: 'از بالای گفتگو می‌توانی وارد اطلاعات گروه شوی، عضو اضافه یا حذف کنی و کلید گروهی را بچرخانی تا اعضای قبلی دیگر پیام جدید را نخوانند.',
      timestamp: now - 1000 * 60 * 42,
      status: 'delivered',
      transport: 'mesh',
      proof: gMsg2.proof,
    },
  ];

  // 3. Official signed channel (Stage 4: Ed25519 publisher signatures)
  const chKeys = createChannelKeyPair();
  const chPost1Text =
    'به گره خوش آمدید 🔐\n\nتمام مراحل پیام‌رسان بدون سرور اینجا فعال است:\n۱. هویت محلی Ed25519 + X25519 بدون شماره تلفن و ایمیل\n۲. چت دونفره با Sealed Sender و Double Ratchet واقعی\n۳. گروه‌ها با کلید گروهی Sender Keys و قابلیت چرخش کلید\n۴. کانال‌ها با امضای دیجیتال ناشر (Ed25519)\n۵. ارسال عکس، فایل و ویس به‌صورت قطعات هم‌اندازه (۴۸ کیلوبایتی)\n۶. لایه انتقال نزدیک (بین دو تب مرورگر) و رله‌های کور برای تحویل آفلاین';
  const chPost1 = signChannelPost({
    channelId: chKeys.channelId,
    channelPubKey: chKeys.publicKey,
    channelPrivKey: chKeys.privateKey,
    msgId: 'seed-ch-1',
    timestamp: now - 1000 * 60 * 120,
    text: chPost1Text,
    transport: 'relay',
  });
  seenEnvelopeIds.push(chPost1.envelope.id);

  const chPost2Text =
    '💡 نکته برای تست واقعی گوشی‌به‌گوشی:\nیک تب دیگر از همین صفحه باز کن؛ گره به‌طور خودکار تب دوم را می‌شناسد و گزینه «ساخت گوشی دوم مستقل» را نمایش می‌دهد. بعد از بخش «افزودن مخاطب / نزدیک» همدیگر را با کد تأیید ۴ نمادی اضافه کنید و حتی در حالت آفلاین تحویل از طریق رله کور را امتحان کنید.';
  const chPost2 = signChannelPost({
    channelId: chKeys.channelId,
    channelPubKey: chKeys.publicKey,
    channelPrivKey: chKeys.privateKey,
    msgId: 'seed-ch-2',
    timestamp: now - 1000 * 60 * 75,
    text: chPost2Text,
    transport: 'relay',
  });
  seenEnvelopeIds.push(chPost2.envelope.id);

  // Drop channel private key from state so the user experiences a real read-only subscribed channel
  const channelMessages: ChatMessage[] = [
    {
      id: 'seed-ch-1',
      chatId: chKeys.channelId,
      senderId: chKeys.channelId,
      senderName: 'گره رسمی · MLMVPN',
      outgoing: false,
      text: chPost1Text,
      timestamp: now - 1000 * 60 * 120,
      status: 'delivered',
      transport: 'relay',
      views: 1420,
      proof: chPost1.proof,
    },
    {
      id: 'seed-ch-2',
      chatId: chKeys.channelId,
      senderId: chKeys.channelId,
      senderName: 'گره رسمی · MLMVPN',
      outgoing: false,
      text: chPost2Text,
      timestamp: now - 1000 * 60 * 75,
      status: 'delivered',
      transport: 'relay',
      views: 986,
      proof: chPost2.proof,
    },
  ];

  // 4. Saved Messages (on-device encrypted vault only)
  const savedId = 'saved-local';
  const savedText =
    'یادداشت‌های شخصی این بخش هرگز از دستگاه خارج نمی‌شوند و همراه بقیه چت‌ها با کلید محلی (ChaCha20-Poly1305) ذخیره می‌شوند.';
  const savedMessages: ChatMessage[] = [
    {
      id: 'seed-saved-1',
      chatId: savedId,
      senderId: identity.id,
      senderName: 'پیام‌های ذخیره‌شده',
      outgoing: true,
      text: savedText,
      timestamp: now - 1000 * 60 * 180,
      status: 'delivered',
      transport: 'manual',
      proof: sealLocalNoteProof(savedText),
    },
  ];

  const chats: Chat[] = [
    {
      id: dmChatId,
      kind: 'direct',
      title: arashId.displayName,
      subtitle: arashId.handle,
      avatarColor: arashId.avatarColor,
      contactId: arashId.id,
      pinned: true,
      unreadCount: 1,
      lastMessageAt: now - 1000 * 60 * 13,
    },
    {
      id: groupId,
      kind: 'group',
      title: 'تیم گره محلی',
      description: 'گروه آزمایشی با رمزنگاری کلید گروهی (Sender Keys). برای توزیع لینک دعوت یا چرخش کلید روی عنوان گروه کلیک کنید.',
      avatarColor: 'linear-gradient(135deg, #56c271 0%, #2b9848 100%)',
      unreadCount: 2,
      lastMessageAt: now - 1000 * 60 * 42,
      senderKey,
      inviteApproval: false,
      isOwner: true,
      members: [
        {
          id: identity.id,
          displayName: identity.displayName,
          handle: identity.handle,
          avatarColor: identity.avatarColor,
          ed25519Public: identity.ed25519Public,
          x25519Public: identity.x25519Public,
          role: 'owner',
          joinedAt: now - 1000 * 60 * 50,
        },
        {
          id: arashId.id,
          displayName: arashId.displayName,
          handle: arashId.handle,
          avatarColor: arashId.avatarColor,
          ed25519Public: arashId.ed25519Public,
          x25519Public: arashId.x25519Public,
          role: 'admin',
          joinedAt: now - 1000 * 60 * 49,
        },
        {
          id: maryamId.id,
          displayName: maryamId.displayName,
          handle: maryamId.handle,
          avatarColor: maryamId.avatarColor,
          ed25519Public: maryamId.ed25519Public,
          x25519Public: maryamId.x25519Public,
          role: 'member',
          joinedAt: now - 1000 * 60 * 45,
        },
      ],
    },
    {
      id: chKeys.channelId,
      kind: 'channel',
      title: 'گره رسمی · MLMVPN',
      channelHandle: 'gereh_official',
      description: 'اطلاع‌رسانی و راهنمای پیام‌رسان گوشی‌به‌گوشی گره. تمام پست‌ها با کلید Ed25519 ناشر امضا می‌شوند.',
      avatarColor: 'linear-gradient(135deg, #3390ec 0%, #1c6cc0 100%)',
      channelId: chKeys.channelId,
      channelPubKey: chKeys.publicKey,
      isOwner: false,
      estimatedSubscribers: 2840,
      unreadCount: 0,
      lastMessageAt: now - 1000 * 60 * 75,
    },
    {
      id: savedId,
      kind: 'saved',
      title: 'پیام‌های ذخیره‌شده',
      description: 'حافظه رمزنگاری‌شده شخصی روی همین دستگاه',
      avatarColor: 'linear-gradient(135deg, #4fa8f6 0%, #247bd7 100%)',
      unreadCount: 0,
      lastMessageAt: now - 1000 * 60 * 180,
    },
  ];

  return {
    version: 1,
    identity,
    contacts: [arashContact],
    chats,
    messages: {
      [dmChatId]: dmMessages,
      [groupId]: groupMessages,
      [chKeys.channelId]: channelMessages,
      [savedId]: savedMessages,
    },
    seenEnvelopeIds,
    simPeers,
    relays: DEFAULT_RELAYS.map((r) => ({ ...r })),
    transport: {
      online: true,
      nearbyEnabled: true,
      meshVolunteerEnabled: true,
      relayEnabled: true,
      internetPermissionGranted: true,
    },
    theme: 'light',
    passcodeEnabled: false,
    rejectedCount: {
      tampered: 0,
      unknownSender: 0,
      replayed: 0,
    },
  };
}

export function craftPeerReplyText(
  text: string,
  mediaKind?: MessageMediaKind,
  viaRelay?: boolean,
  ratchetIndex = 0
): string {
  const prefix = viaRelay ? 'از صندوق رله کور رسید و رمزگشایی شد! ' : '';
  if (mediaKind === 'image') {
    return `${prefix}عکس را کامل دریافت کردم؛ همه قطعات ۴۸ کیلوبایتی بازسازی و هش SHA-256 تأیید شد. ✓`;
  }
  if (mediaKind === 'voice') {
    return `${prefix}ویست رسید و روی دستگاهم باز شد! انتقال صوت با بسته‌های مهرشده خیلی روان بود.`;
  }
  if (mediaKind === 'file') {
    return `${prefix}فایلت کامل و بدون خطا رمزگشایی شد. برای بررسی تعداد تکه‌ها و بایت‌های رله می‌توانی روی آیکون سپر کنار پیام بزنی.`;
  }

  const lower = text.trim().toLowerCase();
  if (/سلام|درود|خوبی|چطوری|hi|hello/.test(lower)) {
    return `${prefix}سلام و درود! کلید زنجیره‌ای Double Ratchet الآن روی شماره ${ratchetIndex} چرخید. برای این پاسخ یک کلید DH تازه تولید کردم.`;
  }
  if (/تست|امنیت|رمز|هک|تکرار|replay/.test(lower)) {
    return `${prefix}عالیه! اگر منوی همبرگری › «آزمایشگاه امنیت و تست‌ها» را باز کنی، می‌توانی هر ۶ تست واقعی رمزنگاری را زنده اجرا کنی یا همین حباب را بازرسی و حمله تکرار (Replay) امتحان کنی.`;
  }
  if (/رله|آفلاین|سرور|گوگل/.test(lower)) {
    return `${prefix}در بخش «لایه انتقال و رله‌های کور» حالت دستگاه را آفلاین کن و یک پیام بفرست؛ پیام با برچسب بی‌نام داخل صف رله کور می‌ماند و به‌محض آنلاین‌شدن تحویل داده می‌شود.`;
  }
  if (/گروه|کانال/.test(lower)) {
    return `${prefix}از دکمه آبی مداد پایین لیست چت‌ها می‌توانی گروه جدید (با Sender Key) یا کانال امضاشده (Ed25519) بسازی و لینک دعوتش را کپی کنی.`;
  }

  const pool = [
    `${prefix}پیامت رسید و با موفقیت از لایه فرستنده مخفی (Sealed Sender) و Double Ratchet باز شد. امضای Ed25519 معتبر بود.`,
    `${prefix}دریافت شد! رله و شبکه در مسیر فقط بایت تصادفی ChaCha20-Poly1305 دیدند و هیچ نامی از فرستنده ثبت نشد.`,
    `${prefix}تأیید شد ✓ این پاسخ با یک کلید پیام تازه و چرخش DH Ratchet برایت مهر و ارسال شد.`,
  ];
  return pool[ratchetIndex % pool.length];
}
