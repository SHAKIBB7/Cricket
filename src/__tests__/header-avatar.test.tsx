/**
 * TAIMUR 2026-12-14: top-right header profile button shows the
 * signed-in Google account photo dynamically in the same spot,
 * generic icon fallback otherwise. Pins photo/fallback/error
 * contract, fixed size (no layout shift), and CSP img-src.
 */
import { describe, it, expect } from 'vitest';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { readFileSync } from 'fs';
import { join } from 'path';
import { ProfileAvatar, HeaderProfileButton } from '../components/common/ProfileAvatar';
import { AuthContext } from '../context/AuthContext';
import { LanguageProvider } from '../context/LanguageContext';

const root = join(__dirname, '..', '..');
const read = (p: string) => readFileSync(join(root, p), 'utf8');

const GOOGLE_PHOTO = 'https://lh3.googleusercontent.com/a/placeholder-avatar=s96-c';

function renderHeader(authValue: any) {
  return renderToStaticMarkup(
    <LanguageProvider>
      <AuthContext.Provider value={authValue}>
        <HeaderProfileButton />
      </AuthContext.Provider>
    </LanguageProvider>,
  );
}

const baseAuth = {
  user: null,
  profile: null,
  isLoading: false,
  isConfigured: true,
  error: null,
  signInWithGoogle: async () => ({ success: true }),
  signInWithEmail: async () => ({ success: true }),
  signUpWithEmail: async () => ({ success: true }),
  sendPasswordReset: async () => ({ success: true }),
  signOut: async () => {},
  updateDisplayName: async () => {},
  refreshProfile: async () => {},
  clearError: () => {},
};

describe('Header avatar — Google photo in profile button', () => {
  it('renders round-cropped photo at fixed 24px when signed in with photoURL', () => {
    const html = renderHeader({
      ...baseAuth,
      user: { uid: 'u1', displayName: 'Test Scorer', email: 't@example.com', photoURL: GOOGLE_PHOTO },
    });
    expect(html).toContain('data-testid="profile-avatar-photo"');
    expect(html).toContain(GOOGLE_PHOTO);
    expect(html).toContain('w-6 h-6 rounded-full object-cover');
    expect(html).toContain('referrerPolicy="no-referrer"');
    expect(html).toContain('href="/profile"');
    // Same footprint/hit area as moon + sync neighbours.
    expect(html).toContain('min-w-[40px] sm:min-w-[44px] min-h-[40px] sm:min-h-[44px]');
    expect(html).toContain('focus-visible:ring-emerald-500/40');
    // Signed-in name in the accessible label.
    expect(html).toContain('Test Scorer');
  });

  it('profile photo wins over auth photoURL (profile hero precedence)', () => {
    const html = renderHeader({
      ...baseAuth,
      user: { uid: 'u1', displayName: 'Test Scorer', photoURL: GOOGLE_PHOTO },
      profile: { displayName: 'Test Scorer', photoURL: 'https://example.com/custom.png' },
    });
    expect(html).toContain('https://example.com/custom.png');
    expect(html).not.toContain(GOOGLE_PHOTO);
  });

  it('signed out -> generic User icon, no img', () => {
    const html = renderHeader(baseAuth);
    expect(html).not.toContain('profile-avatar-photo');
    expect(html).toContain('lucide-user');
    expect(html).toContain('href="/profile"');
  });

  it('signed in without photo -> generic User icon', () => {
    const html = renderHeader({
      ...baseAuth,
      user: { uid: 'u1', displayName: 'Test Scorer', photoURL: null },
    });
    expect(html).not.toContain('profile-avatar-photo');
    expect(html).toContain('lucide-user');
  });

  it('ProfileAvatar error fallback is wired (onError -> generic icon, no broken glyph)', () => {
    const src = read('src/components/common/ProfileAvatar.tsx');
    expect(src).toContain('onError={() => setFailedSrc(src)}');
    expect(src).toContain('failedSrc === src');
    // Blank/whitespace photoURL treated as no photo.
    const html = renderToStaticMarkup(
      <ProfileAvatar photoURL="   " fallback={<span>fallback-icon</span>} />,
    );
    expect(html).toContain('fallback-icon');
    expect(html).not.toContain('<img');
  });

  it('CSP img-src allows https (googleusercontent) in both copies', () => {
    expect(read('next.config.mjs')).toContain("img-src 'self' data: blob: https:");
    expect(read('src/app/layout.tsx')).toContain("img-src 'self' data: blob: https:");
  });

  it('desktop panel squircle uses the same avatar component', () => {
    const panel = read('src/components/navigation/ToolsAndAccountsPanel.tsx');
    expect(panel).toContain('ProfileAvatar');
    expect(panel).toContain('userPhotoURL');
  });
});
