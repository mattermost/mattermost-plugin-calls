// Copyright (c) 2020-present Mattermost, Inc. All Rights Reserved.
// See LICENSE.txt for license information.

import './reaction_rise_motion.scss';

import {EmojiData, Reaction} from '@mattermost/calls-common/lib/types';
import {m} from 'motion/react';
import React, {useEffect, useLayoutEffect, useRef, useState} from 'react';
import {useSelector} from 'react-redux';
import {Emoji} from 'src/components/emoji/emoji';
import {sessionsInCurrentCallMap} from 'src/state/session/selectors';

import {prefersReducedMotion} from './self_view/self_view_position';

export const REACTION_BUTTON_ID = 'calls-popout-emoji-picker-button';
export const RISE_MS = 1000;

// The emoji rises this share of the call window's height.
export const RISE_RATIO = 0.06;

// Drawn at its full size and scaled down at the start, so it stays sharp as it grows.
const EMOJI_SIZE_PX = 56;
export const START_SCALE = 0.3;

// Springs up and to full size quickly, with a small overshoot, then rests until it fades.
const RISE_SPRING_SECONDS = 0.35;
const RISE_SPRING_BOUNCE = 0.4;

// Appears over the first 10% so it's visible as it springs up, and fades over the last 20%.
const OPACITY_TIMES = [0, 0.1, 0.8, 1];

type Rise = {
    id: string;
    emoji: EmojiData;
};

type Props = {
    sessionIDs: string[];
};

type Geometry = {
    originX: number;
    rise: number;
};

const reactionKey = (reaction: Reaction) => `${reaction.session_id}:${reaction.timestamp}`;

// The emoji starts over the centre of the reactions button, in the motion's own coordinates,
// or in the middle when the button isn't on the page.
function measure(container: HTMLElement): Geometry {
    const box = container.getBoundingClientRect();
    const rise = window.innerHeight * RISE_RATIO;
    const button = document.getElementById(REACTION_BUTTON_ID);
    if (!button) {
        return {originX: box.width / 2, rise};
    }
    const buttonBox = button.getBoundingClientRect();
    return {originX: (buttonBox.left + (buttonBox.width / 2)) - box.left, rise};
}

// Floats a new reaction's emoji up out of the reactions button, over whatever the call window shows.
// Decorative: the reaction stream announces it.
export default function ReactionRiseMotion({sessionIDs}: Props) {
    const sessions = useSelector(sessionsInCurrentCallMap);
    const reactions = sessionIDs.map((id) => sessions?.[id]?.reaction).filter((r): r is Reaction => Boolean(r));
    const seenRef = useRef<Set<string> | null>(null);
    const timersRef = useRef<number[]>([]);
    const [rises, setRises] = useState<Rise[]>([]);
    const containerRef = useRef<HTMLDivElement>(null);
    const [geometry, setGeometry] = useState<Geometry | null>(null);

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
        const added = fresh.map((reaction) => ({id: reactionKey(reaction), emoji: reaction.emoji}));
        setRises((current) => [...current, ...added]);
        timersRef.current.push(window.setTimeout(() => removeRises(added), RISE_MS + 300));
    }, [keys]);

    function removeRises(done: Rise[]) {
        setRises((current) => current.filter((rise) => !done.includes(rise)));
    }

    // Measured before paint, so the emoji never shows anywhere but over the button.
    const hasRises = rises.length > 0;
    useLayoutEffect(() => {
        if (hasRises && containerRef.current) {
            setGeometry(measure(containerRef.current));
        }
    }, [hasRises]);

    if (!hasRises) {
        return null;
    }

    return (
        <div
            ref={containerRef}
            className='ReactionRiseMotion'
            aria-hidden='true'
            data-testid='calls-reaction-rise-motion'
        >
            {geometry && rises.map((rise) => (
                <m.span
                    key={rise.id}
                    className='ReactionRiseMotion__emoji'
                    style={{left: geometry.originX - (EMOJI_SIZE_PX / 2)}}
                    initial={{y: 0, opacity: 0, scale: START_SCALE}}
                    animate={{y: -geometry.rise, scale: 1, opacity: [0, 1, 1, 0]}}
                    transition={{
                        y: {type: 'spring', duration: RISE_SPRING_SECONDS, bounce: RISE_SPRING_BOUNCE},
                        scale: {type: 'spring', duration: RISE_SPRING_SECONDS, bounce: RISE_SPRING_BOUNCE},
                        opacity: {duration: RISE_MS / 1000, times: OPACITY_TIMES, ease: 'linear'},
                    }}
                >
                    <Emoji
                        emoji={rise.emoji}
                        size={EMOJI_SIZE_PX}
                    />
                </m.span>
            ))}
        </div>
    );
}
