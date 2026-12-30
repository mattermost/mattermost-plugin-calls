// Copyright (c) 2020-present Mattermost, Inc. All Rights Reserved.
// See LICENSE.txt for license information.

import {isSpeakingForSession, speakingIdsForCurrentCall, speakingIdsInChannel} from './selectors';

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
