// Copyright (c) 2020-present Mattermost, Inc. All Rights Reserved.
// See LICENSE.txt for license information.

export const CALL_VIEWS = ['speaker', 'speaker-side', 'grid'] as const;

export type CallView = typeof CALL_VIEWS[number];

export type StagePerson = 'self' | 'other';

export type ShareFilmstrip = 'top' | 'side';

export type StageArrangement =
    | {kind: 'pip'}
    | {kind: 'side'}
    | {kind: 'grid'}
    | {kind: 'share'; filmstrip: ShareFilmstrip; largeTiles: boolean};

type StageInput = {
    view: CallView;
    sharing: boolean;
};

function shareArrangement(view: CallView): StageArrangement {
    switch (view) {
    case 'speaker':
        return {kind: 'share', filmstrip: 'top', largeTiles: false};
    case 'speaker-side':
        return {kind: 'share', filmstrip: 'side', largeTiles: false};
    case 'grid':
        return {kind: 'share', filmstrip: 'side', largeTiles: true};
    default: {
        const unknown: never = view;
        return unknown;
    }
    }
}

// How the two people in a 1:1 call are laid out. The other person is always the large one.
// A share always wins, while still following the selected view for filmstrip placement.
export function getStageArrangement({view, sharing}: StageInput): StageArrangement {
    if (sharing) {
        return shareArrangement(view);
    }

    switch (view) {
    case 'speaker':
        return {kind: 'pip'};
    case 'speaker-side':
        return {kind: 'side'};
    case 'grid':
        return {kind: 'grid'};
    default: {
        const unknown: never = view;
        return unknown;
    }
    }
}
