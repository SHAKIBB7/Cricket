'use client';

import React, { useState } from 'react';
import Link from 'next/link';
import { User } from 'lucide-react';
import { useAuth } from '@/context/AuthContext';
import { useLanguage } from '@/context/LanguageContext';

/**
 * Signed-in account photo (Google photoURL or the user's chosen
 * profile photo) with a graceful generic-icon fallback.
 *
 * TAIMUR 2026-12-14: the top-right header profile symbol should
 * show the Google account picture dynamically, small, in the
 * same spot. The container is fixed-size, so the avatar swapping
 * in after auth resolves causes no layout shift; first render
 * (signed-out / auth still resolving) shows the generic icon,
 * which is also the fallback for no photo and image load errors
 * (never a broken-image glyph).
 */
export function ProfileAvatar({
  photoURL,
  alt = '',
  imgClassName = 'w-6 h-6 rounded-full object-cover shrink-0 ring-1 ring-[var(--border)]',
  fallback,
}: {
  photoURL?: string | null;
  alt?: string;
  imgClassName?: string;
  fallback: React.ReactNode;
}) {
  const [failedSrc, setFailedSrc] = useState<string | null>(null);
  const src = photoURL?.trim() ? photoURL : null;

  if (!src || failedSrc === src) {
    return <>{fallback}</>;
  }

  return (
    // Plain <img>: photoURL is an arbitrary remote host (Google
    // user content), same pattern as the profile page avatar.
    // eslint-disable-next-line @next/next/no-img-element
    <img
      src={src}
      alt={alt}
      width={24}
      height={24}
      loading="eager"
      decoding="async"
      referrerPolicy="no-referrer"
      onError={() => setFailedSrc(src)}
      className={imgClassName}
      data-testid="profile-avatar-photo"
    />
  );
}

function useOptionalAuth() {
  try {
    // eslint-disable-next-line react-hooks/rules-of-hooks
    return useAuth();
  } catch {
    return null;
  }
}

/**
 * Top-right header profile button: same footprint, tap target and
 * focus ring as the moon/sync neighbours. Shows the signed-in
 * account photo round-cropped inside the button; generic User
 * icon when signed out, photoless, or the image fails to load.
 */
export function HeaderProfileButton() {
  const authCtx = useOptionalAuth();
  const { t } = useLanguage();

  const user = authCtx?.user ?? null;
  const profile = authCtx?.profile ?? null;
  // Same precedence as the profile page hero (activePhoto).
  const photoURL = profile?.photoURL || user?.photoURL || null;
  const displayName = profile?.displayName || user?.displayName || null;

  const baseLabel = t('nav_profile_sync_label', 'Profile and Sync');
  const label = displayName ? `${baseLabel}: ${displayName}` : baseLabel;

  return (
    <Link
      href="/profile"
      className="bg-[var(--muted)] hover:text-[var(--foreground)] transition-all active:scale-95 duration-150 p-2 sm:p-2.5 rounded-xl text-[var(--muted-foreground)] min-w-[40px] sm:min-w-[44px] min-h-[40px] sm:min-h-[44px] flex items-center justify-center cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500/40 relative before:content-[''] before:absolute before:-inset-1 before:min-w-[44px] before:min-h-[44px]"
      aria-label={label}
      title={t('nav_profile_sync_title', 'Profile & Sync')}
    >
      <ProfileAvatar
        photoURL={photoURL}
        fallback={
          <User className="w-4 h-4 stroke-[2] transition-transform duration-150" aria-hidden="true" />
        }
      />
    </Link>
  );
}
