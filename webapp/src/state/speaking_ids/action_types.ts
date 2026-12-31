// Copyright (c) 2020-present Mattermost, Inc. All Rights Reserved.
// See LICENSE.txt for license information.

import {pluginId} from 'src/manifest';

export const SESSION_STARTED_SPEAKING = `${pluginId}_session_started_speaking` as const;
export const SESSION_STOPPED_SPEAKING = `${pluginId}_session_stopped_speaking` as const;
