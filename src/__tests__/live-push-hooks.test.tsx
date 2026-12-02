// @vitest-environment jsdom
/**
 * Bug Hunt 4 fix wave C (2026-12-02) — livePushHooks regressions:
 *  - C-LOW-2: two Follow toggles issued from the same render (one
 *    React batch) must BOTH land in the followed-teams state; the
 *    old render-captured computation let the second setState
 *    overwrite the first.
 *  - C-LOW-3: the match bell's subscribed / busy / denied state
 *    must reset when the page moves to another match, and a late
 *    async resolution belonging to the previous match (topic
 *    lookup or an in-flight toggle) must not flip the new match's
 *    state.
 */
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  useFollowedTeams,
  useMatchNotify,
  type FollowedTeamsState,
  type MatchNotifyState,
} from '@/infrastructure/live/livePushHooks';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

const svc = vi.hoisted(() => ({
  currentPushSupport: vi.fn(),
  getOwnTopics: vi.fn(),
  addTopics: vi.fn(),
  removeTopics: vi.fn(),
  setTeamFollowed: vi.fn(),
  readFollowedTeams: vi.fn(),
}));

vi.mock('@/infrastructure/live/LivePushService', () => ({
  currentPushSupport: svc.currentPushSupport,
  getOwnTopics: svc.getOwnTopics,
  addTopics: svc.addTopics,
  removeTopics: svc.removeTopics,
  setTeamFollowed: svc.setTeamFollowed,
  readFollowedTeams: svc.readFollowedTeams,
  matchTopic: (id: string) => `match:${id}`,
  teamTopic: (name: string) => `team:${name}`,
}));

interface Deferred<T> {
  promise: Promise<T>;
  resolve: (value: T) => void;
}

function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

/** Every getOwnTopics() call parks a deferred here, in call order. */
let topicRequests: Deferred<string[]>[] = [];

function FollowHarness({ sink }: { sink: { current: FollowedTeamsState | null } }) {
  sink.current = useFollowedTeams();
  return null;
}

function NotifyHarness({
  matchId,
  sink,
}: {
  matchId: string | null;
  sink: { current: MatchNotifyState | null };
}) {
  sink.current = useMatchNotify(matchId);
  return null;
}

describe('livePushHooks — Bug Hunt 4 fix wave C', () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    topicRequests = [];
    svc.currentPushSupport.mockReset().mockReturnValue('supported');
    svc.getOwnTopics.mockReset().mockImplementation(() => {
      const d = deferred<string[]>();
      topicRequests.push(d);
      return d.promise;
    });
    svc.addTopics.mockReset().mockResolvedValue('ok');
    svc.removeTopics.mockReset().mockResolvedValue(undefined);
    svc.setTeamFollowed.mockReset().mockResolvedValue(undefined);
    svc.readFollowedTeams.mockReset().mockReturnValue([]);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  it('C-LOW-2: two follow toggles from the same render both land; untoggle is symmetric', () => {
    const sink: { current: FollowedTeamsState | null } = { current: null };
    act(() => {
      root.render(<FollowHarness sink={sink} />);
    });

    // Both toggles are issued from the SAME render inside one
    // batch — the exact interleaving that used to lose TEAM A.
    act(() => {
      sink.current!.toggleFollow('TEAM A');
      sink.current!.toggleFollow('TEAM B');
    });
    expect(sink.current!.followedTeams).toHaveLength(2);
    expect(sink.current!.followedTeams).toEqual(expect.arrayContaining(['TEAM A', 'TEAM B']));
    expect(svc.setTeamFollowed).toHaveBeenCalledWith('TEAM A', true);
    expect(svc.setTeamFollowed).toHaveBeenCalledWith('TEAM B', true);

    act(() => {
      sink.current!.toggleFollow('TEAM A');
    });
    expect(sink.current!.followedTeams).toEqual(['TEAM B']);
    expect(svc.setTeamFollowed).toHaveBeenCalledWith('TEAM A', false);
  });

  it('C-LOW-3: switching matches resets the bell while the new lookup is in flight', async () => {
    const sink: { current: MatchNotifyState | null } = { current: null };
    act(() => {
      root.render(<NotifyHarness matchId="m-A" sink={sink} />);
    });
    expect(topicRequests).toHaveLength(1);
    await act(async () => {
      topicRequests[0].resolve(['match:m-A']);
    });
    expect(sink.current!.subscribed).toBe(true);

    // Move to match B; B's lookup stays pending. The bell must
    // already read as B's own state — not A's subscription.
    act(() => {
      root.render(<NotifyHarness matchId="m-B" sink={sink} />);
    });
    expect(topicRequests).toHaveLength(2);
    expect(sink.current!.subscribed).toBe(false);
    expect(sink.current!.busy).toBe(false);
    expect(sink.current!.permissionDenied).toBe(false);

    await act(async () => {
      topicRequests[1].resolve([]);
    });
    expect(sink.current!.subscribed).toBe(false);
  });

  it('C-LOW-3: a late topic lookup from the previous match cannot flip the new match', async () => {
    const sink: { current: MatchNotifyState | null } = { current: null };
    act(() => {
      root.render(<NotifyHarness matchId="m-A" sink={sink} />);
    });
    // Switch to B BEFORE A's lookup resolves.
    act(() => {
      root.render(<NotifyHarness matchId="m-B" sink={sink} />);
    });
    expect(topicRequests).toHaveLength(2);

    await act(async () => {
      topicRequests[0].resolve(['match:m-A']);
    });
    expect(sink.current!.subscribed).toBe(false);

    await act(async () => {
      topicRequests[1].resolve(['match:m-B']);
    });
    expect(sink.current!.subscribed).toBe(true);
  });

  it('C-LOW-3: an in-flight toggle from the previous match cannot land on the new match', async () => {
    const sink: { current: MatchNotifyState | null } = { current: null };
    const addRequest = deferred<'ok'>();
    svc.addTopics.mockReset().mockImplementation(() => addRequest.promise);

    act(() => {
      root.render(<NotifyHarness matchId="m-A" sink={sink} />);
    });
    await act(async () => {
      topicRequests[0].resolve([]);
    });
    expect(sink.current!.subscribed).toBe(false);

    // Start subscribing on A; the addTopics call stays in flight.
    act(() => {
      sink.current!.toggle();
    });
    expect(sink.current!.busy).toBe(true);
    expect(svc.addTopics).toHaveBeenCalledWith(['match:m-A']);

    // The page moves to B mid-toggle: busy resets with the match.
    act(() => {
      root.render(<NotifyHarness matchId="m-B" sink={sink} />);
    });
    expect(sink.current!.busy).toBe(false);
    expect(sink.current!.subscribed).toBe(false);

    // A's subscribe resolves late — B's bell must not light up.
    await act(async () => {
      addRequest.resolve('ok');
    });
    expect(sink.current!.subscribed).toBe(false);
    expect(sink.current!.busy).toBe(false);
  });
});
