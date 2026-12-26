// Copyright (c) 2020-present Mattermost, Inc. All Rights Reserved.
// See LICENSE.txt for license information.

import {callEnded, localSessionClose, unInitialized} from 'src/state/session/actions';

import {featuredSpeakerChanged} from './actions';
import {reducer} from './reducer';
import {featuredSpeakerForCurrentCall, speakingFeaturedSpeakerForCurrentCall} from './selectors';

describe('featuredSpeaker reducer', () => {
    test('starts empty', () => {
        expect(reducer(undefined, {type: 'unknown'} as never)).toEqual({});
    });

    test('keeps one featured speaker per channel', () => {
        let state = reducer(undefined, featuredSpeakerChanged('channelA', 's1'));
        state = reducer(state, featuredSpeakerChanged('channelA', 's2'));
        state = reducer(state, featuredSpeakerChanged('channelB', 's3'));

        expect(state).toEqual({channelA: 's2', channelB: 's3'});
    });

    test('drops the channel when nobody is featured', () => {
        let state = reducer(undefined, featuredSpeakerChanged('channelA', 's1'));
        state = reducer(state, featuredSpeakerChanged('channelB', 's2'));

        state = reducer(state, featuredSpeakerChanged('channelA', null));

        expect(state).toEqual({channelB: 's2'});
    });

    test.each([
        ['the call ends', callEnded('channelA', 'callA')],
        ['the local session closes', localSessionClose('channelA')],
    ])('clears the channel when %s', (_, action) => {
        let state = reducer(undefined, featuredSpeakerChanged('channelA', 's1'));
        state = reducer(state, featuredSpeakerChanged('channelB', 's2'));

        state = reducer(state, action as never);

        expect(state).toEqual({channelB: 's2'});
    });

    test('resets on un-initialize', () => {
        const state = reducer(undefined, featuredSpeakerChanged('channelA', 's1'));

        expect(reducer(state, unInitialized())).toEqual({});
    });

    test.each([
        ['the same session is featured again', featuredSpeakerChanged('channelA', 's1')],
        ['nobody is featured in a channel without a featured speaker', featuredSpeakerChanged('channelB', null)],
        ['the call ends in another channel', callEnded('channelB', 'callB')],
        ['the local session closes in another channel', localSessionClose('channelB')],
    ])('returns the same state when %s', (_, action) => {
        const state = reducer(undefined, featuredSpeakerChanged('channelA', 's1'));

        expect(reducer(state, action as never)).toBe(state);
    });
});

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
