// Copyright (c) 2020-present Mattermost, Inc. All Rights Reserved.
// See LICENSE.txt for license information.

import {UserSessionState} from '@mattermost/calls-common/lib/types';

import {sessionsReceived, userJoined} from './actions';
import {reducer} from './reducer';

const session = (overrides: Partial<UserSessionState>): UserSessionState => ({
    session_id: 's1',
    user_id: 'u1',
    unmuted: false,
    raised_hand: 0,
    ...overrides,
});

describe('session reducer', () => {
    test('adds a joining session muted, with no hand raised and no speaking flag, since speaking lives in its own slice', () => {
        const state = reducer({}, userJoined('channel', 's1', 'u1', 'me'));

        expect(state.channel.s1).toStrictEqual({session_id: 's1', user_id: 'u1', unmuted: false, raised_hand: 0});
    });

    test('stores received sessions when the channel has none yet', () => {
        const received = {s1: session({session_id: 's1', unmuted: true})};

        const state = reducer({}, sessionsReceived('channel', received));

        expect(state.channel).toBe(received);
    });

    test('keeps the live mute and raised hand when the server sends sessions again', () => {
        const current = session({session_id: 's1', unmuted: true, raised_hand: 5});
        const received = session({session_id: 's1', unmuted: false, raised_hand: 0});

        const state = reducer(
            {channel: {s1: current}},
            sessionsReceived('channel', {s1: received}),
        );

        expect(state.channel.s1).toEqual({...received, unmuted: true, raised_hand: 5});
    });

    test('uses the server values for a session that is new to the store', () => {
        const received = session({session_id: 's2', user_id: 'u2'});

        const state = reducer(
            {channel: {s1: session({session_id: 's1', unmuted: true})}},
            sessionsReceived('channel', {s1: session({session_id: 's1'}), s2: received}),
        );

        expect(state.channel.s2).toBe(received);
    });

    test('drops a session the server no longer reports', () => {
        const state = reducer(
            {channel: {s1: session({session_id: 's1', unmuted: true}), s2: session({session_id: 's2'})}},
            sessionsReceived('channel', {s1: session({session_id: 's1'})}),
        );

        expect(state.channel.s2).toBeUndefined();
    });
});
