// Copyright (c) 2020-present Mattermost, Inc. All Rights Reserved.
// See LICENSE.txt for license information.

import {Channel} from '@mattermost/types/channels';
import {GlobalState} from '@mattermost/types/store';
import {createSelector} from 'reselect';
import {RootState} from 'src/reducers';
import {channelIDForCurrentCall, pluginReduxStore} from 'src/state/root_selectors';
import {sessionsInCurrentCallMap} from 'src/state/session/selectors';

const cameraOnIDsForCalls = (state: GlobalState): RootState['cameraOnIDs'] => {
    return pluginReduxStore(state).cameraOnIDs;
};

export const cameraOnIdsForCurrentCall: (state: GlobalState) => RootState['cameraOnIDs'][Channel['id']] =
    createSelector(
        cameraOnIDsForCalls,
        channelIDForCurrentCall,
        (ids, channelID) => ids[channelID] || {},
    );

export const isCameraOnForSession = (state: GlobalState, sessionID: string): boolean => {
    return Boolean(cameraOnIdsForCurrentCall(state)[sessionID]);
};

// Whether another person has their camera on. My own sessions on other devices don't count.
export const isAnyOtherCameraOn = (state: GlobalState, selfSessionID: string): boolean => {
    const ids = cameraOnIdsForCurrentCall(state);
    const sessions = sessionsInCurrentCallMap(state);
    const myUserID = sessions?.[selfSessionID]?.user_id;
    return Object.keys(ids).some((sessionID) => {
        if (sessionID === selfSessionID || !ids[sessionID]) {
            return false;
        }
        return !myUserID || sessions?.[sessionID]?.user_id !== myUserID;
    });
};
