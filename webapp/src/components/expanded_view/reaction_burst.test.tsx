// Copyright (c) 2020-present Mattermost, Inc. All Rights Reserved.
// See LICENSE.txt for license information.

import {Reaction} from '@mattermost/calls-common/lib/types';
import {act, render, screen} from '@testing-library/react';
import {domAnimation, LazyMotion, MotionGlobalConfig} from 'motion/react';
import React from 'react';
import {Provider} from 'react-redux';
import {createStore} from 'redux';

import ReactionBurst, {BURST_MS, BURST_PARTICLES} from './reaction_burst';

const CHANNEL_ID = 'channel-id';

const reaction = (sessionID: string, timestamp: number): Reaction => ({
    user_id: `user-${sessionID}`,
    session_id: sessionID,
    timestamp,
    displayName: sessionID,
    emoji: {name: 'smile', unified: '1F604'},
});

const buildState = (reactions: Record<string, Reaction | undefined>) => ({
    entities: {users: {currentUserId: 'user-self', profiles: {}}},
    'plugins-com.mattermost.calls': {
        clientStateReducer: {channelID: CHANNEL_ID},
        sessions: {[CHANNEL_ID]: Object.fromEntries(Object.entries(reactions).map(([id, r]) => [id, {session_id: id, user_id: `user-${id}`, unmuted: false, raised_hand: 0, reaction: r}]))},
    },
});

describe('ReactionBurst', () => {
    let store: ReturnType<typeof createStore>;
    const matchMedia = window.matchMedia;

    const renderBurst = (reactions: Record<string, Reaction | undefined>) => {
        const initial = buildState(reactions);
        store = createStore((state = initial, action: {type: string; state?: typeof initial}) => action.state ?? state);
        render(
            <Provider store={store}>
                <LazyMotion features={domAnimation}>
                    <ReactionBurst sessionIDs={['other', 'self']}/>
                </LazyMotion>
            </Provider>,
        );
    };

    const react = (reactions: Record<string, Reaction | undefined>) => act(() => {
        store.dispatch({type: 'SET', state: buildState(reactions)});
    });

    const emojis = () => screen.queryAllByTitle('smile');

    beforeAll(() => {
        MotionGlobalConfig.skipAnimations = true;
    });

    afterAll(() => {
        MotionGlobalConfig.skipAnimations = false;
    });

    beforeEach(() => {
        jest.useFakeTimers();
    });

    afterEach(() => {
        jest.useRealTimers();
        window.matchMedia = matchMedia;
    });

    test('does not replay a reaction that was there before it mounted', () => {
        renderBurst({other: reaction('other', 1), self: undefined});

        expect(screen.queryByTestId('calls-reaction-burst')).not.toBeInTheDocument();
    });

    test('floats the emoji of a new reaction across the stage, then clears it', () => {
        renderBurst({other: undefined, self: undefined});

        react({other: reaction('other', 1), self: undefined});

        expect(screen.getByTestId('calls-reaction-burst')).toHaveAttribute('aria-hidden', 'true');
        expect(emojis()).toHaveLength(BURST_PARTICLES);

        act(() => {
            jest.advanceTimersByTime(BURST_MS + 300);
        });
        expect(screen.queryByTestId('calls-reaction-burst')).not.toBeInTheDocument();
    });

    test('bursts again for each new reaction, from anyone on the stage', () => {
        renderBurst({other: undefined, self: undefined});

        react({other: reaction('other', 1), self: undefined});
        react({other: reaction('other', 1), self: reaction('self', 2)});

        expect(emojis()).toHaveLength(BURST_PARTICLES * 2);
    });

    test('shows nothing when reduced motion is preferred', () => {
        window.matchMedia = jest.fn((query: string) => ({matches: query === '(prefers-reduced-motion: reduce)'})) as unknown as typeof window.matchMedia;
        renderBurst({other: undefined, self: undefined});

        react({other: reaction('other', 1), self: undefined});

        expect(screen.queryByTestId('calls-reaction-burst')).not.toBeInTheDocument();
    });
});
