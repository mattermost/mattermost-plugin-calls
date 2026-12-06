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
