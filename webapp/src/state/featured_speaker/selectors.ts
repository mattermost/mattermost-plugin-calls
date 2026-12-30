// Copyright (c) 2020-present Mattermost, Inc. All Rights Reserved.
// See LICENSE.txt for license information.

import {GlobalState} from '@mattermost/types/store';
import {channelIDForCurrentCall, pluginReduxStore} from 'src/state/root_selectors';
import {isSpeakingForSession} from 'src/state/speaking_ids/selectors';

export const featuredSpeakerForCurrentCall = (state: GlobalState): string | null => {
    return pluginReduxStore(state).featuredSpeaker[channelIDForCurrentCall(state)] ?? null;
};

// The featured speaker only while they are speaking, for places that name who is talking right now.
export const speakingFeaturedSpeakerForCurrentCall = (state: GlobalState): string | null => {
    const featured = featuredSpeakerForCurrentCall(state);
    return featured && isSpeakingForSession(state, featured) ? featured : null;
};
