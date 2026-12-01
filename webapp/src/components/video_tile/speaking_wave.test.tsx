// Copyright (c) 2020-present Mattermost, Inc. All Rights Reserved.
// See LICENSE.txt for license information.

import {act, render, screen} from '@testing-library/react';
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

    test('renders 5 bars and scales them with LiveKit audioLevel updates', () => {
        client.audioLevels.set('session-1', 0.1);
        render(<SpeakingWave sessionID='session-1'/>);

        const quietHeights = barHeights();
        expect(quietHeights).toHaveLength(5);
        expect(client.getAudioLevel).toHaveBeenCalledWith('session-1');

        client.audioLevels.set('session-1', 0.9);
        act(() => {
            client.emit(CALL_EVENT.USERS_VOICE_ACTIVITY_CHANGED, ['session-1'], ['user-1']);
        });

        const loudHeights = barHeights();
        expect(loudHeights[2]).toBeGreaterThan(quietHeights[2]);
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
