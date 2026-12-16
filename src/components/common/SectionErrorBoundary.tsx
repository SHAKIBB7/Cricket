'use client';

/**
 * Production Readiness 2026-12-16 (C): a section-scoped error
 * boundary. Home's live sections render PUBLIC documents other
 * scorers published; even with deep normalization, a render
 * throw there must degrade to "section absent", never blank the
 * whole Home page. The error is captured to the local ring
 * buffer (reportError) so it stays diagnosable on-device.
 */
import React from 'react';
import { reportError } from '@/lib/errorReporter';

interface Props {
  /** Tag for the error log, e.g. 'home-live-now'. */
  source: string;
  children: React.ReactNode;
}

interface State {
  failed: boolean;
}

export class SectionErrorBoundary extends React.Component<Props, State> {
  state: State = { failed: false };

  static getDerivedStateFromError(): State {
    return { failed: true };
  }

  componentDidCatch(error: Error): void {
    reportError(error, `section:${this.props.source}`);
  }

  render(): React.ReactNode {
    if (this.state.failed) return null;
    return this.props.children;
  }
}
