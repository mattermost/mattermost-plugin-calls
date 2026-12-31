// Copyright (c) 2020-present Mattermost, Inc. All Rights Reserved.
// See LICENSE.txt for license information.

import {Channel} from '@mattermost/types/channels';
import {ActionCallEnded, ActionLocalSessionClose, ActionUnInitialized} from 'src/state/session/actions';

import {FEATURED_SPEAKER_CHANGED} from './action_types';

export const featuredSpeakerChanged = (channelID: Channel['id'], sessionID: string | null) => ({
    type: FEATURED_SPEAKER_CHANGED,
    data: {
        channelID,
        session_id: sessionID,
    },
});
export type ActionFeaturedSpeakerChanged = ReturnType<typeof featuredSpeakerChanged>

export type Actions =
  | ActionUnInitialized
  | ActionCallEnded
  | ActionLocalSessionClose
  | ActionFeaturedSpeakerChanged;
