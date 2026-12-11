// Copyright (c) 2020-present Mattermost, Inc. All Rights Reserved.
// See LICENSE.txt for license information.

import {getVideoObjectFit} from './video_object_fit';

describe('getVideoObjectFit', () => {
    test.each([
        ['a webcam in a 16:9 tile', {width: 1280, height: 720}, {width: 1280, height: 720}, 'cover'],
        ['a webcam in the narrower side-layout tile', {width: 1280, height: 720}, {width: 507, height: 397}, 'cover'],
        ['a 4:3 camera in a 16:9 tile', {width: 640, height: 480}, {width: 1280, height: 720}, 'cover'],
        ['a webcam in a square tile', {width: 1280, height: 720}, {width: 720, height: 720}, 'cover'],
        ['a portrait phone in a 16:9 tile', {width: 720, height: 1280}, {width: 1280, height: 720}, 'contain'],
        ['a webcam in a tall, narrow tile', {width: 1280, height: 720}, {width: 400, height: 720}, 'contain'],
    ])('uses the right fit for %s', (_, video, tile, expected) => {
        expect(getVideoObjectFit(video, tile)).toBe(expected);
    });

    test.each([
        ['the video size is not known yet', null, {width: 1280, height: 720}],
        ['the tile size is not known yet', {width: 1280, height: 720}, null],
        ['the video has no frames yet', {width: 0, height: 0}, {width: 1280, height: 720}],
        ['the tile has no size yet', {width: 1280, height: 720}, {width: 0, height: 0}],
    ])('shows the whole frame when %s', (_, video, tile) => {
        expect(getVideoObjectFit(video, tile)).toBe('contain');
    });
});
