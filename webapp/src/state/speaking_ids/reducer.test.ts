// Copyright (c) 2020-present Mattermost, Inc. All Rights Reserved.
// See LICENSE.txt for license information.

import {callEnded, localSessionClose, unInitialized, userLeft, userMuted} from 'src/state/session/actions';

import {sessionStartedSpeaking, sessionStoppedSpeaking} from './actions';
import {reducer} from './reducer';

describe('speakingIDs reducer', () => {
    test('starts empty', () => {
        expect(reducer(undefined, {type: 'unknown'} as never)).toEqual({});
    });

    test('records speaking sessions, per channel', () => {
        let state = reducer(undefined, sessionStartedSpeaking('channelA', 's1'));
        state = reducer(state, sessionStartedSpeaking('channelA', 's2'));
        state = reducer(state, sessionStartedSpeaking('channelB', 's3'));

        expect(state).toEqual({
            channelA: {s1: true, s2: true},
            channelB: {s3: true},
        });
    });

    test('removes a session that stops speaking', () => {
        let state = reducer(undefined, sessionStartedSpeaking('channelA', 's1'));
        state = reducer(state, sessionStartedSpeaking('channelA', 's2'));

        state = reducer(state, sessionStoppedSpeaking('channelA', 's1'));

        expect(state).toEqual({channelA: {s2: true}});
    });

    test('drops the channel once nobody in it is speaking', () => {
        let state = reducer(undefined, sessionStartedSpeaking('channelA', 's1'));
        state = reducer(state, sessionStartedSpeaking('channelB', 's2'));

        state = reducer(state, sessionStoppedSpeaking('channelA', 's1'));

        expect(state).toEqual({channelB: {s2: true}});
    });

    test.each([
        ['mutes', userMuted('channelA', 's1', 'u1')],
        ['leaves', userLeft('channelA', 's1', 'u1')],
    ])('stops a session speaking at once when it %s', (_, action) => {
        let state = reducer(undefined, sessionStartedSpeaking('channelA', 's1'));
        state = reducer(state, sessionStartedSpeaking('channelA', 's2'));

        state = reducer(state, action as never);

        expect(state).toEqual({channelA: {s2: true}});
    });

    test.each([
        ['the call ends', callEnded('channelA', 'callA')],
        ['the local session closes', localSessionClose('channelA')],
    ])('clears the channel when %s', (_, action) => {
        let state = reducer(undefined, sessionStartedSpeaking('channelA', 's1'));
        state = reducer(state, sessionStartedSpeaking('channelB', 's2'));

        state = reducer(state, action as never);

        expect(state).toEqual({channelB: {s2: true}});
    });

    test('resets on un-initialize', () => {
        const state = reducer(undefined, sessionStartedSpeaking('channelA', 's1'));

        expect(reducer(state, unInitialized())).toEqual({});
    });

    test.each([
        ['the session is already speaking', sessionStartedSpeaking('channelA', 's1')],
        ['the session is not speaking', sessionStoppedSpeaking('channelA', 's2')],
        ['a session that was not speaking mutes', userMuted('channelA', 's2', 'u2')],
        ['a session that was not speaking leaves', userLeft('channelA', 's2', 'u2')],
        ['nobody in the channel is speaking', sessionStoppedSpeaking('channelB', 's1')],
        ['the call ends in another channel', callEnded('channelB', 'callB')],
        ['the local session closes in another channel', localSessionClose('channelB')],
    ])('returns the same state when %s', (_, action) => {
        const state = reducer(undefined, sessionStartedSpeaking('channelA', 's1'));

        expect(reducer(state, action as never)).toBe(state);
    });
});
