// Copyright (c) 2020-present Mattermost, Inc. All Rights Reserved.
// See LICENSE.txt for license information.

import {getStageArrangement} from './stage_layout';

const arrange = (view: 'speaker' | 'speaker-side' | 'grid', sharing = false) => getStageArrangement({view, sharing});

describe('getStageArrangement', () => {
    test('defaults a two-person call to the floating self-view', () => {
        expect(arrange('speaker')).toEqual({kind: 'pip'});
    });

    test('puts you in the side column and the other person large', () => {
        expect(arrange('speaker-side')).toEqual({kind: 'side'});
    });

    test('uses two equal tiles in grid', () => {
        expect(arrange('grid')).toEqual({kind: 'grid'});
    });

    test('lets a screen share follow the selected view for filmstrip placement', () => {
        expect(arrange('speaker', true)).toEqual({kind: 'share', filmstrip: 'top', largeTiles: false});
        expect(arrange('speaker-side', true)).toEqual({kind: 'share', filmstrip: 'side', largeTiles: false});
        expect(arrange('grid', true)).toEqual({kind: 'share', filmstrip: 'side', largeTiles: true});
    });
});
