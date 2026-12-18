// Copyright (c) 2020-present Mattermost, Inc. All Rights Reserved.
// See LICENSE.txt for license information.

/* eslint-disable max-lines */
import {CallChannelState, CallState} from '@mattermost/calls-common/lib/types';
import {ClientError} from '@mattermost/client';
import {Channel} from '@mattermost/types/channels';
import {GlobalState} from '@mattermost/types/store';
import {UserTypes} from 'mattermost-redux/action_types';
import {getChannel as loadChannel} from 'mattermost-redux/actions/channels';
import {bindClientFunc} from 'mattermost-redux/actions/helpers';
import {getThread as fetchThread, setThreadFollow} from 'mattermost-redux/actions/threads';
import {getProfilesByIds as getProfilesByIdsAction} from 'mattermost-redux/actions/users';
import {getChannel} from 'mattermost-redux/selectors/entities/channels';
import {getCurrentTeamId} from 'mattermost-redux/selectors/entities/teams';
import {getThread} from 'mattermost-redux/selectors/entities/threads';
import {getCurrentUserId, getUser, isCurrentUserSystemAdmin} from 'mattermost-redux/selectors/entities/users';
import {ActionFunc, ActionFuncAsync, DispatchFunc, GetStateFunc} from 'mattermost-redux/types/actions';
import {generateId} from 'mattermost-redux/utils/helpers';
import {defineMessage, MessageDescriptor, PrimitiveType} from 'react-intl';
import {AnyAction, Dispatch} from 'redux';
import {batchActions} from 'redux-batched-actions';
import RestClient from 'src/clients/rest';
import {CloudFreeTrialModalAdmin, CloudFreeTrialModalUser, IDAdmin, IDUser} from 'src/cloud_pricing/modals';
import {ErrorModal, IdForErrorModel} from 'src/components/error_modal';
import {GenericErrorModal, IDGenericErrorModal} from 'src/components/generic_error_modal';
import {CallsInTestModeModal, IDTestModeUser} from 'src/components/modals';
import {JOINED_USER_NOTIFICATION_TIMEOUT, LIVE_CAPTION_TIMEOUT, RING_LENGTH} from 'src/constants';
import {logDebug, logErr} from 'src/log';
import {getPhoneCallProps, withoutSIPSessions} from 'src/phone_utils';
import {
    callDismissedNotification,
    channelHasCall,
    dmCalleeAnsweredAtForCurrentCall,
    getCallIDForChannel,
    getCallIDForCurrentCall,
    hostChangeAtForCallInChannel,
    incomingCalls,
    isCurrentUserOwnerOfCurrentCall,
    isPhoneCallInChannel,
    maxParticipants,
    ringingEnabled,
    ringingForCall,
    shouldPlayJoinUserSound,
    threadIDForCallInChannel,
} from 'src/selectors';
import {screenSharingCleared, userScreenShared} from 'src/state/screen_sharing_ids/actions';
import {callEnded, getSessionsMapFromSessions, sessionsReceived, userJoined, userLeft} from 'src/state/session/actions';
import {numSessionsInCallInChannel} from 'src/state/session/selectors';
import {Store} from 'src/types/mattermost-webapp';
import {CallConnectingPhase, CallsConfig, CallsStats, CallsVersionInfo, ChannelType, PhoneCallState} from 'src/types/types';
import {
    getCallsClientSessionID,
    getCallsWindow,
    getPluginPath,
    getUserIDsForSessions,
    isDMChannel,
    isGMChannel,
    notificationsStopRinging,
    playSound,
} from 'src/utils';
import {modals, notificationSounds, openPricingModal} from 'src/webapp_globals';

