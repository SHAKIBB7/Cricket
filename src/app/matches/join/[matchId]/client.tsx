'use client';

/**
 * Scorer invite landing page (Wave U1, audit #12) —
 * /matches/join/<matchId>?t=<token>.
 *
 * The recipient arrives cold from a shared link. States:
 *  - signed out: an explanation + the app's Google sign-in; the
 *    join resumes automatically once auth resolves (the effect
 *    re-runs on the user change — no manual second step).
 *  - signed in: one joinMatchViaInvite call. Before it, the
 *    LOCAL record (when this device already holds the match)
 *    classifies two no-write outcomes honestly: the recipient
 *    owns the match ('own'), or is already listed ('already' —
 *    success-with-note; the rules deny a re-join, so attempting
 *    the write would misreport it as a bad link).
 *  - failures keep the service's honesty: 'invalid-link' covers
 *    a wrong/rotated token, a missing sharing state AND a full
 *    scorer list — indistinguishable from the joiner's side by
 *    design (Wave R2), so the copy names the possibilities
 *    instead of guessing one; 'unavailable' is retryable.
 *
 * Hydration safety: the token is read from window.location
 * inside an effect only; first render is the neutral checking
 * state on server and client alike.
 */
import React, { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { CheckCircle2, Link2Off, Loader2, Lock, UserCheck, Users } from 'lucide-react';
import { useShellRouteParam } from '@/lib/useShellRouteParam';
import { useAuth } from '@/context/AuthContext';
import { useLanguage } from '@/context/LanguageContext';
import { MatchRepository } from '@/infrastructure/storage/MatchRepository';
import { MatchSharingService } from '@/infrastructure/storage/MatchSharingService';
import { isListedScorer, isMatchOwner } from '@/domain/cricket/matchSharing';
import type { MatchScorecard } from '@/domain/cricket/types';

export type LocalJoinState = 'own' | 'already' | null;

/** No-write outcomes decidable from a locally held record. */
export function localJoinState(
  match: MatchScorecard | null | undefined,
  uid: string | null | undefined,
): LocalJoinState {
  if (!match || !uid) return null;
  if (isMatchOwner(match, uid)) return 'own';
  if (isListedScorer(match, uid)) return 'already';
  return null;
}

type JoinPhase =
  | 'checking'
  | 'missing'
  | 'needs-signin'
  | 'joining'
  | 'success'
  | 'already'
  | 'own'
  | 'invalid'
  | 'unavailable';

export default function JoinMatchPage() {
  const matchId = useShellRouteParam('matchId', 2);
  const { user, isLoading: authLoading, signInWithGoogle } = useAuth();
  const { t } = useLanguage();

  const [phase, setPhase] = useState<JoinPhase>('checking');
  const [match, setMatch] = useState<MatchScorecard | null>(null);
  const [signInError, setSignInError] = useState(false);
  const [signingIn, setSigningIn] = useState(false);
  const [retryNonce, setRetryNonce] = useState(0);
  const attemptKeyRef = useRef<string | null>(null);
  // The uid from the sign-in RESULT, held locally so the join
  // resumes the moment sign-in completes — the auth context
  // propagates the same uid a render later, and the attempt key
  // below keeps the two paths from double-joining.
  const [signedInUid, setSignedInUid] = useState<string | null>(null);
  const effectiveUid = user?.uid ?? signedInUid;

  useEffect(() => {
    if (!matchId) return;
    const token = new URLSearchParams(window.location.search).get('t') ?? '';
    if (!token) {
      setPhase('missing');
      return;
    }
    if (authLoading) {
      setPhase('checking');
      return;
    }
    if (!effectiveUid) {
      setPhase('needs-signin');
      return;
    }
    const uid = effectiveUid;
    const attemptKey = `${uid}:${token}:${retryNonce}`;
    if (attemptKeyRef.current === attemptKey) return;
    attemptKeyRef.current = attemptKey;

    let cancelled = false;
    void (async () => {
      // Local classification first: own / already-listed need no
      // cloud write (and the write would be denied as a re-join).
      let local: MatchScorecard | null = null;
      try {
        local = (await MatchRepository.getMatch(matchId)) ?? null;
      } catch {
        local = null;
      }
      if (cancelled) return;
      const localState = localJoinState(local, uid);
      if (localState) {
        setMatch(local);
        setPhase(localState);
        return;
      }
      setPhase('joining');
      const result = await MatchSharingService.joinMatchViaInvite(
        matchId,
        token,
        uid,
      );
      if (cancelled) return;
      if (result.ok) {
        setMatch(result.match);
        setPhase('success');
      } else if (result.reason === 'unavailable') {
        setPhase('unavailable');
      } else {
        // 'invalid-link' and 'match-not-found' both present as a
        // link that doesn't work from the recipient's side.
        setPhase('invalid');
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [matchId, effectiveUid, authLoading, retryNonce]);

  const handleSignIn = async () => {
    setSignInError(false);
    setSigningIn(true);
    try {
      const result = await signInWithGoogle();
      if (result.success) {
        // Resume the join immediately off the result's uid; the
        // context catching up with the same uid is a no-op via
        // the attempt key.
        if (result.user?.uid) setSignedInUid(result.user.uid);
      } else if (!result.cancelled) {
        setSignInError(true);
      }
    } catch {
      setSignInError(true);
    } finally {
      setSigningIn(false);
    }
  };

  const handleRetry = () => {
    attemptKeyRef.current = null;
    setRetryNonce((n) => n + 1);
  };

  const matchName = match ? `${match.teamA} vs ${match.teamB}` : '';

  const shell = (children: React.ReactNode) => (
    <div className="mx-auto flex w-full max-w-md flex-col items-center gap-4 px-4 py-12 text-center">
      <h1 className="sr-only">{t('join_title', 'Scorer Invite')}</h1>
      {children}
    </div>
  );

  const iconBadge = (icon: React.ReactNode) => (
    <div className="flex h-14 w-14 items-center justify-center rounded-2xl bg-[var(--muted)]">
      {icon}
    </div>
  );

  const matchButtons = (
    <div className="flex w-full flex-col gap-2">
      <Link
        href={`/matches/center/${matchId}`}
        className="inline-flex min-h-[44px] w-full items-center justify-center rounded-xl bg-[var(--primary)] px-4 font-bold text-[var(--primary-foreground)] transition-all active:scale-[0.99]"
      >
        {t('join_open_match', 'Open match')}
      </Link>
      <Link
        href="/matches/history"
        className="inline-flex min-h-[44px] w-full items-center justify-center rounded-xl border border-[var(--border)] bg-[var(--card)] px-4 font-bold text-[var(--foreground)] transition-all active:scale-[0.99]"
      >
        {t('join_my_matches', 'Go to my matches')}
      </Link>
    </div>
  );

  if (phase === 'checking' || phase === 'joining') {
    return shell(
      <div data-testid="join-progress" className="flex flex-col items-center gap-4">
        {iconBadge(<Loader2 className="h-7 w-7 animate-spin motion-reduce:animate-none text-[var(--muted-foreground)]" aria-hidden="true" />)}
        <p className="font-semibold text-[var(--muted-foreground)]" role="status">
          {phase === 'joining'
            ? t('join_joining', 'Adding you as a scorer…')
            : t('join_checking', 'Checking your invite…')}
        </p>
      </div>,
    );
  }

  if (phase === 'needs-signin') {
    return shell(
      <div data-testid="join-needs-signin" className="flex flex-col items-center gap-4">
        {iconBadge(<Users className="h-7 w-7 text-[var(--muted-foreground)]" aria-hidden="true" />)}
        <div className="space-y-1.5">
          <h2 className="font-bold text-h3">{t('join_invited_title', "You've been invited to score")}</h2>
          <p className="text-caption text-[var(--muted-foreground)]">
            {t('join_invited_desc', 'Sign in to join this match as a scorer. After signing in, you will be added automatically.')}
          </p>
        </div>
        <button
          type="button"
          onClick={handleSignIn}
          disabled={signingIn}
          className="inline-flex min-h-[44px] w-full items-center justify-center rounded-xl bg-[var(--primary)] px-4 font-bold text-[var(--primary-foreground)] transition-all active:scale-[0.99] disabled:opacity-50"
        >
          {signingIn ? (
            <Loader2 className="h-4 w-4 animate-spin motion-reduce:animate-none" aria-hidden="true" />
          ) : (
            t('join_signin_button', 'Sign in with Google')
          )}
        </button>
        {signInError && (
          <p role="alert" className="text-caption font-bold text-red-600 dark:text-red-400">
            {t('join_signin_failed', 'Sign-in failed — please try again.')}
          </p>
        )}
      </div>,
    );
  }

  if (phase === 'success' || phase === 'already' || phase === 'own') {
    const title =
      phase === 'success'
        ? t('join_success_title', "You're a scorer!")
        : phase === 'already'
          ? t('join_already_title', 'Already a scorer')
          : t('join_own_title', 'This is your match');
    const desc =
      phase === 'success'
        ? `${t('join_success_for', 'You are now a scorer for')} ${matchName}`
        : phase === 'already'
          ? `${t('join_already_desc', 'You are already a scorer for this match.')} ${matchName}`
          : t('join_own_desc', 'You own this match, so you are already in charge of scoring it.');
    return shell(
      <div data-testid={`join-${phase}`} className="flex flex-col items-center gap-4">
        {iconBadge(
          phase === 'own' ? (
            <UserCheck className="h-7 w-7 text-emerald-600 dark:text-emerald-400" aria-hidden="true" />
          ) : (
            <CheckCircle2 className="h-7 w-7 text-emerald-600 dark:text-emerald-400" aria-hidden="true" />
          ),
        )}
        <div className="space-y-1.5">
          <h2 className="font-bold text-h3">{title}</h2>
          <p className="text-caption text-[var(--muted-foreground)]">{desc}</p>
        </div>
        {matchButtons}
      </div>,
    );
  }

  if (phase === 'unavailable') {
    return shell(
      <div data-testid="join-unavailable" className="flex flex-col items-center gap-4">
        {iconBadge(<Link2Off className="h-7 w-7 text-[var(--muted-foreground)]" aria-hidden="true" />)}
        <div className="space-y-1.5">
          <h2 className="font-bold text-h3">{t('join_unavailable_title', 'Connection problem')}</h2>
          <p className="text-caption text-[var(--muted-foreground)]">
            {t('join_unavailable_desc', "We couldn't reach the server. Check your connection and try again.")}
          </p>
        </div>
        <button
          type="button"
          onClick={handleRetry}
          className="inline-flex min-h-[44px] w-full items-center justify-center rounded-xl bg-[var(--primary)] px-4 font-bold text-[var(--primary-foreground)] transition-all active:scale-[0.99]"
        >
          {t('join_retry', 'Try again')}
        </button>
      </div>,
    );
  }

  // 'invalid' and 'missing' share the dead-link presentation with
  // their own honest copy.
  const isMissing = phase === 'missing';
  return shell(
    <div data-testid={isMissing ? 'join-missing' : 'join-invalid'} className="flex flex-col items-center gap-4">
      {iconBadge(<Lock className="h-7 w-7 text-[var(--muted-foreground)]" aria-hidden="true" />)}
      <div className="space-y-1.5">
        <h2 className="font-bold text-h3">
          {isMissing
            ? t('join_missing_title', 'Invite details missing')
            : t('join_invalid_title', "This invite link doesn't work")}
        </h2>
        <p className="text-caption text-[var(--muted-foreground)]">
          {isMissing
            ? t('join_missing_desc', 'This link is incomplete. Ask the match owner to send the full invite link.')
            : t('join_invalid_desc', 'The link may have expired or been regenerated, or the match may already have 10 scorers. Ask the match owner for a fresh link.')}
        </p>
      </div>
      <Link
        href="/matches/history"
        className="inline-flex min-h-[44px] w-full items-center justify-center rounded-xl border border-[var(--border)] bg-[var(--card)] px-4 font-bold text-[var(--foreground)] transition-all active:scale-[0.99]"
      >
        {t('join_my_matches', 'Go to my matches')}
      </Link>
    </div>,
  );
}
