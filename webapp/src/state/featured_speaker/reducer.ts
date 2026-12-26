// Copyright (c) 2020-present Mattermost, Inc. All Rights Reserved.
// See LICENSE.txt for license information.

import {Channel} from '@mattermost/types/channels';
import {Reducer} from 'redux';
import {CALL_END, LOCAL_SESSION_CLOSE, UN_INITIALIZED} from 'src/state/session/action_types';

import {FEATURED_SPEAKER_CHANGED} from './action_types';
import {Actions} from './actions';

type State = {
    [channelID: Channel['id']]: string;
}

const emptyState: State = {};

const removeChannel = (state: State, channelID: Channel['id']): State => {
    if (!(channelID in state)) {
        return state;
    }

    const nextState = {...state};
    delete nextState[channelID];
    return nextState;
};

export const reducer: Reducer<State, Actions> = (initialState = emptyState, action): State => {
    switch (action.type) {
    case UN_INITIALIZED: {
        return emptyState;
    }

    case FEATURED_SPEAKER_CHANGED: {
        const {channelID, session_id: sessionID} = action.data;
        if (!sessionID) {
            return removeChannel(initialState, channelID);
        }
        if (initialState[channelID] === sessionID) {
            return initialState;
        }
        return {...initialState, [channelID]: sessionID};
    }

    // The featured speaker only comes from LiveKit, so it goes stale once this client leaves the room.
    case LOCAL_SESSION_CLOSE:
    case CALL_END: {
        return removeChannel(initialState, action.data.channelID);
    }

    default:
        return initialState;
    }
};
