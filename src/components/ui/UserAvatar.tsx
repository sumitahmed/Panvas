// ============================================
// Panvas — User Avatar Component
// ============================================

import React, { useEffect, useMemo, useState } from 'react';
import { User } from 'lucide-react';
import { useAuthStore } from '@/stores/authStore';

interface UserAvatarProps {
  size?: 'sm' | 'md' | 'lg';
  className?: string;
  avatarUrl?: string | null;
  fullName?: string | null;
  email?: string | null;
}

export function UserAvatar({
  size = 'md',
  className = '',
  avatarUrl: avatarUrlProp,
  fullName: fullNameProp,
  email: emailProp,
}: UserAvatarProps) {
  const { user } = useAuthStore();
  const [imgError, setImgError] = useState(false);

  const sizeClasses = {
    sm: 'w-6 h-6 text-[10px]',
    md: 'w-8 h-8 text-xs',
    lg: 'w-16 h-16 text-2xl',
  };

  const iconSizes = {
    sm: 13,
    md: 15,
    lg: 26,
  };

  const rawAvatarUrl =
    avatarUrlProp !== undefined
      ? avatarUrlProp
      : user?.user_metadata?.avatar_url || user?.user_metadata?.picture;
  const avatarUrl = typeof rawAvatarUrl === 'string' && rawAvatarUrl.trim() ? rawAvatarUrl.trim() : null;
  const fullName =
    fullNameProp !== undefined
      ? fullNameProp
      : user?.user_metadata?.full_name || user?.user_metadata?.name;
  const email = emailProp !== undefined ? emailProp : user?.email;

  useEffect(() => {
    setImgError(false);
  }, [avatarUrl]);

  const initials = useMemo(() => {
    if (typeof fullName === 'string' && fullName.trim()) {
      const parts = fullName.trim().split(/\s+/).filter(Boolean);
      if (parts.length >= 2) {
        return `${parts[0][0]}${parts[1][0]}`.toUpperCase();
      }
      return parts[0].substring(0, 2).toUpperCase();
    }
    if (typeof email === 'string' && email.trim()) {
      const localPart = email.trim().split('@')[0] || email.trim();
      return localPart.substring(0, 2).toUpperCase();
    }
    return '';
  }, [fullName, email]);

  const baseClasses = `rounded-full flex items-center justify-center font-semibold bg-panvas-bg-tertiary text-panvas-text-primary border border-panvas-border-default overflow-hidden shrink-0 select-none ${sizeClasses[size]} ${className}`;

  if (avatarUrl && !imgError) {
    return (
      <div className={baseClasses}>
        <img
          src={avatarUrl}
          alt={fullName || email || 'User Avatar'}
          referrerPolicy="no-referrer"
          onError={() => setImgError(true)}
          className="w-full h-full object-cover"
        />
      </div>
    );
  }

  return (
    <div className={baseClasses} aria-label={fullName || email || 'User Avatar'}>
      {initials ? (
        <span>{initials}</span>
      ) : (
        <User size={iconSizes[size]} className="text-panvas-text-secondary" aria-hidden="true" />
      )}
    </div>
  );
}
