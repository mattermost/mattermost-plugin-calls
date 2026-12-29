// Copyright (c) 2020-present Mattermost, Inc. All Rights Reserved.
// See LICENSE.txt for license information.

import {SPEAKING_START_DELAY_MS, SPEAKING_STOP_HOLD_MS, trackSpeaking} from './track_speaking';

describe('trackSpeaking', () => {
    let onStart: jest.Mock;
    let onStop: jest.Mock;
    let muted: Set<string>;

    const track = (options: {startDelayMs?: number; stopHoldMs?: number} = {}) => trackSpeaking({
        isMuted: (sessionID) => muted.has(sessionID),
        onStart,
        onStop,
        ...options,
    });

    beforeEach(() => {
        jest.useFakeTimers();
        onStart = jest.fn();
        onStop = jest.fn();
        muted = new Set();
    });

    afterEach(() => {
        jest.useRealTimers();
    });

    test('starts at once and holds for a second by default', () => {
        expect(SPEAKING_START_DELAY_MS).toBe(0);
        expect(SPEAKING_STOP_HOLD_MS).toBe(1000);
    });

    test('starts a session speaking as soon as LiveKit hears it', () => {
        const tracker = track();

        tracker.heard(['a']);

        expect(onStart.mock.calls).toEqual([['a']]);
    });

    test('starts each session once while LiveKit keeps hearing it', () => {
        const tracker = track();

        tracker.heard(['a']);
        tracker.heard(['a', 'b']);
        tracker.heard(['b', 'a']);

        expect(onStart.mock.calls).toEqual([['a'], ['b']]);
    });

    test('keeps a session speaking while LiveKit keeps hearing it', () => {
        const tracker = track();

        tracker.heard(['a']);
        jest.advanceTimersByTime(SPEAKING_STOP_HOLD_MS * 5);

        expect(onStop).not.toHaveBeenCalled();
    });

    test('stops a session once it has been quiet for the hold', () => {
        const tracker = track();
        tracker.heard(['a', 'b']);

        tracker.heard(['b']);
        jest.advanceTimersByTime(SPEAKING_STOP_HOLD_MS - 1);
        expect(onStop).not.toHaveBeenCalled();

        jest.advanceTimersByTime(1);
        expect(onStop.mock.calls).toEqual([['a']]);
    });

    test('keeps a session speaking through a pause shorter than the hold', () => {
        const tracker = track();
        tracker.heard(['a']);

        tracker.heard([]);
        jest.advanceTimersByTime(SPEAKING_STOP_HOLD_MS - 1);
        tracker.heard(['a']);
        jest.advanceTimersByTime(SPEAKING_STOP_HOLD_MS);

        expect(onStop).not.toHaveBeenCalled();
        expect(onStart).toHaveBeenCalledTimes(1);
    });

    test('measures the hold from the last time LiveKit heard the session', () => {
        const tracker = track();
        tracker.heard(['a']);
        tracker.heard([]);
        jest.advanceTimersByTime(600);
        tracker.heard(['a']);

        tracker.heard([]);
        jest.advanceTimersByTime(SPEAKING_STOP_HOLD_MS - 1);
        expect(onStop).not.toHaveBeenCalled();

        jest.advanceTimersByTime(1);
        expect(onStop.mock.calls).toEqual([['a']]);
    });

    test('never starts a muted session', () => {
        muted.add('a');
        const tracker = track();

        tracker.heard(['a', 'b']);

        expect(onStart.mock.calls).toEqual([['b']]);
    });

    test('forgets a session that muted or left without stopping it again, and does not restart it while muted', () => {
        const tracker = track();
        tracker.heard(['a']);

        muted.add('a');
        tracker.forget('a');
        tracker.heard(['a']);
        tracker.heard([]);
        jest.advanceTimersByTime(SPEAKING_STOP_HOLD_MS);

        expect(onStart).toHaveBeenCalledTimes(1);
        expect(onStop).not.toHaveBeenCalled();
    });

    test('starts a forgotten session again once LiveKit hears it unmuted', () => {
        const tracker = track();
        tracker.heard(['a']);
        tracker.forget('a');

        tracker.heard(['a']);

        expect(onStart.mock.calls).toEqual([['a'], ['a']]);
    });

    test('waits out a start delay before starting a session', () => {
        const tracker = track({startDelayMs: 300});

        tracker.heard(['a']);
        jest.advanceTimersByTime(299);
        expect(onStart).not.toHaveBeenCalled();

        jest.advanceTimersByTime(1);
        expect(onStart.mock.calls).toEqual([['a']]);
    });

    test('does not start a session that LiveKit stops hearing within the start delay', () => {
        const tracker = track({startDelayMs: 300});

        tracker.heard(['a']);
        tracker.heard([]);
        jest.advanceTimersByTime(300);

        expect(onStart).not.toHaveBeenCalled();
    });

    test('does nothing after it is stopped', () => {
        const tracker = track({startDelayMs: 300});
        tracker.heard(['a']);
        jest.advanceTimersByTime(300);
        tracker.heard(['b']);

        tracker.stop();
        tracker.heard(['c']);
        jest.advanceTimersByTime(SPEAKING_STOP_HOLD_MS);

        expect(onStart.mock.calls).toEqual([['a']]);
        expect(onStop).not.toHaveBeenCalled();
    });
});