import {
    ADD_INCOMING_CALL,
    CALL_HOST,
    CALL_LIVE_CAPTIONS_STATE,
    CALL_REC_PROMPT_DISMISSED,
    CALL_RECORDING_STATE,
    CALL_STATE,
    CLIENT_CONNECTING,
    DID_RING_FOR_CALL,
    DISMISS_CALL,
    DM_CALLEE_ANSWERED_AT,
    HIDE_EXPANDED_VIEW,
    HIDE_SCREEN_SOURCE_MODAL,
    HIDE_SWITCH_CALL_MODAL,
    LIVE_CAPTION,
    LIVE_CAPTION_TIMEOUT_EVENT,
    LIVE_CAPTIONS_ENABLED,
    RECEIVED_CALLS_CONFIG,
    RECEIVED_CALLS_CONFIG_ENV_OVERRIDES,
    RECEIVED_CALLS_VERSION_INFO,
    RECEIVED_CHANNEL_STATE,
    RECORDINGS_ENABLED,
    REMOVE_INCOMING_CALL,
    RINGING_FOR_CALL,
    SHOW_EXPANDED_VIEW,
    SHOW_SCREEN_SOURCE_MODAL,
    SHOW_SWITCH_CALL_MODAL,
    SIP_OUTBOUND_ALLOWLIST_ENABLED,
    TRANSCRIBE_API,
    TRANSCRIPTIONS_ENABLED,
    USER_JOINED_TIMEOUT,
} from './action_types';

// liveCaptionReceived shows a caption and clears it after LIVE_CAPTION_TIMEOUT.
export const liveCaptionReceived = (channelID: string, userID: string, sessionID: string, displayName: string, text: string) => (dispatch: Dispatch) => {
    const caption = {
        channel_id: channelID,
        user_id: userID,
        session_id: sessionID,
        text,
        display_name: displayName,
        caption_id: generateId(),
    };
    dispatch({type: LIVE_CAPTION, data: caption});
    setTimeout(() => {
        dispatch({
            type: LIVE_CAPTION_TIMEOUT_EVENT,
            data: {channel_id: channelID, session_id: sessionID, caption_id: caption.caption_id},
        });
    }, LIVE_CAPTION_TIMEOUT);
};

export const showExpandedView = () => (dispatch: Dispatch) => {
    dispatch({
        type: SHOW_EXPANDED_VIEW,
    });
};

export const hideExpandedView = () => (dispatch: Dispatch) => {
    dispatch({
        type: HIDE_EXPANDED_VIEW,
    });
};

export const showSwitchCallModal = (targetID?: string) => (dispatch: Dispatch) => {
    dispatch({
        type: SHOW_SWITCH_CALL_MODAL,
        data: {
            targetID,
        },
    });
};

export const hideSwitchCallModal = () => (dispatch: Dispatch) => {
    dispatch({
        type: HIDE_SWITCH_CALL_MODAL,
    });
};

export const showScreenSourceModal = () => (dispatch: Dispatch) => {
    dispatch({
        type: SHOW_SCREEN_SOURCE_MODAL,
    });
};

export const hideScreenSourceModal = () => (dispatch: Dispatch) => {
    dispatch({
        type: HIDE_SCREEN_SOURCE_MODAL,
    });
};

export const getCallsConfig = (): ActionFuncAsync<CallsConfig> => {
    return bindClientFunc({
        clientFunc: () => RestClient.fetch<CallsConfig>(
            `${getPluginPath()}/config`,
            {method: 'get'},
        ),
        onSuccess: [RECEIVED_CALLS_CONFIG],
    });
};

export const getCallsConfigEnvOverrides = (): ActionFuncAsync<Record<string, string>> => {
    return bindClientFunc({
        clientFunc: () => RestClient.fetch<Record<string, string>>(
            `${getPluginPath()}/env`,
            {method: 'get'},
        ),
        onSuccess: [RECEIVED_CALLS_CONFIG_ENV_OVERRIDES],
    });
};

export const getCallsVersionInfo = (): ActionFuncAsync<CallsVersionInfo> => {
    return bindClientFunc({
        clientFunc: () => RestClient.fetch<CallsVersionInfo>(
            `${getPluginPath()}/version`,
            {method: 'get'},
        ),
        onSuccess: [RECEIVED_CALLS_VERSION_INFO],
    });
};

