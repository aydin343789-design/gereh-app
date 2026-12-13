export interface ArchitectureStageItem {
  stage: string;
  title: string;
  webImpl: string;
  androidEquivalent: string;
  status: 'active';
}

export const ARCHITECTURE_STAGES: ArchitectureStageItem[] = [
  {
    stage: 'مرحله ۱',
    title: 'هویت محلی و فرستنده مخفی (Sealed Sender)',
    webImpl: 'Ed25519 + X25519 + ChaCha20-Poly1305 (@noble) + Replay/Unknown/Tamper guard',
    androidEquivalent: 'LazySodium / BouncyCastle + Tink ChaCha20-Poly1305 در هسته mlm-chat',
    status: 'active',
  },
  {
    stage: 'مرحله ۲',
    title: 'چت خصوصی Double Ratchet + انتقال نزدیک',
    webImpl: 'HKDF-SHA256 Symmetric & DH Ratchet + BroadcastChannel (بین تب‌ها)',
    androidEquivalent: 'Noise / Olm Double Ratchet + Nearby Connections (Bluetooth LE / Wi-Fi Direct)',
    status: 'active',
  },
  {
    stage: 'مرحله ۳',
    title: 'گروه‌ها با Sender Keys و چرخش کلید',
    webImpl: 'SenderKeyState با نسخه/تکرار، لینک دعوت gereh://group و Re-keying',
    androidEquivalent: 'Megolm / Signal Sender Keys + توزیع مجدد کلید پس از تغییر اعضا',
    status: 'active',
  },
  {
    stage: 'مرحله ۴',
    title: 'کانال‌های امضاشده ناشر',
    webImpl: 'امضای Ed25519 روی بسته کاننیکال و تأیید خودکار مشترک',
    androidEquivalent: 'Broadcast امضاشده Ed25519 + تخمین همتابه‌همتا تعداد مشترکان',
    status: 'active',
  },
  {
    stage: 'مرحله ۵',
    title: 'رسانه تکه‌بندی‌شده (عکس، فایل، ویس)',
    webImpl: 'تقسیم به تکه‌های ۴۸ کیلوبایتی + بررسی هش SHA-256 + ضبط صوت MediaRecorder',
    androidEquivalent: 'Chunked Blob Store (48 KiB) + Opus Voice + رمزنگاری هر قطعه',
    status: 'active',
  },
  {
    stage: 'مرحله ۶',
    title: 'رله‌های کور برای تحویل آفلاین',
    webImpl: 'صندوق کور بدون متادیتا (mailboxTag = SHA-256) + WebSocket / Apps Script',
    androidEquivalent: 'Blind Relay Mailbox (Google Apps Script / Nostr-like WS / رله داوطلب)',
    status: 'active',
  },
];

export const KOTLIN_CORE_SNIPPET = `// ساختار ماژولار پیشنهادی Kotlin هم‌سبک mlmvpn_android
interface GerehTransport {
    val name: String
    suspend fun send(mailboxTag: ByteArray, sealedPacket: ByteArray): Result<Unit>
    fun incoming(tags: Set<String>): Flow<ByteArray>
}

// هویت و انبار فقط روی دستگاه (Android Keystore + SQLCipher، بدون بک‌آپ ابری)
// android:allowBackup="false" و android:fullBackupContent="false"
data class LocalIdentity(
    val ed25519Public: ByteArray,   // 32B امضا
    val x25519Public: ByteArray,    // 32B تبادل کلید و Sealed Sender
    val handle: String              // e.g. ehsan·4821
)

sealed interface UnsealOutcome {
    data class Accepted(val senderId: String, val plaintext: ByteArray) : UnsealOutcome
    data object RejectedTampered : UnsealOutcome
    data object RejectedUnknownSender : UnsealOutcome
    data object RejectedReplay : UnsealOutcome
}`;

export const GOOGLE_RELAY_APPS_SCRIPT = `// رله کور شخصی روی Google Apps Script (گوگل فقط بایت رمزشده می‌بیند)
// Deploy ← Web app ← Execute as: Me ← Who has access: Anyone
function out(o) {
  return ContentService.createTextOutput(JSON.stringify(o)).setMimeType(ContentService.MimeType.JSON);
}
function doPost(e) {
  var b = JSON.parse((e.postData && e.postData.contents) || '{}');
  var c = CacheService.getScriptCache();
  if (b.action === 'put' && b.mailboxTag && b.wire && b.id) {
    var tag = String(b.mailboxTag).slice(0, 32), id = String(b.id).slice(0, 64);
    c.put('e_' + id, b.wire, 21600);               // هر بسته جدا (سقف ۱۰۰KB برای هر مقدار)
    var idx = JSON.parse(c.get('i_' + tag) || '[]');
    if (idx.indexOf(id) < 0) idx.push(id);
    c.put('i_' + tag, JSON.stringify(idx.slice(-60)), 21600);   // TTL ۶ ساعت
    return out({ ok: true });
  }
  if (b.action === 'get' && Array.isArray(b.tags)) {
    var items = [];
    b.tags.slice(0, 30).forEach(function (t) {
      var tag = String(t).slice(0, 32);
      JSON.parse(c.get('i_' + tag) || '[]').forEach(function (id) {
        var w = c.get('e_' + id);
        if (w) items.push({ id: id, mailboxTag: tag, wire: w });
      });
    });
    return out({ ok: true, items: items.slice(0, 40) });
  }
  return out({ ok: false });
}`;
