'use client';

import React from 'react';
import { Bell, Calculator, CloudUpload, Radio, Target, Users, WifiOff } from 'lucide-react';
import { BackButton } from '@/components/navigation';
import { useLanguage } from '@/context/LanguageContext';

/**
 * Wave U2 (audit #13): the Help & Guide page. Until this wave the
 * app had NO in-app help at all — the concepts it invented itself
 * (Scorer ID, invite links, the scoring claim, Go Live) were
 * explained nowhere. All copy lives in the EN/BN catalogues
 * (help_* keys), so the parity gate covers this page too.
 *
 * /help is a plain static route: it needs no shell placeholder
 * registration (src/lib/shellRoutes.ts and the build-shell
 * redirector only cover DYNAMIC segment routes), and the static
 * export picks it up automatically like /offline and /analytics.
 */
export default function HelpPage() {
  const { t } = useLanguage();

  const sections = [
    {
      id: 'live',
      icon: <Radio className="w-5 h-5" />,
      title: t('help_live_title', 'Go Live & sharing a live link'),
      body: t(
        'help_live_body',
        'While scoring, open Match Info and turn on Go Live. Anyone with the live link can then watch ball by ball — no sign-in needed. The broadcast updates after every ball and stops when the match ends.'
      ),
    },
    {
      id: 'scorers',
      icon: <Users className="w-5 h-5" />,
      title: t('help_scorers_title', 'Scorer ID, invite links & the scoring claim'),
      body: t(
        'help_scorers_body',
        'Your Scorer ID is on your Profile page. A match owner can add you as a scorer by ID, or send you an invite link — open it and sign in to join. Only one person scores at a time: the scorer holding the claim can score, and any listed scorer can take over the claim from the match when it is their turn.'
      ),
    },
    {
      id: 'dls',
      icon: <Calculator className="w-5 h-5" />,
      title: t('help_dls_title', 'DLS calculator'),
      body: t(
        'help_dls_body',
        'When rain shortens a chase, open the DLS tool on the score page to set a revised target and overs. The live DLS par score shows whether the batting side is ahead of or behind the required pace.'
      ),
    },
    {
      id: 'wagon',
      icon: <Target className="w-5 h-5" />,
      title: t('help_wagon_title', 'Wagon wheel shot zones'),
      body: t(
        'help_wagon_body',
        'After a scoring shot you can optionally tap where the ball went on the wagon wheel. Shot zones build up each batter\u2019s wagon wheel on the live page and in career stats — skip it any time; it never blocks scoring.'
      ),
    },
    {
      id: 'backup',
      icon: <CloudUpload className="w-5 h-5" />,
      title: t('help_backup_title', 'Backup & restore'),
      body: t(
        'help_backup_body',
        'Profile offers two backups: a local file you can save or share, and Google Drive backup. Restoring from either brings back matches, teams, tournaments and grounds. Cloud sync also keeps signed-in devices in step automatically.'
      ),
    },
    {
      id: 'offline',
      icon: <WifiOff className="w-5 h-5" />,
      title: t('help_offline_title', 'Offline scoring & sync'),
      body: t(
        'help_offline_body',
        'Scoring works fully offline — every ball is stored on this device first. When you are back online and signed in, queued changes upload automatically; anything that failed can be retried from Profile.'
      ),
    },
    {
      id: 'push',
      icon: <Bell className="w-5 h-5" />,
      title: t('help_push_title', 'Push notifications & following a team'),
      body: t(
        'help_push_body',
        'Follow a team from any live match page to hear about its next broadcast. On a live match, tap the bell for wicket and result alerts for that match. Notifications need the installed app and notification permission.'
      ),
    },
  ];

  return (
    <div className="flex flex-col gap-4 w-full max-w-3xl mx-auto pb-safe pb-14 sm:pb-10">
      <div className="flex items-center gap-3">
        <BackButton fallbackUrl="/" label={t('back', 'Back')} variant="neutral" size="sm" />
        <div className="min-w-0">
          <h1 className="font-black tracking-tight text-h2 leading-tight">
            {t('help_title', 'Help & Guide')}
          </h1>
          <p className="text-body-small text-[var(--muted-foreground)]">
            {t('help_subtitle', 'How the main features of the app work')}
          </p>
        </div>
      </div>

      {sections.map((section) => (
        <section
          key={section.id}
          data-testid={`help-section-${section.id}`}
          className="floating-card shadow-elev1 rounded-2xl p-4 sm:p-5"
        >
          <div className="flex items-center gap-2.5">
            <span className="flex items-center justify-center w-10 h-10 rounded-xl bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 shrink-0">
              {section.icon}
            </span>
            <h2 className="font-bold tracking-tight text-h3">{section.title}</h2>
          </div>
          <p className="text-body-small text-[var(--muted-foreground)] leading-relaxed mt-2.5">
            {section.body}
          </p>
        </section>
      ))}
    </div>
  );
}
