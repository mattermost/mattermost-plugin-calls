// Copyright (c) 2020-present Mattermost, Inc. All Rights Reserved.
// See LICENSE.txt for license information.

export type RecordingLayout = 'avatars' | 'share' | 'cameras' | 'speaker' | 'share-cameras';

// From this many people, a camera call shows the speaker large with everyone else in a strip.
export const RECORDING_SPEAKER_VIEW_MIN_PARTICIPANTS = 5;

type LayoutInput = {
    anyCameraOn: boolean;
    sharing: boolean;
    participantCount: number;
};

// Calls without cameras keep the recording they always had; camera tiles only appear once someone turns one on.
export function getRecordingLayout({anyCameraOn, sharing, participantCount}: LayoutInput): RecordingLayout {
    if (sharing) {
        return anyCameraOn ? 'share-cameras' : 'share';
    }
    if (!anyCameraOn) {
        return 'avatars';
    }
    return participantCount >= RECORDING_SPEAKER_VIEW_MIN_PARTICIPANTS ? 'speaker' : 'cameras';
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

// The strip shows this many people; one more place holds the +N tile when not everyone fits.
export const RECORDING_STRIP_VIDEO_TILES = 4;

type PickOptions = {
    isCameraOn: (sessionID: string) => boolean;
    presenterSessionID?: string;
    speakerSessionID?: string;
};

export type PickedTiles<T> = {sessions: T[]; hiddenCount: number};

// Everyone shows while they fit in the places. Beyond that, a "+N" tile counts the rest, and the places go to the
// presenter, then everyone with their camera on, then the rest, each in the given order. The speaker always
// makes it in, taking the last place. Picked people stay in the given order, so tiles don't move.
export function pickRecordingTiles<T extends OrderedSession>(ordered: T[], {isCameraOn, presenterSessionID, speakerSessionID}: PickOptions, places: number): PickedTiles<T> {
    if (ordered.length <= places) {
        return {sessions: ordered, hiddenCount: 0};
    }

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

// Two people sit side by side, and a lone tile keeps that size. Three or four make a 2 by 2 grid.
export function recordingGridSize(count: number): {columns: number; rows: number} {
    return count <= 2 ? {columns: 2, rows: 1} : {columns: 2, rows: 2};
}
