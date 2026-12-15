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
 * TAIMUR 2026-12-14: the top-right header profile symbol shows
 * the Google account picture dynamically in the same spot,
 * refined to a premium squircle (option B): the photo fills
 * the rounded-xl header button edge-to-edge with an emerald
 * border, soft elevation and glass inset highlight
 * (.header-avatar-photo / .header-avatar-glass in globals.css).
 * The button footprint is fixed, so the avatar swapping in
 * after auth resolves causes no layout shift; first render
 * (signed-out / auth still resolving) shows the generic icon,
 * which is also the fallback for no photo and image load
 * errors (never a broken-image glyph).
 */
export function ProfileAvatar({
  photoURL,
  fallbackPhotoURL,
  alt = '',
  imgClassName = 'w-full h-full object-cover shrink-0',
  fallback,
  onPhotoError,
}: {
  photoURL?: string | null;
  /** Bug Hunt 8 H10: tried when the custom photo fails to
   * load (broken custom → Google photo → generic icon). */
  fallbackPhotoURL?: string | null;
  alt?: string;
  imgClassName?: string;
  fallback: React.ReactNode;
  onPhotoError?: () => void;
}) {
  const [failedSrcs, setFailedSrcs] = useState<string[]>([]);
  const candidates = [photoURL, fallbackPhotoURL].filter(
    (u): u is string => !!u?.trim(),
  );
  const src = candidates.find((u) => !failedSrcs.includes(u)) ?? null;

  if (!src) {
    return <>{fallback}</>;
  }

  return (
    // Plain <img>: photoURL is an arbitrary remote host (Google
    // user content), same pattern as the profile page avatar.
    // eslint-disable-next-line @next/next/no-img-element
    <img
      src={src}
      alt={alt}
      width={40}
      height={40}
      loading="eager"
      decoding="async"
      referrerPolicy="no-referrer"
      onError={() => {
        setFailedSrcs((prev) => [...prev, src]);
        // Only report when every candidate has failed.
        if (candidates.every((u) => u === src || failedSrcs.includes(u))) {
          onPhotoError?.();
        }
      }}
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
 * Top-right header profile button: same footprint, tap target
 * and focus ring as the moon/sync neighbours. Signed in with a
 * photo, it becomes a premium squircle — the photo fills the
 * button edge-to-edge (radius 12px) under a glass highlight.
 * Signed out, photoless, or on image error it falls back to
 * the muted button with the generic User icon.
 */
export function HeaderProfileButton() {
  const authCtx = useOptionalAuth();
  const { t } = useLanguage();
  const [failedSrc, setFailedSrc] = useState<string | null>(null);

  const user = authCtx?.user ?? null;
  const profile = authCtx?.profile ?? null;
  // Same precedence as the profile page hero (activePhoto).
  const photoURL = profile?.photoURL || user?.photoURL || null;
  const displayName = profile?.displayName || user?.displayName || null;
  const showPhoto = Boolean(photoURL?.trim()) && failedSrc !== photoURL;
  const fallbackPhotoURL =
    profile?.photoURL && user?.photoURL && profile.photoURL !== user.photoURL
      ? user.photoURL
      : null;

  const baseLabel = t('nav_profile_sync_label', 'Profile and Sync');
  const label = displayName ? `${baseLabel}: ${displayName}` : baseLabel;

  return (
    <Link
      href="/profile"
      className={`transition-all active:scale-95 duration-150 rounded-xl min-w-[40px] sm:min-w-[44px] min-h-[40px] sm:min-h-[44px] flex items-center justify-center cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500/40 relative before:content-[''] before:absolute before:-inset-1 before:min-w-[44px] before:min-h-[44px] ${
        showPhoto
          ? 'p-0'
          : 'bg-[var(--muted)] hover:text-[var(--foreground)] p-2 sm:p-2.5 text-[var(--muted-foreground)]'
      }`}
      aria-label={label}
      title={t('nav_profile_sync_title', 'Profile & Sync')}
    >
      {showPhoto ? (
        <span
          className="absolute inset-0 rounded-xl overflow-hidden header-avatar-photo"
          aria-hidden="true"
        >
          <ProfileAvatar
            photoURL={photoURL}
            fallbackPhotoURL={fallbackPhotoURL}
            onPhotoError={() => setFailedSrc(photoURL)}
            fallback={null}
          />
          <span className="absolute inset-0 rounded-xl header-avatar-glass pointer-events-none" />
        </span>
      ) : (
        <User className="w-4 h-4 stroke-[2] transition-transform duration-150" aria-hidden="true" />
      )}
    </Link>
  );
}
