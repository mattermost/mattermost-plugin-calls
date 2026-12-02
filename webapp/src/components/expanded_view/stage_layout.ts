// Copyright (c) 2020-present Mattermost, Inc. All Rights Reserved.
// See LICENSE.txt for license information.

export const CALL_VIEWS = ['speaker', 'speaker-side', 'grid'] as const;

export type CallView = typeof CALL_VIEWS[number];

export type StagePerson = 'self' | 'other';

export type StageArrangement =
    | {kind: 'pip'}
    | {kind: 'side'; featured: StagePerson; column: StagePerson}
    | {kind: 'grid'}
    | {kind: 'share'};

type StageInput = {
    view: CallView;
    pinnedSessionID: string | null;
    selfSessionID: string;
    otherSessionID?: string;
    sharing: boolean;
};

const sideWithSelfLarge = (): StageArrangement => ({kind: 'side', featured: 'self', column: 'other'});

// Who is large, and where the other tile goes, for a two-person call.
// A share always wins. Grid ignores the pin. Pinning the other person does
// not move the featured tile; only pinning yourself does. otherSessionID is
// part of the input so callers always pass both people.
export function getStageArrangement({view, pinnedSessionID, selfSessionID, sharing}: StageInput): StageArrangement {
    if (sharing) {
        return {kind: 'share'};
    }

    const selfPinned = pinnedSessionID === selfSessionID;
    switch (view) {
    case 'speaker':
        return selfPinned ? sideWithSelfLarge() : {kind: 'pip'};
    case 'speaker-side':
        return selfPinned ? sideWithSelfLarge() : {kind: 'side', featured: 'other', column: 'self'};
    case 'grid':
        return {kind: 'grid'};
    default: {
        const unknown: never = view;
        return unknown;
    }
    }
}

// Grid and a screen share have no featured tile, so Pin is not offered there.
export function isPinOffered(view: CallView, sharing: boolean): boolean {
    return !sharing && view !== 'grid';
}

// Drop a pin that points at nobody still in the call.
export function keptPin(pinnedSessionID: string | null, selfSessionID?: string, otherSessionID?: string): string | null {
    if (pinnedSessionID === selfSessionID || (pinnedSessionID && pinnedSessionID === otherSessionID)) {
        return pinnedSessionID;
    }
    return null;
}
