// Copyright (c) 2020-present Mattermost, Inc. All Rights Reserved.
// See LICENSE.txt for license information.

import './recording_view.scss';

import {GlobalState} from '@mattermost/types/store';
import {UserProfile} from '@mattermost/types/users';
import Avatar from 'plugin/components/avatar/avatar';
import {ParticipantsGrid} from 'plugin/components/expanded_view/participants_grid';
import ScreenSharePlayer from 'plugin/components/screen_share_player';
import {useScreenShareTrack} from 'plugin/components/use_screen_share_track';
import {alphaSortSessions, getUserDisplayName, stateSortSessions, untranslatable} from 'plugin/utils';
import React from 'react';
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
import {getRecordingLayout, orderCameraTiles} from './recording_layout';

const RecordingView = () => {
    const {formatMessage} = useIntl();
    const callsClient = window.callsClient;
    const screenTrack = useScreenShareTrack()?.track ?? null;
    const screenSharingSession = useSelector(screenSharingSessionForCurrentCall);

    const profiles = useSelector(profilesInCurrentCallMap);
    const sessions = useSelector((state: GlobalState) => sessionsInCurrentCall(state)
        .sort(alphaSortSessions(profiles))
        .sort(stateSortSessions(screenSharingSession?.session_id || '', true)));
    const profileImages = useSelector((state: GlobalState) => callProfileImages(state, callsClient?.channelID || ''));
    const anyCameraOn = useSelector((state: GlobalState) => Object.values(cameraOnIdsForCurrentCall(state)).some(Boolean));

    const hostID = useSelector((state: GlobalState) => hostIDForCurrentCall(state));
    const speakerSessionID = useSelector(speakingFeaturedSpeakerForCurrentCall);

    if (!callsClient) {
        return null;
    }

    const layout = getRecordingLayout({anyCameraOn, sharing: Boolean(screenSharingSession)});
    const cameraSessions = orderCameraTiles(sessions, (userID) => getUserDisplayName(profiles[userID]), screenSharingSession?.session_id);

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
        const speakerSession = sessions.find((session) => session.session_id === speakerSessionID);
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
                    sessions={cameraSessions}
                    profileImages={profileImages}
                    size='large'
                />
                }
                {hasScreenShare && renderScreenSharingPlayer()}
                {layout === 'share-cameras' &&
                <CameraTiles
                    className='RecordingView__cameraStrip'
                    sessions={cameraSessions}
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
