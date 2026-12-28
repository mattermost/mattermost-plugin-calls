// Copyright (c) 2020-present Mattermost, Inc. All Rights Reserved.
// See LICENSE.txt for license information.

/* eslint-disable max-lines */
import '@mattermost/compass-ui/styles';

import {CallChannelState} from '@mattermost/calls-common/lib/types';
import {PluginAnalyticsRow} from '@mattermost/types/admin';
import {GlobalState} from '@mattermost/types/store';
import {getChannel as getChannelAction} from 'mattermost-redux/actions/channels';
import {Client4} from 'mattermost-redux/client';
import {getChannel, getCurrentChannel, getCurrentChannelId} from 'mattermost-redux/selectors/entities/channels';
import {getServerVersion} from 'mattermost-redux/selectors/entities/general';
import {getCurrentUserLocale} from 'mattermost-redux/selectors/entities/i18n';
import {getTheme} from 'mattermost-redux/selectors/entities/preferences';
import {getCurrentTeam, getCurrentTeamId} from 'mattermost-redux/selectors/entities/teams';
import {getCurrentUserId, isCurrentUserSystemAdmin} from 'mattermost-redux/selectors/entities/users';
import {isMinimumServerVersion} from 'mattermost-redux/utils/helpers';
import React, {useEffect} from 'react';
import {createRoot, Root} from 'react-dom/client';
import {defineMessage, FormattedMessage, injectIntl, IntlProvider} from 'react-intl';
import {Provider} from 'react-redux';
import {
    displayCallErrorModal,
    displayCallsTestModeUser,
    displayFreeTrial,
    displayGenericErrorModal,
    displayParticipantLimitReachedModal,
    fetchCallState,
    followThread,
    getCallsConfig,
    getCallsConfigEnvOverrides,
    getCallsStats,
    getCallsVersionInfo,
    leaveUser,
    loadProfilesByIdsIfMissing,
    openCallsUserSettings,
    selectRHSPost,
    setClientConnecting,
    showScreenSourceModal,
    showSwitchCallModal,
    syncChannelsCallState,
} from 'src/actions';
import {navigateToURL} from 'src/browser_routing';
import {syncCallClientToStore} from 'src/call_store_sync';
import CallClient, {CALL_EVENT, DisconnectReason} from 'src/clients/call';
import RestClient from 'src/clients/rest';
import AllowScreenSharing from 'src/components/admin_console_settings/allow_screen_sharing';
import EnableDMVideo from 'src/components/admin_console_settings/enable_dm_video';
import EnableRinging from 'src/components/admin_console_settings/enable_ringing';
import HiddenSetting from 'src/components/admin_console_settings/hidden_setting';
import EnableSIPOutbound from 'src/components/admin_console_settings/livekit_service/enable_sip_outbound';
import EnableSIPOutboundAllowlist from 'src/components/admin_console_settings/livekit_service/enable_sip_outbound_allowlist';
import LiveKitAPIKey from 'src/components/admin_console_settings/livekit_service/livekit_api_key';
import LiveKitAPISecret from 'src/components/admin_console_settings/livekit_service/livekit_api_secret';
import LiveKitPrivateURL from 'src/components/admin_console_settings/livekit_service/livekit_private_url';
import LiveKitSIPOutboundAllowedTeams from 'src/components/admin_console_settings/livekit_service/livekit_sip_outbound_allowed_teams';
import LiveKitURL from 'src/components/admin_console_settings/livekit_service/livekit_url';
import SIPOutboundAllowlist from 'src/components/admin_console_settings/livekit_service/sip_outbound_allowlist';
import MaxCallParticipants from 'src/components/admin_console_settings/max_call_participants';
import EnableLiveCaptions from 'src/components/admin_console_settings/recordings/enable_live_captions';
import EnableRecordings from 'src/components/admin_console_settings/recordings/enable_recordings';
import EnableTranscriptions from 'src/components/admin_console_settings/recordings/enable_transcriptions';
import JobServiceURL from 'src/components/admin_console_settings/recordings/job_service_url';
import LiveCaptionsLanguage from 'src/components/admin_console_settings/recordings/live_captions_language';
import LiveCaptionsModelSize from 'src/components/admin_console_settings/recordings/live_captions_model_size';
import LiveCaptionsNumThreadsPerTranscriber
    from 'src/components/admin_console_settings/recordings/live_captions_num_threads_per_transcriber';
import LiveCaptionsNumTranscribers
    from 'src/components/admin_console_settings/recordings/live_captions_num_transcribers';
import MaxRecordingDuration from 'src/components/admin_console_settings/recordings/max_recording_duration';
import RecordingQuality from 'src/components/admin_console_settings/recordings/recording_quality';
import TranscribeAPI from 'src/components/admin_console_settings/recordings/transcriber_api';
import TranscribeAPIAzureSpeechKey from 'src/components/admin_console_settings/recordings/transcriber_api_azure_speech_key';
import TranscribeAPIAzureSpeechRegion from 'src/components/admin_console_settings/recordings/transcriber_api_azure_speech_region';
import TranscriberModelSize from 'src/components/admin_console_settings/recordings/transcriber_model_size';
import TranscriberNumThreads from 'src/components/admin_console_settings/recordings/transcriber_num_threads';
import CallLiveCaptionsSection from 'src/components/admin_console_settings/sections/call_live_captions';
import CallRecordingsSection from 'src/components/admin_console_settings/sections/call_recordings';
import CallTranscriptionsSection from 'src/components/admin_console_settings/sections/call_transcriptions';
import GeneralSettingsSection from 'src/components/admin_console_settings/sections/general_settings';
import LiveKitServiceSection from 'src/components/admin_console_settings/sections/livekit_service';
import {
    SIPOutboundSection,
    SIPTrunkAddress,
    SIPTrunkAuthPassword,
    SIPTrunkAuthUsername,
    SIPTrunkID,
    SIPTrunkMediaEncryption,
    SIPTrunkModeSetting,
    SIPTrunkNumber,
    SIPTrunkStatusSetting,
    SIPTrunkTransport,
} from 'src/components/admin_console_settings/sip_outbound';
import TestMode from 'src/components/admin_console_settings/test_mode';
import {PostTypeCloudTrialRequest} from 'src/components/custom_post_types/post_type_cloud_trial_request';
import {PostTypeRecording} from 'src/components/custom_post_types/post_type_recording';
import {AudioInputPermissionsErr} from 'src/components/error_modal/error_messages';
import {
    IDStopRecordingConfirmation,
    StopRecordingConfirmation,
} from 'src/components/expanded_view/stop_recording_confirmation';
import {IncomingCallContainer} from 'src/components/incoming_calls/call_container';
import JoinCallWatcher from 'src/components/join_call_watcher';
import RecordingsFilePreview from 'src/components/recordings_file_preview';
import {makeSameChannelLinkClickHandler} from 'src/components/same_channel_link_click_handler';
import AudioDevicesSettingsSection from 'src/components/user_settings/audio_devices_settings_section';
import RaiseHandSettingsSection from 'src/components/user_settings/raise_hand_settings_section';
import ScreenSharingSettingsSection from 'src/components/user_settings/screen_sharing_settings_section';
import VideoDevicesSettingsSection from 'src/components/user_settings/video_devices_settings_section';
import {CALL_EVENT_POST_TYPE, CALL_RECORDING_POST_TYPE, CALL_TRANSCRIPTION_POST_TYPE, DisabledCallsErr, LEGACY_DESKTOP_JOIN_TIMEOUT_MS} from 'src/constants';
import {desktopNotificationHandler} from 'src/desktop_notifications';
import {
    dialPhoneNumber,
    endPhoneCallAfterFailedJoin,
    PhoneCallResponse,
    PhoneCallTarget,
    phoneDialingSupported,
    registerPhoneDialer,
    registerTelLinkDialing,
    watchPhoneCall,
} from 'src/phone_call';
import slashCommandsHandler from 'src/slash_commands';
import {localSessionClose, unInitialized} from 'src/state/session/actions';
import {sessionsInCurrentCall} from 'src/state/session/selectors';
import {CurrentCallDataDefault} from 'src/types/types';
import {getCallLink} from 'src/utils/call_link';
import {modals} from 'src/webapp_globals';

