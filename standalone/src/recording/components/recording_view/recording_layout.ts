// Copyright (c) 2020-present Mattermost, Inc. All Rights Reserved.
// See LICENSE.txt for license information.

export type RecordingLayout = 'avatars' | 'share' | 'cameras' | 'share-cameras';

type LayoutInput = {
    anyCameraOn: boolean;
    sharing: boolean;
};

// Calls without cameras keep the recording they always had; camera tiles only appear once someone turns one on.
export function getRecordingLayout({anyCameraOn, sharing}: LayoutInput): RecordingLayout {
    if (sharing) {
        return anyCameraOn ? 'share-cameras' : 'share';
    }
    return anyCameraOn ? 'cameras' : 'avatars';
}

type OrderedSession = {session_id: string; user_id: string};

// Tiles keep their places for the whole recording: they don't move on mute, raised hands or reactions.
// Sessions arrive in join order; only the presenter goes first, beside their share.
export function orderRecordingSessions<T extends OrderedSession>(sessions: T[], presenterSessionID?: string): T[] {
    const presenter = sessions.find((s) => s.session_id === presenterSessionID);
    if (!presenter) {
        return [...sessions];
    }
    return [presenter, ...sessions.filter((s) => s !== presenter)];
}

export const RECORDING_MAX_GRID_TILES = 9;
export const RECORDING_MAX_STRIP_TILES = 5;

type PickOptions = {
    isCameraOn: (sessionID: string) => boolean;
    presenterSessionID?: string;
    speakerSessionID?: string;
};

export type PickedTiles<T> = {sessions: T[]; hiddenCount: number};

// Everyone shows while they fit. Beyond that, the last place becomes a "+N" tile, and the others go to the
// presenter, then everyone with their camera on, then the rest, each in the given order. The speaker always
// makes it in, taking the last picked place. Picked people stay in the given order, so tiles don't move.
export function pickRecordingTiles<T extends OrderedSession>(ordered: T[], {isCameraOn, presenterSessionID, speakerSessionID}: PickOptions, max: number): PickedTiles<T> {
    if (ordered.length <= max) {
        return {sessions: ordered, hiddenCount: 0};
    }

    const places = max - 1;
    const rank = (s: T) => {
        if (s.session_id === presenterSessionID) {
            return 0;
        }
        return isCameraOn(s.session_id) ? 1 : 2;
    };
    const ranked = ordered.map((s, index) => ({s, index})).sort((a, b) => (rank(a.s) - rank(b.s)) || (a.index - b.index)).map(({s}) => s);

    let picked = ranked.slice(0, places);
    const speaker = ranked.find((s) => s.session_id === speakerSessionID);
    if (speaker && !picked.includes(speaker)) {
        picked = [...picked.slice(0, places - 1), speaker];
    }

    return {
        sessions: ordered.filter((s) => picked.includes(s)),
        hiddenCount: ordered.length - places,
    };
}

// Two people sit side by side, and a lone tile keeps that size. Larger calls grow to 2 by 2, then 3 columns.
export function recordingGridSize(count: number): {columns: number; rows: number} {
    if (count <= 2) {
        return {columns: 2, rows: 1};
    }
    const columns = count <= 4 ? 2 : 3;
    return {columns, rows: Math.ceil(count / columns)};
}
