// Copyright (c) 2020-present Mattermost, Inc. All Rights Reserved.
// See LICENSE.txt for license information.

import {act, render, screen, waitFor} from '@testing-library/react';
import {MotionGlobalConfig} from 'motion/react';
import React from 'react';
import {CALL_EVENT} from 'src/clients/call/constants';
import {FakeCallClient, installFakeCallClient} from 'src/test_utils/fake_call_client';

import SpeakingWave from './speaking_wave';

describe('SpeakingWave', () => {
    let client: FakeCallClient;
    let skipAnimations: boolean | undefined;

    beforeEach(() => {
        skipAnimations = MotionGlobalConfig.skipAnimations;
        MotionGlobalConfig.skipAnimations = true;
        client = installFakeCallClient();
    });

    afterEach(() => {
        MotionGlobalConfig.skipAnimations = skipAnimations;
        window.callsClient = undefined;
    });

    const barHeights = () => Array.from(screen.getByTestId('video-tile-speaking').children)
        .map((el) => parseFloat((el as HTMLElement).style.height));

    // The bars follow the level through springs, which only move while animations run.
    test('renders 5 bars and scales them with LiveKit audioLevel updates', async () => {
        MotionGlobalConfig.skipAnimations = false;
        client.audioLevels.set('session-1', 0.1);
        render(<SpeakingWave sessionID='session-1'/>);

        expect(barHeights()).toHaveLength(5);
        expect(client.getAudioLevel).toHaveBeenCalledWith('session-1');
        await waitFor(() => expect(barHeights()[2]).toBeGreaterThan(20));
        const quietHeight = barHeights()[2];

        client.audioLevels.set('session-1', 0.9);
        act(() => {
            client.emit(CALL_EVENT.USERS_VOICE_ACTIVITY_CHANGED, ['session-1'], ['user-1']);
        });

        await waitFor(() => expect(barHeights()[2]).toBeGreaterThan(quietHeight + 10), {timeout: 2000});
    });

    test('keeps the bars flat and still while the live mic hears no speech', () => {
        const setIntervalSpy = jest.spyOn(window, 'setInterval');
        try {
            client.audioLevels.set('session-1', 0.9);
            render(
                <SpeakingWave
                    sessionID='session-1'
                    speaking={false}
                />,
            );

            act(() => {
                client.emit(CALL_EVENT.USERS_VOICE_ACTIVITY_CHANGED, ['session-1'], ['user-1']);
            });

            expect(barHeights()).toEqual([20, 20, 20, 20, 20]);
            expect(setIntervalSpy).not.toHaveBeenCalled();
        } finally {
            setIntervalSpy.mockRestore();
        }
    });

    test('unsubscribes from voice activity events on unmount', () => {
        const {unmount} = render(<SpeakingWave sessionID='session-1'/>);
        expect(client.listenerCount(CALL_EVENT.USERS_VOICE_ACTIVITY_CHANGED)).toBe(1);

        unmount();

        expect(client.listenerCount(CALL_EVENT.USERS_VOICE_ACTIVITY_CHANGED)).toBe(0);
    });

    test('keeps the bars static without an interval under reduced motion', () => {
        const matchMedia = window.matchMedia;
        const setIntervalSpy = jest.spyOn(window, 'setInterval');
        window.matchMedia = jest.fn((query: string) => ({
            matches: query === '(prefers-reduced-motion: reduce)',
        })) as unknown as typeof window.matchMedia;

        try {
            client.audioLevels.set('session-1', 0.6);
            render(<SpeakingWave sessionID='session-1'/>);

            expect(barHeights()).toHaveLength(5);
            expect(setIntervalSpy).not.toHaveBeenCalled();
        } finally {
            window.matchMedia = matchMedia;
            setIntervalSpy.mockRestore();
        }
    });
});