import {
    RECEIVED_CHANNEL_STATE,
} from './action_types';
import CallWidget from './components/call_widget';
import ChannelCallToast from './components/channel_call_toast';
import ChannelHeaderButton from './components/channel_header_button';
import ChannelHeaderDropdownButton from './components/channel_header_dropdown_button';
import ChannelHeaderMenuButton from './components/channel_header_menu_button';
import ChannelLinkLabel from './components/channel_link_label';
import {PostTypeEvent} from './components/custom_post_types/post_type_event';
import {PostTypeTranscription} from './components/custom_post_types/post_type_transcription';
import ExpandedView from './components/expanded_view';
import CompassIcon from './components/icons/compassIcon';
import ScreenSourceModal from './components/screen_source_modal';
import SwitchCallModal from './components/switch_call_modal';
import {
    handleDesktopJoinedCall,
} from './desktop';
import {makeJoinCallFromLink} from './join_call_from_link';
import {flushLogsToAccumulated, logDebug, logErr, logInfo, logWarn} from './log';
import {pluginId} from './manifest';
import reducer from './reducers';
import {
    areGroupCallsAllowed,
    callsExplicitlyDisabled,
    callsExplicitlyEnabled,
    channelHasCall,
    channelIDForCurrentCall,
    clientConnecting,
    defaultEnabled,
    dmVideoEnabled,
    getCallIDsByChannel,
    hasPermissionsToEnableCalls,
    hostIDForCallInChannel,
    isCloudStarter,
    isInCall,
    isParticipantLimitReached,
} from './selectors';
import {JOIN_CALL, keyToAction} from './shortcuts';
import {convertStatsToPanels} from './stats';
import {PhoneCallRequest, PluginRegistry, Store} from './types/mattermost-webapp';
import {
    desktopAcceptsPluginID,
    getCallsClient,
    getChannelURL,
    getPluginPath,
    getTranslations,
    getUserIDsForSessions,
    isCallsPopOut,
    isDMChannel,
    logClientEnvironment,
    playSound,
    resyncLiveCallState,
    sendDesktopEvent,
    setCallsGlobalCSSVars,
    shouldRenderDesktopWidget,
} from './utils';
import {
    handleCallEnd,
    handleCallHostChanged,
    handleCallJobState,
    handleCallStart,
    handleCaption,
    handleConfigChanged,
    handleHostLowerHand,
    handleHostRemoved,
    handleHostScreenOff,
    handleUserDismissedNotification,
    handleUserJoined,
    handleUserLeft,
    handleUserReaction,
    handleUserRemovedFromChannel,
    handleUserScreenOff,
    handleUserScreenOn,
    setParticipantRemovedChannelID,
} from './websocket_handlers';

export default class Plugin {
    private unsubscribers: (() => void)[];

    constructor() {
        this.unsubscribers = [];
    }

    private registerReconnectHandler(registry: PluginRegistry, _store: Store, handler: () => void) {
        registry.registerReconnectHandler(handler);
        this.unsubscribers.push(() => registry.unregisterReconnectHandler(handler));
    }

