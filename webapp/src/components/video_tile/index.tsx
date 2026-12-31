// Copyright (c) 2020-present Mattermost, Inc. All Rights Reserved.
// See LICENSE.txt for license information.

import {GlobalState} from '@mattermost/types/store';
import {getUser} from 'mattermost-redux/selectors/entities/users';
import React, {useState} from 'react';
import {useSelector} from 'react-redux';
import {useCameraTrack} from 'src/components/use_camera_track';
import {connectionStateForSession} from 'src/state/connection_quality/selectors';
import {screenSharingSessionForCurrentCall} from 'src/state/screen_sharing_ids/selectors';
import {sessionsInCurrentCallMap} from 'src/state/session/selectors';
import {isSpeakingForSession} from 'src/state/speaking_ids/selectors';
import {mirrorSelfView} from 'src/utils';

import VideoTile, {type VideoTileSize} from './video_tile';

type Props = {
    sessionID: string;
    size: VideoTileSize;
    isSelf?: boolean;
    isHost?: boolean;
    isSharingScreen?: boolean;
    hideMuteState?: boolean;
    hideName?: boolean;
    hideOverlays?: boolean;
    className?: string;
    avatarURL?: string;
};

export default function ConnectedVideoTile({sessionID, size, isSelf = false, isHost = false, isSharingScreen: isSharingScreenProp, hideMuteState = false, hideName = false, hideOverlays = false, className, avatarURL}: Props) {
    const session = useSelector((state: GlobalState) => sessionsInCurrentCallMap(state)?.[sessionID]);
    const profile = useSelector((state: GlobalState) => (session ? getUser(state, session.user_id) : undefined));
    const connectionState = useSelector((state: GlobalState) => connectionStateForSession(state, sessionID));
    const isSpeaking = useSelector((state: GlobalState) => isSpeakingForSession(state, sessionID));
    const isSharingFromStore = useSelector((state: GlobalState) => screenSharingSessionForCurrentCall(state)?.session_id === sessionID);
    const {state: cameraState, track} = useCameraTrack(sessionID);
    const [mirrorPreference] = useState(mirrorSelfView);

    if (!session) {
        return null;
    }

    return (
        <VideoTile
            session={session}
            profile={profile}
            track={track}
            cameraState={cameraState}
            connectionState={connectionState}
            isSpeaking={isSpeaking}
            size={size}
            isSelf={isSelf}
            isHost={isHost}
            isMirrored={isSelf && mirrorPreference}
            isSharingScreen={isSharingScreenProp ?? isSharingFromStore}
            hideMuteState={hideMuteState}
            hideName={hideName}
            hideOverlays={hideOverlays}
            className={className}
            avatarURL={avatarURL}
        />
    );
}
