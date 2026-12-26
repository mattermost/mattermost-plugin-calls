// Copyright (c) 2020-present Mattermost, Inc. All Rights Reserved.
// See LICENSE.txt for license information.

// How long someone has to stay the loudest before they take over from a featured speaker who is still
// speaking, so coughs and short interjections don't.
export const FEATURED_SPEAKER_SWITCH_DELAY_MS = 1000;

export type FeaturedSpeakerTrackerOptions = {

    // Whether a session is in the call and unmuted.
    canFeature: (sessionID: string) => boolean;

    // The sessions that are speaking, the longest speaking first.
    speakingIDs: () => string[];
    onChange: (sessionID: string | null) => void;

    // A session that is never featured, such as your own on a video stage.
    leaveOut?: () => string;

    // Makes every takeover wait for the switch delay, even after the featured speaker goes quiet or mutes, so
    // a cough in a pause can't take over. For a video stage, which keeps showing its speaker through silence;
    // the top bar leaves it off so its name never lags behind the speaking rings.
    waitAfterSilence?: boolean;
    switchDelayMs?: number;
};

export type FeaturedSpeakerTracker = {

    // Takes LiveKit's latest list of the sessions it hears, loudest first.
    heard: (loudestFirst: string[]) => void;

    // Call after anyone starts or stops speaking, including on mute.
    speakingChanged: () => void;
    left: (sessionID: string) => void;
    stop: () => void;
};

// Picks the featured speaker, always someone who is speaking. When they stop, the loudest person still
// speaking takes over at once (after the switch delay with waitAfterSilence); while they speak, someone else
// takes over only after being the loudest for the switch delay. With nobody speaking, the featured speaker stays.
export function trackFeaturedSpeaker({
    canFeature,
    speakingIDs,
    onChange,
    leaveOut,
    waitAfterSilence = false,
    switchDelayMs = FEATURED_SPEAKER_SWITCH_DELAY_MS,
}: FeaturedSpeakerTrackerOptions): FeaturedSpeakerTracker {
    let current: string | null = null;
    let latest: string[] = [];
    let pending: string | null = null;
    let timer: number | undefined;
    let stopped = false;

    const cancelPending = () => {
        window.clearTimeout(timer);
        timer = undefined;
        pending = null;
    };

    const feature = (sessionID: string | null) => {
        cancelPending();
        if (sessionID !== current) {
            current = sessionID;
            onChange(sessionID);
        }
    };

    const waitToFeature = (loudest: string | null) => {
        if (!loudest || loudest === current) {
            cancelPending();
            return;
        }
        if (loudest === pending) {
            return;
        }

        cancelPending();
        pending = loudest;
        timer = window.setTimeout(() => feature(loudest), switchDelayMs);
    };

    const evaluate = ({afterLeave = false} = {}) => {
        if (stopped) {
            return;
        }

        const speaking = speakingIDs();
        const speakingNow = new Set(speaking);
        const eligible = (sessionID: string) => speakingNow.has(sessionID) && canFeature(sessionID) && sessionID !== leaveOut?.();
        const loudest = latest.find(eligible) ?? null;

        if (current && eligible(current)) {
            waitToFeature(loudest);
            return;
        }

        // A featured speaker who left has nobody to protect, so even a waiting stage moves on at once.
        if (waitAfterSilence && !afterLeave) {
            waitToFeature(loudest);
            return;
        }

        const next = loudest ?? speaking.find(eligible) ?? null;
        if (next) {
            feature(next);
        } else {
            cancelPending();
        }
    };

    return {
        heard: (loudestFirst) => {
            latest = loudestFirst;
            evaluate();
        },
        speakingChanged: () => evaluate(),
        left: (sessionID) => {
            if (stopped) {
                return;
            }
            latest = latest.filter((id) => id !== sessionID);
            if (current !== sessionID) {
                evaluate();
                return;
            }

            // Nobody to hand over to still has to clear a featured speaker who is gone.
            current = null;
            evaluate({afterLeave: true});
            if (!current) {
                onChange(null);
            }
        },
        stop: () => {
            stopped = true;
            cancelPending();
        },
    };
}
