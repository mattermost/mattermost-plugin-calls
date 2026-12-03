// Copyright (c) 2020-present Mattermost, Inc. All Rights Reserved.
// See LICENSE.txt for license information.

import {domAnimation, LazyMotion, m, MotionValue, useMotionValue, useSpring, useTransform} from 'motion/react';
import React, {useEffect} from 'react';
import {CALL_EVENT} from 'src/clients/call/constants';
import {getCallsClient} from 'src/utils';

type BarConfig = {
    weight: number;
    phase: number;
    speed: number;
    stiffness: number;
    damping: number;
};

const BARS: readonly BarConfig[] = [
    {weight: 0.65, phase: 0, speed: 5.4, stiffness: 320, damping: 20},
    {weight: 0.9, phase: 1.3, speed: 6.1, stiffness: 360, damping: 19},
    {weight: 1.0, phase: 2.5, speed: 5.1, stiffness: 380, damping: 18},
    {weight: 0.85, phase: 3.7, speed: 6.4, stiffness: 350, damping: 19},
    {weight: 0.55, phase: 4.9, speed: 5.7, stiffness: 310, damping: 21},
];

const MIN_BAR_PCT = 20;
const FALLBACK_LEVEL = 0.35;
const TICK_MS = 120;

const prefersReducedMotion = () => Boolean(window.matchMedia?.('(prefers-reduced-motion: reduce)').matches);

// Shapes LiveKit's 0-1 audioLevel so normal speech clearly moves the bars without maxing out early.
const normalizeLevel = (rawLevel: number): number => {
    if (rawLevel <= 0) {
        return FALLBACK_LEVEL;
    }
    return Math.min(1, Math.pow(rawLevel, 0.65) * 1.15);
};

const barTargetPct = (level: number, bar: BarConfig, elapsedSec: number, reducedMotion: boolean): number => {
    const variation = reducedMotion ? 0.85 : 0.65 + (0.35 * Math.sin((elapsedSec * bar.speed) + bar.phase));
    return MIN_BAR_PCT + ((100 - MIN_BAR_PCT) * level * bar.weight * variation);
};

type WaveBarProps = {
    value: MotionValue<number>;
    config: BarConfig;
    reducedMotion: boolean;
};

function WaveBar({value, config, reducedMotion}: WaveBarProps) {
    const spring = useSpring(value, {stiffness: config.stiffness, damping: config.damping});
    const height = useTransform(reducedMotion ? value : spring, (pct) => `${pct}%`);

    return (
        <m.span style={{height}}/>
    );
}

type Props = {
    sessionID: string;

    // A live mic that isn't picking up speech keeps its bars flat.
    speaking?: boolean;
};

export default function SpeakingWave({sessionID, speaking = true}: Props) {
    const reducedMotion = prefersReducedMotion();
    const bar0 = useMotionValue(MIN_BAR_PCT);
    const bar1 = useMotionValue(MIN_BAR_PCT);
    const bar2 = useMotionValue(MIN_BAR_PCT);
    const bar3 = useMotionValue(MIN_BAR_PCT);
    const bar4 = useMotionValue(MIN_BAR_PCT);

    useEffect(() => {
        const bars = [bar0, bar1, bar2, bar3, bar4];
        const client = getCallsClient();
        const startTime = performance.now();
        const readLevel = () => (speaking ? normalizeLevel(client?.getAudioLevel(sessionID) ?? 0) : 0);
        let currentLevel = readLevel();

        const updateBars = () => {
            const elapsedSec = (performance.now() - startTime) / 1000;
            for (let i = 0; i < BARS.length; i++) {
                bars[i].set(barTargetPct(currentLevel, BARS[i], elapsedSec, reducedMotion));
            }
        };

        const onVoiceActivityChanged = () => {
            currentLevel = readLevel();
            updateBars();
        };

        updateBars();
        client?.on(CALL_EVENT.USERS_VOICE_ACTIVITY_CHANGED, onVoiceActivityChanged);

        const timer = reducedMotion || !speaking ? null : window.setInterval(updateBars, TICK_MS);

        return () => {
            client?.off(CALL_EVENT.USERS_VOICE_ACTIVITY_CHANGED, onVoiceActivityChanged);
            if (timer !== null) {
                window.clearInterval(timer);
            }
        };
    }, [sessionID, speaking, reducedMotion, bar0, bar1, bar2, bar3, bar4]);

    const values = [bar0, bar1, bar2, bar3, bar4];

    return (
        <LazyMotion
            features={domAnimation}
            strict={true}
        >
            <span
                className='VideoTile__wave'
                data-testid='video-tile-speaking'
            >
                {BARS.map((config, index) => (
                    <WaveBar
                        key={config.phase}
                        value={values[index]}
                        config={config}
                        reducedMotion={reducedMotion}
                    />
                ))}
            </span>
        </LazyMotion>
    );
}
