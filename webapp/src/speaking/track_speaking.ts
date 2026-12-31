// Copyright (c) 2020-present Mattermost, Inc. All Rights Reserved.
// See LICENSE.txt for license information.

// How long LiveKit has to keep hearing someone before they count as speaking.
export const SPEAKING_START_DELAY_MS = 0;

// How long someone has to be quiet before they stop counting as speaking, so pauses between words don't.
export const SPEAKING_STOP_HOLD_MS = 1000;

export type SpeakingTrackerOptions = {
    isMuted: (sessionID: string) => boolean;
    onStart: (sessionID: string) => void;
    onStop: (sessionID: string) => void;
    startDelayMs?: number;
    stopHoldMs?: number;
};

export type SpeakingTracker = {

    // Takes LiveKit's latest list of the sessions it hears.
    heard: (sessionIDs: string[]) => void;

    // Drops a session that muted or left without calling onStop: the store ends its speaking itself.
    forget: (sessionID: string) => void;
    stop: () => void;
};

// Turns LiveKit's raw active speakers, which flicker between words, into who is speaking.
export function trackSpeaking({
    isMuted,
    onStart,
    onStop,
    startDelayMs = SPEAKING_START_DELAY_MS,
    stopHoldMs = SPEAKING_STOP_HOLD_MS,
}: SpeakingTrackerOptions): SpeakingTracker {
    const speaking = new Set<string>();
    const starting = new Map<string, number>();
    const stopping = new Map<string, number>();
    let stopped = false;

    const start = (sessionID: string) => {
        starting.delete(sessionID);
        speaking.add(sessionID);
        onStart(sessionID);
    };

    const end = (sessionID: string) => {
        stopping.delete(sessionID);
        speaking.delete(sessionID);
        onStop(sessionID);
    };

    const forget = (sessionID: string) => {
        window.clearTimeout(starting.get(sessionID));
        window.clearTimeout(stopping.get(sessionID));
        starting.delete(sessionID);
        stopping.delete(sessionID);
        speaking.delete(sessionID);
    };

    const heard = (sessionIDs: string[]) => {
        if (stopped) {
            return;
        }

        // A muted mic can still show up for an update or two, until LiveKit's levels catch up.
        const heardNow = new Set(sessionIDs.filter((sessionID) => !isMuted(sessionID)));

        for (const sessionID of heardNow) {
            window.clearTimeout(stopping.get(sessionID));
            stopping.delete(sessionID);

            if (speaking.has(sessionID) || starting.has(sessionID)) {
                continue;
            }
            if (startDelayMs <= 0) {
                start(sessionID);
            } else {
                starting.set(sessionID, window.setTimeout(() => start(sessionID), startDelayMs));
            }
        }

        for (const [sessionID, timer] of starting) {
            if (!heardNow.has(sessionID)) {
                window.clearTimeout(timer);
                starting.delete(sessionID);
            }
        }

        for (const sessionID of speaking) {
            if (!heardNow.has(sessionID) && !stopping.has(sessionID)) {
                stopping.set(sessionID, window.setTimeout(() => end(sessionID), stopHoldMs));
            }
        }
    };

    return {
        heard,
        forget,
        stop: () => {
            stopped = true;
            for (const sessionID of [...starting.keys(), ...stopping.keys()]) {
                forget(sessionID);
            }
        },
    };
}
