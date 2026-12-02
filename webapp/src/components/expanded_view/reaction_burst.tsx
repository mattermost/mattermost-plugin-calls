// Copyright (c) 2020-present Mattermost, Inc. All Rights Reserved.
// See LICENSE.txt for license information.

import './reaction_burst.scss';

import {EmojiData, Reaction} from '@mattermost/calls-common/lib/types';
import {m} from 'motion/react';
import React, {useEffect, useRef, useState} from 'react';
import {useSelector} from 'react-redux';
import {Emoji} from 'src/components/emoji/emoji';
import {sessionsInCurrentCallMap} from 'src/state/session/selectors';

import {prefersReducedMotion} from './self_view/self_view_position';

export const BURST_PARTICLES = 6;
export const BURST_MS = 1500;
const EMOJI_SIZE_PX = 28;
const DEFAULT_RISE_PX = 300;
const RISE_RATIO = 0.6;

type Particle = {
    left: number;
    drift: number;
    delay: number;
    scale: number;
};

type Burst = {
    id: string;
    emoji: EmojiData;
    particles: Particle[];
};

type Props = {
    sessionIDs: string[];

    // How far the emoji float, from the stage's measured height.
    stageHeight?: number;
};

const reactionKey = (reaction: Reaction) => `${reaction.session_id}:${reaction.timestamp}`;

const makeParticles = (): Particle[] => Array.from({length: BURST_PARTICLES}, (_, i) => ({
    left: 20 + (((i + Math.random()) / BURST_PARTICLES) * 60),
    drift: (Math.random() - 0.5) * 60,
    delay: Math.random() * 0.3,
    scale: 0.8 + (Math.random() * 0.5),
}));

// Floats a new reaction's emoji up across the stage. Decorative: the reaction stream announces it.
export default function ReactionBurst({sessionIDs, stageHeight}: Props) {
    const sessions = useSelector(sessionsInCurrentCallMap);
    const reactions = sessionIDs.map((id) => sessions?.[id]?.reaction).filter((r): r is Reaction => Boolean(r));
    const seenRef = useRef<Set<string> | null>(null);
    const timersRef = useRef<number[]>([]);
    const [bursts, setBursts] = useState<Burst[]>([]);

    useEffect(() => () => timersRef.current.forEach((t) => window.clearTimeout(t)), []);

    const keys = reactions.map(reactionKey).join(',');
    useEffect(() => {
        if (!seenRef.current) {
            seenRef.current = new Set(reactions.map(reactionKey));
            return;
        }
        const seen = seenRef.current;
        const fresh = reactions.filter((reaction) => !seen.has(reactionKey(reaction)));
        fresh.forEach((reaction) => seen.add(reactionKey(reaction)));
        if (fresh.length === 0 || prefersReducedMotion()) {
            return;
        }
        const added = fresh.map((reaction) => ({id: reactionKey(reaction), emoji: reaction.emoji, particles: makeParticles()}));
        setBursts((current) => [...current, ...added]);
        timersRef.current.push(window.setTimeout(() => removeBursts(added), BURST_MS + 300));
    }, [keys]);

    function removeBursts(done: Burst[]) {
        setBursts((current) => current.filter((burst) => !done.includes(burst)));
    }

    if (bursts.length === 0) {
        return null;
    }

    const rise = stageHeight ? stageHeight * RISE_RATIO : DEFAULT_RISE_PX;

    return (
        <div
            className='ReactionBurst'
            aria-hidden='true'
            data-testid='calls-reaction-burst'
        >
            {bursts.flatMap((burst) => burst.particles.map((particle, i) => (
                <m.span
                    key={`${burst.id}-${i}`}
                    className='ReactionBurst__emoji'
                    style={{left: `${particle.left}%`}}
                    initial={{y: 0, x: 0, opacity: 0, scale: 0.6}}
                    animate={{y: -rise, x: particle.drift, opacity: [0, 1, 1, 0], scale: particle.scale}}
                    transition={{duration: BURST_MS / 1000, delay: particle.delay, ease: 'easeOut'}}
                >
                    <Emoji
                        emoji={burst.emoji}
                        size={EMOJI_SIZE_PX}
                    />
                </m.span>
            )))}
        </div>
    );
}
