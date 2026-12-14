// Copyright (c) 2020-present Mattermost, Inc. All Rights Reserved.
// See LICENSE.txt for license information.

import {GlobalState} from '@mattermost/types/store';

import {storeKey} from './action_types';

//@ts-ignore GlobalState is not complete
const getState = (state: GlobalState) => state[storeKey] || {};

// Shared so useSelector sees the same value until a channel's avatars arrive.
const NO_PROFILE_IMAGES: Record<string, string> = Object.freeze({}) as Record<string, string>;

export const callProfileImages = (state: GlobalState, channelID: string) => {
    if (!getState(state).callProfileImages[channelID]) {
        return NO_PROFILE_IMAGES;
    }
    return getState(state).callProfileImages[channelID];
};
