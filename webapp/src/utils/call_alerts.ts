// Copyright (c) 2020-present Mattermost, Inc. All Rights Reserved.
// See LICENSE.txt for license information.

import {CallAlertState, CallAlertStates} from 'src/types/types';
import {CallAlertID} from 'src/video_mode';

export type CallAlertPatches = Partial<Record<CallAlertID, Partial<CallAlertState>>>;

// Build alerts from the previous state inside a setState updater: alert events often arrive in the same
// tick, and React batches them, so this.state.alerts can be stale.
export function withAlerts(alerts: CallAlertStates, patches: CallAlertPatches): CallAlertStates {
    const next = {...alerts};
    for (const [id, patch] of Object.entries(patches)) {
        next[id] = {...alerts[id], ...patch};
    }
    return next;
}