    private registerWebSocketEvents(registry: PluginRegistry, store: Store) {
        registry.registerWebSocketEventHandler(`custom_${pluginId}_channel_enable_voice`, (ev) => {
            store.dispatch({
                type: RECEIVED_CHANNEL_STATE,
                data: {id: ev.broadcast.channel_id, enabled: true},
            });
        });

        registry.registerWebSocketEventHandler(`custom_${pluginId}_channel_disable_voice`, (ev) => {
            store.dispatch({
                type: RECEIVED_CHANNEL_STATE,
                data: {id: ev.broadcast.channel_id, enabled: false},
            });
        });

        registry.registerWebSocketEventHandler(`custom_${pluginId}_call_start`, (ev) => {
            handleCallStart(store, ev);
        });

        registry.registerWebSocketEventHandler(`custom_${pluginId}_call_end`, (ev) => {
            handleCallEnd(store, ev);
        });

        // Channel-wide join/leave broadcasts keep the call post's participant list live for
        // observers who haven't joined the call. Connected users get session state from the
        // LiveKit room instead; the handlers ignore broadcasts for that channel.
        registry.registerWebSocketEventHandler(`custom_${pluginId}_user_joined`, (ev) => {
            handleUserJoined(store, ev);
        });

        registry.registerWebSocketEventHandler(`custom_${pluginId}_user_left`, (ev) => {
            handleUserLeft(store, ev);
        });

        registry.registerWebSocketEventHandler(`custom_${pluginId}_user_screen_on`, (ev) => {
            handleUserScreenOn(store, ev);
        });

        registry.registerWebSocketEventHandler(`custom_${pluginId}_user_screen_off`, (ev) => {
            handleUserScreenOff(store, ev);
        });

        registry.registerWebSocketEventHandler(`custom_${pluginId}_user_reacted`, (ev) => {
            handleUserReaction(store, ev);
        });

        registry.registerWebSocketEventHandler(`custom_${pluginId}_call_host_changed`, (ev) => {
            handleCallHostChanged(store, ev);
        });

        registry.registerWebSocketEventHandler(`custom_${pluginId}_call_job_state`, (ev) => {
            handleCallJobState(store, ev);
        });

        registry.registerWebSocketEventHandler(`custom_${pluginId}_user_dismissed_notification`, (ev) => {
            handleUserDismissedNotification(store, ev);
        });

        registry.registerWebSocketEventHandler(`custom_${pluginId}_caption`, (ev) => {
            handleCaption(store, ev);
        });

        registry.registerWebSocketEventHandler(`custom_${pluginId}_host_screen_off`, (ev) => {
            handleHostScreenOff(store, ev);
        });

        registry.registerWebSocketEventHandler(`custom_${pluginId}_host_lower_hand`, (ev) => {
            handleHostLowerHand(store, ev);
        });

        registry.registerWebSocketEventHandler(`custom_${pluginId}_host_removed`, (ev) => {
            handleHostRemoved(store, ev);
        });

        // Following are the core Mattermost Websocket event handlers which plugin reacts to.

        registry.registerWebSocketEventHandler('user_removed', (ev) => {
            handleUserRemovedFromChannel(store, ev);
        });

        registry.registerWebSocketEventHandler('config_changed', () => {
            handleConfigChanged(store);
        });
    }