export const getCallActive = async (channelID: string) => {
    try {
        const res = await RestClient.fetch<{ active: boolean }>(
            `${getPluginPath()}/calls/${channelID}/active`,
            {method: 'get'},
        );
        return res.active;
    } catch (e) {
        return false;
    }
};

export const setRecordingsEnabled = (enabled: boolean) => (dispatch: Dispatch) => {
    dispatch({
        type: RECORDINGS_ENABLED,
        data: enabled,
    });
};

export const setSIPOutboundAllowlistEnabled = (enabled: boolean) => (dispatch: Dispatch) => {
    dispatch({
        type: SIP_OUTBOUND_ALLOWLIST_ENABLED,
        data: enabled,
    });
};

export const setTranscriptionsEnabled = (enabled: boolean) => (dispatch: Dispatch) => {
    dispatch({
        type: TRANSCRIPTIONS_ENABLED,
        data: enabled,
    });
};

export const setLiveCaptionsEnabled = (enabled: boolean) => (dispatch: Dispatch) => {
    dispatch({
        type: LIVE_CAPTIONS_ENABLED,
        data: enabled,
    });
};

export const setTranscribeAPI = (val: string) => (dispatch: Dispatch) => {
    dispatch({
        type: TRANSCRIBE_API,
        data: val,
    });
};

export const notifyAdminCloudFreeTrial = async () => {
    return RestClient.fetch(
        `${getPluginPath()}/cloud-notify-admins`,
        {method: 'post'},
    );
};

export const displayFreeTrial = () => {
    return async (dispatch: DispatchFunc, getState: GetStateFunc) => {
        const isAdmin = isCurrentUserSystemAdmin(getState());

        if (isAdmin) {
            dispatch(modals.openModal({
                modalId: IDAdmin,
                dialogType: CloudFreeTrialModalAdmin,
            }));
        } else {
            dispatch(modals.openModal({
                modalId: IDUser,
                dialogType: CloudFreeTrialModalUser,
            }));
        }

        return {};
    };
};

export const displayCloudPricing = () => {
    return async (_: DispatchFunc, getState: GetStateFunc) => {
        const isAdmin = isCurrentUserSystemAdmin(getState());
        if (!isAdmin) {
            return {};
        }

        openPricingModal()({trackingLocation: 'calls > '});
        return {};
    };
};

export const requestOnPremTrialLicense = async (users: number, termsAccepted: boolean, receiveEmailsAccepted: boolean) => {
    try {
        const response = await RestClient.fetch(
            `${RestClient.getBaseRoute()}/trial-license`,
            {
                method: 'post',
                body: JSON.stringify({
                    users,
                    terms_accepted: termsAccepted,
                    receive_emails_accepted: receiveEmailsAccepted,
                }),
            },
        );
        return {data: response};
    } catch (e) {
        // In the event that the status code returned is 451, this request has been blocked because it originated from an embargoed country
        const err = e as ClientError;
        return {error: err.message, data: {status: err.status_code}};
    }
};

// callID restricts the request to that call, so a late request can't end a newer
// call in the same channel.
export const hostEndCallForEveryone = (channelID: string, callID?: string) => {
    return RestClient.fetch(
        `${getPluginPath()}/calls/${channelID}/host/end`,
        {method: 'post', body: callID ? JSON.stringify({call_id: callID}) : undefined},
    );
};

export const displayCallErrorModal = (err: Error, channelID?: string) => (dispatch: Dispatch) => {
    dispatch(modals.openModal({
        modalId: IdForErrorModel,
        dialogType: ErrorModal,
        dialogProps: {
            channelID,
            err,
        },
    }));
};

