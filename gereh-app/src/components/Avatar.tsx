import React from 'react';
import { Bookmark, Megaphone, Users } from 'lucide-react';
import { getInitials } from '../core/encoding';
import type { ChatKind } from '../core/types';

interface AvatarProps {
  name: string;
  color: string;
  kind?: ChatKind;
  size?: 'xs' | 'sm' | 'md' | 'lg' | 'xl';
  online?: boolean;
  className?: string;
}

const SIZE_MAP = {
  xs: 'w-7 h-7 text-[11px]',
  sm: 'w-9 h-9 text-xs',
  md: 'w-12 h-12 text-sm',
  lg: 'w-14 h-14 text-base',
  xl: 'w-20 h-20 text-2xl',
};

const ICON_SIZE = {
  xs: 13,
  sm: 16,
  md: 20,
  lg: 24,
  xl: 32,
};

export const Avatar: React.FC<AvatarProps> = ({
  name,
  color,
  kind = 'direct',
  size = 'md',
  online = false,
  className = '',
}) => {
  return (
    <div
      className={`relative shrink-0 rounded-full flex items-center justify-center font-bold text-white shadow-xs ${SIZE_MAP[size]} ${className}`}
      style={{ background: color }}
      aria-hidden="true"
    >
      {kind === 'saved' ? (
        <Bookmark size={ICON_SIZE[size]} fill="currentColor" strokeWidth={1.8} />
      ) : kind === 'channel' ? (
        <Megaphone size={ICON_SIZE[size]} strokeWidth={2} />
      ) : kind === 'group' ? (
        <Users size={ICON_SIZE[size]} strokeWidth={2} />
      ) : (
        <span className="leading-none tracking-tight">{getInitials(name)}</span>
      )}

      {online && (
        <span
          className="absolute bottom-0 right-0 w-3 h-3 rounded-full border-2"
          style={{
            backgroundColor: '#2ea043',
            borderColor: 'var(--tg-bg)',
          }}
        />
      )}
    </div>
  );
};
