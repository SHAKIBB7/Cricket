'use client';

import React from 'react';
import Link from 'next/link';
import { ArrowRight, CircleDot, Play, Users, X } from 'lucide-react';
import { useLanguage } from '@/context/LanguageContext';

/**
 * Wave U2 (audit #13): first-run Quick Start card for the Home
 * page. The parent renders it ONLY after the dashboard load has
 * finished with zero matches on the device and the user has not
 * dismissed it — so it can never flash for an existing user
 * (hydration-safe: the parent's first render has the dashboard in
 * its loading state, where the card is absent, exactly like the
 * resume banner slot beside it).
 */
export function QuickStartCard({ onDismiss }: { onDismiss: () => void }) {
  const { t } = useLanguage();

  const steps = [
    {
      href: '/teams',
      icon: <Users className="w-5 h-5" />,
      title: t('quickstart_step1_title', 'Create your teams'),
      desc: t(
        'quickstart_step1_desc',
        'Add your teams and their squads once — they stay saved for every match.'
      ),
    },
    {
      href: '/matches/new',
      icon: <Play className="w-5 h-5" />,
      title: t('quickstart_step2_title', 'Start a match'),
      desc: t(
        'quickstart_step2_desc',
        'Pick the two teams, overs and venue, then set the toss and the opening players.'
      ),
    },
    {
      href: '/help',
      icon: <CircleDot className="w-5 h-5" />,
      title: t('quickstart_step3_title', 'Score ball by ball'),
      desc: t(
        'quickstart_step3_desc',
        'Tap the run buttons for each delivery; use Wide, No Ball and Wicket for extras and dismissals.'
      ),
    },
  ];

  return (
    <section
      data-testid="home-quickstart-card"
      className="floating-card shadow-elev1 rounded-2xl p-4 sm:p-5"
      aria-label={t('quickstart_title', 'Quick Start')}
    >
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <h2 className="font-bold tracking-tight text-h3">
            {t('quickstart_title', 'Quick Start')}
          </h2>
          <p className="text-body-small text-[var(--muted-foreground)] mt-0.5">
            {t('quickstart_subtitle', 'Three steps to your first scored match')}
          </p>
        </div>
        <button
          type="button"
          onClick={onDismiss}
          aria-label={t('quickstart_dismiss', 'Dismiss quick start')}
          className="shrink-0 flex items-center justify-center min-h-11 min-w-11 -mr-2 -mt-2 rounded-full text-[var(--muted-foreground)] hover:text-[var(--foreground)] hover:bg-[var(--muted)] transition-colors active:scale-95"
        >
          <X className="w-5 h-5" />
        </button>
      </div>

      <ol className="mt-3 space-y-2">
        {steps.map((step, i) => (
          <li key={step.href}>
            <Link
              href={step.href}
              className="group flex items-center gap-3 rounded-xl border border-[var(--border)] bg-[var(--muted)] px-3 py-2.5 min-h-11 transition-all hover:border-emerald-500/40 active:scale-[0.99]"
            >
              <span className="flex items-center justify-center w-8 h-8 rounded-full bg-[var(--primary)] text-[var(--primary-foreground)] font-black text-sm shrink-0">
                {i + 1}
              </span>
              <span className="text-emerald-600 dark:text-emerald-400 shrink-0">{step.icon}</span>
              <span className="min-w-0 flex-1">
                <span className="block font-bold text-body-small leading-tight">{step.title}</span>
                <span className="block text-caption text-[var(--muted-foreground)] leading-snug mt-0.5">
                  {step.desc}
                </span>
              </span>
              <ArrowRight className="w-4 h-4 shrink-0 text-[var(--muted-foreground)] group-hover:translate-x-0.5 transition-transform" />
            </Link>
          </li>
        ))}
      </ol>

      <Link
        href="/help"
        className="inline-flex items-center gap-1.5 mt-3 font-bold text-caption text-emerald-700 dark:text-emerald-400 hover:underline min-h-11 px-1"
      >
        <span>{t('quickstart_help_link', 'Read the Help guide')}</span>
        <ArrowRight className="w-3.5 h-3.5" />
      </Link>
    </section>
  );
}