export function prefetchThread(postId: string) {
    return async (dispatch: DispatchFunc, getState: GetStateFunc) => {
        const state = getState();
        const teamId = getCurrentTeamId(state);
        const currentUserId = getCurrentUserId(state);

        const thread = getThread(state, postId) ?? (await dispatch(fetchThread(currentUserId, teamId, postId, true))).data;

        return {data: thread};
    };
}

export const startCallRecording = (callID: string) => (dispatch: Dispatch) => {
    RestClient.fetch(
        `${getPluginPath()}/calls/${callID}/recording/start`,
        {method: 'post'},
    ).catch((err) => {
        dispatch({
            type: CALL_RECORDING_STATE,
            data: {
                callID,
                jobState: {
                    init_at: 0,
                    start_at: 0,
                    end_at: 0,
                    err: err.message,
                    error_at: Date.now(),
                },
            },
        });
    });
};

export const stopCallRecording = async (callID: string) => {
    return RestClient.fetch(
        `${getPluginPath()}/calls/${callID}/recording/stop`,
        {method: 'post'},
    );
};

export const recordingPromptDismissedAt = (callID: string, dismissedAt: number) => (dispatch: Dispatch) => {
    dispatch({
        type: CALL_REC_PROMPT_DISMISSED,
        data: {
            callID,
            dismissedAt,
        },
    });

    if (window.currentCallData) {
        window.currentCallData.recordingPromptDismissedAt = dismissedAt;
    }
};

export const displayCallsTestModeUser = () => {
    return async (dispatch: DispatchFunc) => {
        dispatch(modals.openModal({
            modalId: IDTestModeUser,
            dialogType: CallsInTestModeModal,
        }));

        return {};
    };
};

export const displayGenericErrorModal = (title: MessageDescriptor, message: MessageDescriptor, confirmText?: MessageDescriptor, messageValues?: Record<string, PrimitiveType>) => {
    return async (dispatch: DispatchFunc) => {
        dispatch(modals.openModal({
            modalId: IDGenericErrorModal,
            dialogType: GenericErrorModal,
            dialogProps: {
                title,
                message,
                confirmText,
                messageValues,
            },
        }));

        return {};
    };
};

// displayParticipantLimitReachedModal explains a Join that was refused because the call is at MaxCallParticipants.
// Mattermost's Start call menu replaces the header button whose tooltip used to say so.
export const displayParticipantLimitReachedModal = (): ActionFuncAsync => {
    return async (dispatch, getState) => {
        return dispatch(displayGenericErrorModal(
            defineMessage({defaultMessage: 'Unable to start or join call'}),
            defineMessage({defaultMessage: 'This call is at its maximum capacity of {count, plural, =1 {# participant} other {# participants}}.'}),
            undefined,
            {count: maxParticipants(getState())},
        ));
    };
};

export function incomingCallOnChannel(channelID: string, callID: string, callerID: string, startAt: number) {
    return async (dispatch: DispatchFunc, getState: GetStateFunc) => {
        let channel: Channel | undefined = getChannel(getState(), channelID);
        if (!channel) {
            const res = await dispatch(loadChannel(channelID));
            channel = res.data;
        }

        if (!channel || !(isDMChannel(channel) || isGMChannel(channel))) {
            return;
        }

        if (callDismissedNotification(getState(), channelID)) {
            return;
        }

        if (incomingCalls(getState()).findIndex((ic) => ic.callID === callID) >= 0) {
            return;
        }

        // Never send a notification for a call you started yourself, or a call you are currently in.
        const currentUserID = getCurrentUserId(getState());
        const currentCallID = getCallIDForCurrentCall(getState());
        if (currentUserID === callerID || currentCallID === callID) {
            return;
        }

        const caller = getUser(getState(), callerID);
        if (!caller) {
            await dispatch(getProfilesByIdsAction([callerID]));
        }

        dispatch({
            type: ADD_INCOMING_CALL,
            data: {
                callID,
                channelID,
                callerID,
                startAt,
                type: isDMChannel(channel) ? ChannelType.DM : ChannelType.GM,
            },
        });
    };
}

