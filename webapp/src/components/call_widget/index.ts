// Copyright (c) 2020-present Mattermost, Inc. All Rights Reserved.
// See LICENSE.txt for license information.

import {GlobalState} from '@mattermost/types/store';
import {getChannel} from 'mattermost-redux/selectors/entities/channels';
import {getCurrentTeamId, getMyTeams, getTeam} from 'mattermost-redux/selectors/entities/teams';
import {getCurrentUser, getCurrentUserId, getUser, isCurrentUserSystemAdmin} from 'mattermost-redux/selectors/entities/users';
import {injectIntl} from 'react-intl';
import {connect} from 'react-redux';
import {bindActionCreators, Dispatch} from 'redux';
import {
    recordingPromptDismissedAt,
    selectRHSPost,
    showExpandedView,
    showScreenSourceModal,
    startCallRecording,
    stopCallRecording,
} from 'src/actions';
import {
    allowScreenSharing,
    clientConnecting,
    dmVideoEnabled,
    expandedView,
    getChannelUrlAndDisplayName,
    hostChangeAtForCurrentCall,
    hostControlNoticesForCurrentCall,
    hostIDForCurrentCall,
    isCurrentCallPhoneCall,
    isCurrentDMCallInCallingState,
    isRecordingInCurrentCall,
    multiPartyVideoEnabled,
    recentlyJoinedUsersInCurrentCall,
    recordingForCurrentCall,
    recordingsEnabled,
    sortedIncomingCalls,
    threadIDForCallInChannel,
    transcriptionsEnabled,
} from 'src/selectors';
import {isAnyOtherCameraOn, isCameraOnForSession} from 'src/state/camera_on_ids/selectors';
import {ownConnectionStateForCurrentCall} from 'src/state/connection_quality/selectors';
import {isCurrentPhoneCallActive, isCurrentPhoneCallRinging} from 'src/state/phone_legs/selectors';
import {screenSharingSessionForCurrentCall} from 'src/state/screen_sharing_ids/selectors';
import {
    profilesInCurrentCallMap,
    sessionForCurrentCall,
    sessionsForOtherUsersInCall,
    sessionsInCurrentCall,
    sessionsInCurrentCallMap,
} from 'src/state/session/selectors';
import {alphaSortSessions, getCallsClientSessionID, getUserIdFromDM, isDMChannel, stateSortSessions} from 'src/utils';
import {modals} from 'src/webapp_globals';

import CallWidget from './component';

const mapStateToProps = (state: GlobalState) => {
    // Using the channelID from the client since we could connect before
    // receiving the user connected event and still want to go ahead and show the widget.
    // Also, it would be possible to lose the event altogether if connecting to
    // the call while in a ws reconnection handler.
    const channel = getChannel(state, String(window.callsClient?.channelID));
    const currentUserID = getCurrentUserId(state);

    const screenSharingSession = screenSharingSessionForCurrentCall(state);

    const profiles = profilesInCurrentCallMap(state);
    const sessions = sessionsInCurrentCall(state)
        .sort(alphaSortSessions(profiles))
        .sort(stateSortSessions(screenSharingSession?.session_id || '', true));

    const {channelURL, channelDisplayName} = getChannelUrlAndDisplayName(state, channel);

    const callThreadID = threadIDForCallInChannel(state, channel?.id || '');

    let connectedDMUser;
    if (channel && isDMChannel(channel)) {
        const otherID = getUserIdFromDM(channel.name, currentUserID);
        connectedDMUser = getUser(state, otherID);
    }

    // Our session can be missing from the store while connecting, but the client already knows it.
    const currentSession = sessionForCurrentCall(state);
    const currentSessionID = currentSession?.session_id || getCallsClientSessionID();
    const otherSessions = sessionsForOtherUsersInCall(state);

    return {
        currentUserID,
        currentUserProfile: getCurrentUser(state),
        channel,
        team: getTeam(state, channel?.team_id || getCurrentTeamId(state)),
        channelURL,
        channelDisplayName,
        sessions,
        sessionsMap: sessionsInCurrentCallMap(state),
        currentSession,
        currentSessionID,
        profiles,
        callHostID: hostIDForCurrentCall(state),
        callHostChangeAt: hostChangeAtForCurrentCall(state),
        callRecording: recordingForCurrentCall(state),
        isRecording: isRecordingInCurrentCall(state),
        screenSharingSession,
        allowScreenSharing: allowScreenSharing(state),
        show: !expandedView(state),
        recentlyJoinedUsers: recentlyJoinedUsersInCurrentCall(state),
        hostNotices: hostControlNoticesForCurrentCall(state),
        wider: getMyTeams(state)?.length > 1,
        callsIncoming: sortedIncomingCalls(state),
        transcriptionsEnabled: transcriptionsEnabled(state),
        clientConnecting: clientConnecting(state),
        callThreadID,
        recordingsEnabled: recordingsEnabled(state),
        connectedDMUser,
        otherSessions,
        isAdmin: isCurrentUserSystemAdmin(state),
        isDMCalling: isCurrentDMCallInCallingState(state),
        isPhoneCall: isCurrentCallPhoneCall(state),
        isPhoneCallRinging: isCurrentPhoneCallRinging(state),
        isPhoneCallActive: isCurrentPhoneCallActive(state),
        dmVideoEnabled: dmVideoEnabled(state),
        multiPartyVideoEnabled: multiPartyVideoEnabled(state),
        isCameraOn: isCameraOnForSession(state, currentSessionID),
        isOtherCameraOn: isAnyOtherCameraOn(state, currentSessionID),
        ownConnectionState: ownConnectionStateForCurrentCall(state),
    };
};

const mapDispatchToProps = (dispatch: Dispatch) => bindActionCreators({
    showExpandedView,
    showScreenSourceModal,
    recordingPromptDismissedAt,
    selectRHSPost,
    startCallRecording,
    stopCallRecording,
    openModal: modals?.openModal,
}, dispatch);

export default injectIntl(connect(mapStateToProps, mapDispatchToProps)(CallWidget));
