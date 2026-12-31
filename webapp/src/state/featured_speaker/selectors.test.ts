// Copyright (c) 2020-present Mattermost, Inc. All Rights Reserved.
// See LICENSE.txt for license information.

import {featuredSpeakerForCurrentCall, speakingFeaturedSpeakerForCurrentCall} from './selectors';

describe('featured speaker selectors', () => {
    const stateWith = (featuredSpeaker: Record<string, string>, speakingIDs: Record<string, Record<string, true>> = {}) => ({
        'plugins-com.mattermost.calls': {
            featuredSpeaker,
            speakingIDs,
            clientStateReducer: {channelID: 'channelA'},
        },
    } as unknown as Parameters<typeof featuredSpeakerForCurrentCall>[0]);

    test('featuredSpeakerForCurrentCall returns the current call\'s featured speaker', () => {
        expect(featuredSpeakerForCurrentCall(stateWith({channelA: 's1', channelB: 's2'}))).toBe('s1');
    });

    test('featuredSpeakerForCurrentCall is nobody when the current call has no featured speaker', () => {
        expect(featuredSpeakerForCurrentCall(stateWith({channelB: 's2'}))).toBeNull();
    });

    test.each([
        ['is speaking', {channelA: {s1: true as const}}, 's1'],
        ['is not speaking', {channelA: {s2: true as const}}, null],
    ])('speakingFeaturedSpeakerForCurrentCall names the featured speaker only while they %s', (_, speakingIDs, expected) => {
        expect(speakingFeaturedSpeakerForCurrentCall(stateWith({channelA: 's1'}, speakingIDs))).toBe(expected);
    });

    test('speakingFeaturedSpeakerForCurrentCall is nobody without a featured speaker', () => {
        expect(speakingFeaturedSpeakerForCurrentCall(stateWith({}, {channelA: {s1: true}}))).toBeNull();
    });
});
