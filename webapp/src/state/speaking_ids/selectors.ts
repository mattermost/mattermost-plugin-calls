// Copyright (c) 2020-present Mattermost, Inc. All Rights Reserved.
// See LICENSE.txt for license information.

import {Channel} from '@mattermost/types/channels';
import {GlobalState} from '@mattermost/types/store';
import {createSelector} from 'reselect';
import {RootState} from 'src/reducers';
import {channelIDForCurrentCall, pluginReduxStore} from 'src/state/root_selectors';

const speakingIDsForCalls = (state: GlobalState): RootState['speakingIDs'] => {
    return pluginReduxStore(state).speakingIDs;
};

export const speakingIdsForCurrentCall: (state: GlobalState) => RootState['speakingIDs'][Channel['id']] =
    createSelector(
        speakingIDsForCalls,
        channelIDForCurrentCall,
        (ids, channelID) => ids[channelID] || {},
    );

export const isSpeakingForSession = (state: GlobalState, sessionID: string): boolean => {
    return Boolean(speakingIdsForCurrentCall(state)[sessionID]);
};

// In the order they started speaking, so the longest speaking comes first.
export const speakingIdsInChannel = (state: GlobalState, channelID: Channel['id']): string[] => {
    return Object.keys(speakingIDsForCalls(state)[channelID] ?? {});
};
