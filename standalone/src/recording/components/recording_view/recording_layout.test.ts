// Copyright (c) 2020-present Mattermost, Inc. All Rights Reserved.
// See LICENSE.txt for license information.

import {getRecordingLayout, orderCameraTiles} from './recording_layout';

describe('getRecordingLayout', () => {
    test.each([
        {anyCameraOn: false, sharing: false, expected: 'avatars'},
        {anyCameraOn: false, sharing: true, expected: 'share'},
        {anyCameraOn: true, sharing: false, expected: 'cameras'},
        {anyCameraOn: true, sharing: true, expected: 'share-cameras'},
    ])('cameras on: $anyCameraOn, sharing: $sharing → $expected', ({anyCameraOn, sharing, expected}) => {
        expect(getRecordingLayout({anyCameraOn, sharing})).toBe(expected);
    });
});

describe('orderCameraTiles', () => {
    const names: Record<string, string> = {u1: 'carol', u2: 'alice', u3: 'bob'};
    const displayName = (userID: string) => names[userID];
    const sessions = [
        {session_id: 's1', user_id: 'u1'},
        {session_id: 's2', user_id: 'u2'},
        {session_id: 's3', user_id: 'u3'},
    ];

    test('orders by display name', () => {
        expect(orderCameraTiles(sessions, displayName).map((s) => s.session_id)).toEqual(['s2', 's3', 's1']);
    });

    test('puts the presenter first', () => {
        expect(orderCameraTiles(sessions, displayName, 's1').map((s) => s.session_id)).toEqual(['s1', 's2', 's3']);
    });

    test('leaves the input untouched', () => {
        orderCameraTiles(sessions, displayName, 's3');
        expect(sessions.map((s) => s.session_id)).toEqual(['s1', 's2', 's3']);
    });
});