/**
 * joinUser thunk handles the side effects of a participant joining the call
 * `isFromInitialSync` is for participants we're catching up on at connect time (already in the room when we joined).
 */
export const joinUser = (channelID: string, userID: string, sessionID: string, isFromInitialSync = false) => {
    return (dispatch: DispatchFunc, getState: GetStateFunc) => {
        const state = getState();
        const currentUserID = getCurrentUserId(state);
        const isOurSession = sessionID === getCallsClientSessionID();
        const isSameUser = userID === currentUserID;
        const isDM = isDMChannel(getChannel(state, channelID));
        const amDMCaller = isDM && isCurrentUserOwnerOfCurrentCall(state);

        // Only play the join sound if we're in the call this event is about.
        if (window.callsClient?.channelID === channelID) {
            if (isOurSession) {
                // The DM or phone caller hears the outbound ringback instead of the join-self sound.
                const hearsRingback = (ringingEnabled(state) && amDMCaller) || isPhoneCallInChannel(state, channelID);
                if (!hearsRingback) {
                    playSound('join_self');
                }
            } else if (!isFromInitialSync && !isSameUser && shouldPlayJoinUserSound(state)) {
                playSound('join_user');
            }
        }

        // A DM call is answered the moment the other party joins, which is where its duration
        // should start counting from. Only the caller needs to observe this: the callee's own
        // answer moment is their join, which CallStatusTimer reads off the calls client.
        //
        // This lives here rather than in handleUserJoined because the plugin-WebSocket handler
        // deliberately skips renderers that own a live LiveKit client — which is exactly the
        // caller. joinUser is the one place every join funnels through: LiveKit's USER_JOINED,
        // the plugin WebSocket (observers), and the popout.
        const currentCallID = getCallIDForCurrentCall(state);
        if (currentCallID && window.callsClient?.channelID === channelID && !isSameUser &&
            amDMCaller && !dmCalleeAnsweredAtForCurrentCall(state)) {
            const answeredAt = Date.now();
            dispatch(setDMCalleeAnsweredAt(currentCallID, answeredAt));

            // Keep a copy on the window so an expanded view opened later picks up the same start
            // time instead of restarting the timer. CallStatusTimer syncs it into that store.
            const callsWindow = getCallsWindow();
            if (callsWindow.currentCallData) {
                callsWindow.currentCallData.dmCalleeAnsweredAt = answeredAt;
            }
        }

        // Ringing should stop once you accept on one device, the other devices should stop ringing.
        if (ringingEnabled(state) && isSameUser) {
            const callID = getCallIDForChannel(state, channelID);
            dispatch(removeIncomingCallNotification(callID));
            notificationsStopRinging();
        }

        dispatch(loadProfilesByIdsIfMissing([userID]));

        const userJoinedAction = userJoined(channelID, sessionID, userID, currentUserID);
        const userJoinedTimeoutAction = {
            type: USER_JOINED_TIMEOUT,
            data: {
                channelID,
                userID,
            },
        };

        if (isFromInitialSync && !isOurSession) {
            // Catching up on a session that was already in the room when we
            // joined (could be another user, or another device of ours).
            dispatch(batchActions([userJoinedAction, userJoinedTimeoutAction]));
        } else {
            dispatch(userJoinedAction);

            // Auto-dismiss the "X joined" banner after a delay.
            setTimeout(() => dispatch(userJoinedTimeoutAction), JOINED_USER_NOTIFICATION_TIMEOUT);
        }
    };
};

export const callEnd = (channelID: string) => {
    return (dispatch: DispatchFunc, getState: GetStateFunc) => {
        const callID = getCallIDForChannel(getState(), channelID);

        dispatch(callEnded(channelID, callID));
        dispatch(removeIncomingCallNotification(callID));
    };
};

