// Copyright (c) 2020-present Mattermost, Inc. All Rights Reserved.
// See LICENSE.txt for license information.

import {useEffect, useMemo, useRef, useState} from 'react';
import {useSelector} from 'react-redux';
import {CALL_EVENT} from 'src/clients/call/constants';
import {sessionsInCurrentCallMap} from 'src/state/session/selectors';
import {getCallsClient} from 'src/utils';

// Tiles never reshuffle: you come first, everyone else keeps the place they joined in.
export function mergeStableOrder(prev: string[], current: string[], selfID: string): string[] {
    const present = new Set(current);
    const kept = prev.filter((id) => id !== selfID && present.has(id));
    const known = new Set(kept);
    const added = current.filter((id) => id !== selfID && !known.has(id));
    return [...(present.has(selfID) ? [selfID] : []), ...kept, ...added];
}

// Someone has to be the loudest for this long before the big tile moves to them, so it doesn't flicker.
export const FEATURED_SWITCH_DELAY_MS = 1000;

// The loudest person speaking other than me. LiveKit lists speakers loudest first.
export function loudestOther(speakers: string[], order: string[], selfID: string): string | null {
    return speakers.find((id) => id !== selfID && order.includes(id)) ?? null;
}

// The big tile goes to the last loudest speaker and stays with them through silence. You only get it when you're alone.
export function pickFeatured(speaker: string | null, order: string[], selfID: string): string | null {
    const others = order.filter((id) => id !== selfID);
    if (others.length === 0) {
        return order.length > 0 ? order[0] : null;
    }
    return speaker && others.includes(speaker) ? speaker : others[0];
}

export function useStableOrder(sessionIDs: string[], selfID: string): string[] {
    const prevRef = useRef<string[]>([]);
    const key = sessionIDs.join(',');

    return useMemo(() => {
        const next = mergeStableOrder(prevRef.current, sessionIDs, selfID);
        prevRef.current = next;
        return next;
    }, [key, selfID]); // eslint-disable-line react-hooks/exhaustive-deps
}

// Follows the loudest speaker from the call client, since the store only knows who is speaking, not who is loudest.
// Several people often count as speaking at once: a noisy mic, or people sharing a room who all hear the same voice.
export function useFeaturedSession(order: string[], selfID: string): string | null {
    const sessions = useSelector(sessionsInCurrentCallMap);

    // Until LiveKit reports a change, whoever the store already marks as speaking is a fair start.
    const [speaker, setSpeaker] = useState<string | null>(() => order.find((id) => id !== selfID && sessions?.[id]?.voice) ?? null);

    // Who the big tile is about to move to, once they have been loudest for long enough.
    const [upcoming, setUpcoming] = useState<string | null>(null);

    const orderRef = useRef(order);
    useEffect(() => {
        orderRef.current = order;
    }, [order]);

    useEffect(() => {
        const client = getCallsClient();
        if (!client) {
            return undefined;
        }

        let pending: string | null = null;
        let timer: number | undefined;
        const onVoiceActivity = (sessionIDs: string[]) => {
            const next = loudestOther(sessionIDs, orderRef.current, selfID);
            if (next === pending) {
                return;
            }
            window.clearTimeout(timer);
            pending = next;
            setUpcoming(next);
            if (next) {
                timer = window.setTimeout(() => {
                    setSpeaker(next);
                    setUpcoming(null);
                }, FEATURED_SWITCH_DELAY_MS);
            }
        };

        // A closed popped-out window runs no cleanups, so it lets go of the opener's client when it goes.
        const stop = () => {
            window.clearTimeout(timer);
            client.off(CALL_EVENT.USERS_VOICE_ACTIVITY_CHANGED, onVoiceActivity);
            window.removeEventListener('pagehide', stop);
        };

        client.on(CALL_EVENT.USERS_VOICE_ACTIVITY_CHANGED, onVoiceActivity);
        window.addEventListener('pagehide', stop);
        return stop;
    }, [selfID]);

    const featured = pickFeatured(speaker, order, selfID);

    // Receiving the next speaker's camera during the wait means their video is already playing when the tile switches to them.
    useReceivedCameras([featured, upcoming].filter((id): id is string => Boolean(id) && id !== selfID && order.includes(id as string)));

    return featured;
}

type ReleaseCamera = () => void;

// Holds a watch on each camera in the list. Watches are added before old ones go and never dropped and taken again,
// because unsubscribing and resubscribing in one go would restart the video the switch is waiting for.
function useReceivedCameras(sessionIDs: string[]) {
    const held = useRef(new Map<string, ReleaseCamera>());
    const key = sessionIDs.join(',');

    useEffect(() => {
        const client = getCallsClient();
        if (!client) {
            return;
        }
        const wanted = new Set(sessionIDs);
        for (const id of wanted) {
            if (!held.current.has(id)) {
                held.current.set(id, client.watchCamera(id));
            }
        }
        for (const [id, release] of held.current) {
            if (!wanted.has(id)) {
                release();
                held.current.delete(id);
            }
        }
    }, [key]); // eslint-disable-line react-hooks/exhaustive-deps

    useEffect(() => {
        const watches = held.current;
        const releaseAll = () => {
            watches.forEach((release) => release());
            watches.clear();
        };

        // A closed popped-out window runs no cleanups, so it lets go of the opener's cameras when it goes.
        window.addEventListener('pagehide', releaseAll);
        return () => {
            window.removeEventListener('pagehide', releaseAll);
            releaseAll();
        };
    }, []);
}
