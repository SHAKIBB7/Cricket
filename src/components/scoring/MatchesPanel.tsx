'use client';

import React, { useState, useEffect } from 'react';
import { useRouter } from 'next/navigation';
import {
  History,
  X,
  Play,
  Search,
  FileText,
  Clock,
  CheckCircle2,
} from 'lucide-react';
import { MatchRepository } from '@/infrastructure/storage/MatchRepository';
import { MatchScorecard } from '@/domain/cricket/types';
import { useAuth } from '@/context/AuthContext';
import { SharedMatchBadge } from '@/components/common/SharedMatchBadge';
import { MatchCardSkeleton } from '@/components/common/Skeleton';
import { Entrance } from '@/components/motion/Entrance';
import { MotionNumber } from '@/components/common/MotionNumber';
import { BackButton } from '@/components/navigation';
import { useLanguage } from '@/context/LanguageContext';
import { RematchButton } from '@/components/scoring/RematchButton';

interface MatchesPanelProps {
  currentMatchId: string;
  onClose: () => void;
  onViewScoreboard?: () => void;
}

export function MatchesPanel({ currentMatchId, onClose, onViewScoreboard }: MatchesPanelProps) {
  const router = useRouter();
  const { user } = useAuth();
  const { t } = useLanguage();
  const [matches, setMatches] = useState<MatchScorecard[]>([]);
  const [filter, setFilter] = useState<'ALL' | 'COMPLETED' | 'ONGOING'>('ALL');
  const [search, setSearch] = useState('');
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    async function load() {
      const list = await MatchRepository.getAllMatches();
      setMatches(list);
      setLoading(false);
    }
    load();
  }, []);

  const filteredMatches = matches.filter((m) => {
    if (filter === 'COMPLETED' && m.status !== 'COMPLETED') return false;
    if (filter === 'ONGOING' && m.status !== 'ONGOING') return false;
    if (search.trim()) {
      const q = search.toLowerCase();
      const matchText = `${m.teamA} ${m.teamB} ${m.venue || ''}`.toLowerCase();
      return matchText.includes(q);
    }
    return true;
  });

  return (
    <div className="max-w-4xl mx-auto w-full flex flex-col gap-section pb-section">
      {/* ── STICKY TOP COMPACT INLINE iOS HEADER ── */}
      <div className="sticky top-0 z-30 -mx-2 sm:-mx-4 bg-card border-b border-border/50 flex items-center justify-between shadow-xs transition-all duration-300 rounded-b-card px-screen-x py-2 gap-3">
        <div className="flex items-center gap-2 min-w-0">
          <BackButton
            onClick={onClose}
            showLabel={false}
            title={t('panel_back_title', 'Return to live scoring cockpit')}
            size="sm"
          />
          <h2 className="font-extrabold tracking-tight truncate text-base sm:text-lg text-[var(--foreground)] leading-none">
            {t('panel_title', 'Matches & Archive')}
          </h2>
        </div>

        <button
          type="button"
          onClick={onClose}
          className="bg-muted/50 hover:text-[var(--foreground)] hover:bg-[var(--muted)] active:scale-[0.95] transition-all duration-200 focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--border)] rounded-xl text-[var(--muted-foreground)] p-2"
          title={t('panel_close_title', 'Close Matches panel')}
        >
          <X className="w-4 h-4" />
        </button>
      </div>

      {/* ── FILTER TABS & SEARCH ── */}
      <div className="flex items-stretch md:items-center justify-between flex-wrap gap-4 px-screen-x">
        <div className="flex bg-muted/50 font-bold overflow-x-auto no-scrollbar border border-border/30 rounded-xl p-1.5 text-caption">
          {(['ALL', 'COMPLETED', 'ONGOING'] as const).map((tab) => (
            <button
              key={tab}
              type="button"
              onClick={() => setFilter(tab)}
              className={`flex-1 md:flex-initial px-4 sm:px-5 py-2 rounded-lg whitespace-nowrap min-h-[44px] transition-all duration-300 ease-out focus:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500/50 ${
                filter === tab
                  ? 'bg-[var(--card)] text-[var(--foreground)] shadow-sm scale-100'
                  : 'text-[var(--muted-foreground)] hover:text-[var(--foreground)] hover:bg-[var(--muted)] scale-95 hover:scale-100'
              }`}
            >
              {tab === 'ALL' ? t('panel_filter_all', 'All Matches') : tab === 'COMPLETED' ? t('panel_filter_completed', 'Completed') : t('panel_filter_ongoing', 'Ongoing')}
            </button>
          ))}
        </div>

        <div className="relative flex-1 group max-w-xs">
          <Search className="absolute left-3.5 top-1/2 -translate-y-1/2 group-focus-within:text-emerald-500 transition-colors duration-200 text-[var(--muted-foreground)] w-4 h-4" />
          <input
            type="text"
            placeholder={t('panel_search_placeholder', 'Search teams or venue...')}
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            className="bg-card/50 border border-[var(--input-border)] placeholder:text-[var(--muted-foreground)] focus:outline-none focus:border-emerald-500 focus-visible:ring-2 focus-visible:ring-emerald-500/40 transition-all duration-200 ease-in-out backdrop-blur-sm shadow-sm hover:border-border/80 py-2.5 rounded-xl w-full pl-10 pr-4 text-body-small"
          />
        </div>
      </div>

      {/* ── MATCHES LIST ── */}
      {loading ? (
        <div className="space-y-3" data-testid="matches-panel-skeleton">
          <MatchCardSkeleton />
          <MatchCardSkeleton />
        </div>
      ) : filteredMatches.length === 0 ? (
        <Entrance className="bg-card/40 border border-border/50 backdrop-blur-sm shadow-elev1 text-center rounded-3xl p-16 space-y-3">
          <div className="bg-[var(--muted)] flex items-center justify-center mx-auto rounded-2xl w-16 h-16 mb-4">
            <History className="opacity-70 text-[var(--muted-foreground)] w-8 h-8" />
          </div>
          <h4 className="font-bold text-card-title">{t('panel_no_matches', 'No matches found')}</h4>
          <p className="text-body-small max-w-sm mx-auto">
            {search
              ? t('panel_no_matches_search', "We couldn't find any matches matching your search. Try adjusting your keywords.")
              : t('panel_no_matches_filter', 'There are no recorded matches in this filter category yet.')}
          </p>
        </Entrance>
      ) : (
        <div className="space-y-4">
          {filteredMatches.map((m, index) => {
            const isCurrent = m.id === currentMatchId;
            return (
              <div
                key={m.id}
                role="button"
                tabIndex={0}
                aria-label={`${m.teamA} vs ${m.teamB}`}
                onClick={(e) => {
                  // Dead-click fix (2026-12-19): card lift had no
                  // handler. Whole card now runs the primary
                  // action; inner buttons keep their own job.
                  if ((e.target as HTMLElement).closest('button, a')) return;
                  if (isCurrent) {
                    if (onViewScoreboard) onViewScoreboard();
                    else router.push(`/matches/center/${m.id}`);
                  } else {
                    router.push(`/matches/center/${m.id}`);
                  }
                }}
                onKeyDown={(e) => {
                  if (e.currentTarget !== e.target) return;
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    if (isCurrent && onViewScoreboard) onViewScoreboard();
                    else router.push(`/matches/center/${m.id}`);
                  }
                }}
                className={`group relative p-card rounded-card bg-[var(--card)] border transition-all duration-300 ease-out hover:-translate-y-1 cursor-pointer ${
                  isCurrent
                    ? 'border-emerald-500 ring-4 ring-emerald-500/10 shadow-lg shadow-emerald-900/5'
                    : 'border-border/60 hover:border-emerald-500/30 hover:shadow-xl hover:shadow-black/5 dark:hover:shadow-black/20'
                }`}
                style={{ animationDelay: `${index * 50}ms` }}
              >
                <div className="flex justify-between flex-wrap items-center gap-card-gap">
                  <div className="flex-1 min-w-0 space-y-2.5">
                    <div className="flex items-center flex-wrap gap-card">
                      {isCurrent ? (
                        <span className="bg-emerald-500 text-white dark:text-emerald-950 font-black uppercase tracking-wider flex items-center shadow-sm px-4 rounded-full text-caption gap-1.5 py-1">
                          <span className="bg-current animate-pulse w-1.5 h-1.5 rounded-full" />
                          {t('panel_currently_scoring', 'Currently Scoring')}
                        </span>
                      ) : m.status === 'ONGOING' ? (
                        <span className="bg-amber-500/10 dark:text-amber-400 border border-amber-500/20 font-bold uppercase tracking-wider flex items-center px-4 rounded-full text-caption gap-1.5 py-1 text-amber-600">
                          <Clock className="w-3 h-3" />
                          {t('panel_ongoing', 'Ongoing')}
                        </span>
                      ) : (
                        <span className="bg-blue-500/10 dark:text-blue-400 border border-blue-500/20 font-bold uppercase tracking-wider flex items-center px-4 rounded-full text-caption gap-1.5 py-1 text-blue-600">
                          <CheckCircle2 className="w-3 h-3" />
                          {t('panel_completed', 'Completed')}
                        </span>
                      )}
                      <SharedMatchBadge match={m} currentUid={user?.uid ?? null} />
                      <span className="font-medium flex items-center text-[var(--muted-foreground)] gap-1.5 text-caption">
                        <span>{m.venue || t('panel_venue_not_set', 'Venue not set')}</span>
                        <span className="bg-muted-foreground/50 rounded-full w-1 h-1" />
                        <span>{m.totalOvers} {t('overs', 'Overs')}</span>
                      </span>
                    </div>

                    <h3 className="font-extrabold tracking-tight truncate group-hover:text-emerald-600 dark:group-hover:text-emerald-400 transition-colors duration-200 text-card-title">
                      {m.teamA} <span className="font-medium text-[var(--muted-foreground)] mx-1">vs</span>{' '}
                      {m.teamB}
                    </h3>

                    {/* Scores preview */}
                    <div className="flex flex-wrap items-center num-font font-bold bg-muted/30 border border-border/30 text-body-small rounded-xl max-w-full gap-y-2 px-3 py-2">
                      {m.firstInnings && (
                        <span className="flex items-center flex-wrap gap-1.5 min-w-0">
                          <span className="font-bold text-[var(--foreground)]">{m.firstInnings.team}</span>
                          <span className="dark:text-emerald-400 text-emerald-600">
                            <MotionNumber value={m.firstInnings.totalRuns} /> - <MotionNumber value={m.firstInnings.totalWickets} />
                          </span>
                          <span className="font-medium opacity-70 text-caption">
                            (<MotionNumber value={m.firstInnings.oversString} mode="cricket-overs" /> ov)
                          </span>
                        </span>
                      )}
                      {m.secondInnings && (
                        <>
                          <span className="bg-[var(--border)] hidden xs:block rounded-full w-1 h-1" />
                          <span className="flex items-center flex-wrap gap-1.5 min-w-0">
                            <span className="font-bold text-[var(--foreground)]">{m.secondInnings.team}</span>
                            <span className="dark:text-emerald-400 text-emerald-600">
                              <MotionNumber value={m.secondInnings.totalRuns} /> - <MotionNumber value={m.secondInnings.totalWickets} />
                            </span>
                            <span className="font-medium opacity-70 text-caption">
                              (<MotionNumber value={m.secondInnings.oversString} mode="cricket-overs" /> ov)
                            </span>
                          </span>
                        </>
                      )}
                      {!m.firstInnings && !m.secondInnings && (
                        <span className="font-medium opacity-70 italic text-caption">
                          {t('panel_not_started', "Match hasn't started yet")}
                        </span>
                      )}
                    </div>
                  </div>

                  {/* Actions (Integrated Scoreboard action here!) */}
                  <div className="flex items-stretch sm:items-center shrink-0 border-t sm:border-t-0 border-border/50 flex-wrap gap-2 pt-0">
                    {isCurrent ? (
                      <>
                        <button
                          type="button"
                          onClick={() => {
                            if (onViewScoreboard) {
                              onViewScoreboard();
                            } else {
                              router.push(`/matches/center/${m.id}`);
                            }
                          }}
                          className="flex-1 sm:flex-initial bg-[var(--card)] hover:bg-[var(--muted)] border border-[var(--border)] hover:border-emerald-500/40 text-[var(--foreground)] font-bold flex items-center justify-center active:scale-[0.98] transition-all duration-200 py-2.5 rounded-xl text-body-small min-h-btn px-4 gap-2 shadow-xs"
                          title={t('panel_view_scoreboard', 'View Scoreboard')}
                        >
                          <FileText className="text-emerald-500 w-4 h-4" />
                          <span>{t('panel_scoreboard', 'Scoreboard')}</span>
                        </button>

                        <button
                          type="button"
                          onClick={onClose}
                          className="flex-1 sm:flex-initial bg-[var(--primary)] hover:opacity-90 font-bold flex items-center justify-center active:scale-[0.98] transition-all duration-200 shadow-md shadow-emerald-900/20 focus:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500/50 py-2.5 rounded-xl text-body-small min-h-btn px-5 gap-2 text-[var(--primary-foreground)]"
                        >
                          <Play className="fill-current w-4 h-4" />
                          <span>{t('panel_resume_scoring', 'Resume Scoring')}</span>
                        </button>
                      </>
                    ) : m.status === 'ONGOING' ? (
                      <>
                        <button
                          type="button"
                          onClick={() => router.push(`/matches/center/${m.id}`)}
                          className="flex-1 sm:flex-initial bg-muted/50 hover:bg-[var(--muted)] border border-border/50 hover:border-[var(--border)] font-bold flex items-center justify-center active:scale-[0.98] transition-all duration-200 py-2.5 rounded-xl min-h-btn px-4 text-body-small gap-2"
                        >
                          <FileText className="text-emerald-600 dark:text-emerald-400 w-4 h-4" />
                          <span>{t('panel_scoreboard', 'Scoreboard')}</span>
                        </button>

                        <button
                          type="button"
                          onClick={() => {
                            router.push(`/matches/score/${m.id}`);
                            onClose();
                          }}
                          className="flex-1 sm:flex-initial bg-amber-500 hover:bg-amber-400 font-bold flex items-center justify-center active:scale-[0.98] transition-all duration-200 shadow-md shadow-amber-900/10 focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-500/50 py-2.5 rounded-xl text-body-small min-h-btn px-5 gap-2 text-slate-950"
                        >
                          <Play className="fill-current w-4 h-4" />
                          <span>{t('panel_switch_score', 'Switch & Score')}</span>
                        </button>
                      </>
                    ) : (
                      <>
                        <button
                          type="button"
                          onClick={() => router.push(`/matches/center/${m.id}`)}
                          className="flex-1 sm:flex-initial bg-muted/50 hover:bg-[var(--muted)] border border-border/50 hover:border-[var(--border)] font-bold flex items-center justify-center active:scale-[0.98] transition-all duration-200 focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--border)] group/btn py-2.5 rounded-xl min-h-btn px-5 text-body-small gap-2"
                        >
                          <FileText className="dark:text-emerald-400 group-hover/btn:scale-110 transition-transform duration-200 text-emerald-600 w-4 h-4" />
                          <span>{t('panel_view_scoreboard', 'View Scoreboard')}</span>
                        </button>
                        <RematchButton
                          match={m}
                          className="flex-1 sm:flex-initial bg-muted/50 hover:bg-[var(--muted)] border border-border/50 hover:border-[var(--border)] font-bold flex items-center justify-center active:scale-[0.98] transition-all duration-200 py-2.5 rounded-xl min-h-btn px-4 text-body-small gap-2"
                        />
                      </>
                    )}
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