export const leaveUser = (channelID: string, userID: string, sessionID: string) => {
    return (dispatch: DispatchFunc, getState: GetStateFunc) => {
        dispatch(userLeft(channelID, sessionID, userID));

        if (numSessionsInCallInChannel(getState(), channelID) === 0) {
            const callID = getCallIDForChannel(getState(), channelID);
            dispatch(callEnded(channelID, callID));
            dispatch(removeIncomingCallNotification(callID));
        }
    };
};

export const dismissIncomingCallNotification = (channelID: string, callID: string) => {
    return (dispatch: DispatchFunc) => {
        RestClient.fetch(
            `${getPluginPath()}/calls/${channelID}/dismiss-notification`,
            {method: 'post'},
        ).catch((e) => logErr(e));
        dispatch(removeIncomingCallNotification(callID));
        dispatch({
            type: DISMISS_CALL,
            data: {
                callID,
            },
        });
    };
};

export const removeIncomingCallNotification = (callID: string): ActionFunc => {
    return (dispatch: DispatchFunc) => {
        dispatch(stopRingingForCall(callID));
        dispatch({
            type: REMOVE_INCOMING_CALL,
            data: {
                callID,
            },
        });
        return {};
    };
};

export const ringForCall = (callID: string, sound: string) => {
    return (dispatch: DispatchFunc) => {
        notificationSounds?.ring(sound);

        // window.e2eNotificationsSoundedAt is added when running the e2e tests
        if (window.e2eNotificationsSoundedAt) {
            window.e2eNotificationsSoundedAt.push(Date.now());
        }

        // register we've rang, so we don't ring again ever for this call
        dispatch({
            type: RINGING_FOR_CALL,
            data: {
                callID,
            },
        });

        // window.e2eRingLength is added when running the e2e tests
        const ringLength = window.e2eRingLength ? window.e2eRingLength : RING_LENGTH;
        setTimeout(() => dispatch(stopRingingForCall(callID)), ringLength);
    };
};

export const stopRingingForCall = (callID: string): ActionFunc => {
    return (dispatch: DispatchFunc, getState: GetStateFunc) => {
        if (ringingForCall(getState(), callID)) {
            notificationsStopRinging();
        }
        dispatch({
            type: DID_RING_FOR_CALL,
            data: {
                callID,
            },
        });
        return {};
    };
};

export const loadProfilesByIdsIfMissing = (ids: string[]) => {
    return async (dispatch: DispatchFunc, getState: GetStateFunc) => {
        const missingIds = [];
        for (const id of ids) {
            if (!getState().entities.users.profiles[id]) {
                missingIds.push(id);
            }
        }
        if (missingIds.length > 0) {
            dispatch({type: UserTypes.RECEIVED_PROFILES, data: await RestClient.getProfilesByIds(missingIds)});
        }
    };
};

/**
 * This is the hydration action for the call state. It is used to set the initial state of the call when the page is loaded.
 * It is used to set the initial state of the call when the page is loaded when for example user joins an ongoing call,
 * or a client drop the connection and reconnects after a period of time.
 */
export const loadCallState = (channelID: string, call: PhoneCallState) => (dispatch: DispatchFunc, getState: GetStateFunc) => {
    const sessions = withoutSIPSessions(call.sessions);
    if (sessions.length > 0) {
        // This is async, which is expected as we are okay with setting the state while we wait
        // for any missing user profiles.
        dispatch(loadProfilesByIdsIfMissing(getUserIDsForSessions(sessions)));
    }

    dispatch(batchActions(callStateActions(getState(), channelID, call)));
};

const isDismissedByCurrentUser = (state: GlobalState, call: PhoneCallState) => {
    return Boolean(call.dismissed_notification?.[getCurrentUserId(state)]);
};

