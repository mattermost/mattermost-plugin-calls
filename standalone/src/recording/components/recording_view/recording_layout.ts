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

// Camera tiles keep their places for the whole recording: unlike the avatar grid, they don't move on mute,
// raised hands or reactions. Only the presenter goes first, beside their share.
export function orderCameraTiles<T extends OrderedSession>(sessions: T[], displayName: (userID: string) => string, presenterSessionID?: string): T[] {
    return [...sessions].sort((a, b) => {
        if (a.session_id === presenterSessionID) {
            return -1;
        }
        if (b.session_id === presenterSessionID) {
            return 1;
        }
        return displayName(a.user_id).localeCompare(displayName(b.user_id)) || a.session_id.localeCompare(b.session_id);
    });
}
