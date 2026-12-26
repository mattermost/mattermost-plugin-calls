// Copyright (c) 2020-present Mattermost, Inc. All Rights Reserved.
// See LICENSE.txt for license information.

import {callEnded, localSessionClose, unInitialized, userLeft, userMuted} from 'src/state/session/actions';

import {sessionStartedSpeaking, sessionStoppedSpeaking} from './actions';
import {reducer} from './reducer';
import {isSpeakingForSession, speakingIdsForCurrentCall, speakingIdsInChannel} from './selectors';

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

describe('speaking selectors', () => {
    const stateWith = (speakingIDs: Record<string, Record<string, true>>, channelID: string) => ({
        'plugins-com.mattermost.calls': {
            speakingIDs,
            clientStateReducer: {channelID},
        },
    } as unknown as Parameters<typeof speakingIdsForCurrentCall>[0]);

    const speakingIDs = {
        channelA: {s1: true},
        channelB: {s2: true},
    } as const;

    test('speakingIdsForCurrentCall returns the sessions speaking in the current call', () => {
        expect(speakingIdsForCurrentCall(stateWith(speakingIDs, 'channelA'))).toEqual({s1: true});
    });

    test('speakingIdsForCurrentCall is empty when nobody in the current call is speaking', () => {
        expect(speakingIdsForCurrentCall(stateWith(speakingIDs, 'channelC'))).toEqual({});
    });

    test('speakingIdsInChannel lists the sessions speaking in a channel, the longest speaking first', () => {
        const state = stateWith({channelA: {s2: true, s1: true}}, 'channelB');

        expect(speakingIdsInChannel(state, 'channelA')).toEqual(['s2', 's1']);
        expect(speakingIdsInChannel(state, 'channelB')).toEqual([]);
    });

    test.each([
        ['s1', true],
        ['s2', false],
        ['s3', false],
    ])('isSpeakingForSession(%s) is %s in the current call', (sessionID, expected) => {
        expect(isSpeakingForSession(stateWith(speakingIDs, 'channelA'), sessionID)).toBe(expected);
    });
});
