// Copyright (c) 2020-present Mattermost, Inc. All Rights Reserved.
// See LICENSE.txt for license information.

import {defineMessage, MessageDescriptor} from 'react-intl';

import type {ConnectionState} from './reducer';

const POOR_VIDEO_MESSAGE = defineMessage({defaultMessage: 'Your connection is poor. Video may pause.'});
const POOR_AUDIO_MESSAGE = defineMessage({defaultMessage: 'Call quality may be degraded due to unstable network conditions.'});
const RECONNECTING_MESSAGE = defineMessage({defaultMessage: 'Reconnecting to the call…'});

// There is only ever one notice for your own connection. Dismissing it hides it until the state changes.
export function ownConnectionNotice(state: ConnectionState, dismissedState: ConnectionState | null, videoMode: boolean): MessageDescriptor | null {
    if (state === 'good' || state === dismissedState) {
        return null;
    }
    if (state === 'reconnecting') {
        return RECONNECTING_MESSAGE;
    }
    return videoMode ? POOR_VIDEO_MESSAGE : POOR_AUDIO_MESSAGE;
}
