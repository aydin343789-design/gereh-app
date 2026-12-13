import React, { useEffect, useMemo, useState } from 'react';
import QRCode from 'qrcode';
import { Check, Copy, ExternalLink, KeyRound, ShieldCheck, X } from 'lucide-react';
import { encodeContactCard, formatKeyShort, identityToCard } from '../core/crypto';
import type { LocalIdentity } from '../core/types';
import { Avatar } from './Avatar';

interface IdentityModalProps {
  open: boolean;
  identity: LocalIdentity;
  onClose: () => void;
  onUpdateDisplayName: (newName: string) => void;
  onOpenSecondDeviceTab: () => void;
  onNotify: (msg: string) => void;
}

export const IdentityModal: React.FC<IdentityModalProps> = ({
  open,
  identity,
  onClose,
  onUpdateDisplayName,
  onOpenSecondDeviceTab,
  onNotify,
}) => {
  const [qrUrl, setQrUrl] = useState<string>('');
  const [editingName, setEditingName] = useState(identity.displayName);
  const [copiedCard, setCopiedCard] = useState(false);

  const cardString = useMemo(
    () => encodeContactCard(identityToCard(identity)),
    [identity]
  );

  useEffect(() => {
    setEditingName(identity.displayName);
  }, [identity.displayName, open]);

  useEffect(() => {
    if (!open) return;
    let active = true;
    QRCode.toDataURL(cardString, {
      width: 220,
      margin: 2,
      color: { dark: '#102336', light: '#ffffff' },
    })
      .then((url) => {
        if (active) setQrUrl(url);
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [open, cardString]);

  if (!open) return null;

  const handleCopyCard = () => {
    navigator.clipboard?.writeText(cardString);
    setCopiedCard(true);
    onNotify('کد مخاطب (کارت دعوت) کپی شد.');
    setTimeout(() => setCopiedCard(false), 1800);
  };

  const handleSaveName = () => {
    const clean = editingName.trim();
    if (clean && clean !== identity.displayName) {
      onUpdateDisplayName(clean);
      onNotify('نام نمایشی محلی به‌روزرسانی شد.');
    }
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
            <KeyRound size={17} style={{ color: 'var(--tg-accent)' }} />
            <span>هویت من و کد مخاطب</span>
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

        <div className="p-5 overflow-y-auto tg-scroll space-y-4">
          <div className="flex items-center gap-3">
            <Avatar name={identity.displayName} color={identity.avatarColor} size="lg" />
            <div className="flex-1 min-w-0">
              <div className="flex items-center gap-1.5">
                <input
                  type="text"
                  value={editingName}
                  onChange={(e) => setEditingName(e.target.value)}
                  onBlur={handleSaveName}
                  onKeyDown={(e) => e.key === 'Enter' && handleSaveName()}
                  className="text-base font-bold bg-transparent border-b border-transparent focus:border-[var(--tg-accent)] outline-none w-full"
                  style={{ color: 'var(--tg-text)' }}
                />
              </div>
              <div className="text-xs font-mono-ltr mt-0.5" style={{ color: 'var(--tg-accent)' }}>
                {identity.handle}
              </div>
              <div
                className="text-[11px] inline-flex items-center gap-1 mt-0.5"
                style={{ color: 'var(--tg-green)' }}
              >
                <ShieldCheck size={12} />
                کلید خصوصی فقط روی همین دستگاه می‌ماند
              </div>
            </div>
          </div>

          <div className="flex flex-col items-center">
            <div className="p-3 rounded-2xl bg-white shadow-sm border" style={{ borderColor: '#e6ebee' }}>
              {qrUrl ? (
                <img src={qrUrl} alt="کد QR مخاطب گره" className="w-44 h-44 block" />
              ) : (
                <div className="w-44 h-44 flex items-center justify-center text-xs text-slate-400">
                  در حال ساخت QR…
                </div>
              )}
            </div>
            <p className="text-[11px] text-center mt-2" style={{ color: 'var(--tg-text-secondary)' }}>
              این کارت شامل کلیدهای عمومی Ed25519 و X25519 شماست (بدون شماره تلفن و بدون ایمیل).
            </p>
          </div>

          <div
            className="rounded-2xl p-3 border space-y-2 text-[11px]"
            style={{ backgroundColor: 'var(--tg-code-bg)', borderColor: 'var(--tg-border)' }}
          >
            <div className="flex justify-between gap-2">
              <span style={{ color: 'var(--tg-text-secondary)' }}>Ed25519 (امضا):</span>
              <span className="font-mono-ltr">{formatKeyShort(identity.ed25519Public)}</span>
            </div>
            <div className="flex justify-between gap-2">
              <span style={{ color: 'var(--tg-text-secondary)' }}>X25519 (رمزنگاری):</span>
              <span className="font-mono-ltr">{formatKeyShort(identity.x25519Public)}</span>
            </div>
            <div className="flex justify-between gap-2">
              <span style={{ color: 'var(--tg-text-secondary)' }}>برچسب صندوق رله:</span>
              <span className="font-mono-ltr">{identity.mailboxTag}</span>
            </div>
          </div>

          <div
            className="rounded-2xl p-2.5 border font-mono-ltr text-[10.5px] break-all max-h-20 overflow-y-auto tg-scroll selectable"
            style={{
              backgroundColor: 'var(--tg-code-bg)',
              borderColor: 'var(--tg-border)',
              color: 'var(--tg-text-secondary)',
            }}
          >
            {cardString}
          </div>

          <div className="flex gap-2">
            <button
              type="button"
              onClick={handleCopyCard}
              className="flex-1 py-2.5 rounded-2xl text-xs font-bold text-white flex items-center justify-center gap-1.5 cursor-pointer"
              style={{ backgroundColor: 'var(--tg-accent)' }}
            >
              {copiedCard ? <Check size={15} /> : <Copy size={15} />}
              {copiedCard ? 'کپی شد!' : 'کپی کد مخاطب'}
            </button>
            <button
              type="button"
              onClick={() => {
                onClose();
                onOpenSecondDeviceTab();
              }}
              className="px-3.5 py-2.5 rounded-2xl text-xs font-bold border flex items-center justify-center gap-1.5 cursor-pointer hover:bg-[var(--tg-bg-hover)]"
              style={{ borderColor: 'var(--tg-border)', color: 'var(--tg-text)' }}
              title="باز کردن یک تب جدید با هویت مستقل برای تست مستقیم گوشی‌به‌گوشی"
            >
              <ExternalLink size={14} />
              گوشی دوم
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
