// Copyright (c) 2020-present Mattermost, Inc. All Rights Reserved.
// See LICENSE.txt for license information.

import {render, screen, waitFor} from '@testing-library/react';
import {MotionGlobalConfig} from 'motion/react';
import React from 'react';

import TileReaction, {TILE_REACTION_MS} from './tile_reaction';

const emoji = {name: 'smile', unified: '1F604'};

describe('TileReaction', () => {
    let skipAnimations: boolean | undefined;

    beforeEach(() => {
        skipAnimations = MotionGlobalConfig.skipAnimations;
    });

    afterEach(() => {
        MotionGlobalConfig.skipAnimations = skipAnimations;
    });

    test('shows the emoji, hidden from screen readers, without needing a LazyMotion around it', () => {
        MotionGlobalConfig.skipAnimations = true;
        render(
            <TileReaction
                emoji={emoji}
                sizePx={64}
            />,
        );

        expect(screen.getByTestId('video-tile-reaction')).toHaveAttribute('aria-hidden', 'true');
        expect(screen.getByTitle('smile')).toBeInTheDocument();
    });

    test('lasts five seconds, the same as the timer that removes it from the tile', () => {
        expect(TILE_REACTION_MS).toBe(5000);
    });

    test('springs in from a smaller size and fades in', async () => {
        MotionGlobalConfig.skipAnimations = false;
        render(
            <TileReaction
                emoji={emoji}
                sizePx={64}
            />,
        );

        const popup = screen.getByTestId('video-tile-reaction');
        expect(parseFloat(popup.style.opacity)).toBeLessThan(0.5);
        expect(popup.style.transform).toContain('scale(0.6)');
        await waitFor(() => expect(parseFloat(popup.style.opacity)).toBeGreaterThan(0.9));
        await waitFor(() => expect(popup.style.transform).not.toContain('scale(0.6)'));
    });

    test('does not scale up under reduced motion, only fades', () => {
        MotionGlobalConfig.skipAnimations = false;
        const matchMedia = window.matchMedia;
        window.matchMedia = jest.fn((query: string) => ({matches: query === '(prefers-reduced-motion: reduce)'})) as unknown as typeof window.matchMedia;
        try {
            render(
                <TileReaction
                    emoji={emoji}
                    sizePx={64}
                />,
            );

            expect(screen.getByTestId('video-tile-reaction').style.transform).not.toContain('scale(0.6)');
        } finally {
            window.matchMedia = matchMedia;
        }
    });

    test('fades out completely at the end', () => {
        MotionGlobalConfig.skipAnimations = true;
        render(
            <TileReaction
                emoji={emoji}
                sizePx={64}
            />,
        );

        expect(Number(screen.getByTestId('video-tile-reaction').style.opacity)).toBeCloseTo(0, 2);
    });
});
