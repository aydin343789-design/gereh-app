import React, { useMemo, useState } from 'react';
import {
  Bluetooth,
  Check,
  Link2,
  Radar,
  RefreshCw,
  UserPlus,
  Wifi,
  X,
} from 'lucide-react';
import {
  computeSafetyEmojis,
  decodeChannelInvite,
  decodeContactCard,
  decodeGroupInvite,
  deriveFingerprint,
} from '../core/crypto';
import { toFaDigits } from '../core/encoding';
import type {
  ChannelInvitePayload,
  Contact,
  ContactCard,
  GroupInvitePayload,
  LocalIdentity,
  NearbyPeerAnnouncement,
} from '../core/types';
import { Avatar } from './Avatar';

interface AddContactModalProps {
  open: boolean;
  identity: LocalIdentity;
  contacts: Contact[];
  nearbyPeers: NearbyPeerAnnouncement[];
  onClose: () => void;
  onScanNearby: () => void;
  onAddContactCard: (card: ContactCard, verified?: boolean) => void;
  onJoinGroupInvite: (invite: GroupInvitePayload) => void;
  onJoinChannelInvite: (invite: ChannelInvitePayload) => void;
  onCreateDemoPeer: (name: string) => void;
}

export const AddContactModal: React.FC<AddContactModalProps> = ({
  open,
  identity,
  contacts,
  nearbyPeers,
  onClose,
  onScanNearby,
  onAddContactCard,
  onJoinGroupInvite,
  onJoinChannelInvite,
  onCreateDemoPeer,
}) => {
  const [tab, setTab] = useState<'code' | 'nearby'>('code');
  const [rawInput, setRawInput] = useState('');
  const [demoName, setDemoName] = useState('');
  const [scanning, setScanning] = useState(false);

  const parsed = useMemo(() => {
    const clean = rawInput.trim();
    if (!clean) return null;
    const grp = decodeGroupInvite(clean);
    if (grp) return { kind: 'group' as const, data: grp };
    const ch = decodeChannelInvite(clean);
    if (ch) return { kind: 'channel' as const, data: ch };
    const card = decodeContactCard(clean);
    if (card) return { kind: 'contact' as const, data: card };
    return { kind: 'invalid' as const };
  }, [rawInput]);

  if (!open) return null;

  const isExisting = (edPub: string) => contacts.some((c) => c.ed25519Public === edPub);
  const isSelf = (edPub: string) => identity.ed25519Public === edPub;

  const handleScan = () => {
    setScanning(true);
    onScanNearby();
    setTimeout(() => setScanning(false), 900);
  };

  const handleConfirmCode = () => {
    if (!parsed || parsed.kind === 'invalid') return;
    if (parsed.kind === 'contact') {
      if (isSelf(parsed.data.ed25519Public)) return;
      onAddContactCard(parsed.data, false);
    } else if (parsed.kind === 'group') {
      onJoinGroupInvite(parsed.data);
    } else if (parsed.kind === 'channel') {
      onJoinChannelInvite(parsed.data);
    }
    setRawInput('');
    onClose();
  };

  const handleCreateDemo = (e: React.FormEvent) => {
    e.preventDefault();
    const clean = demoName.trim();
    if (!clean) return;
    onCreateDemoPeer(clean);
    setDemoName('');
    onClose();
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4"
      style={{ backgroundColor: 'var(--tg-overlay)' }}
      onClick={onClose}
    >
      <div
        className="w-full max-w-md rounded-3xl shadow-2xl border overflow-hidden anim-modal max-h-[92vh] flex flex-col"
        style={{ backgroundColor: 'var(--tg-modal-bg)', borderColor: 'var(--tg-border)' }}
        onClick={(e) => e.stopPropagation()}
      >
        <div
          className="px-5 py-4 flex items-center justify-between border-b"
          style={{ borderColor: 'var(--tg-border)' }}
        >
          <div className="flex items-center gap-2 font-bold text-sm">
            <UserPlus size={17} style={{ color: 'var(--tg-accent)' }} />
            <span>افزودن مخاطب / عضویت</span>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="w-8 h-8 rounded-full flex items-center justify-center cursor-pointer hover:bg-[var(--tg-bg-hover)]"
            style={{ color: 'var(--tg-text-secondary)' }}
          >
            <X size={18} />
          </button>
        </div>

        {/* Mode Tabs */}
        <div className="grid grid-cols-2 p-1.5 mx-4 mt-3 rounded-2xl" style={{ backgroundColor: 'var(--tg-search-bg)' }}>
          <button
            type="button"
            onClick={() => setTab('code')}
            className="py-2 rounded-xl text-xs font-bold inline-flex items-center justify-center gap-1.5 transition-all cursor-pointer"
            style={{
              backgroundColor: tab === 'code' ? 'var(--tg-modal-bg)' : 'transparent',
              color: tab === 'code' ? 'var(--tg-accent)' : 'var(--tg-text-secondary)',
              boxShadow: tab === 'code' ? '0 1px 3px rgba(0,0,0,0.08)' : 'none',
            }}
          >
            <Link2 size={14} />
            کد مخاطب / لینک دعوت
          </button>
          <button
            type="button"
            onClick={() => {
              setTab('nearby');
              handleScan();
            }}
            className="py-2 rounded-xl text-xs font-bold inline-flex items-center justify-center gap-1.5 transition-all cursor-pointer"
            style={{
              backgroundColor: tab === 'nearby' ? 'var(--tg-modal-bg)' : 'transparent',
              color: tab === 'nearby' ? 'var(--tg-accent)' : 'var(--tg-text-secondary)',
              boxShadow: tab === 'nearby' ? '0 1px 3px rgba(0,0,0,0.08)' : 'none',
            }}
          >
            <Radar size={14} />
            افراد نزدیک ({toFaDigits(nearbyPeers.length)})
          </button>
        </div>

        <div className="p-4 sm:p-5 overflow-y-auto tg-scroll space-y-4">
          {tab === 'code' ? (
            <>
              <div>
                <label className="block text-xs font-semibold mb-1.5" style={{ color: 'var(--tg-text-secondary)' }}>
                  کارت مخاطب (<span className="font-mono-ltr">gereh://card</span>)، لینک گروه یا لینک کانال را وارد کنید
                </label>
                <textarea
                  rows={4}
                  value={rawInput}
                  onChange={(e) => setRawInput(e.target.value)}
                  placeholder="gereh://card?d=…"
                  className="w-full p-3 rounded-2xl border text-xs font-mono-ltr outline-none resize-none"
                  style={{
                    backgroundColor: 'var(--tg-search-bg)',
                    borderColor:
                      parsed?.kind === 'invalid' ? 'var(--tg-danger)' : 'var(--tg-border)',
                    color: 'var(--tg-text)',
                  }}
                />
              </div>

              {parsed?.kind === 'invalid' && (
                <p className="text-xs font-medium" style={{ color: 'var(--tg-danger)' }}>
                  ساختار کد یا لینک معتبر نیست. مطمئن شوید کل رشته را کامل کپی کرده‌اید.
                </p>
              )}

              {parsed?.kind === 'contact' && (
                <div
                  className="p-3.5 rounded-2xl border space-y-2.5"
                  style={{ backgroundColor: 'var(--tg-code-bg)', borderColor: 'var(--tg-border)' }}
                >
                  <div className="flex items-center gap-3">
                    <Avatar name={parsed.data.displayName} color={parsed.data.avatarColor} size="md" />
                    <div className="min-w-0 flex-1">
                      <div className="text-sm font-bold truncate">{parsed.data.displayName}</div>
                      <div className="text-xs font-mono-ltr" style={{ color: 'var(--tg-accent)' }}>
                        {parsed.data.handle}
                      </div>
                      <div className="text-[10.5px] font-mono-ltr" style={{ color: 'var(--tg-text-muted)' }}>
                        ID: {deriveFingerprint(parsed.data.ed25519Public)}
                      </div>
                    </div>
                  </div>
                  <div className="flex items-center justify-between text-xs pt-2 border-t" style={{ borderColor: 'var(--tg-border)' }}>
                    <span style={{ color: 'var(--tg-text-secondary)' }}>کد تأیید ۴ نمادی:</span>
                    <span className="text-base tracking-widest">
                      {computeSafetyEmojis(identity.ed25519Public, parsed.data.ed25519Public).join(' ')}
                    </span>
                  </div>
                  {isSelf(parsed.data.ed25519Public) && (
                    <p className="text-[11px]" style={{ color: 'var(--tg-warn)' }}>
                      این کارت متعلق به خود شماست.
                    </p>
                  )}
                </div>
              )}

              {parsed?.kind === 'group' && (
                <div
                  className="p-3.5 rounded-2xl border flex items-center gap-3"
                  style={{ backgroundColor: 'var(--tg-code-bg)', borderColor: 'var(--tg-border)' }}
                >
                  <Avatar name={parsed.data.title} color={parsed.data.avatarColor} kind="group" />
                  <div className="min-w-0 flex-1">
                    <div className="text-sm font-bold truncate">{parsed.data.title}</div>
                    <div className="text-xs" style={{ color: 'var(--tg-text-secondary)' }}>
                      دعوت‌نامه گروه · {toFaDigits(parsed.data.members.length)} عضو · Sender Key v
                      {toFaDigits(parsed.data.senderKey.version)}
                    </div>
                  </div>
                </div>
              )}

              {parsed?.kind === 'channel' && (
                <div
                  className="p-3.5 rounded-2xl border flex items-center gap-3"
                  style={{ backgroundColor: 'var(--tg-code-bg)', borderColor: 'var(--tg-border)' }}
                >
                  <Avatar name={parsed.data.title} color={parsed.data.avatarColor} kind="channel" />
                  <div className="min-w-0 flex-1">
                    <div className="text-sm font-bold truncate">{parsed.data.title}</div>
                    <div className="text-xs" style={{ color: 'var(--tg-text-secondary)' }}>
                      کانال امضاشده Ed25519 · {toFaDigits(parsed.data.estimatedSubscribers)} مشترک
                    </div>
                  </div>
                </div>
              )}

              <button
                type="button"
                disabled={
                  !parsed ||
                  parsed.kind === 'invalid' ||
                  (parsed.kind === 'contact' && isSelf(parsed.data.ed25519Public))
                }
                onClick={handleConfirmCode}
                className="w-full py-3 rounded-2xl text-sm font-bold text-white disabled:opacity-45 cursor-pointer"
                style={{ backgroundColor: 'var(--tg-accent)' }}
              >
                {parsed?.kind === 'group'
                  ? 'پیوستن به گروه رمزشده'
                  : parsed?.kind === 'channel'
                    ? 'عضویت در کانال امضاشده'
                    : 'افزودن به مخاطبان'}
              </button>

              <form
                onSubmit={handleCreateDemo}
                className="pt-4 border-t space-y-2"
                style={{ borderColor: 'var(--tg-border)' }}
              >
                <div className="text-xs font-semibold" style={{ color: 'var(--tg-text-secondary)' }}>
                  یا ساخت یک همتای محلی آزمایشی (با جفت‌کلید Ed25519/X25519 مستقل):
                </div>
                <div className="flex gap-2">
                  <input
                    type="text"
                    value={demoName}
                    onChange={(e) => setDemoName(e.target.value)}
                    placeholder="نام مخاطب آزمایشی (مثلاً نیما)"
                    className="flex-1 px-3 py-2 rounded-xl border text-xs outline-none"
                    style={{
                      backgroundColor: 'var(--tg-search-bg)',
                      borderColor: 'var(--tg-border)',
                      color: 'var(--tg-text)',
                    }}
                  />
                  <button
                    type="submit"
                    disabled={!demoName.trim()}
                    className="px-3.5 py-2 rounded-xl text-xs font-bold border disabled:opacity-40 cursor-pointer hover:bg-[var(--tg-bg-hover)]"
                    style={{ borderColor: 'var(--tg-border)', color: 'var(--tg-accent)' }}
                  >
                    ساخت همتا
                  </button>
                </div>
              </form>
            </>
          ) : (
            <div className="space-y-3">
              <div className="flex items-center justify-between">
                <span className="text-xs" style={{ color: 'var(--tg-text-secondary)' }}>
                  جستجو روی وای‌فای مشترک / بلوتوث (تب‌های مستقل باز)
                </span>
                <button
                  type="button"
                  onClick={handleScan}
                  className="inline-flex items-center gap-1 text-xs font-bold px-2.5 py-1 rounded-xl cursor-pointer"
                  style={{ backgroundColor: 'var(--tg-accent-soft)', color: 'var(--tg-accent)' }}
                >
                  <RefreshCw size={12} className={scanning ? 'animate-spin' : ''} />
                  اسکن مجدد
                </button>
              </div>

              {nearbyPeers.length === 0 ? (
                <div
                  className="rounded-2xl p-6 border text-center space-y-2"
                  style={{ backgroundColor: 'var(--tg-code-bg)', borderColor: 'var(--tg-border)' }}
                >
                  <Radar size={28} className="mx-auto opacity-55" style={{ color: 'var(--tg-accent)' }} />
                  <p className="text-xs font-semibold" style={{ color: 'var(--tg-text)' }}>
                    همتای مستقلی در اطراف پیدا نشد
                  </p>
                  <p className="text-[11px] leading-relaxed" style={{ color: 'var(--tg-text-secondary)' }}>
                    از منو › «هویت من» دکمه <strong>گوشی دوم</strong> را بزنید تا یک تب مستقل باز شود؛ سپس هر دو دستگاه فوراً اینجا ظاهر می‌شوند.
                  </p>
                </div>
              ) : (
                <div className="space-y-2">
                  {nearbyPeers.map((peer) => {
                    const added = isExisting(peer.card.ed25519Public);
                    const emojis = computeSafetyEmojis(
                      identity.ed25519Public,
                      peer.card.ed25519Public
                    );
                    return (
                      <div
                        key={peer.tabId}
                        className="p-3 rounded-2xl border flex items-center gap-3"
                        style={{ backgroundColor: 'var(--tg-code-bg)', borderColor: 'var(--tg-border)' }}
                      >
                        <Avatar name={peer.card.displayName} color={peer.card.avatarColor} online />
                        <div className="flex-1 min-w-0">
                          <div className="text-sm font-bold truncate">{peer.card.displayName}</div>
                          <div className="flex items-center gap-2 text-[11px]" style={{ color: 'var(--tg-text-secondary)' }}>
                            <span className="font-mono-ltr">{peer.card.handle}</span>
                            <span className="inline-flex items-center gap-0.5">
                              {peer.medium === 'wifi-direct' ? <Wifi size={11} /> : <Bluetooth size={11} />}
                              {toFaDigits(peer.signalDbm)} dBm
                            </span>
                          </div>
                          <div className="text-sm mt-0.5 tracking-widest">{emojis.join(' ')}</div>
                        </div>
                        <button
                          type="button"
                          disabled={added}
                          onClick={() => {
                            onAddContactCard(peer.card, true);
                            onClose();
                          }}
                          className="px-3 py-2 rounded-xl text-xs font-bold inline-flex items-center gap-1 cursor-pointer disabled:opacity-60"
                          style={{
                            backgroundColor: added ? 'var(--tg-green-soft)' : 'var(--tg-accent)',
                            color: added ? 'var(--tg-green)' : '#ffffff',
                          }}
                        >
                          {added ? (
                            <>
                              <Check size={13} />
                              اضافه‌شد
                            </>
                          ) : (
                            'افزودن'
                          )}
                        </button>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