export const callStateActions = (state: GlobalState, channelID: string, call: PhoneCallState): AnyAction[] => {
    const actions: AnyAction[] = [];
    const sessions = withoutSIPSessions(call.sessions);

    actions.push({
        type: CALL_STATE,
        data: {
            ID: call.id,
            channelID,
            startAt: call.start_at,
            ownerID: call.owner_id,
            threadID: call.thread_id,
            phone: getPhoneCallProps(call),
        },
    });

    actions.push({
        type: CALL_RECORDING_STATE,
        data: {
            callID: channelID,
            jobState: call.recording,
        },
    });

    actions.push({
        type: CALL_LIVE_CAPTIONS_STATE,
        data: {
            callID: channelID,
            jobState: call.live_captions,
        },
    });

    if (call.screen_sharing_session_id) {
        const screenSharer = sessions.find((session) => session.session_id === call.screen_sharing_session_id);
        if (screenSharer?.user_id) {
            actions.push(userScreenShared(channelID, call.screen_sharing_session_id, screenSharer.user_id));
        }
    }

    actions.push({
        type: CALL_HOST,
        data: {
            channelID,
            hostID: call.host_id,
            hostChangeAt: hostChangeAtForCallInChannel(state, channelID) || call.start_at,
        },
    });

    if (isDismissedByCurrentUser(state, call)) {
        actions.push({
            type: DISMISS_CALL,
            data: {
                callID: call.id,
            },
        });
    }

    actions.push(sessionsReceived(channelID, getSessionsMapFromSessions(sessions)));

    return actions;
};

type SyncChannelsCallStateOptions = {

    // The channel of the call the user is in. Its state comes from LiveKit and fetchCallState.
    skipChannelID?: string;

    // Channel ID to call ID, taken before the channels request was sent.
    knownCallIDs: Record<string, string>;
};

/**
 * Reconciles the store with the server's list of channels and their active calls: loads new
 * calls, refreshes known ones and ends calls the server no longer has. Calls that ended while
 * the WebSocket was down would otherwise stay in the store, since their call_end event was missed.
 */
export const syncChannelsCallState = (channels: CallChannelState[], {skipChannelID, knownCallIDs}: SyncChannelsCallStateOptions) => {
    return (dispatch: DispatchFunc, getState: GetStateFunc) => {
        const actions: AnyAction[] = [];
        const newCalls: Array<{channelID: string, call: PhoneCallState}> = [];
        const channelsWithCall = new Set<string>();

        for (const channel of channels) {
            actions.push({
                type: RECEIVED_CHANNEL_STATE,
                data: {
                    id: channel.channel_id,
                    enabled: channel.enabled,
                },
            });

            const call = channel.call as PhoneCallState | undefined;
            if (call) {
                channelsWithCall.add(channel.channel_id);
            }

            if (channel.channel_id === skipChannelID || !call?.sessions?.length) {
                continue;
            }

            const storedCallID = getCallIDForChannel(getState(), channel.channel_id);
            if (storedCallID && storedCallID !== call.id) {
                dispatch(callEnd(channel.channel_id));
            }
            if (storedCallID !== call.id) {
                newCalls.push({channelID: channel.channel_id, call});
            }

            const sessions = withoutSIPSessions(call.sessions);
            if (sessions.length > 0) {
                dispatch(loadProfilesByIdsIfMissing(getUserIDsForSessions(sessions)));
            }
            actions.push(...callStateActions(getState(), channel.channel_id, call));

            // callStateActions only sets a sharer, so clear one whose stop event was missed.
            if (!call.screen_sharing_session_id) {
                actions.push(screenSharingCleared(channel.channel_id));
            }
        }

        for (const [channelID, callID] of Object.entries(knownCallIDs)) {
            if (channelID !== skipChannelID && !channelsWithCall.has(channelID) && getCallIDForChannel(getState(), channelID) === callID) {
                dispatch(callEnd(channelID));
            }
        }

        dispatch(batchActions(actions));

        if (ringingEnabled(getState())) {
            for (const {channelID, call} of newCalls) {
                if (!isDismissedByCurrentUser(getState(), call)) {
                    dispatch(incomingCallOnChannel(channelID, call.id, call.owner_id, call.start_at));
                }
            }
        }

        return {data: true};
    };
};

