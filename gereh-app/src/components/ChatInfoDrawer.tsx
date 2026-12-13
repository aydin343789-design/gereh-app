import React, { useMemo, useState } from 'react';
import {
  BadgeCheck,
  Check,
  Copy,
  KeyRound,
  Lock,
  RefreshCw,
  ShieldCheck,
  UserMinus,
  UserPlus,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react';
import {
  computeSafetyEmojis,
  encodeChannelInvite,
  encodeGroupInvite,
  formatKeyBlocks,
  formatKeyShort,
} from '../core/crypto';
import { toFaDigits } from '../core/encoding';
import type { Chat, Contact, LocalIdentity } from '../core/types';
import { Avatar } from './Avatar';

interface ChatInfoDrawerProps {
  open: boolean;
  identity: LocalIdentity;
  chat: Chat | null;
  contact?: Contact;
  allContacts: Contact[];
  onClose: () => void;
  onToggleVerifyContact: (contactId: string) => void;
  onToggleMute: (chatId: string) => void;
  onRotateGroupKey: (chatId: string) => void;
  onAddMemberToGroup: (chatId: string, contactId: string) => void;
  onRemoveMemberFromGroup: (chatId: string, memberId: string) => void;
  onNotify: (msg: string) => void;
}

export const ChatInfoDrawer: React.FC<ChatInfoDrawerProps> = ({
  open,
  identity,
  chat,
  contact,
  allContacts,
  onClose,
  onToggleVerifyContact,
  onToggleMute,
  onRotateGroupKey,
  onAddMemberToGroup,
  onRemoveMemberFromGroup,
  onNotify,
}) => {
  const [showAddMember, setShowAddMember] = useState(false);

  const safetyEmojis = useMemo(() => {
    if (!contact) return [];
    return computeSafetyEmojis(identity.ed25519Public, contact.ed25519Public);
  }, [identity.ed25519Public, contact]);

  if (!open || !chat) return null;

  const groupInviteLink =
    chat.kind === 'group' && chat.senderKey
      ? encodeGroupInvite({
          v: 1,
          kind: 'group-invite',
          groupId: chat.id,
          title: chat.title,
          description: chat.description,
          avatarColor: chat.avatarColor,
          senderKey: chat.senderKey,
          members: chat.members || [],
          inviteApproval: chat.inviteApproval,
        })
      : null;

  const channelInviteLink =
    chat.kind === 'channel' && chat.channelId && chat.channelPubKey
      ? encodeChannelInvite({
          v: 1,
          kind: 'channel-invite',
          channelId: chat.channelId,
          title: chat.title,
          description: chat.description,
          avatarColor: chat.avatarColor,
          channelPubKey: chat.channelPubKey,
          channelHandle: chat.channelHandle,
          estimatedSubscribers: chat.estimatedSubscribers || 1,
        })
      : null;

  const addableContacts =
    chat.kind === 'group'
      ? allContacts.filter((c) => !(chat.members || []).some((m) => m.id === c.id))
      : [];

  const copyText = (val: string, label: string) => {
    navigator.clipboard?.writeText(val);
    onNotify(`${label} کپی شد.`);
  };

  return (
    <aside
      className="fixed inset-y-0 left-0 z-40 w-[330px] max-w-[92vw] lg:static lg:z-10 flex flex-col border-r shadow-xl lg:shadow-none h-full"
      style={{
        backgroundColor: 'var(--tg-bg)',
        borderColor: 'var(--tg-border)',
      }}
    >
      <div
        className="h-15 px-4 flex items-center justify-between border-b shrink-0"
        style={{ borderColor: 'var(--tg-border)' }}
      >
        <h3 className="text-sm font-bold" style={{ color: 'var(--tg-text)' }}>
          {chat.kind === 'direct'
            ? 'اطلاعات و کلید مخاطب'
            : chat.kind === 'group'
              ? 'اطلاعات گروه'
              : chat.kind === 'channel'
                ? 'اطلاعات کانال'
                : 'پیام‌های ذخیره‌شده'}
        </h3>
        <button
          type="button"
          onClick={onClose}
          aria-label="بستن پنل اطلاعات"
          className="w-8 h-8 rounded-full flex items-center justify-center cursor-pointer hover:bg-[var(--tg-bg-hover)]"
          style={{ color: 'var(--tg-text-secondary)' }}
        >
          <X size={18} />
        </button>
      </div>

      <div className="flex-1 overflow-y-auto tg-scroll p-4 space-y-4">
        <div className="flex flex-col items-center text-center pt-2">
          <Avatar name={chat.title} color={chat.avatarColor} kind={chat.kind} size="xl" />
          <div className="flex items-center gap-1.5 mt-3">
            <h4 className="text-base font-bold" style={{ color: 'var(--tg-text)' }}>
              {chat.title}
            </h4>
            {chat.kind === 'channel' && <BadgeCheck size={16} style={{ color: 'var(--tg-accent)' }} />}
          </div>
          {contact && (
            <button
              type="button"
              onClick={() => copyText(contact.handle, 'شناسه مخاطب')}
              className="mt-0.5 text-xs font-mono-ltr inline-flex items-center gap-1 cursor-pointer"
              style={{ color: 'var(--tg-accent)' }}
            >
              {contact.handle}
              <Copy size={11} />
            </button>
          )}
          {chat.kind === 'channel' && chat.channelHandle && (
            <span className="mt-0.5 text-xs font-mono-ltr" style={{ color: 'var(--tg-accent)' }}>
              @{chat.channelHandle}
            </span>
          )}
          {chat.description && (
            <p className="text-xs mt-2 leading-relaxed" style={{ color: 'var(--tg-text-secondary)' }}>
              {chat.description}
            </p>
          )}
        </div>

        {/* Notifications toggle */}
        <button
          type="button"
          onClick={() => onToggleMute(chat.id)}
          className="w-full px-3.5 py-2.5 rounded-2xl flex items-center justify-between text-xs font-semibold border cursor-pointer hover:bg-[var(--tg-bg-hover)]"
          style={{ borderColor: 'var(--tg-border)', color: 'var(--tg-text)' }}
        >
          <span className="inline-flex items-center gap-2">
            {chat.muted ? <VolumeX size={16} /> : <Volume2 size={16} />}
            اعلان‌های این گفتگو
          </span>
          <span style={{ color: chat.muted ? 'var(--tg-text-muted)' : 'var(--tg-green)' }}>
            {chat.muted ? 'بی‌صدا' : 'فعال'}
          </span>
        </button>

        {/* Direct chat cryptographic details & 4-symbol safety verification */}
        {chat.kind === 'direct' && contact && (
          <>
            <div
              className="rounded-2xl p-3.5 border space-y-2.5"
              style={{ backgroundColor: 'var(--tg-code-bg)', borderColor: 'var(--tg-border)' }}
            >
              <div className="flex items-center justify-between">
                <span className="text-xs font-bold inline-flex items-center gap-1.5" style={{ color: 'var(--tg-text)' }}>
                  <ShieldCheck size={15} style={{ color: 'var(--tg-green)' }} />
                  کد تأیید ۴ نمادی
                </span>
                {contact.verified && (
                  <span
                    className="text-[10px] font-bold px-2 py-0.5 rounded-full"
                    style={{ backgroundColor: 'var(--tg-green-soft)', color: 'var(--tg-green)' }}
                  >
                    تأییدشده
                  </span>
                )}
              </div>
              <div
                className="flex items-center justify-center gap-3 py-2.5 rounded-xl text-2xl border"
                style={{ backgroundColor: 'var(--tg-bg)', borderColor: 'var(--tg-border)' }}
              >
                {safetyEmojis.map((em, i) => (
                  <span key={i}>{em}</span>
                ))}
              </div>
              <p className="text-[11px] leading-relaxed" style={{ color: 'var(--tg-text-secondary)' }}>
                اگر این ۴ نماد با صفحه گوشی {contact.displayName} یکسان باشد، هیچ حمله مرد میانی (MITM) وجود ندارد.
              </p>
              <button
                type="button"
                onClick={() => onToggleVerifyContact(contact.id)}
                className="w-full py-2 rounded-xl text-xs font-bold flex items-center justify-center gap-1.5 cursor-pointer"
                style={{
                  backgroundColor: contact.verified ? 'var(--tg-bg-hover)' : 'var(--tg-green)',
                  color: contact.verified ? 'var(--tg-text)' : '#ffffff',
                }}
              >
                <Check size={14} />
                {contact.verified ? 'لغو نشان تأیید حضوری' : 'نمادها یکسان است · تأیید کن'}
              </button>
            </div>

            <div
              className="rounded-2xl p-3.5 border space-y-2 text-xs"
              style={{ backgroundColor: 'var(--tg-code-bg)', borderColor: 'var(--tg-border)' }}
            >
              <div className="font-bold inline-flex items-center gap-1.5" style={{ color: 'var(--tg-text)' }}>
                <Lock size={14} style={{ color: 'var(--tg-accent)' }} />
                وضعیت Double Ratchet
              </div>
              <div className="flex justify-between tabular-nums">
                <span style={{ color: 'var(--tg-text-secondary)' }}>پیام‌های ارسالی زنجیره:</span>
                <span className="font-bold">{toFaDigits(contact.ratchet.sendCount)}</span>
              </div>
              <div className="flex justify-between tabular-nums">
                <span style={{ color: 'var(--tg-text-secondary)' }}>پیام‌های دریافتی زنجیره:</span>
                <span className="font-bold">{toFaDigits(contact.ratchet.recvCount)}</span>
              </div>
              <div className="flex justify-between">
                <span style={{ color: 'var(--tg-text-secondary)' }}>برچسب صندوق رله کور:</span>
                <span className="font-mono-ltr text-[11px]">{contact.mailboxTag.slice(0, 12)}…</span>
              </div>
              <div className="pt-2 border-t" style={{ borderColor: 'var(--tg-border)' }}>
                <div className="text-[11px] mb-1" style={{ color: 'var(--tg-text-secondary)' }}>
                  کلید عمومی امضا (Ed25519):
                </div>
                <div className="font-mono-ltr text-[10px] leading-relaxed break-all selectable opacity-85">
                  {formatKeyBlocks(contact.ed25519Public)}
                </div>
              </div>
            </div>
          </>
        )}

        {/* Group Sender Key & Members */}
        {chat.kind === 'group' && chat.senderKey && (
          <>
            <div
              className="rounded-2xl p-3.5 border space-y-2 text-xs"
              style={{ backgroundColor: 'var(--tg-code-bg)', borderColor: 'var(--tg-border)' }}
            >
              <div className="flex items-center justify-between">
                <span className="font-bold inline-flex items-center gap-1.5">
                  <KeyRound size={14} style={{ color: 'var(--tg-accent)' }} />
                  کلید گروهی (Sender Key)
                </span>
                <span
                  className="text-[10px] font-bold px-2 py-0.5 rounded-full tabular-nums"
                  style={{ backgroundColor: 'var(--tg-accent-soft)', color: 'var(--tg-accent)' }}
                >
                  نسخه {toFaDigits(chat.senderKey.version)}
                </span>
              </div>
              <div className="flex justify-between">
                <span style={{ color: 'var(--tg-text-secondary)' }}>شناسه کلید:</span>
                <span className="font-mono-ltr text-[11px]">{chat.senderKey.keyId}</span>
              </div>
              <div className="flex justify-between tabular-nums">
                <span style={{ color: 'var(--tg-text-secondary)' }}>شمارنده زنجیره پیام:</span>
                <span className="font-bold">{toFaDigits(chat.senderKey.iteration)}</span>
              </div>
              <div className="flex gap-2 pt-1.5">
                <button
                  type="button"
                  onClick={() => onRotateGroupKey(chat.id)}
                  className="flex-1 py-2 rounded-xl text-xs font-bold inline-flex items-center justify-center gap-1.5 cursor-pointer text-white"
                  style={{ backgroundColor: 'var(--tg-accent)' }}
                >
                  <RefreshCw size={13} />
                  چرخش کلید
                </button>
                {groupInviteLink && (
                  <button
                    type="button"
                    onClick={() => copyText(groupInviteLink, 'لینک دعوت گروه')}
                    className="flex-1 py-2 rounded-xl text-xs font-bold inline-flex items-center justify-center gap-1.5 cursor-pointer border"
                    style={{
                      backgroundColor: 'var(--tg-bg)',
                      borderColor: 'var(--tg-border)',
                      color: 'var(--tg-text)',
                    }}
                  >
                    <Copy size={13} />
                    لینک دعوت
                  </button>
                )}
              </div>
            </div>

            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <span className="text-xs font-bold" style={{ color: 'var(--tg-text-secondary)' }}>
                  اعضا ({toFaDigits(chat.members?.length || 0)})
                </span>
                {addableContacts.length > 0 && (
                  <button
                    type="button"
                    onClick={() => setShowAddMember((v) => !v)}
                    className="text-xs font-bold inline-flex items-center gap-1 cursor-pointer"
                    style={{ color: 'var(--tg-accent)' }}
                  >
                    <UserPlus size={13} />
                    افزودن عضو
                  </button>
                )}
              </div>

              {showAddMember && addableContacts.length > 0 && (
                <div
                  className="rounded-2xl p-2 border space-y-1"
                  style={{ borderColor: 'var(--tg-border)', backgroundColor: 'var(--tg-code-bg)' }}
                >
                  {addableContacts.map((c) => (
                    <button
                      key={c.id}
                      type="button"
                      onClick={() => {
                        onAddMemberToGroup(chat.id, c.id);
                        setShowAddMember(false);
                      }}
                      className="w-full px-2.5 py-2 rounded-xl flex items-center gap-2.5 hover:bg-[var(--tg-bg-hover)] text-right cursor-pointer"
                    >
                      <Avatar name={c.displayName} color={c.avatarColor} size="xs" />
                      <div className="flex-1 min-w-0">
                        <div className="text-xs font-semibold truncate">{c.displayName}</div>
                        <div className="text-[10px] font-mono-ltr opacity-70">{c.handle}</div>
                      </div>
                      <UserPlus size={14} style={{ color: 'var(--tg-accent)' }} />
                    </button>
                  ))}
                </div>
              )}

              <div className="space-y-1">
                {(chat.members || []).map((m) => (
                  <div
                    key={m.id}
                    className="flex items-center gap-2.5 px-2 py-2 rounded-xl hover:bg-[var(--tg-bg-hover)]"
                  >
                    <Avatar name={m.displayName} color={m.avatarColor} size="sm" />
                    <div className="flex-1 min-w-0">
                      <div className="text-xs font-semibold truncate">
                        {m.displayName} {m.id === identity.id ? '(شما)' : ''}
                      </div>
                      <div className="text-[10px] font-mono-ltr" style={{ color: 'var(--tg-text-muted)' }}>
                        {m.handle}
                      </div>
                    </div>
                    <span
                      className="text-[10px] font-semibold px-2 py-0.5 rounded-full"
                      style={{
                        backgroundColor:
                          m.role === 'owner' ? 'var(--tg-accent-soft)' : 'var(--tg-search-bg)',
                        color: m.role === 'owner' ? 'var(--tg-accent)' : 'var(--tg-text-secondary)',
                      }}
                    >
                      {m.role === 'owner' ? 'مالک' : m.role === 'admin' ? 'مدیر' : 'عضو'}
                    </span>
                    {chat.isOwner && m.id !== identity.id && (
                      <button
                        type="button"
                        onClick={() => onRemoveMemberFromGroup(chat.id, m.id)}
                        title="حذف عضو و چرخش خودکار کلید گروهی"
                        className="p-1.5 rounded-lg hover:bg-[var(--tg-danger-soft)] cursor-pointer"
                        style={{ color: 'var(--tg-danger)' }}
                      >
                        <UserMinus size={14} />
                      </button>
                    )}
                  </div>
                ))}
              </div>
            </div>
          </>
        )}

        {/* Channel Publisher Public Key & Invite */}
        {chat.kind === 'channel' && chat.channelPubKey && (
          <div
            className="rounded-2xl p-3.5 border space-y-2.5 text-xs"
            style={{ backgroundColor: 'var(--tg-code-bg)', borderColor: 'var(--tg-border)' }}
          >
            <div className="font-bold inline-flex items-center gap-1.5">
              <ShieldCheck size={15} style={{ color: 'var(--tg-green)' }} />
              امضای ناشر کانال (Ed25519)
            </div>
            <div className="flex justify-between tabular-nums">
              <span style={{ color: 'var(--tg-text-secondary)' }}>نقش شما:</span>
              <span className="font-bold" style={{ color: chat.isOwner ? 'var(--tg-green)' : 'var(--tg-text)' }}>
                {chat.isOwner ? 'ناشر (دارای کلید خصوصی)' : 'مشترک (فقط تأیید امضا)'}
              </span>
            </div>
            <div className="flex justify-between tabular-nums">
              <span style={{ color: 'var(--tg-text-secondary)' }}>مشترکان تخمینی:</span>
              <span className="font-bold">
                {toFaDigits((chat.estimatedSubscribers || 1).toLocaleString('en-US'))}
              </span>
            </div>
            <div className="pt-1.5 border-t" style={{ borderColor: 'var(--tg-border)' }}>
              <div className="text-[11px] mb-1" style={{ color: 'var(--tg-text-secondary)' }}>
                کلید عمومی تأیید پست‌ها:
              </div>
              <div className="font-mono-ltr text-[10.5px] break-all selectable opacity-85">
                {formatKeyShort(chat.channelPubKey)}
              </div>
            </div>
            {channelInviteLink && (
              <button
                type="button"
                onClick={() => copyText(channelInviteLink, 'لینک دعوت کانال')}
                className="w-full py-2.5 rounded-xl text-xs font-bold text-white inline-flex items-center justify-center gap-1.5 cursor-pointer"
                style={{ backgroundColor: 'var(--tg-accent)' }}
              >
                <Copy size={13} />
                کپی لینک اشتراک کانال
              </button>
            )}
          </div>
        )}
      </div>
    </aside>
  );
};
