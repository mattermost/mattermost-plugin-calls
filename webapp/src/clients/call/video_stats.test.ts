// Copyright (c) 2020-present Mattermost, Inc. All Rights Reserved.
// See LICENSE.txt for license information.

import {
    formatVideoStats,
    VIDEO_STATS_LOG_INTERVAL_MS,
    videoStatsChanged,
    videoStatsFromReport,
    VideoStatsLogTracker,
    VideoStatsSnapshot,
} from './video_stats';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const report = (...stats: any[]): RTCStatsReport => new Map(stats.map((s, i) => [s.id ?? `s${i}`, s]));

const outbound = (overrides: Record<string, unknown> = {}) => ({
    type: 'outbound-rtp',
    kind: 'video',
    rid: 'h',
    frameWidth: 1920,
    frameHeight: 1080,
    framesPerSecond: 14.6,
    qualityLimitationReason: 'none',
    ...overrides,
});

const inbound = (overrides: Record<string, unknown> = {}) => ({
    type: 'inbound-rtp',
    kind: 'video',
    frameWidth: 1280,
    frameHeight: 720,
    framesPerSecond: 29.7,
    freezeCount: 1,
    framesDropped: 4,
    ...overrides,
});

const local = (layers: VideoStatsSnapshot['layers'], limit = 'none'): VideoStatsSnapshot => ({layers, limit});

describe('videoStatsFromReport', () => {
    test('local track reports each sending layer sorted by rid, with rounded fps', () => {
        const r = report(
            outbound({rid: 'q', frameWidth: 960, frameHeight: 540, framesPerSecond: 15.2}),
            outbound(),
            {type: 'outbound-rtp', kind: 'audio', frameWidth: 1},
            {type: 'candidate-pair'},
        );

        expect(videoStatsFromReport(r, 'local')).toEqual({
            layers: [
                {rid: 'h', width: 1920, height: 1080, fps: 15},
                {rid: 'q', width: 960, height: 540, fps: 15},
            ],
            limit: 'none',
        });
    });

    test.each([
        ['inactive', {active: false}],
        ['not yet encoding', {frameWidth: undefined}],
    ])('local track leaves out a layer that is %s', (_, overrides) => {
        const r = report(outbound({rid: 'q', frameWidth: 960, frameHeight: 540}), outbound(overrides));

        expect(videoStatsFromReport(r, 'local')?.layers.map((l) => l.rid)).toEqual(['q']);
    });

    test('local track prefers a real limitation reason over none', () => {
        const r = report(outbound({rid: 'f'}), outbound({rid: 'h', qualityLimitationReason: 'bandwidth'}));

        expect(videoStatsFromReport(r, 'local')?.limit).toBe('bandwidth');
    });

    test('remote track reports the received stream with freezes and drops', () => {
        expect(videoStatsFromReport(report(inbound()), 'remote')).toEqual({
            layers: [{width: 1280, height: 720, fps: 30}],
            freezes: 1,
            dropped: 4,
        });
    });

    test('remote track with no decoded frames yet has no layers', () => {
        expect(videoStatsFromReport(report(inbound({frameWidth: undefined})), 'remote')?.layers).toEqual([]);
    });

    test.each([
        ['local', report({type: 'outbound-rtp', kind: 'audio'})],
        ['remote', report({type: 'inbound-rtp', kind: 'audio'})],
    ] as const)('%s track without a video stream returns null', (direction, r) => {
        expect(videoStatsFromReport(r, direction)).toBeNull();
    });
});