// The phase is read when connecting begins: a call already going in the channel is joined, and anything else, a phone
// call whose channel isn't known yet included, is started.
export const setClientConnecting = (value: boolean, channelID?: string) => (dispatch: Dispatch, getState: GetStateFunc) => {
    const phase: CallConnectingPhase = channelID && channelHasCall(getState(), channelID) ? 'joining' : 'starting';
    dispatch({
        type: CLIENT_CONNECTING,
        data: value,
        channelID,
        phase,
    });
};

export const hostMake = async (callID: string, newHostID: string) => {
    return RestClient.fetch(
        `${getPluginPath()}/calls/${callID}/host/make`,
        {
            method: 'post',
            body: JSON.stringify({new_host_id: newHostID}),
        },
    );
};

export const hostMute = async (callID: string, sessionID: string) => {
    return RestClient.fetch(
        `${getPluginPath()}/calls/${callID}/host/mute`,
        {
            method: 'post',
            body: JSON.stringify({session_id: sessionID}),
        },
    );
};

export const hostScreenOff = async (callID: string, sessionID: string) => {
    return RestClient.fetch(
        `${getPluginPath()}/calls/${callID}/host/screen-off`,
        {
            method: 'post',
            body: JSON.stringify({session_id: sessionID}),
        },
    );
};

export const hostLowerHand = async (callID: string, sessionID: string) => {
    return RestClient.fetch(
        `${getPluginPath()}/calls/${callID}/host/lower-hand`,
        {
            method: 'post',
            body: JSON.stringify({session_id: sessionID}),
        },
    );
};

export const hostRemove = async (callID?: string, sessionID?: string) => {
    if (!callID || !sessionID) {
        return {};
    }

    return RestClient.fetch(
        `${getPluginPath()}/calls/${callID}/host/remove`,
        {
            method: 'post',
            body: JSON.stringify({session_id: sessionID}),
        },
    );
};

export const hostMuteOthers = async (callID?: string) => {
    if (!callID) {
        return {};
    }

    return RestClient.fetch(
        `${getPluginPath()}/calls/${callID}/host/mute-others`,
        {method: 'post'},
    );
};

export const getCallsStats = async () => {
    return RestClient.fetch<CallsStats>(`${getPluginPath()}/stats`, {method: 'get'});
};

export const fetchCallState = (channelID: string): ActionFuncAsync => {
    return async (dispatch: DispatchFunc) => {
        try {
            const state = await RestClient.fetch<CallState>(
                `${getPluginPath()}/calls/${channelID}/state`,
                {method: 'get'},
            );
            dispatch(loadCallState(channelID, state));
        } catch (err) {
            logErr('fetchCallState failed', err);
        }
        return {};
    };
};

export const selectRHSPost = (postID: string): ActionFuncAsync => {
    return async (dispatch: DispatchFunc) => {
        if (window.ProductApi) {
            dispatch(window.ProductApi.selectRhsPost(postID));
        }
        return {};
    };
};

export const openCallsUserSettings = (): ActionFuncAsync => {
    return async (dispatch: DispatchFunc) => {
        if (window.WebappUtils && window.WebappUtils.openUserSettings) {
            dispatch(window.WebappUtils.openUserSettings({activeTab: 'com.mattermost.calls', isContentProductSettings: true}));
        }
        return {};
    };
};

export const setDMCalleeAnsweredAt = (callID: string, answeredAt: number) => ({
    type: DM_CALLEE_ANSWERED_AT,
    data: {
        callID,
        answeredAt,
    },
});

export async function followThread(store: Store, channelID: string, teamID?: string) {
    if (!teamID) {
        logDebug('followThread: no team for channel');
        return;
    }
    const threadID = threadIDForCallInChannel(store.getState(), channelID);
    if (threadID) {
        store.dispatch(setThreadFollow(getCurrentUserId(store.getState()), teamID, threadID, true));
    } else {
        logErr('Unable to follow call\'s thread, not registered in store');
    }
}
