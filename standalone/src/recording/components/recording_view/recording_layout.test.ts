// Copyright (c) 2020-present Mattermost, Inc. All Rights Reserved.
// See LICENSE.txt for license information.

import {
    getRecordingLayout,
    orderRecordingSessions,
    pickRecordingTiles,
    RECORDING_STRIP_VIDEO_TILES,
    recordingGridSize,
} from './recording_layout';

describe('getRecordingLayout', () => {
    test.each([
        {anyCameraOn: false, sharing: false, participantCount: 2, expected: 'avatars'},
        {anyCameraOn: false, sharing: false, participantCount: 12, expected: 'avatars'},
        {anyCameraOn: false, sharing: true, participantCount: 12, expected: 'share'},
        {anyCameraOn: true, sharing: false, participantCount: 1, expected: 'cameras'},
        {anyCameraOn: true, sharing: false, participantCount: 4, expected: 'cameras'},
        {anyCameraOn: true, sharing: false, participantCount: 5, expected: 'speaker'},
        {anyCameraOn: true, sharing: false, participantCount: 12, expected: 'speaker'},
        {anyCameraOn: true, sharing: true, participantCount: 2, expected: 'share-cameras'},
        {anyCameraOn: true, sharing: true, participantCount: 12, expected: 'share-cameras'},
    ])('cameras on: $anyCameraOn, sharing: $sharing, $participantCount people → $expected', ({anyCameraOn, sharing, participantCount, expected}) => {
        expect(getRecordingLayout({anyCameraOn, sharing, participantCount})).toBe(expected);
    });
});

describe('orderRecordingSessions', () => {
    const sessions = [
        {session_id: 's1', user_id: 'u1'},
        {session_id: 's2', user_id: 'u2'},
        {session_id: 's3', user_id: 'u3'},
    ];

    test('keeps join order', () => {
        expect(orderRecordingSessions(sessions).map((s) => s.session_id)).toEqual(['s1', 's2', 's3']);
    });

    test('puts the presenter first', () => {
        expect(orderRecordingSessions(sessions, 's3').map((s) => s.session_id)).toEqual(['s3', 's1', 's2']);
    });

    test('leaves the input untouched', () => {
        orderRecordingSessions(sessions, 's3');
        expect(sessions.map((s) => s.session_id)).toEqual(['s1', 's2', 's3']);
    });
});

describe('pickRecordingTiles', () => {
    const sessions = (count: number) => Array.from({length: count}, (_, i) => ({session_id: `s${i}`, user_id: `u${i}`}));
    const ids = (picked: {sessions: Array<{session_id: string}>}) => picked.sessions.map((s) => s.session_id);
    const camerasOn = (...on: string[]) => (sessionID: string) => on.includes(sessionID);

    test('shows everyone who fits, with no overflow tile', () => {
        const picked = pickRecordingTiles(sessions(4), {isCameraOn: camerasOn()}, RECORDING_STRIP_VIDEO_TILES);

        expect(RECORDING_STRIP_VIDEO_TILES).toBe(4);
        expect(ids(picked)).toEqual(['s0', 's1', 's2', 's3']);
        expect(picked.hiddenCount).toBe(0);
    });

    test('shows 4 people and counts the rest once a fifth is in the call', () => {
        const picked = pickRecordingTiles(sessions(5), {isCameraOn: camerasOn()}, RECORDING_STRIP_VIDEO_TILES);

        expect(ids(picked)).toEqual(['s0', 's1', 's2', 's3']);
        expect(picked.hiddenCount).toBe(1);
    });

    test('prefers people with their camera on, and keeps join order on screen', () => {
        const picked = pickRecordingTiles(sessions(20), {isCameraOn: camerasOn('s15', 's3', 's18')}, RECORDING_STRIP_VIDEO_TILES);

        expect(ids(picked)).toEqual(['s0', 's3', 's15', 's18']);
        expect(picked.hiddenCount).toBe(16);
    });

    test('keeps the presenter, camera or not', () => {
        const picked = pickRecordingTiles(sessions(12), {isCameraOn: camerasOn('s5'), presenterSessionID: 's0'}, RECORDING_STRIP_VIDEO_TILES);

        expect(ids(picked)[0]).toBe('s0');
        expect(ids(picked)).toContain('s5');
    });

    test('brings in the speaker in place of the last picked person, at their join position', () => {
        const picked = pickRecordingTiles(sessions(12), {isCameraOn: camerasOn(), speakerSessionID: 's10'}, RECORDING_STRIP_VIDEO_TILES);

        expect(ids(picked)).toEqual(['s0', 's1', 's2', 's10']);
        expect(picked.hiddenCount).toBe(8);
    });

    test('changes nothing when the speaker is already shown', () => {
        const picked = pickRecordingTiles(sessions(12), {isCameraOn: camerasOn(), speakerSessionID: 's2'}, RECORDING_STRIP_VIDEO_TILES);

        expect(ids(picked)).toEqual(['s0', 's1', 's2', 's3']);
    });
});

describe('recordingGridSize', () => {
    test.each([
        [1, {columns: 2, rows: 1}],
        [2, {columns: 2, rows: 1}],
        [3, {columns: 2, rows: 2}],
        [4, {columns: 2, rows: 2}],
    ])('%i tiles → %o', (count, expected) => {
        expect(recordingGridSize(count)).toEqual(expected);
    });
});
