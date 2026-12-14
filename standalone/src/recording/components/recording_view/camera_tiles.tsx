// Copyright (c) 2020-present Mattermost, Inc. All Rights Reserved.
// See LICENSE.txt for license information.

import {UserSessionState} from '@mattermost/calls-common/lib/types';
import ConnectedVideoTile from 'plugin/components/video_tile';
import type {VideoTileSize} from 'plugin/components/video_tile/video_tile';
import React from 'react';

type Props = {
    sessions: UserSessionState[];
    profileImages: Record<string, string>;
    size: VideoTileSize;
    className: string;
};

export default function CameraTiles({sessions, profileImages, size, className}: Props) {
    return (
        <div
            className={className}
            data-testid='recording-camera-tiles'
        >
            {sessions.map((session) => (
                <ConnectedVideoTile
                    key={session.session_id}
                    sessionID={session.session_id}
                    size={size}
                    avatarURL={profileImages[session.user_id] ?? ''}
                />
            ))}
        </div>
    );
}
