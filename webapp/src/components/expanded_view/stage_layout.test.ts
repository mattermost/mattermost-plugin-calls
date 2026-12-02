// Copyright (c) 2020-present Mattermost, Inc. All Rights Reserved.
// See LICENSE.txt for license information.

import {getStageArrangement, isPinOffered, keptPin} from './stage_layout';

const selfID = 'self-session';
const otherID = 'other-session';

const arrange = (
    view: 'speaker' | 'speaker-side' | 'grid',
    pinnedSessionID: string | null,
    sharing = false,
) => getStageArrangement({
    view,
    pinnedSessionID,
    selfSessionID: selfID,
    otherSessionID: otherID,
    sharing,
});

describe('getStageArrangement', () => {
    test('defaults a two-person call to the floating self-view', () => {
        expect(arrange('speaker', null)).toEqual({kind: 'pip'});
    });

    test('puts you in the side column and the other person large', () => {
        expect(arrange('speaker-side', null)).toEqual({kind: 'side', featured: 'other', column: 'self'});
    });

    test('uses two equal tiles in grid', () => {
        expect(arrange('grid', null)).toEqual({kind: 'grid'});
    });

    test('pinning the other person leaves them large', () => {
        expect(arrange('speaker', otherID)).toEqual({kind: 'pip'});
        expect(arrange('speaker-side', otherID)).toEqual({kind: 'side', featured: 'other', column: 'self'});
    });

    test('pinning yourself makes you large, with the other person in the column', () => {
        const pinnedSelf = {kind: 'side', featured: 'self', column: 'other'};
        expect(arrange('speaker', selfID)).toEqual(pinnedSelf);
        expect(arrange('speaker-side', selfID)).toEqual(pinnedSelf);
    });

    test('keeps a self pin across the speaker views and ignores it in grid', () => {
        expect(arrange('grid', selfID)).toEqual({kind: 'grid'});
        expect(isPinOffered('grid', false)).toBe(false);
        expect(isPinOffered('speaker', false)).toBe(true);
        expect(isPinOffered('speaker-side', false)).toBe(true);
    });

    test('lets a screen share follow the selected view for filmstrip placement and hides pin', () => {
        expect(arrange('speaker', selfID, true)).toEqual({kind: 'share', filmstrip: 'top', largeTiles: false});
        expect(arrange('speaker-side', selfID, true)).toEqual({kind: 'share', filmstrip: 'side', largeTiles: false});
        expect(arrange('grid', null, true)).toEqual({kind: 'share', filmstrip: 'side', largeTiles: true});
        expect(isPinOffered('speaker', true)).toBe(false);
        expect(isPinOffered('speaker-side', true)).toBe(false);
        expect(isPinOffered('grid', true)).toBe(false);
    });

    test('ignores a pin for someone who is no longer in the call', () => {
        expect(arrange('speaker-side', 'left-session')).toEqual({kind: 'side', featured: 'other', column: 'self'});
        expect(keptPin('left-session', selfID, otherID)).toBeNull();
        expect(keptPin(selfID, selfID, otherID)).toBe(selfID);
        expect(keptPin(otherID, selfID, otherID)).toBe(otherID);
        expect(keptPin(null, selfID, otherID)).toBeNull();
    });
});
