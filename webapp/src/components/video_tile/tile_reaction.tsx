// Copyright (c) 2020-present Mattermost, Inc. All Rights Reserved.
// See LICENSE.txt for license information.

import {EmojiData} from '@mattermost/calls-common/lib/types';
import {domAnimation, LazyMotion, m} from 'motion/react';
import React from 'react';
import {Emoji} from 'src/components/emoji/emoji';

// How long a reaction stays on a tile, from the pop-in to the end of the fade.
export const TILE_REACTION_MS = 5000;

const POP_IN_SECONDS = 0.12;
const HOLD_SECONDS = 1;
const START_SCALE = 0.6;

// A light overshoot, so the emoji lands with a small bounce.
const POP_SPRING_SECONDS = 0.45;
const POP_SPRING_BOUNCE = 0.5;

const totalSeconds = TILE_REACTION_MS / 1000;
const FADE_TIMES = [0, POP_IN_SECONDS / totalSeconds, HOLD_SECONDS / totalSeconds, 1];

type Props = {
    emoji: EmojiData;
    sizePx: number;
};

// Pops the emoji up in the middle of the tile, then fades it out slowly. Decorative: the reaction stream announces it.
export default function TileReaction({emoji, sizePx}: Props) {
    const reducedMotion = Boolean(window.matchMedia?.('(prefers-reduced-motion: reduce)').matches);

    return (
        <LazyMotion
            features={domAnimation}
            strict={true}
        >
            <m.div
                className='VideoTile__reaction'
                data-testid='video-tile-reaction'
                aria-hidden='true'
                initial={{opacity: 0, scale: reducedMotion ? 1 : START_SCALE}}
                animate={{opacity: [0, 1, 1, 0], scale: 1}}
                transition={{
                    opacity: {duration: totalSeconds, times: FADE_TIMES, ease: 'linear'},
                    scale: {type: 'spring', duration: POP_SPRING_SECONDS, bounce: POP_SPRING_BOUNCE},
                }}
            >
                <Emoji
                    emoji={emoji}
                    size={sizePx}
                />
            </m.div>
        </LazyMotion>
    );
}
