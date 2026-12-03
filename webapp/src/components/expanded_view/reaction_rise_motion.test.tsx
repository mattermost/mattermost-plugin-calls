// Copyright (c) 2020-present Mattermost, Inc. All Rights Reserved.
// See LICENSE.txt for license information.

import {Reaction} from '@mattermost/calls-common/lib/types';
import {act, render, screen, waitFor} from '@testing-library/react';
import {domAnimation, LazyMotion, MotionGlobalConfig} from 'motion/react';
import React from 'react';
import {Provider} from 'react-redux';
import {createStore} from 'redux';

import ReactionRiseMotion, {REACTION_BUTTON_ID, RISE_MS, RISE_RATIO} from './reaction_rise_motion';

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
    'plugins-com.mattermost.calls_v2': {
        clientStateReducer: {channelID: CHANNEL_ID},
        sessions: {[CHANNEL_ID]: Object.fromEntries(Object.entries(reactions).map(([id, r]) => [id, {session_id: id, user_id: `user-${id}`, unmuted: false, raised_hand: 0, reaction: r}]))},
    },
});

describe('ReactionRiseMotion', () => {
    let store: ReturnType<typeof createStore>;
    const matchMedia = window.matchMedia;

    const renderRise = (reactions: Record<string, Reaction | undefined>) => {
        const initial = buildState(reactions);
        store = createStore((state = initial, action: {type: string; state?: typeof initial}) => action.state ?? state);
        render(
            <Provider store={store}>
                <LazyMotion features={domAnimation}>
                    <ReactionRiseMotion sessionIDs={['other', 'self']}/>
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
        document.getElementById(REACTION_BUTTON_ID)?.remove();
        jest.restoreAllMocks();

        // A Motion frame still queued on the fake clock would stall Motion for the rest of the file.
        act(() => {
            jest.runOnlyPendingTimers();
        });
        jest.useRealTimers();
        window.matchMedia = matchMedia;
    });

    test('does not replay a reaction that was there before it mounted', () => {
        renderRise({other: reaction('other', 1), self: undefined});

        expect(screen.queryByTestId('calls-reaction-rise-motion')).not.toBeInTheDocument();
    });

    test('floats the emoji of a new reaction up from the reactions button, then clears it', () => {
        renderRise({other: undefined, self: undefined});

        react({other: reaction('other', 1), self: undefined});

        expect(screen.getByTestId('calls-reaction-rise-motion')).toHaveAttribute('aria-hidden', 'true');
        expect(emojis()).toHaveLength(1);

        act(() => {
            jest.advanceTimersByTime(RISE_MS + 300);
        });
        expect(screen.queryByTestId('calls-reaction-rise-motion')).not.toBeInTheDocument();
    });

    test('floats one emoji for each new reaction, from anyone given', () => {
        renderRise({other: undefined, self: undefined});

        react({other: reaction('other', 1), self: undefined});
        react({other: reaction('other', 1), self: reaction('self', 2)});

        expect(emojis()).toHaveLength(2);
    });

    test('rises and grows to full size', async () => {
        // Motion applies the end state on a real animation frame, which fake timers don't drive.
        jest.useRealTimers();
        renderRise({other: undefined, self: undefined});

        react({other: reaction('other', 1), self: undefined});

        const [emoji] = Array.from(screen.getByTestId('calls-reaction-rise-motion').children) as HTMLElement[];
        await waitFor(() => expect(emoji.style.transform).toContain(`translateY(-${window.innerHeight * RISE_RATIO}px)`));
        expect(emoji.style.transform).not.toContain('scale(0.');
    });

    describe('starting point', () => {
        const box = (left: number, width: number) => ({left, width, top: 0, height: 40, right: left + width, bottom: 40, x: left, y: 0, toJSON: () => ({})}) as DOMRect;

        // The motion spans the window from x=100 to x=1100.
        const mockStageAt = (left: number, width: number) => {
            jest.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function(this: HTMLElement) {
                return this.id === REACTION_BUTTON_ID ? box(500, 40) : box(left, width);
            });
        };

        const emojiLefts = () => Array.from(screen.getByTestId('calls-reaction-rise-motion').children).map((el) => (el as HTMLElement).style.left);

        test('starts every emoji above the reactions button', () => {
            const button = document.createElement('button');
            button.id = REACTION_BUTTON_ID;
            document.body.appendChild(button);
            mockStageAt(100, 1000);
            renderRise({other: undefined, self: undefined});

            react({other: reaction('other', 1), self: undefined});

            // The button's centre is at x=520, 420px into the motion; the 56px emoji is centred on it.
            expect(emojiLefts()).toEqual(['392px']);
        });

        test('starts from the middle when there is no reactions button', () => {
            mockStageAt(100, 1000);
            renderRise({other: undefined, self: undefined});

            react({other: reaction('other', 1), self: undefined});

            expect(emojiLefts()).toEqual(['472px']);
        });
    });

    test('shows nothing when reduced motion is preferred', () => {
        window.matchMedia = jest.fn((query: string) => ({matches: query === '(prefers-reduced-motion: reduce)'})) as unknown as typeof window.matchMedia;
        renderRise({other: undefined, self: undefined});

        react({other: reaction('other', 1), self: undefined});

        expect(screen.queryByTestId('calls-reaction-rise-motion')).not.toBeInTheDocument();
    });
});
