// Copyright (c) 2020-present Mattermost, Inc. All Rights Reserved.
// See LICENSE.txt for license information.

import {Channel} from '@mattermost/types/channels';
import {
    ActionCallEnded,
    ActionLocalSessionClose,
    ActionUnInitialized,
    ActionUserLeft,
    ActionUserMuted,
} from 'src/state/session/actions';

import {SESSION_STARTED_SPEAKING, SESSION_STOPPED_SPEAKING} from './action_types';

export const sessionStartedSpeaking = (channelID: Channel['id'], sessionID: string) => ({
    type: SESSION_STARTED_SPEAKING,
    data: {
        channelID,
        session_id: sessionID,
    },
});
export type ActionSessionStartedSpeaking = ReturnType<typeof sessionStartedSpeaking>

export const sessionStoppedSpeaking = (channelID: Channel['id'], sessionID: string) => ({
    type: SESSION_STOPPED_SPEAKING,
    data: {
        channelID,
        session_id: sessionID,
    },
});
export type ActionSessionStoppedSpeaking = ReturnType<typeof sessionStoppedSpeaking>

export type Actions =
  | ActionUnInitialized
  | ActionUserMuted
  | ActionUserLeft
  | ActionCallEnded
  | ActionLocalSessionClose
  | ActionSessionStartedSpeaking
  | ActionSessionStoppedSpeaking;
