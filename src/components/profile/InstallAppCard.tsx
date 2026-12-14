'use client';

/**
 * Install App card (PWA programme P3, design D2).
 *
 * The install system's ONLY entry point: a passive card on the
 * profile page. It never pops up, never nags — its content simply
 * follows the platform install state:
 *   prompt               → an Install button (native prompt on tap)
 *   instructions-ios     → a sheet with Add to Home Screen steps
 *   instructions-desktop → a sheet with browser-menu install steps
 *   installed            → a quiet confirmation state
 *   unsupported          → a muted note; the web app still works
 */

import React, { useState } from 'react';
import { CheckCircle2, Download, Share, Smartphone } from 'lucide-react';
import { usePlatformOptional } from '@/context/PlatformContext';
import { useLanguage } from '@/context/LanguageContext';
import { UnifiedSheet } from '@/components/overlay/UnifiedSheet';

function StepRow({ n, children }: { n: number; children: React.ReactNode }) {
  return (
    <li className="flex items-start gap-3">
      <span className="w-6 h-6 rounded-full bg-emerald-500/15 border border-emerald-500/30 text-emerald-600 dark:text-emerald-400 text-base font-bold flex items-center justify-center shrink-0">
        {n}
      </span>
      <span className="text-md leading-relaxed text-[var(--foreground)]">{children}</span>
    </li>
  );
}

export function InstallAppCard() {
  const { installState, promptInstall, isNativeWrapper } = usePlatformOptional();
  const { t } = useLanguage();
  const [sheetOpen, setSheetOpen] = useState(false);
  const [installing, setInstalling] = useState(false);

  // Bug hunt P-11: inside a native wrapper the app is already
  // installed by definition — a browser-install card there can
  // only offer guidance that can never be followed.
  if (isNativeWrapper) return null;

  const handleInstallTap = async () => {
    setInstalling(true);
    try {
      await promptInstall();
    } finally {
      setInstalling(false);
    }
  };

  return (
    <div className="bg-[var(--card)] rounded-xl border border-[var(--border)] px-2.5 py-2 sm:px-3 shadow-elev1">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2.5 min-w-0">
          <div className="w-9 h-9 rounded-lg bg-emerald-500/15 border border-emerald-500/30 flex items-center justify-center shrink-0">
            <Smartphone className="w-5 h-5 text-emerald-600 dark:text-emerald-400 stroke-[1.75]" />
          </div>
          <div className="min-w-0">
            <h3 className="font-bold text-base text-[var(--foreground)] leading-tight">{t('install_app', 'Install App')}</h3>
            <p className="text-caption text-[var(--muted-foreground)] leading-tight line-clamp-2">
              {installState === 'installed'
                ? t('install_app_installed_desc', 'Cricket Scorer Pro is installed on this device')
                : t('install_app_desc', 'Add Cricket Scorer Pro to your home screen or desktop — full offline scoring, no browser chrome')}
            </p>
          </div>
        </div>

        <div className="shrink-0">
          {installState === 'installed' ? (
            <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-caption font-semibold bg-emerald-500/15 text-emerald-600 dark:text-emerald-400 border border-emerald-500/30">
              <CheckCircle2 className="w-3.5 h-3.5 text-emerald-500" />
              <span>{t('installed', 'Installed')}</span>
            </span>
          ) : installState === 'prompt' ? (
            <button
              onClick={handleInstallTap}
              disabled={installing}
              className="inline-flex items-center gap-1.5 px-4 min-h-[44px] rounded-full text-caption font-semibold bg-emerald-500 text-white hover:bg-emerald-600 disabled:opacity-50 shadow-elev2"
            >
              <Download className="w-4 h-4" />
              <span>{installing ? t('install_opening', 'Opening…') : t('install', 'Install')}</span>
            </button>
          ) : installState === 'instructions-ios' || installState === 'instructions-desktop' ? (
            <button
              onClick={() => setSheetOpen(true)}
              className="inline-flex items-center gap-1.5 px-4 min-h-[44px] rounded-full text-caption font-semibold bg-emerald-500/15 text-emerald-600 dark:text-emerald-400 border border-emerald-500/30"
            >
              <Download className="w-4 h-4" />
              <span>{t('how_to_install', 'How to install')}</span>
            </button>
          ) : (
            <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-caption font-semibold bg-[var(--muted)] text-[var(--muted-foreground)] border border-[var(--border)]">
              <span>{t('install_not_supported', 'Not supported in this browser')}</span>
            </span>
          )}
        </div>
      </div>

      <UnifiedSheet
        open={sheetOpen}
        onClose={() => setSheetOpen(false)}
        ariaLabel={t('install_sheet_aria', 'How to install Cricket Scorer Pro')}
        title={t('install_sheet_title', 'Install Cricket Scorer Pro')}
        detents={[0.5, 0.92]}
        initialDetent={0}
      >
        <div className="px-4 sm:px-5 py-4">
          {installState === 'instructions-ios' ? (
            <ol className="space-y-3.5">
              <StepRow n={1}>
                {t('install_ios_step1_pre', 'Tap the')} <Share className="w-4 h-4 inline-block -mt-0.5" /> <strong>Share</strong> {t('install_ios_step1_post', "button in Safari's toolbar.")}
              </StepRow>
              <StepRow n={2}>
                {t('install_ios_step2_pre', 'Scroll down and choose')} <strong>Add to Home Screen</strong>.
              </StepRow>
              <StepRow n={3}>
                {t('install_ios_step3_pre', 'Tap')} <strong>Add</strong> {t('install_ios_step3_post', '— Cricket Scorer Pro now lives on your Home Screen and works fully offline.')}
              </StepRow>
            </ol>
          ) : (
            <ol className="space-y-3.5">
              <StepRow n={1}>{t('install_desktop_step1', "Open your browser's menu (⋮ in Chrome, ⋯ in Edge).")}</StepRow>
              <StepRow n={2}>
                {t('install_desktop_step2_pre', 'Choose')} <strong>Install Cricket Scorer Pro</strong> {t('install_desktop_step2_post', '— in Chrome it is under "Save and share → Install page as app", in Edge under "Apps → Install this site as an app". On macOS Safari, use File → Add to Dock.')}
              </StepRow>
              <StepRow n={3}>
                {t('install_desktop_step3', 'Launch it from your apps or dock like any installed software — it opens in its own window and works fully offline.')}
              </StepRow>
            </ol>
          )}
        </div>
      </UnifiedSheet>
    </div>
  );
}
