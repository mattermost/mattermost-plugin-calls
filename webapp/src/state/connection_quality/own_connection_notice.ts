// Copyright (c) 2020-present Mattermost, Inc. All Rights Reserved.
// See LICENSE.txt for license information.

import {defineMessage, MessageDescriptor} from 'react-intl';

import type {ConnectionState} from './reducer';

const POOR_VIDEO_MESSAGE = defineMessage({defaultMessage: 'Your connection is poor. Video may pause.'});
const POOR_AUDIO_MESSAGE = defineMessage({defaultMessage: 'Call quality may be degraded due to unstable network conditions.'});
const RECONNECTING_MESSAGE = defineMessage({defaultMessage: 'Reconnecting to the call…'});

// A dismissed notice stays hidden through a flapping connection, and comes back once the connection has stayed good this long.
export const CONNECTION_NOTICE_REARM_WAIT = 20000;

const SEVERITY: Record<ConnectionState, number> = {good: 0, poor: 1, reconnecting: 2};

// There is only ever one notice for your own connection. Dismissing it hides that state and any milder one.
export function ownConnectionNotice(state: ConnectionState, dismissedState: ConnectionState | null, videoMode: boolean): MessageDescriptor | null {
    if (state === 'good' || (dismissedState && SEVERITY[state] <= SEVERITY[dismissedState])) {
        return null;
    }
    if (state === 'reconnecting') {
        return RECONNECTING_MESSAGE;
    }
    return videoMode ? POOR_VIDEO_MESSAGE : POOR_AUDIO_MESSAGE;
}
