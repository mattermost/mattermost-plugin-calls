// Copyright (c) 2020-present Mattermost, Inc. All Rights Reserved.
// See LICENSE.txt for license information.

import type {Transition} from 'motion/react';

// Matches the on-screen move in the Compass motion tokens: moderate, and the standard ease.
const LAYOUT_MOVE: Transition = {layout: {duration: 0.3, ease: [0.2, 0, 0, 1]}};
const LAYOUT_STILL: Transition = {layout: {duration: 0}};

const prefersReducedMotion = () => Boolean(window.matchMedia?.('(prefers-reduced-motion: reduce)').matches);

// How a tile glides into its new place. Reduced motion snaps instead of moving.
export const stageLayoutTransition = (): Transition => (prefersReducedMotion() ? LAYOUT_STILL : LAYOUT_MOVE);

export const stageTileLayoutId = (sessionID: string) => `stage-tile-${sessionID}`;
