// Copyright (c) 2020-present Mattermost, Inc. All Rights Reserved.
// See LICENSE.txt for license information.

import {Reaction} from '@mattermost/calls-common/lib/types';
import {act, render, screen, waitFor} from '@testing-library/react';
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

    const renderBurst = (reactions: Record<string, Reaction | undefined>, stageHeight?: number) => {
        const initial = buildState(reactions);
        store = createStore((state = initial, action: {type: string; state?: typeof initial}) => action.state ?? state);
        render(
            <Provider store={store}>
                <LazyMotion features={domAnimation}>
                    <ReactionBurst
                        sessionIDs={['other', 'self']}
                        stageHeight={stageHeight}
                    />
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
        // A Motion frame still queued on the fake clock would stall Motion for the rest of the file.
        act(() => {
            jest.runOnlyPendingTimers();
        });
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

    test.each([
        ['a fixed distance before the stage is measured', undefined, 'translateY(-300px)'],
        ['most of the way up a measured stage', 1000, 'translateY(-600px)'],
    ])('floats the emoji %s', async (_, stageHeight, transform) => {
        // Motion applies the end state on a real animation frame, which fake timers don't drive.
        jest.useRealTimers();
        renderBurst({other: undefined, self: undefined}, stageHeight);

        react({other: reaction('other', 1), self: undefined});

        const particles = Array.from(screen.getByTestId('calls-reaction-burst').children) as HTMLElement[];
        expect(particles).toHaveLength(BURST_PARTICLES);
        await waitFor(() => particles.forEach((particle) => expect(particle.style.transform).toContain(transform)));
    });

    test('shows nothing when reduced motion is preferred', () => {
        window.matchMedia = jest.fn((query: string) => ({matches: query === '(prefers-reduced-motion: reduce)'})) as unknown as typeof window.matchMedia;
        renderBurst({other: undefined, self: undefined});

        react({other: reaction('other', 1), self: undefined});

        expect(screen.queryByTestId('calls-reaction-burst')).not.toBeInTheDocument();
    });
});
