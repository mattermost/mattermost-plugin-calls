// Copyright (c) 2020-present Mattermost, Inc. All Rights Reserved.
// See LICENSE.txt for license information.

import {UserSessionState} from '@mattermost/calls-common/lib/types';
import ConnectedVideoTile from 'plugin/components/video_tile';
import type {VideoTileSize} from 'plugin/components/video_tile/video_tile';
import React from 'react';
import {useIntl} from 'react-intl';

type Props = {
    sessions: UserSessionState[];
    hiddenCount: number;
    profileImages: Record<string, string>;
    size: VideoTileSize;
    className: string;
    gridSize?: {columns: number; rows: number};
};

export default function CameraTiles({sessions, hiddenCount, profileImages, size, className, gridSize}: Props) {
    const {formatMessage} = useIntl();
    const sizeClass = gridSize ? ` ${className}--${gridSize.columns}x${gridSize.rows}` : '';

    return (
        <div
            className={className + sizeClass}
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
            {hiddenCount > 0 &&
            <div
                className={`RecordingView__moreTile RecordingView__moreTile--${size}`}
                data-testid='recording-more-tile'
            >
                {formatMessage({defaultMessage: '+{count}'}, {count: hiddenCount})}
            </div>
            }
        </div>
    );
}
