// Copyright (c) 2020-present Mattermost, Inc. All Rights Reserved.
// See LICENSE.txt for license information.

import {stageLayoutTransition} from './stage_motion';

describe('stageLayoutTransition', () => {
    const matchMedia = window.matchMedia;

    afterEach(() => {
        window.matchMedia = matchMedia;
    });

    test('glides tiles between layouts', () => {
        window.matchMedia = jest.fn().mockReturnValue({matches: false});

        expect(stageLayoutTransition()).toEqual({layout: {duration: 0.3, ease: [0.2, 0, 0, 1]}});
    });

    test('snaps when reduced motion is on', () => {
        window.matchMedia = jest.fn().mockReturnValue({matches: true});

        expect(stageLayoutTransition()).toEqual({layout: {duration: 0}});
    });
});
