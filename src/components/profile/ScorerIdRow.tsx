'use client';

/**
 * "My Scorer ID" row (Phase 3.1b, 2026-12-04).
 *
 * Multi-scorer sharing identifies co-scorers by Firebase uid —
 * there is no email lookup (users docs are owner-read-only
 * under the rules) — so a scorer hands this ID to a match
 * owner, who pastes it into the Match Info → Scorers panel.
 * Rendered on the profile screen under the account identity,
 * with the same truncated-uid + copy affordance the profile
 * header already uses for the raw UID.
 */
import React, { useState } from 'react';
import { Check, Copy, Users } from 'lucide-react';
import { useLanguage } from '@/context/LanguageContext';
import { showAppToast } from '@/components/common/AppToast';

export function truncateUid(uid: string): string {
  if (uid.length <= 14) return uid;
  return `${uid.slice(0, 8)}...${uid.slice(-4)}`;
}

export function ScorerIdRow({ uid }: { uid: string }) {
  const { t } = useLanguage();
  const [copied, setCopied] = useState(false);

  const handleCopy = async () => {
    try {
      if (typeof navigator === 'undefined' || !navigator.clipboard) throw new Error('clipboard unavailable');
      await navigator.clipboard.writeText(uid);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      showAppToast(t('share_copy_failed', 'Could not copy. Please try again.'), { variant: 'error' });
    }
  };

  return (
    <div
      data-testid="scorer-id-row"
      className="rounded-lg border border-[var(--border)] bg-muted/60 px-2.5 py-2"
    >
      <div className="flex items-center gap-2">
        <Users className="w-4 h-4 shrink-0 text-[var(--muted-foreground)]" aria-hidden="true" />
        <span className="text-xs font-extrabold text-[var(--foreground)] whitespace-nowrap shrink-0">
          {t('profile_scorer_id', 'My Scorer ID')}
        </span>
        <span className="ml-auto min-w-0 truncate text-sm font-mono text-[var(--muted-foreground)]">
          {truncateUid(uid)}
        </span>
        <button
          type="button"
          onClick={handleCopy}
          className="shrink-0 inline-flex items-center gap-1 text-sm font-bold text-emerald-600 dark:text-emerald-400 hover:underline cursor-pointer"
        >
          {copied ? <Check className="w-3 h-3" /> : <Copy className="w-3 h-3" />}
          <span>{copied ? t('copied', 'Copied!') : t('share_copy_id', 'Copy ID')}</span>
        </button>
      </div>
      <p className="mt-0.5 text-sm font-medium leading-snug text-[var(--muted-foreground)] truncate" title={t('profile_scorer_id_help', 'Share this ID with a match owner so they can add you as a scorer')}>
        {t(
          'profile_scorer_id_help',
          'Share this ID with a match owner so they can add you as a scorer',
        )}
      </p>
    </div>
  );
}