    private initialize(registry: PluginRegistry, store: Store) {
        // Setting the base URL if present, in case MM is running under a subpath.
        if (window.basename) {
            // If present, we need to set the basename on both the client we use (RestClient)
            // and the default one (Client4) used by internal Redux actions. Not doing so
            // would break Calls widget on installations served under a subpath.
            RestClient.setUrl(window.basename);
            Client4.setUrl(window.basename);
        }

        // E2E hydration probe: lets tests wait until the plugin's WS-driven call state
        // (host/sessions) has landed in Redux before acting, rather than racing it. Reads
        // current state on each call, so there's no setup ordering to get wrong. With no
        // channelID it checks the call the local user is currently in. See MM-69019.
        window.e2eCallStateLoaded = (channelID?: string) => {
            const state = store.getState();
            const cid = channelID || channelIDForCurrentCall(state);
            return Boolean(cid && hostIDForCallInChannel(state, cid));
        };

        const theme = getTheme(store.getState());
        setCallsGlobalCSSVars(theme.sidebarBg);

        // Register root DOM element for Calls. This is where the widget will render.
        if (!document.getElementById('calls')) {
            const callsRoot = document.createElement('div');
            callsRoot.setAttribute('id', 'calls');
            document.body.appendChild(callsRoot);
        }
        this.unsubscribers.push(() => {
            document.getElementById('calls')?.remove();
        });

        registry.registerReducer(reducer);
        const sidebarChannelLinkLabelComponentID = registry.registerSidebarChannelLinkLabelComponent(ChannelLinkLabel);
        this.unsubscribers.push(() => registry.unregisterComponent(sidebarChannelLinkLabelComponentID));
        registry.registerChannelToastComponent(injectIntl(ChannelCallToast));
        registry.registerPostTypeComponent(CALL_EVENT_POST_TYPE, PostTypeEvent);
        registry.registerPostTypeComponent(CALL_RECORDING_POST_TYPE, PostTypeRecording);
        registry.registerPostTypeComponent(CALL_TRANSCRIPTION_POST_TYPE, PostTypeTranscription);
        registry.registerPostTypeComponent('custom_cloud_trial_req', PostTypeCloudTrialRequest);
        registry.registerNeedsTeamRoute('/expanded', injectIntl(ExpandedView));
        registry.registerGlobalComponent(injectIntl(SwitchCallModal));
        registry.registerGlobalComponent(injectIntl(ScreenSourceModal));
        registry.registerGlobalComponent(injectIntl(IncomingCallContainer));

        registry.registerUserSettings({
            id: pluginId,
            uiName: 'Calls',
            icon: 'icon-phone-in-talk',
            sections: [
                {
                    title: 'Audio devices settings',
                    component: AudioDevicesSettingsSection,
                },
                {
                    title: 'Screen sharing',
                    component: ScreenSharingSettingsSection,
                },
                {
                    title: 'Raise hand',
                    component: RaiseHandSettingsSection,
                },
            ],
        });

        registry.registerFilePreviewComponent((fi, post) => {
            return String(post?.type) === CALL_RECORDING_POST_TYPE;
        }, RecordingsFilePreview);

        registry.registerTranslations((locale: string) => {
            return getTranslations(locale);
        });

        registry.registerSlashCommandWillBePostedHook(async (message, args) => {
            return slashCommandsHandler(store, joinCall, dialNumber, message, args);
        });

        registry.registerDesktopNotificationHook?.(async (post, msgProps, channel, teamId, args) => {
            return desktopNotificationHandler(store, post, msgProps, channel, args);
        });

        const connectToCall = async (channelId: string, teamId?: string, title?: string, rootId?: string) => {
            if (clientConnecting(store.getState())) {
                return;
            }

            // Prefer the live window.callsClient over Redux state: the client
            // is the concrete "I am literally in a call right now" signal,
            // while Redux can be transiently stale during reload reconnect.
            // Falling back to Redux covers the case where the client hasn't
            // attached yet on initial load.
            const effectiveCurrentChannel = window.callsClient?.channelID || channelIDForCurrentCall(store.getState());

            if (!effectiveCurrentChannel) {
                // Not in any call - join the new one
                store.dispatch(setClientConnecting(true, channelId));
                connectCall(channelId, title, rootId);

                // following the thread only on join. On call start
                // this is done in the call_start ws event handler.
                if (channelHasCall(store.getState(), channelId)) {
                    followThread(store, channelId, teamId);
                }
            } else if (effectiveCurrentChannel !== channelId) {
                // In a different call - show switch modal
                store.dispatch(showSwitchCallModal(channelId));
            }

            // If already in this call, do nothing
        };

        const joinCall = async (channelId: string, teamId?: string, title?: string, rootId?: string) => {
            // Anyone can join a call already in progress.
            // If explicitly enabled, everyone can start calls.
            // In LiveMode (DefaultEnabled=true):
            //   - everyone can start a call unless it has been disabled
            // If explicitly disabled, no-one can start calls.
            // In TestMode (DefaultEnabled=false):
            //   - sysadmins can start a call, but they receive an ephemeral message (server-side)
            //   - non-sysadmins cannot start a call and are shown a prompt

            const explicitlyEnabled = callsExplicitlyEnabled(store.getState(), channelId);
            const explicitlyDisabled = callsExplicitlyDisabled(store.getState(), channelId);

            // Note: not super happy with using explicitlyDisabled both here and below, but wanted to keep the "able to start" logic confined to one place.
            if (channelHasCall(store.getState(), channelId) || explicitlyEnabled || (!explicitlyDisabled && defaultEnabled(store.getState()))) {
                // Our own session counts towards the limit, so a full call would refuse us. While connecting,
                // connectToCall drops the join anyway.
                if (clientConnecting(store.getState()) || isInCall(store.getState(), channelId)) {
                    return;
                }

                // Check the call being joined: the profile popover starts calls without opening the channel.
                if (isParticipantLimitReached(store.getState(), channelId)) {
                    if (isCloudStarter(store.getState())) {
                        store.dispatch(displayFreeTrial());
                        return;
                    }

                    store.dispatch(displayParticipantLimitReachedModal());
                    return;
                }

                await connectToCall(channelId, teamId, title, rootId);
                return;
            }

            if (explicitlyDisabled) {
                // UI should not have shown, so this is a response to a slash command.
                throw DisabledCallsErr;
            }

            // We are in TestMode (DefaultEnabled=false)
            if (isCurrentUserSystemAdmin(store.getState())) {
                // Rely on server side to send ephemeral message.
                await connectToCall(channelId, teamId, title, rootId);
            } else {
                store.dispatch(displayCallsTestModeUser());
            }
        };

        // Resolved once onActivate has loaded config and channel state.
        let resolveInitialStateLoaded: () => void;
        const initialStateLoaded = new Promise<void>((resolve) => {
            resolveInitialStateLoaded = resolve;
        });

        // Link-triggered joins have no caller to surface errors, so show the
        // same modal as /call join.
        const joinCallFromLink = makeJoinCallFromLink(initialStateLoaded, joinCall, (err) => {
            logErr('failed to join call from link', err);
            let msg = defineMessage({defaultMessage: 'An internal error occurred and prevented you from joining the call. Please try again.'});
            if (err === DisabledCallsErr) {
                msg = defineMessage({defaultMessage: 'Calls are disabled in this channel.'});
            }
            store.dispatch(displayGenericErrorModal(
                defineMessage({defaultMessage: 'Unable to start or join call'}),
                msg,
            ));
        });

        const connectPhoneCall = (channelID: string, phoneSession: PhoneCallResponse) => connectCall(channelID, '', '', phoneSession);
        const dialNumber = (number: string, target?: PhoneCallTarget) => dialPhoneNumber(store, number, connectPhoneCall, {target});
        this.unsubscribers.push(registerTelLinkDialing(store, connectPhoneCall));
        this.unsubscribers.push(registerPhoneDialer(dialNumber));

        let channelHeaderMenuButtonID: string;
        const unregisterChannelHeaderMenuButton = () => {
            if (channelHeaderMenuButtonID) {
                registry.unregisterComponent(channelHeaderMenuButtonID);
                channelHeaderMenuButtonID = '';
            }
        };
        this.unsubscribers.push(unregisterChannelHeaderMenuButton);
        const ChannelHeaderIcon = () => (
            <CompassIcon
                icon='phone'
                style={{fontSize: '18px', lineHeight: '18px', color: 'rgba(var(--center-channel-color-rgb), 0.64)'}}
            />
        );
        const ChannelHeaderDropdownText = () => (<FormattedMessage defaultMessage='Start call'/>);

        const phoneAction = phoneDialingSupported() ? ({number, userId, label}: PhoneCallRequest) => {
            dialNumber(number, {targetUserID: userId, label});
        } : undefined;

        const registerChannelHeaderMenuButton = () => {
            if (channelHeaderMenuButtonID) {
                return;
            }

            // Positional on purpose: see registerCallButtonAction's type.
            channelHeaderMenuButtonID = registry.registerCallButtonAction(
                ChannelHeaderButton,
                ChannelHeaderDropdownButton,
                async (channel) => {
                    // Before 12.4 this is the plugin's header button, whose tooltip already explains a full call in the
                    // open channel. On Cloud Starter that tooltip offers the free trial, which the click opens.
                    const state = store.getState();
                    const fullCallExplainedByTooltip = !isMinimumServerVersion(getServerVersion(state), 12, 4) &&
                        channel.id === getCurrentChannelId(state) &&
                        isParticipantLimitReached(state, channel.id) &&
                        !isCloudStarter(state);
                    if (fullCallExplainedByTooltip) {
                        return;
                    }
                    joinCall(channel.id, channel.team_id);
                },
                ChannelHeaderIcon,
                ChannelHeaderDropdownText,
                phoneAction,
                (channel) => getCallLink(store.getState(), channel),
                () => store.dispatch(openCallsUserSettings()),
            );
        };

        registerChannelHeaderMenuButton();

        // Admin settings and sections. Every setting or section should have a matching custom component
        // to allow for complete i18n support.

        // General settings

        registry.registerAdminConsoleCustomSection('GeneralSettings', GeneralSettingsSection);
        registry.registerAdminConsoleCustomSetting('DefaultEnabled', TestMode);
        registry.registerAdminConsoleCustomSetting('MaxCallParticipants', MaxCallParticipants);
        registry.registerAdminConsoleCustomSetting('AllowScreenSharing', AllowScreenSharing);
        registry.registerAdminConsoleCustomSetting('EnableDMVideo', EnableDMVideo);
        registry.registerAdminConsoleCustomSetting('EnableRinging', EnableRinging);

        // LiveKit Service
        registry.registerAdminConsoleCustomSection('LiveKitService', LiveKitServiceSection);
        registry.registerAdminConsoleCustomSetting('LiveKitURL', LiveKitURL);
        registry.registerAdminConsoleCustomSetting('LiveKitPrivateURL', LiveKitPrivateURL);
        registry.registerAdminConsoleCustomSetting('LiveKitAPIKey', LiveKitAPIKey);
        registry.registerAdminConsoleCustomSetting('LiveKitAPISecret', LiveKitAPISecret);
        registry.registerAdminConsoleCustomSetting('EnableSIPOutbound', EnableSIPOutbound);
        registry.registerAdminConsoleCustomSetting('EnableSIPOutboundAllowlist', EnableSIPOutboundAllowlist);

        registry.registerAdminConsoleCustomSection('SIPOutbound', SIPOutboundSection);
        registry.registerAdminConsoleCustomSetting('SIPTrunkMode', SIPTrunkModeSetting);
        registry.registerAdminConsoleCustomSetting('LiveKitSIPOutboundTrunkID', SIPTrunkID);
        registry.registerAdminConsoleCustomSetting('SIPTrunkAddress', SIPTrunkAddress);
        registry.registerAdminConsoleCustomSetting('SIPTrunkNumber', SIPTrunkNumber);
        registry.registerAdminConsoleCustomSetting('SIPTrunkAuthUsername', SIPTrunkAuthUsername);
        registry.registerAdminConsoleCustomSetting('SIPTrunkAuthPassword', SIPTrunkAuthPassword);

        // Owned by Calls v1. Declared (and rendered as nothing) only so the server masks them.
        registry.registerAdminConsoleCustomSetting('TURNStaticAuthSecret', HiddenSetting);
        registry.registerAdminConsoleCustomSetting('ICEServersConfigs', HiddenSetting);

        registry.registerAdminConsoleCustomSetting('SIPTrunkTransport', SIPTrunkTransport);
        registry.registerAdminConsoleCustomSetting('SIPTrunkMediaEncryption', SIPTrunkMediaEncryption);
        registry.registerAdminConsoleCustomSetting('SIPTrunkStatus', SIPTrunkStatusSetting);
        registry.registerAdminConsoleCustomSetting('SIPOutboundAllowlist', SIPOutboundAllowlist);
        registry.registerAdminConsoleCustomSetting('LiveKitSIPOutboundAllowedTeams', LiveKitSIPOutboundAllowedTeams);

        // Recordings
        registry.registerAdminConsoleCustomSection('CallRecordings', CallRecordingsSection);
        registry.registerAdminConsoleCustomSetting('EnableRecordings', EnableRecordings);
        registry.registerAdminConsoleCustomSetting('JobServiceURL', JobServiceURL);
        registry.registerAdminConsoleCustomSetting('MaxRecordingDuration', MaxRecordingDuration);
        registry.registerAdminConsoleCustomSetting('RecordingQuality', RecordingQuality);

        // Transcriptions
        registry.registerAdminConsoleCustomSection('CallTranscriptions', CallTranscriptionsSection);
        registry.registerAdminConsoleCustomSetting('EnableTranscriptions', EnableTranscriptions);
        registry.registerAdminConsoleCustomSetting('TranscribeAPI', TranscribeAPI);
        registry.registerAdminConsoleCustomSetting('TranscriberModelSize', TranscriberModelSize);
        registry.registerAdminConsoleCustomSetting('TranscriberNumThreads', TranscriberNumThreads);
        registry.registerAdminConsoleCustomSetting('TranscribeAPIAzureSpeechKey', TranscribeAPIAzureSpeechKey);
        registry.registerAdminConsoleCustomSetting('TranscribeAPIAzureSpeechRegion', TranscribeAPIAzureSpeechRegion);

        // Live Captions
        registry.registerAdminConsoleCustomSection('CallLiveCaptions', CallLiveCaptionsSection);
        registry.registerAdminConsoleCustomSetting('EnableLiveCaptions', EnableLiveCaptions);
        registry.registerAdminConsoleCustomSetting('LiveCaptionsModelSize', LiveCaptionsModelSize);
        registry.registerAdminConsoleCustomSetting('LiveCaptionsNumTranscribers', LiveCaptionsNumTranscribers);
        registry.registerAdminConsoleCustomSetting('LiveCaptionsNumThreadsPerTranscriber', LiveCaptionsNumThreadsPerTranscriber);
        registry.registerAdminConsoleCustomSetting('LiveCaptionsLanguage', LiveCaptionsLanguage);

        registry.registerSiteStatisticsHandler(async () => {
            let stats: Record<string, PluginAnalyticsRow> = {};
            try {
                const locale = getCurrentUserLocale(store.getState()) || 'en';
                stats = convertStatsToPanels(await getCallsStats(), getServerVersion(store.getState()), getTranslations(locale));
            } catch (err) {
                logErr(err);
            }
            return stats;
        });

        // Desktop API handlers
        if (window.desktopAPI?.onOpenScreenShareModal) {
            logDebug('registering desktopAPI.onOpenScreenShareModal');
            this.unsubscribers.push(window.desktopAPI.onOpenScreenShareModal(() => {
                logDebug('desktopAPI.onOpenScreenShareModal');
                store.dispatch(showScreenSourceModal());
            }));
        }

        if (window.desktopAPI?.onJoinCallRequest) {
            logDebug('registering desktopAPI.onJoinCallRequest');
            this.unsubscribers.push(window.desktopAPI.onJoinCallRequest((channelID: string) => {
                logDebug('desktopAPI.onJoinCallRequest');
                store.dispatch(showSwitchCallModal(channelID));
            }));
        }

        if (window.desktopAPI?.onCallsError) {
            logDebug('registering desktopAPI.onCallsError');

            // Desktop names the second argument callID, but the widget sends the call's channel ID.
            this.unsubscribers.push(window.desktopAPI.onCallsError((err: string, channelID?: string, errMsg?: string) => {
                logDebug('desktopAPI.onCallsError');
                store.dispatch(setClientConnecting(false));
                if (err === 'client-error') {
                    store.dispatch(displayCallErrorModal(new Error(errMsg), channelID));
                    endPhoneCallAfterFailedJoin(channelID);
                }
            }));
        }

        if (window.desktopAPI?.onOpenThreadForCalls) {
            logDebug('registering desktopAPI.onOpenThreadForCalls');
            this.unsubscribers.push(window.desktopAPI.onOpenThreadForCalls((threadID: string) => {
                logDebug('desktopAPI.onOpenThreadForCalls');
                store.dispatch(selectRHSPost(threadID));
            }));
        }

        if (window.desktopAPI?.onOpenStopRecordingModal) {
            logDebug('registering desktopAPI.onOpenStopRecordingModal');
            this.unsubscribers.push(window.desktopAPI.onOpenStopRecordingModal((channelID: string) => {
                logDebug('desktopAPI.onOpenStopRecordingModal');
                store.dispatch(modals.openModal({
                    modalId: IDStopRecordingConfirmation,
                    dialogType: StopRecordingConfirmation,
                    dialogProps: {
                        channelID,
                    },
                }));
            }));
        }

        if (window.desktopAPI?.onOpenCallsUserSettings) {
            logDebug('registering desktopAPI.onOpenCallsUserSettings');
            this.unsubscribers.push(window.desktopAPI.onOpenCallsUserSettings(() => {
                logDebug('desktopAPI.onOpenCallsUserSettings');
                store.dispatch(openCallsUserSettings());
            }));
        }

        // DEPRECATED: legacy Desktop API logic (<= 5.6.0)
        let legacyDesktopJoin: {channelID: string; timeout: ReturnType<typeof setTimeout>} | undefined;
        const clearLegacyDesktopJoin = () => {
            clearTimeout(legacyDesktopJoin?.timeout);
            legacyDesktopJoin = undefined;
        };
        this.unsubscribers.push(clearLegacyDesktopJoin);

        // A reply can arrive after its join timed out and another join began, so only a reply for the pending join's
        // channel ends it.
        const settleLegacyDesktopJoin = (channelID: string) => {
            if (legacyDesktopJoin?.channelID !== channelID) {
                return;
            }
            clearLegacyDesktopJoin();
            store.dispatch(setClientConnecting(false));
        };

        const connectCall = async (channelID: string, title?: string, rootId?: string, phoneSession?: PhoneCallResponse) => {
            let callWidgetRoot: Root | null = null;
            const unmountCallWidget = () => {
                if (callWidgetRoot) {
                    callWidgetRoot.unmount();
                    callWidgetRoot = null;
                }
            };

            // DEPRECATED
            let rootComponentID = '';
            const unregisterExpandedView = () => {
                if (rootComponentID) {
                    registry.unregisterComponent(rootComponentID);
                    rootComponentID = '';
                }
            };

            // The client this join created. A failed join removes only this one, so a previous call's client stays
            // in place when leaving that call fails.
            let joinClient: CallClient | undefined;

            // Once connecting has started, watchPhoneCall ends the phone call.
            let phoneCallWatched = false;

            // Undoes what this join set up and tells the user it failed.
            const handleFailedJoin = (err: Error) => {
                logErr(err);
                store.dispatch(setClientConnecting(false));
                unmountCallWidget();
                unregisterExpandedView();
                if (joinClient && window.callsClient === joinClient) {
                    delete window.callsClient;
                    delete window.currentCallData;
                }
                if (phoneSession && !phoneCallWatched) {
                    endPhoneCallAfterFailedJoin(channelID);
                }
                store.dispatch(displayCallErrorModal(err, channelID));
            };

            try {
                const channel = getChannel(store.getState(), channelID);

                // Flush any pending logs from previous call
                flushLogsToAccumulated();

                // Log separator for new call
                const isStarting = !channelHasCall(store.getState(), channelID);
                logInfo(`=== ${isStarting ? 'starting' : 'joining'} call at ${new Date().toISOString()}`);
                await logClientEnvironment();

                // Flush separator immediately (ensures desktop clients capture it)
                flushLogsToAccumulated();

                // Desktop handler
                const payload = {
                    callID: channelID,
                    title: title || '',
                    channelURL: getChannelURL(store.getState(), channel, getCurrentTeamId(store.getState())),
                    rootID: rootId || '',
                    startingCall: !channelHasCall(store.getState(), channelID),
                    ...(desktopAcceptsPluginID() && {pluginID: pluginId}),
                };
                if (window.desktopAPI?.joinCall) {
                    logDebug('desktopAPI.joinCall');
                    store.dispatch(setClientConnecting(true, channelID));

                    // Desktop resolves without a join when it declines one, despite its typings. It reports a call
                    // already running on another server itself, and an attempt to join the call it already has
                    // isn't a failure, so neither shows an error here.
                    const joined: {callID: string; sessionID: string} | undefined = await window.desktopAPI.joinCall(payload);
                    if (!joined) {
                        logWarn('desktop app declined to join the call');
                        store.dispatch(setClientConnecting(false));
                        if (phoneSession) {
                            endPhoneCallAfterFailedJoin(channelID);
                        }
                        return;
                    }
                    handleDesktopJoinedCall(store, joined);
                    store.dispatch(setClientConnecting(false));
                    return;
                } else if (shouldRenderDesktopWidget()) {
                    logDebug('sending join call message to desktop app');

                    // DEPRECATED: legacy Desktop API logic (<= 5.6.0)
                    store.dispatch(setClientConnecting(true, channelID));
                    sendDesktopEvent('calls-join-call', payload);

                    // Without an answer, this client would stay connecting and refuse every later join.
                    clearLegacyDesktopJoin();
                    legacyDesktopJoin = {
                        channelID,
                        timeout: setTimeout(() => {
                            legacyDesktopJoin = undefined;
                            logErr('desktop app did not answer calls-join-call');
                            store.dispatch(setClientConnecting(false));
                        }, LEGACY_DESKTOP_JOIN_TIMEOUT_MS),
                    };
                    return;
                }

                if (window.callsClient) {
                    // A previous call is still active (e.g. Switch Call). disconnect() resolves
                    // once teardown completes — by then the DISCONNECTED handler below has deleted
                    // window.callsClient — so we await it and fall through to start the new call.
                    await window.callsClient.disconnect();
                }

                const state = store.getState();

                joinClient = new CallClient();
                window.callsClient = joinClient;
                window.currentCallData = {...CurrentCallDataDefault};

                const locale = getCurrentUserLocale(state) || 'en';

                const callsRootEl = document.getElementById('calls');
                if (callsRootEl) {
                    callWidgetRoot = createRoot(callsRootEl);
                    callWidgetRoot.render(
                        <Provider store={store}>
                            <IntlProvider
                                locale={locale}
                                key={locale}
                                defaultLocale='en'
                                messages={getTranslations(locale)}
                            >
                                <CallWidget/>
                            </IntlProvider>
                        </Provider>,
                    );
                }

                // This is only needed to support desktop versions < 5.3 that
                // didn't implement the global widget and mounted the expanded view
                // on top of the center channel view.
                if (window.desktop) {
                    rootComponentID = registry.registerRootComponent(injectIntl(ExpandedView));
                }

                window.callsClient.on(CALL_EVENT.CONNECTED, () => store.dispatch(setClientConnecting(false)));

                window.callsClient.on(CALL_EVENT.DISCONNECTED, (reason?: DisconnectReason) => {
                    store.dispatch(setClientConnecting(false));

                    unmountCallWidget();
                    unregisterExpandedView();

                    if (window.callsClient) {
                        channelID = window.callsClient?.channelID ?? '';
                        const currentSessionID = window.callsClient?.getSessionID();
                        const currentUserID = getCurrentUserId(store.getState());

                        playSound('leave_self');

                        if (reason === DisconnectReason.PARTICIPANT_REMOVED) {
                            setParticipantRemovedChannelID(channelID);
                        } else {
                            setParticipantRemovedChannelID('');
                        }

                        delete window.callsClient;
                        delete window.currentCallData;

                        if (currentSessionID) {
                            store.dispatch(leaveUser(channelID, currentUserID, currentSessionID));
                        }
                        store.dispatch(localSessionClose(channelID));
                    }
                });

                window.callsClient.on(CALL_EVENT.ERROR, (err: Error) => {
                    // Permission errors are surfaced as inline alerts
                    if (err === AudioInputPermissionsErr) {
                        return;
                    }

                    store.dispatch(displayCallErrorModal(err, window.callsClient?.channelID));
                });

                syncCallClientToStore(window.callsClient, store, {getClient: () => window.callsClient});

                store.dispatch(setClientConnecting(true, channelID));

                const connectingClient = window.callsClient;
                const connecting = connectingClient.connect({channelID, title, threadID: rootId, session: phoneSession});
                if (phoneSession) {
                    watchPhoneCall(connectingClient, channelID, phoneSession.call_id, connecting);
                    phoneCallWatched = true;
                }
                connecting.catch((err: Error) => {
                    // If a concurrent DISCONNECTED teardown already cleaned up (it deletes
                    // window.callsClient) or a new call has since replaced this client, this
                    // is a stale error — skip the error flow to avoid a spurious modal.
                    if (window.callsClient !== connectingClient) {
                        return;
                    }

                    handleFailedJoin(err);
                });
            } catch (err) {
                handleFailedJoin(err as Error);
            }
        };
        const windowEventHandler = (ev: MessageEvent) => {
            if (ev.origin !== window.origin) {
                return;
            }
            if (ev.data?.type === 'connectCall') {
                connectCall(ev.data.channelID);
                followThread(store, ev.data.channelID, getCurrentTeamId(store.getState()));
            } else if (ev.data?.type === 'desktop-sources-modal-request' && !window.desktopAPI?.onOpenScreenShareModal) {
                // DEPRECATED: legacy Desktop API logic (<= 5.6.0)
                store.dispatch(showScreenSourceModal());
            } else if (ev.data?.type === 'calls-joined-call' && !window.desktopAPI?.joinCall) {
                // DEPRECATED: legacy Desktop API logic (<= 5.6.0)
                settleLegacyDesktopJoin(ev.data.message.callID);
                handleDesktopJoinedCall(store, ev.data.message);
            } else if (ev.data?.type === 'calls-join-request' && !window.desktopAPI?.onJoinCallRequest) {
                // we can assume that we are already in a call, since the global widget sent this.
                // DEPRECATED: legacy Desktop API logic (<= 5.6.0)
                store.dispatch(showSwitchCallModal(ev.data.message.callID));
            } else if (ev.data?.type === 'calls-error' && ev.data.message.err === 'client-error' && !window.desktopAPI?.onCallsError) {
                // DEPRECATED: legacy Desktop API logic (<= 5.6.0)
                settleLegacyDesktopJoin(ev.data.message.callID);
                store.dispatch(displayCallErrorModal(new Error(ev.data.message.errMsg), ev.data.message.callID));
                endPhoneCallAfterFailedJoin(ev.data.message.callID);
            } else if (ev.data?.type === 'calls-run-slash-command') {
                slashCommandsHandler(store, joinCall, dialNumber, ev.data.message, ev.data.args);
            } else if (ev.data?.type === 'calls-link-click' && !window.desktopAPI?.openLinkFromCalls) {
                // DEPRECATED: legacy Desktop API logic (<= 5.6.0)
                navigateToURL(ev.data.message.link);
            }
        };
        window.addEventListener('message', windowEventHandler);
        this.unsubscribers.push(() => {
            window.removeEventListener('message', windowEventHandler);
        });

        const channelHeaderMenuID = registry.registerChannelHeaderMenuAction(
            ChannelHeaderMenuButton,
            async () => {
                try {
                    const requested = callsExplicitlyDisabled(store.getState(), currChannelId);
                    const data = await RestClient.fetch<{ enabled?: unknown }>(`${getPluginPath()}/${currChannelId}`, {
                        method: 'post',
                        body: JSON.stringify({enabled: requested}),
                    });

                    // An untyped response comes back as a string; the server stored what was requested.
                    const enabled = typeof data?.enabled === 'boolean' ? data.enabled : requested;
                    store.dispatch({
                        type: RECEIVED_CHANNEL_STATE,
                        data: {id: currChannelId, enabled},
                    });
                } catch (err) {
                    logErr(err);
                }
            },
            (state: GlobalState) => {
                const channel = getCurrentChannel(state);
                if (!channel) {
                    return false;
                }
                return (areGroupCallsAllowed(state) || isDMChannel(channel)) && hasPermissionsToEnableCalls(state, channel.id);
            },
        );
        this.unsubscribers.push(() => registry.unregisterComponent(channelHeaderMenuID));

        // Returns false if the channels request fails.
        // fromWriter reads from the writer database instead of the read replica database, whose
        // lag could drop a live call that the sync would then end.
        const fetchChannels = async (skipChannelID: string, fromWriter: boolean): Promise<boolean> => {
            // Taken before the request so a call that starts while it is in flight isn't treated as ended.
            const knownCallIDs = getCallIDsByChannel(store.getState());

            const params = new URLSearchParams();
            if (fromWriter) {
                params.set('fresh', 'true');
            }

            let data: CallChannelState[];
            try {
                data = await RestClient.fetch<CallChannelState[]>(`${getPluginPath()}/channels?${params}`, {method: 'get'});
            } catch (err) {
                logErr(err);
                return false;
            }

            // The current call is skipped: its state comes from LiveKit and fetchCallState,
            // and loading it from this response could race those.
            if (skipChannelID) {
                logDebug('skipping channel from state loading', skipChannelID);
            }

            try {
                store.dispatch(syncChannelsCallState(data, {skipChannelID, knownCallIDs}));
            } catch (err) {
                logErr(err);
            }

            return true;
        };

        // Run onActivate once we're logged in.
        const unsubscribeActivateListener = store.subscribe(() => {
            if (getCurrentUserId(store.getState())) {
                onActivate();
            }
        });

        const onActivate = async (isReconnect = false) => {
            if (!getCurrentUserId(store.getState())) {
                // not logged in, returning. Shouldn't happen, but being defensive.
                return;
            }

            unsubscribeActivateListener();

            const requests = [store.dispatch(getCallsConfig()), store.dispatch(getCallsVersionInfo())];
            if (isCurrentUserSystemAdmin(store.getState())) {
                requests.push(store.dispatch(getCallsConfigEnvOverrides()));
            }

            const [configResult] = await Promise.all(requests);

            const sections = [
                {
                    title: 'Audio devices settings',
                    component: AudioDevicesSettingsSection,
                },
                ...(dmVideoEnabled(store.getState()) ? [{
                    title: 'Video devices settings',
                    component: VideoDevicesSettingsSection,
                }] : []),
                {
                    title: 'Screen sharing',
                    component: ScreenSharingSettingsSection,
                },
                {
                    title: 'Raise hand',
                    component: RaiseHandSettingsSection,
                },
            ];

            registry.registerUserSettings({
                id: pluginId,
                uiName: 'Calls',
                icon: 'icon-phone-in-talk',
                sections,
            });

            const currentCallChannelID = channelIDForCurrentCall(store.getState());

            // The pop out only tracks the current call. ExpandedView fetches its state on mount,
            // so only a reconnect needs to refetch it here.
            if (isCallsPopOut()) {
                await Promise.all([
                    store.dispatch(loadProfilesByIdsIfMissing(getUserIDsForSessions(sessionsInCurrentCall(store.getState())))),
                    store.dispatch(getChannelAction(currentCallChannelID)),
                ]);
                if (isReconnect && currentCallChannelID) {
                    logDebug('fetching call state via HTTP');
                    await store.dispatch(fetchCallState(currentCallChannelID));
                    resyncLiveCallState(currentCallChannelID);
                }
                return;
            }

            const channelsLoaded = await fetchChannels(currentCallChannelID, isReconnect);

            // Failed config or channels fetches leave defaults or missing state
            // in place, which would make link joins gate on wrong values. Link
            // joins time out instead.
            if (!configResult.error && channelsLoaded) {
                resolveInitialStateLoaded();
            }

            // If indeed we are in a call, fetch up-to-date state via HTTP. The server's
            // mute and raised hand are stale, so read the live values once that has landed.
            if (currentCallChannelID) {
                logDebug('fetching call state via HTTP');
                await store.dispatch(fetchCallState(currentCallChannelID));
                resyncLiveCallState(currentCallChannelID);
            }
        };

        this.unsubscribers.push(() => {
            if (window.callsClient) {
                window.callsClient.disconnect();
            }
            logDebug('resetting state');
            store.dispatch(unInitialized());
        });

        // Watch the URL for ?join_call=true and trigger a join when it appears.
        // Handles cross-channel link clicks and pasted URLs. Same-channel
        // clicks are handled by the click handler below since the URL never
        // changes in that case. Routes through joinCall (not connectToCall)
        // so URL-driven joins go through the same enabled/disabled, limit,
        // and test-mode gating as the regular UI buttons.
        registry.registerRootComponent(() => (
            <JoinCallWatcher onJoinCall={joinCallFromLink}/>
        ));

        // A dummy React component so we can access webapp's
        // WebSocket client through the provided hook. Just lovely.
        registry.registerGlobalComponent(() => {
            useEffect(() => {
                logDebug('registering ws reconnect handler');
                // eslint-disable-next-line max-nested-callbacks
                this.registerReconnectHandler(registry, store, () => {
                    logDebug('websocket reconnect handler');

                    // On Desktop, callsClient lives in the widget renderer so getCallsClient()
                    // is always falsy in the main-window renderer. Guard on channelIDForCurrentCall
                    // too so we don't wipe clientStateReducer while a call is active, and on
                    // clientConnecting so a join still in flight (Desktop's joinCall, a phone call
                    // being placed) keeps its connecting state and its guard against a second join.
                    if (!getCallsClient() && !channelIDForCurrentCall(store.getState()) && !clientConnecting(store.getState())) {
                        logDebug('resetting state');
                        store.dispatch(unInitialized());
                    }
                    onActivate(true);
                });
            }, []);

            return null;
        });
        this.registerWebSocketEvents(registry, store);

        let currChannelId = getCurrentChannelId(store.getState());

        // Same-channel join_call links: when the link target is the channel
        // we're already viewing, the webapp short-circuits navigation entirely
        // and the URL never updates — so JoinCallWatcher can't see it. Catch
        // those clicks here. Cross-channel clicks fall through to React Router
        // and are handled by JoinCallWatcher after navigation.
        const handleSameChannelLinkClick = makeSameChannelLinkClickHandler(
            () => getCurrentTeam(store.getState())?.name,
            () => getCurrentChannelId(store.getState()),
            () => getCurrentChannel(store.getState())?.name,
            joinCallFromLink,
        );
        document.addEventListener('click', handleSameChannelLinkClick, true);
        this.unsubscribers.push(() => document.removeEventListener('click', handleSameChannelLinkClick, true));

        this.unsubscribers.push(store.subscribe(() => {
            const currentChannelId = getCurrentChannelId(store.getState());
            if (currChannelId !== currentChannelId) {
                currChannelId = currentChannelId;
            }
        }));

        const handleKBShortcuts = (ev: KeyboardEvent) => {
            switch (keyToAction('global', ev)) {
            case JOIN_CALL:
                // We don't allow joining a new call from the pop-out window.
                if (!isCallsPopOut()) {
                    joinCall(getCurrentChannelId(store.getState()), getCurrentTeamId(store.getState()));
                }
                break;
            }
        };

        document.addEventListener('keydown', handleKBShortcuts, true);
        this.unsubscribers.push(() => document.removeEventListener('keydown', handleKBShortcuts, true));
    }

    uninitialize() {
        logDebug('uninitialize');
        this.unsubscribers.forEach((unsubscribe) => {
            unsubscribe();
        });
        this.unsubscribers = [];
    }
}

window.registerPlugin(pluginId, new Plugin() as Plugin);
