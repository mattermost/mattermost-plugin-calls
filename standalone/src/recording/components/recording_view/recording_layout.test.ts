// Copyright (c) 2020-present Mattermost, Inc. All Rights Reserved.
// See LICENSE.txt for license information.

import {getRecordingLayout} from './recording_layout';

describe('getRecordingLayout', () => {
    test.each([
        {anyCameraOn: false, sharing: false, expected: 'avatars'},
        {anyCameraOn: false, sharing: true, expected: 'share'},
        {anyCameraOn: true, sharing: false, expected: 'cameras'},
        {anyCameraOn: true, sharing: true, expected: 'share-cameras'},
    ])('cameras on: $anyCameraOn, sharing: $sharing → $expected', ({anyCameraOn, sharing, expected}) => {
        expect(getRecordingLayout({anyCameraOn, sharing})).toBe(expected);
    });
});