describe('videoStatsChanged', () => {
    const base = local([{rid: 'h', width: 1920, height: 1080, fps: 15}, {rid: 'q', width: 960, height: 540, fps: 15}]);

    test.each([
        ['nothing changed', base, false],
        ['fps moved by less than the threshold', local([{...base.layers[0], fps: 11}, base.layers[1]]), false],
        ['fps moved by the threshold', local([{...base.layers[0], fps: 10}, base.layers[1]]), true],
        ['a layer changed size', local([{...base.layers[0], width: 1280, height: 720}, base.layers[1]]), true],
        ['a layer stopped', local([base.layers[1]]), true],
        ['the limitation reason changed', local(base.layers, 'cpu'), true],
    ])('%s -> %s', (_, next, expected) => {
        expect(videoStatsChanged(base, next)).toBe(expected);
    });

    test('remote stream that starts decoding counts as a change', () => {
        expect(videoStatsChanged({layers: [], freezes: 0}, {layers: [{width: 640, height: 360, fps: 30}], freezes: 0})).toBe(true);
    });

    test.each([
        ['freeze count went up', 3, true],
        ['freeze count unchanged', 2, false],
    ])('remote %s -> %s', (_, freezes, expected) => {
        const layers = [{width: 1280, height: 720, fps: 30}];

        expect(videoStatsChanged({layers, freezes: 2, dropped: 0}, {layers, freezes, dropped: 50})).toBe(expected);
    });

    test.each([
        ['no frames yet', [], false],
        ['frames flowing', [{width: 640, height: 360, fps: 30}], true],
    ])('first snapshot with %s -> %s', (_, layers, expected) => {
        expect(videoStatsChanged(undefined, {layers})).toBe(expected);
    });
});

describe('formatVideoStats', () => {
    test('local snapshot packs layers into one string', () => {
        const snapshot = local([{rid: 'h', width: 1920, height: 1080, fps: 15}, {rid: 'q', width: 960, height: 540, fps: 15}], 'bandwidth');

        expect(formatVideoStats('TR_1', snapshot)).toEqual({sid: 'TR_1', layers: 'h:1920x1080@15,q:960x540@15', limit: 'bandwidth'});
    });

    test('remote snapshot carries freezes and drops', () => {
        const snapshot = {layers: [{width: 1280, height: 720, fps: 30}], freezes: 1, dropped: 4};

        expect(formatVideoStats('TR_2', snapshot)).toEqual({sid: 'TR_2', layers: '1280x720@30', freezes: 1, dropped: 4});
    });
});

describe('VideoStatsLogTracker', () => {
    const a = local([{rid: 'h', width: 1920, height: 1080, fps: 15}]);
    const b = local(a.layers, 'bandwidth');

    test('logs the first snapshot with frames, then only changes', () => {
        const tracker = new VideoStatsLogTracker();

        expect(tracker.shouldLog('t', a, 0)).toBe(true);
        expect(tracker.shouldLog('t', a, VIDEO_STATS_LOG_INTERVAL_MS)).toBe(false);
        expect(tracker.shouldLog('t', b, VIDEO_STATS_LOG_INTERVAL_MS)).toBe(true);
    });

    test('holds a change back until the interval ends, then logs it', () => {
        const tracker = new VideoStatsLogTracker();
        tracker.shouldLog('t', a, 0);

        expect(tracker.shouldLog('t', b, VIDEO_STATS_LOG_INTERVAL_MS - 1)).toBe(false);
        expect(tracker.shouldLog('t', b, VIDEO_STATS_LOG_INTERVAL_MS)).toBe(true);
    });

    test('compares against the last logged snapshot, not the last sample', () => {
        const tracker = new VideoStatsLogTracker();
        tracker.shouldLog('t', a, 0);
        tracker.shouldLog('t', b, 1);

        // b was held back, so a later return to a is not a change.
        expect(tracker.shouldLog('t', a, VIDEO_STATS_LOG_INTERVAL_MS)).toBe(false);
    });

    test('throttles each track separately', () => {
        const tracker = new VideoStatsLogTracker();
        tracker.shouldLog('t1', a, 0);

        expect(tracker.shouldLog('t2', a, 1)).toBe(true);
    });

    test('retain forgets tracks that are gone, so they log afresh', () => {
        const tracker = new VideoStatsLogTracker();
        tracker.shouldLog('gone', a, 0);
        tracker.shouldLog('kept', a, 0);

        tracker.retain(new Set(['kept']));

        expect(tracker.shouldLog('gone', a, 1)).toBe(true);
        expect(tracker.shouldLog('kept', b, 1)).toBe(false);
    });
});
