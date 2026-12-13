// Copyright (c) 2020-present Mattermost, Inc. All Rights Reserved.
// See LICENSE.txt for license information.

import {useEffect, useState} from 'react';
import {CONNECTION_NOTICE_REARM_WAIT, ownConnectionNotice} from 'src/state/connection_quality/own_connection_notice';
import type {ConnectionState} from 'src/state/connection_quality/reducer';

export function useOwnConnectionNotice(state: ConnectionState, videoMode: boolean) {
    const [dismissedState, setDismissedState] = useState<ConnectionState | null>(null);

    // The dismissal clears once the connection has stayed good for CONNECTION_NOTICE_REARM_WAIT.
    useEffect(() => {
        if (state === 'good' && dismissedState) {
            const timer = window.setTimeout(() => setDismissedState(null), CONNECTION_NOTICE_REARM_WAIT);
            return () => window.clearTimeout(timer);
        }
        return undefined;
    }, [state, dismissedState]);

    return {
        notice: ownConnectionNotice(state, dismissedState, videoMode),
        dismiss: () => setDismissedState(state),
    };
}
