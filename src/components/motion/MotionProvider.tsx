'use client';

import React from 'react';
import { LazyMotion } from 'framer-motion';

/**
 * Offline Phase 1 (2026-12-21): LazyMotion with async domMax
 * features. The root-layout motion surfaces (page transition,
 * bottom-nav pill, sync popover, reveal/media, toast) use the
 * lightweight `m` components; the full feature bundle (layout,
 * drag, exit) loads as a separate chunk after first paint
 * instead of sitting in every route's initial JS (~132 KB).
 * Non-strict on purpose: route-level components may still use
 * full `motion` (their chunks load with their route).
 */
const loadFeatures = () =>
  import('framer-motion').then((mod) => mod.domMax);

export function MotionProvider({ children }: { children: React.ReactNode }) {
  return <LazyMotion features={loadFeatures}>{children}</LazyMotion>;
}
