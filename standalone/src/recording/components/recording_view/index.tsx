// Copyright (c) 2020-present Mattermost, Inc. All Rights Reserved.
// See LICENSE.txt for license information.

import './recording_view.scss';

import {GlobalState} from '@mattermost/types/store';
import {UserProfile} from '@mattermost/types/users';
import Avatar from 'plugin/components/avatar/avatar';
import {useFeaturedSession} from 'plugin/components/expanded_view/group_stage_order';
import {ParticipantsGrid} from 'plugin/components/expanded_view/participants_grid';
import ScreenSharePlayer from 'plugin/components/screen_share_player';
import {useScreenShareTrack} from 'plugin/components/use_screen_share_track';
import ConnectedVideoTile from 'plugin/components/video_tile';
import {getUserDisplayName, untranslatable} from 'plugin/utils';
import React, {useMemo} from 'react';
import {useIntl} from 'react-intl';
import {useSelector} from 'react-redux';
import ScreenIcon from 'src/components/icons/screen_icon';
import {ReactionStream} from 'src/components/reaction_stream/reaction_stream';
import Timestamp from 'src/components/timestamp';
import {callProfileImages} from 'src/recording/selectors';
import {
    hostIDForCurrentCall,
} from 'src/selectors';
import {cameraOnIdsForCurrentCall} from 'src/state/camera_on_ids/selectors';
import {speakingFeaturedSpeakerForCurrentCall} from 'src/state/featured_speaker/selectors';
import {screenSharingSessionForCurrentCall} from 'src/state/screen_sharing_ids/selectors';
import {profilesInCurrentCallMap, sessionsInCurrentCall} from 'src/state/session/selectors';

import CameraTiles from './camera_tiles';
import {
    getRecordingLayout,
    orderRecordingSessions,
    pickRecordingTiles,
    RECORDING_STRIP_VIDEO_TILES,
    recordingGridSize,
} from './recording_layout';

const RecordingView = () => {
    const {formatMessage} = useIntl();
    const callsClient = window.callsClient;
    const screenTrack = useScreenShareTrack()?.track ?? null;
    const screenSharingSession = useSelector(screenSharingSessionForCurrentCall);

    const profiles = useSelector(profilesInCurrentCallMap);
    const joinedSessions = useSelector(sessionsInCurrentCall);
    const presenterSessionID = screenSharingSession?.session_id;
    const sessions = useMemo(() => orderRecordingSessions(joinedSessions, presenterSessionID), [joinedSessions, presenterSessionID]);
    const profileImages = useSelector((state: GlobalState) => callProfileImages(state, callsClient?.channelID || ''));
    const cameraOnIDs = useSelector(cameraOnIdsForCurrentCall);
    const anyCameraOn = Object.values(cameraOnIDs).some(Boolean);

    // The last person to speak stays in the recording through pauses, so their tile doesn't come and go.
    const speakerSessionID = useFeaturedSession(sessions.map((session) => session.session_id), '') ?? undefined;

    const hostID = useSelector((state: GlobalState) => hostIDForCurrentCall(state));
    const speakingSessionID = useSelector(speakingFeaturedSpeakerForCurrentCall);

    if (!callsClient) {
        return null;
    }

    const layout = getRecordingLayout({anyCameraOn, sharing: Boolean(screenSharingSession), participantCount: sessions.length});

    // In the speaker view the speaker is on the stage, so the strip holds everyone else and needn't make room for them.
    const stageSession = layout === 'speaker' ? sessions.find((session) => session.session_id === speakerSessionID) : undefined;
    const stripTiles = pickRecordingTiles(
        stageSession ? sessions.filter((session) => session !== stageSession) : sessions,
        {
            isCameraOn: (sessionID) => Boolean(cameraOnIDs[sessionID]),
            presenterSessionID,
            speakerSessionID: stageSession ? undefined : speakerSessionID,
        },
        RECORDING_STRIP_VIDEO_TILES,
    );

    const renderScreenSharingPlayer = () => {
        let profile: UserProfile | null = null;
        for (let i = 0; i < sessions.length; i++) {
            if (sessions[i].session_id === screenSharingSession?.session_id) {
                profile = profiles[sessions[i].user_id];
                break;
            }
        }
        if (!profile) {
            return null;
        }

        const msg = `You're viewing ${getUserDisplayName(profile)}'s screen`;

        return (
            <div className='RecordingView__share'>
                <ScreenSharePlayer
                    track={screenTrack}
                    className='RecordingView__sharePlayer'
                    muted={true}
                    autoPlay={true}
                    onClick={(ev) => ev.preventDefault()}
                    controls={false}
                />

                <div className='RecordingView__sharePill'>
                    <ScreenIcon/>
                    <span>{msg}</span>
                </div>
            </div>
        );
    };

    const renderSpeaking = () => {
        const speakerSession = sessions.find((session) => session.session_id === speakingSessionID);
        const speakingProfile = speakerSession && profiles[speakerSession.user_id];

        if (!speakingProfile) {
            return null;
        }

        return (
            <div className='RecordingView__speaking'>
                <Avatar
                    size={20}
                    fontSize={14}
                    border={false}
                    borderGlowWidth={3}
                    url={profileImages[speakingProfile.id]}
                />
                <span className='RecordingView__speakingName'>{getUserDisplayName(speakingProfile)}</span>
                <span className='RecordingView__speakingLabel'>{untranslatable(' ')}{formatMessage({defaultMessage: 'is talking…'})}</span>
            </div>
        );
    };

    const hasScreenShare = layout === 'share' || layout === 'share-cameras';

    return (
        <div
            id='calls-recording-view'
            className='RecordingView'
            data-layout={layout}
        >
            <div className={`RecordingView__stage RecordingView__stage--${layout}`}>
                {layout === 'avatars' &&
                <ParticipantsGrid
                    callID={callsClient.channelID}
                    callHostID={hostID}
                    profiles={profiles}
                    sessions={sessions}
                    profileImages={profileImages}
                />
                }
                {layout === 'cameras' &&
                <CameraTiles
                    className='RecordingView__cameraGrid'
                    sessions={sessions}
                    hiddenCount={0}
                    profileImages={profileImages}
                    size='large'
                    gridSize={recordingGridSize(sessions.length)}
                />
                }
                {stageSession &&
                <div
                    className='RecordingView__speakerStage'
                    data-testid='recording-speaker-stage'
                >
                    <ConnectedVideoTile
                        key={stageSession.session_id}
                        sessionID={stageSession.session_id}
                        size='stage'
                        avatarURL={profileImages[stageSession.user_id] ?? ''}
                    />
                </div>
                }
                {hasScreenShare && renderScreenSharingPlayer()}
                {(layout === 'speaker' || layout === 'share-cameras') &&
                <CameraTiles
                    className='RecordingView__cameraStrip'
                    sessions={stripTiles.sessions}
                    hiddenCount={stripTiles.hiddenCount}
                    profileImages={profileImages}
                    size='small'
                />
                }
            </div>

            <div className='RecordingView__footer'>
                <div><Timestamp/></div>
                <span className='RecordingView__count'>
                    {untranslatable('• ')}{formatMessage({defaultMessage: '{count, plural, =1 {# participant} other {# participants}}'}, {count: sessions.length})}
                </span>
                {hasScreenShare && renderSpeaking()}
            </div>

            <div className='RecordingView__reactions'>
                <ReactionStream/>
            </div>
        </div>
    );
};

export default RecordingView;
