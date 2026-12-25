// Copyright (c) 2020-present Mattermost, Inc. All Rights Reserved.
// See LICENSE.txt for license information.

/* eslint-disable max-lines */

import './expanded_view.scss';

import {UserSessionState} from '@mattermost/calls-common/lib/types';
import HandRightIcon from '@mattermost/compass-icons/components/hand-right';
import HandRightOutlineIcon from '@mattermost/compass-icons/components/hand-right-outline';
import {Channel} from '@mattermost/types/channels';
import {Post} from '@mattermost/types/posts';
import {Team} from '@mattermost/types/teams';
import {UserProfile} from '@mattermost/types/users';
import {IDMappedObjects} from '@mattermost/types/utilities';
import {Theme} from 'mattermost-redux/selectors/entities/preferences';
import {MediaControlBar, MediaController, MediaFullscreenButton} from 'media-chrome/dist/react';
import {AnimatePresence, domAnimation, LazyMotion, m, MotionConfig} from 'motion/react';
import React from 'react';
import {OverlayTrigger, Tooltip} from 'react-bootstrap';
import {IntlShape, MessageDescriptor} from 'react-intl';
import {RouteComponentProps} from 'react-router-dom';
import {hostMuteOthers, hostRemove} from 'src/actions';
import type {CallStoreSyncOptions} from 'src/call_store_sync';
import type CallClient from 'src/clients/call';
import {CALL_EVENT} from 'src/clients/call/constants';
import type {CameraError, DeviceStatus, ScreenShareTrack, ScreenSharingSession} from 'src/clients/call/types';
import {Badge} from 'src/components/badge';
import {CallStatusTimer} from 'src/components/call_status_timer';
import CameraControl from 'src/components/call_widget/camera_control';
import DeviceControl, {DeviceControlKind} from 'src/components/call_widget/device_control';
import {getSelectableDevices, getSelectedAudioDeviceId} from 'src/components/call_widget/device_selection';
import DotMenu, {DotMenuButton, DropdownMenu} from 'src/components/dot_menu/dot_menu';
import {AudioInputPermissionsErr} from 'src/components/error_modal/error_messages';
import CallParticipantRHS from 'src/components/expanded_view/call_participant_rhs';
import {LiveCaptionsStream} from 'src/components/expanded_view/live_captions_stream';
import {
    IDStopRecordingConfirmation,
    StopRecordingConfirmation,
} from 'src/components/expanded_view/stop_recording_confirmation';
import GenericModal from 'src/components/generic_modal';
import ChatThreadIcon from 'src/components/icons/chat_thread';
import CollapseIcon from 'src/components/icons/collapse';
import CompassIcon from 'src/components/icons/compassIcon';
import LeaveCallIcon from 'src/components/icons/leave_call_icon';
import MutedIcon from 'src/components/icons/muted_icon';
import ParticipantsIcon from 'src/components/icons/participants';
import RecordCircleIcon from 'src/components/icons/record_circle';
import RecordSquareIcon from 'src/components/icons/record_square';
import ScreenIcon from 'src/components/icons/screen_icon';
import ShareScreenIcon from 'src/components/icons/share_screen';
import UnshareScreenIcon from 'src/components/icons/unshare_screen';
import {ExpandedIncomingCallContainer} from 'src/components/incoming_calls/expanded_incoming_call_container';
import {LeaveCallMenu} from 'src/components/leave_call_menu';
import {ReactionStream} from 'src/components/reaction_stream/reaction_stream';
import ScreenSharePlayer from 'src/components/screen_share_player';
import {getOwnSharingText} from 'src/components/share_surface_text';
import {ALERTS_BEFORE_CONNECTION_NOTICE, CallAlertConfigs} from 'src/constants';
import {logDebug, logErr} from 'src/log';
import {
    keyToAction,
    LEAVE_CALL,
    MAKE_REACTION,
    MUTE_UNMUTE,
    PARTICIPANTS_LIST_TOGGLE,
    PUSH_TO_TALK,
    RAISE_LOWER_HAND,
    RECORDING_TOGGLE,
    reverseKeyMappings,
    SHARE_UNSHARE_SCREEN,
} from 'src/shortcuts';
import {CONNECTION_NOTICE_REARM_WAIT, ownConnectionNotice} from 'src/state/connection_quality/own_connection_notice';
import type {ConnectionState} from 'src/state/connection_quality/reducer';
import {ModalData} from 'src/types/mattermost-webapp';
import {
    CallAlertState,
    CallAlertStates,
    CallAlertStatesDefault,
    CallAlertType,
    CallJobReduxState,
    MediaDevices,
    RemoveConfirmationData,
} from 'src/types/types';
import {
    getCallsClient,
    getScreenStream,
    getUserDisplayName,
    isDMChannel,
    isFirefox,
    resyncLiveCallState,
    sendDesktopEvent,
    setCallsGlobalCSSVars,
    shareAudioWithScreen,
    untranslatable,
} from 'src/utils';
import {serverDismissedAt} from 'src/utils/clock_skew';
import {CallAlertID, CAMERA_ALERT_IDS, CAMERA_ERROR_ALERT_IDS, isVideoMode, showCameras} from 'src/video_mode';
import styled, {createGlobalStyle, css} from 'styled-components';

import {MORPH_FADE_MS, MORPH_STEP_MS} from './avatar_morph';
import CallHeader, {HeaderWarning} from './call_header';
import {CallSettingsButton} from './call_settings';
import {chatDrawerCloseMotion, DRAWER_ID, isChatDrawerCloseRequest, TemporaryClassChatDrawerOpenMotion} from './chat_drawer_motion';
import ControlsButton, {CallThreadIcon, MentionsCounter, UnreadDot} from './controls_button';
import DMVideoStage from './dm_video_stage';
import GlobalBanner from './global_banner';
import GroupVideoStage from './group_video_stage';
import MediaPresence from './media_presence';
import CallNoticeStack from './notice_stack/call_notice_stack';
import {ParticipantsGrid} from './participants_grid';
import {ReactionButton, ReactionButtonRef} from './reaction_button';
import ReactionRiseMotion from './reaction_rise_motion';
import RecordingInfoPrompt from './recording_info_prompt';
import {RemoveConfirmation} from './remove_confirmation';
import {prefersReducedMotion} from './self_view/self_view_position';
import {CallView} from './stage_layout';

const MEDIA_EXIT_EASE = [0.4, 0, 1, 1] as const;

// The avatars carry the swap between the grid and the stage (see avatar_morph), so neither view
// animates in. The grid fades out as the avatars leave it; the stage stays while its tiles shrink.
const mediaExit = (holdMs: number) => ({
    exit: {
        opacity: 0,
        transition: prefersReducedMotion() ? {duration: 0} : {delay: holdMs / 1000, duration: MORPH_FADE_MS / 1000, ease: MEDIA_EXIT_EASE},
    },
});

interface Props extends RouteComponentProps {
    intl: IntlShape,
    theme: Theme,
    show: boolean,
    currentUserID: string,
    currentTeamID: string,
    profiles: IDMappedObjects<UserProfile>,
    sessions: UserSessionState[],
    sessionsMap: { [sessionID: string]: UserSessionState },
    currentSession?: UserSessionState,
    callHostID: string,
    callHostChangeAt: number,
    callRecording?: CallJobReduxState,
    isRecording: boolean,
    hideExpandedView: () => void,
    showScreenSourceModal: () => void,
    selectRhsPost?: (postID: string) => void,
    prefetchThread: (postId: string) => void,
    closeRhs?: () => void,
    isRhsOpen?: boolean,
    screenSharingSession?: UserSessionState,
    channel?: Channel,
    channelTeam?: Team,
    channelDisplayName: string;
    connectedDMUser: UserProfile | undefined,
    threadID: Post['id'],
    threadUnreadReplies: number | undefined,
    threadUnreadMentions: number | undefined,
    rhsSelectedThreadID?: string,
    allowScreenSharing: boolean,
    recordingsEnabled: boolean,
    recordingMaxDuration: number,
    startCallRecording: (callID: string) => void,
    recordingPromptDismissedAt: (callID: string, dismissedAt: number) => void,
    transcriptionsEnabled: boolean,
    isAdmin: boolean,
    hostControlsAllowed: boolean,
    openModal: <P>(modalData: ModalData<P>) => void;
    otherSessions: UserSessionState[];
    isDMCalling: boolean;
    clientConnecting: boolean;
    dmVideoEnabled: boolean;
    multiPartyVideoEnabled?: boolean;
    isPhoneCall: boolean;
    isCameraOn: boolean;
    isOtherCameraOn: boolean;
    ownConnectionState: ConnectionState;
    syncCallClientToStore: (client: CallClient, options: CallStoreSyncOptions) => () => void;
    fetchCallState: (channelID: string) => Promise<unknown>;
}

interface State {
    screenTrack: ScreenShareTrack | null,
    showParticipantsList: boolean,
    showLiveCaptions: boolean,
    showFirefoxScreenShareWarning: boolean,
    micStatus: DeviceStatus,
    alerts: CallAlertStates,
    removeConfirmation: RemoveConfirmationData | null,
    leaveMenuOpen: boolean,
    deviceMenu: DeviceControlKind | null,
    audioInputs: MediaDeviceInfo[],
    audioOutputs: MediaDeviceInfo[],
    currentAudioInputDevice: MediaDeviceInfo | null,
    currentAudioOutputDevice: MediaDeviceInfo | null,

    // The most severe connection state whose notice was dismissed; it clears once the connection has stayed good for CONNECTION_NOTICE_REARM_WAIT.
    dismissedConnectionState: ConnectionState | null,

    // Your own layout for this window, null until you pick one. It is not shared, and it goes away with the window.
    callView: CallView | null,
}

// The host webapp renders the reply box asynchronously, so it may take a moment to appear.
const CHAT_FOCUS_ATTEMPTS = 20;
const CHAT_FOCUS_INTERVAL_MS = 50;
const CHAT_INPUT_SELECTOR = `#${DRAWER_ID} textarea, #${DRAWER_ID} [contenteditable="true"]`;

const StyledMediaController = styled(MediaController)`
    width: 100%;
    height: 100%;
    max-height: calc(100% - 32px);
    background-color: transparent;
    margin-top: auto;
    margin-bottom: auto;

    #screen-player {
        width: 100%;
        height: 100%;
        object-fit: contain;
    }
`;

const StyledMediaControlBar = styled(MediaControlBar)`
    position: relative;
    display: flex;
    flex-direction: row;
    justify-content: flex-end;
    background-color: rgba(0, 0, 0, 0.5);
    z-index: 1;
`;

const StyledMediaFullscreenButton = styled(MediaFullscreenButton)`
    font-size: 18px;
    background-color: transparent;
`;

export default class ExpandedView extends React.PureComponent<Props, State> {
    private readonly emojiButtonRef: React.RefObject<ReactionButtonRef>;
    private expandedRootRef = React.createRef<HTMLDivElement>();
    private pushToTalk = false;
    private callClientUnsubscribers: Array<() => void> = [];
    private connectionNoticeRearmTimer?: number;
    private chatFocusTimer?: number;
    private chatOpenedFromButton = false;
    private chatClosing = false;

    static contextType = window.ProductApi.WebSocketProvider;
    declare context: React.ContextType<typeof window.ProductApi.WebSocketProvider>;

    #unlockNavigation?: () => void;

    private genStyle: () => Record<string, React.CSSProperties> = () => {
        setCallsGlobalCSSVars(this.props.theme.sidebarBg);

        return {
            root: {
                display: 'flex',
                height: '100vh',
                color: 'white',
                flex: '1',
            },
            main: {
                position: 'relative',
                display: 'flex',
                flexDirection: 'column',
                flex: '1',
                background: 'var(--calls-bg)',

                // Minimum z-index value needed to prevent the onboarding widget on the bottom left from showing on top.
                zIndex: '101',
            },
            headerSpreader: {
                marginRight: 'auto',
            },
            controls: {
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                padding: '12px',
                width: '100%',
                gap: '8px',
            },
            centerControls: {
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                gap: '8px',
            },
            topContainer: {
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                fontSize: '14px',
                lineHeight: '20px',
                fontWeight: 600,
                padding: '8px',
                margin: '0 12px',
                gap: '4px',
                height: '56px',
            },
            screenContainer: {
                display: 'flex',
                flex: 1,
                flexDirection: 'column',
                justifyContent: 'center',
                alignItems: 'center',
                maxWidth: 'calc(100% - 16px)',
                background: 'rgba(var(--button-color-rgb), 0.08)',
                borderRadius: '8px',
                margin: '0 12px',
            },
            screenSharingMsg: {
                display: 'flex',
                alignItems: 'center',
                gap: '4px',
                background: 'var(--calls-bg)',
                padding: '4px 8px',
                borderRadius: '12px',
                lineHeight: '12px',
                fontSize: '10px',
                fontWeight: 600,
                letterSpacing: '0.02em',
                color: 'var(--button-color)',
                margin: '4px',
            },
            rhs: {
                display: 'flex',
                flexDirection: 'column',
                width: '280px',
                background: 'var(--center-channel-bg)',
                color: 'var(--center-channel-color)',
                margin: 0,
                padding: 0,
                overflow: 'auto',
                gap: '10px',
            },
            rhsHeaderContainer: {
                position: 'sticky',
                top: '0',
                background: 'var(--center-channel-bg)',
            },
            rhsHeader: {
                display: 'flex',
                alignItems: 'center',
                background: 'rgba(var(--center-channel-color-rgb), 0.04)',
                borderBottom: '1px solid rgba(var(--center-channel-color-rgb), 0.08)',
                fontFamily: 'Metropolis, sans-serif',
                fontWeight: 600,
                fontSize: '16px',
                padding: '0 16px',
                height: '56px',
                lineHeight: '56px',
            },
        };
    };

    private style = this.genStyle();

    constructor(props: Props) {
        super(props);
        this.emojiButtonRef = React.createRef();
        this.state = {
            screenTrack: null,
            showParticipantsList: false,
            showLiveCaptions: false,
            showFirefoxScreenShareWarning: false,
            micStatus: 'starting',
            alerts: CallAlertStatesDefault,
            removeConfirmation: null,
            leaveMenuOpen: false,
            deviceMenu: null,
            audioInputs: [],
            audioOutputs: [],
            currentAudioInputDevice: null,
            currentAudioOutputDevice: null,
            dismissedConnectionState: null,
            callView: null,
        };

        if (window.opener) {
            const callsClient = window.opener.callsClient;
            callsClient?.on(CALL_EVENT.DISCONNECTED, () => window.close());

            // don't allow navigation in expanded window e.g. permalinks in rhs
            this.#unlockNavigation = props.history.block((tx) => {
                if (window.desktopAPI?.openLinkFromCalls) {
                    logDebug('desktopAPI.openLinkFromCalls');
                    window.desktopAPI.openLinkFromCalls(tx.pathname);
                } else {
                    // DEPRECATED: legacy Desktop API logic (<= 5.6.0)
                    sendDesktopEvent('calls-link-click', {link: tx.pathname});
                }
                return false;
            });

            // Set the inter-window actions
            window.callActions = {
                setRecordingPromptDismissedAt: this.props.recordingPromptDismissedAt,
                setMissingScreenPermissions: this.setMissingScreenPermissions,
            };

            // Set the current state
        } else if (window.desktop) {
            // TODO: remove this as soon as we support opening a window from desktop app.
            props.history.listen((_, action) => {
                if (action === 'REPLACE') {
                    // don't hide expanded view when location is replaced e.g. permalink/id is quietly removed after permalink nav occurred
                    return;
                }

                // navigation changed, hide expanded view e.g. a permalink was clicked in rhs
                this.props.hideExpandedView();
            });
        }
    }

    setMissingScreenPermissions = (missing: boolean, forward?: boolean) => {
        this.setState({
            alerts: {
                ...this.state.alerts,
                missingScreenPermissions: {
                    ...this.state.alerts.missingScreenPermissions,
                    active: missing,
                    show: missing,
                },
            },
        });

        if (forward && window.opener?.callActions?.setMissingScreenPermissions) {
            window.opener.callActions.setMissingScreenPermissions(missing);
        }
    };

    handleBlur = () => {
        if (this.pushToTalk) {
            getCallsClient()?.mute();
            this.pushToTalk = false;
            this.forceUpdate();
        }
    };

    handleKeyUp = (ev: KeyboardEvent) => {
        // Release first so focus moving into an editor mid-hold can't leave the mic open.
        if (this.pushToTalk && keyToAction('popout', ev) === PUSH_TO_TALK) {
            getCallsClient()?.mute();
            this.pushToTalk = false;
            this.forceUpdate();
            return;
        }

        if (isActiveElementInteractable() && !this.expandedRootRef.current?.contains(document.activeElement)) {
            return;
        }

        // Disabling Alt+ sequences as they would show the window menu on Linux Desktop.
        if (window.opener?.desktop && (ev.key === 'Alt' || ev.altKey)) {
            ev.preventDefault();
            ev.stopImmediatePropagation();
        }
    };

    handleKBShortcuts = (ev: KeyboardEvent) => {
        if ((!this.props.show || !window.callsClient) && !window.opener) {
            return;
        }

        if (isActiveElementInteractable() && !this.expandedRootRef.current?.contains(document.activeElement)) {
            return;
        }

        switch (keyToAction('popout', ev)) {
        case PUSH_TO_TALK:
            if (this.pushToTalk || !this.canUnmute()) {
                return;
            }
            getCallsClient()?.unmute();
            this.pushToTalk = true;
            this.forceUpdate();
            break;
        case MUTE_UNMUTE:
            this.onMuteToggle();
            break;
        case RAISE_LOWER_HAND:
            if (!isDMChannel(this.props.channel)) {
                this.onRaiseHandToggle();
            }
            break;
        case MAKE_REACTION:
            this.emojiButtonRef.current?.toggle();
            break;
        case SHARE_UNSHARE_SCREEN:
            this.onShareScreenToggle();
            break;
        case PARTICIPANTS_LIST_TOGGLE:
            this.onParticipantsListToggle();
            break;
        case LEAVE_CALL:
            this.onDisconnectClick();
            break;
        case RECORDING_TOGGLE:
            this.onRecordToggle();
            break;
        }
    };

    setAudioDevices = (devices: MediaDevices) => {
        this.setState({
            audioInputs: devices.inputs,
            audioOutputs: devices.outputs,
            currentAudioInputDevice: getCallsClient()?.currentAudioInputDevice ?? this.state.currentAudioInputDevice,
            currentAudioOutputDevice: getCallsClient()?.currentAudioOutputDevice ?? this.state.currentAudioOutputDevice,
            alerts: {
                ...this.state.alerts,
                missingAudioInput: {
                    ...this.state.alerts.missingAudioInput,
                    active: devices.inputs.length === 0,
                    show: devices.inputs.length === 0,
                },
            },
        });
    };

    onLeaveMenuOpen = (open: boolean) => {
        this.setState({leaveMenuOpen: open});
    };

    onDisconnectClick = () => {
        this.props.hideExpandedView();
        const callsClient = getCallsClient();
        if (callsClient) {
            logDebug('ExpandedView.onDisconnectClick: user left call');
            callsClient.disconnect();
            if (window.opener) {
                window.close();
            }
        }
    };

    // Unmuting before the muted mic track is published would make LiveKit publish a second track that ignores mute.
    canUnmute() {
        return this.state.micStatus !== 'starting' && this.state.micStatus !== 'missing';
    }

    onMuteToggle = () => {
        if (this.pushToTalk) {
            return;
        }

        // Muting only flips the flag, so it always goes through.
        const muted = this.isMuted();
        if (muted && !this.canUnmute()) {
            return;
        }

        const callsClient = getCallsClient();
        if (muted) {
            logDebug('ExpandedView.onMuteToggle: unmuting (user toggled on)');
            callsClient?.unmute();
        } else {
            logDebug('ExpandedView.onMuteToggle: muting (user toggled off)');
            callsClient?.mute();
        }
    };

    isMuted() {
        return this.props.currentSession ? !this.props.currentSession.unmuted : true;
    }

    isHandRaised() {
        return this.props.currentSession ? this.props.currentSession.raised_hand > 0 : false;
    }

    isVideoMode() {
        return isVideoMode({
            dmVideoEnabled: this.props.dmVideoEnabled,
            multiPartyVideoEnabled: Boolean(this.props.multiPartyVideoEnabled),
            channel: this.props.channel,
            isPhoneCall: this.props.isPhoneCall,
            clientConnecting: this.props.clientConnecting,
            canPublishCamera: Boolean(getCallsClient()?.canPublishCamera()),
        });
    }

    onDeviceMenuChange = (kind: DeviceControlKind, open: boolean) => {
        this.setState({deviceMenu: open ? kind : null});
    };

    onAudioInputDeviceClick = (device: MediaDeviceInfo) => {
        if (device.deviceId !== this.state.currentAudioInputDevice?.deviceId) {
            logDebug(`ExpandedView.onAudioInputDeviceClick: switching audio input to '${device.label}'`);
            getCallsClient()?.setAudioInputDevice(device);
        }
    };

    onAudioOutputDeviceClick = (device: MediaDeviceInfo) => {
        if (device.deviceId !== this.state.currentAudioOutputDevice?.deviceId) {
            logDebug(`ExpandedView.onAudioOutputDeviceClick: switching audio output to '${device.label}'`);
            getCallsClient()?.setAudioOutputDevice(device);
        }
        this.setState({currentAudioOutputDevice: device});
    };

    // Only the newest camera error shows, and all of them clear once the camera turns on.
    setCameraErrorAlert = (alertID: CallAlertID | null) => {
        this.setState((prevState) => {
            const alerts = {...prevState.alerts};
            CAMERA_ALERT_IDS.forEach((id) => {
                const show = id === alertID;
                alerts[id] = {active: show, show};
            });
            return {alerts};
        });
    };

    rearmConnectionNoticeWhenStable = () => {
        window.clearTimeout(this.connectionNoticeRearmTimer);
        if (this.props.ownConnectionState === 'good' && this.state.dismissedConnectionState) {
            this.connectionNoticeRearmTimer = window.setTimeout(() => {
                this.setState({dismissedConnectionState: null});
            }, CONNECTION_NOTICE_REARM_WAIT);
        }
    };

    dismissOwnConnectionNotice = () => {
        this.setState({dismissedConnectionState: this.props.ownConnectionState});
    };

    focusChatInput = (attempt = 0) => {
        if (!this.isChatOpen()) {
            return;
        }
        const input = document.querySelector<HTMLElement>(CHAT_INPUT_SELECTOR);
        if (input) {
            input.focus({preventScroll: true});
            return;
        }
        if (attempt < CHAT_FOCUS_ATTEMPTS) {
            this.chatFocusTimer = window.setTimeout(() => this.focusChatInput(attempt + 1), CHAT_FOCUS_INTERVAL_MS);
        }
    };

    isChatOpen(props: Props = this.props) {
        return Boolean(props.isRhsOpen && props.rhsSelectedThreadID === props.threadID);
    }

    onRecordToggle = async () => {
        if (!this.props.channel) {
            logErr('channel should be defined');
            return;
        }

        if (this.props.isRecording) {
            logDebug('ExpandedView.onRecordToggle: stopping recording');
            this.props.openModal({
                modalId: IDStopRecordingConfirmation,
                dialogType: StopRecordingConfirmation,
                dialogProps: {
                    channelID: this.props.channel.id,
                },
            });
        } else {
            logDebug('ExpandedView.onRecordToggle: starting recording');
            await this.props.startCallRecording(this.props.channel.id);
        }
    };

    doShareScreen = async () => {
        const callsClient = getCallsClient();
        if (window.desktopAPI?.openScreenShareModal) {
            logDebug('desktopAPI.openScreenShareModal');
            window.desktopAPI.openScreenShareModal();
        } else if (window.opener) {
            // Popout: Firefox blocks getDisplayMedia in the unfocused opener where
            // the Room lives. Capture here (focused), then publish via shareScreenWithStream.
            const preCapture = await getScreenStream('', shareAudioWithScreen()).catch(() => null);
            if (preCapture) {
                const ok = await callsClient?.shareScreenWithStream(preCapture);
                if (ok) {
                    window.screenSharingTrackId = preCapture.getVideoTracks()[0]?.id ?? '';
                    this.setMissingScreenPermissions(false, true);
                } else {
                    this.setMissingScreenPermissions(true, true);
                }
            } else {
                this.setMissingScreenPermissions(true, true);
            }
        } else {
            // Main window: LiveKit drives getDisplayMedia in the same (focused) window.
            const [track] = await callsClient?.shareScreen('', shareAudioWithScreen()) ?? [null, null];
            if (track) {
                this.setMissingScreenPermissions(false, true);
            } else {
                this.setMissingScreenPermissions(true, true);
            }
        }
    };

    onShareScreenToggle = async () => {
        if (!this.props.allowScreenSharing) {
            return;
        }
        const callsClient = getCallsClient();
        if (this.props.screenSharingSession && this.props.screenSharingSession?.session_id === this.props.currentSession?.session_id) {
            logDebug('ExpandedView.onShareScreenToggle: stopping screen share');
            callsClient?.unshareScreen();
            this.setState({
                screenTrack: null,
            });
        } else if (!this.props.screenSharingSession) {
            logDebug('ExpandedView.onShareScreenToggle: starting screen share');
            if (window.opener && isFirefox()) {
                this.setState({showFirefoxScreenShareWarning: true});
            } else {
                await this.doShareScreen();
            }
        }
    };

    onRaiseHandToggle = () => {
        const callsClient = getCallsClient();
        if (this.isHandRaised()) {
            logDebug('ExpandedView.onRaiseHandToggle: lowering hand');
            callsClient?.unraiseHand();
        } else {
            logDebug('ExpandedView.onRaiseHandToggle: raising hand');
            callsClient?.raiseHand();
        }
    };

    onParticipantsListToggle = () => {
        this.setState({
            showParticipantsList: !this.state.showParticipantsList,
        });
    };

    onLiveCaptionsToggle = () => {
        this.setState({
            showLiveCaptions: !this.state.showLiveCaptions,
        });
    };

    onViewChange = (callView: CallView) => {
        this.setState({callView});
    };

    onCloseViewClick = () => {
        if (window.opener) {
            window.close();
            return;
        }

        this.props.hideExpandedView();
    };

    public componentDidUpdate(prevProps: Props) {
        if (prevProps.theme.type !== this.props.theme.type) {
            this.style = this.genStyle();
        }

        if (!prevProps.isCameraOn && this.props.isCameraOn) {
            this.setCameraErrorAlert(null);
        }

        if (prevProps.ownConnectionState !== this.props.ownConnectionState) {
            this.rearmConnectionNoticeWhenStable();
        }

        const chatWasOpen = this.isChatOpen(prevProps);
        const chatIsOpen = this.isChatOpen();
        if (!chatWasOpen && chatIsOpen && this.chatOpenedFromButton) {
            this.chatOpenedFromButton = false;
            this.focusChatInput();
        } else if (chatWasOpen && !chatIsOpen) {
            window.clearTimeout(this.chatFocusTimer);

            // Only take focus back when it was in the panel that just closed, or was lost with it.
            const active = document.activeElement;
            if (!active || active === document.body || document.getElementById(DRAWER_ID)?.contains(active)) {
                document.getElementById('calls-popout-chat-button')?.focus();
            }
        }

        if (window.opener) {
            if (document.title.indexOf('Call') === -1 && this.props.channel) {
                if (isDMChannel(this.props.channel) && this.props.connectedDMUser) {
                    document.title = `Call - ${getUserDisplayName(this.props.connectedDMUser)}`;
                } else if (!isDMChannel(this.props.channel)) {
                    document.title = `Call - ${this.props.channel.display_name}`;
                }
            }

            if (this.props.selectRhsPost) {
                // global rhs supported

                if (this.props.threadID && !prevProps.threadID) {
                    // prefetch to get initial unreads
                    this.props.prefetchThread(this.props.threadID);
                }
            }
        }
    }

    public componentDidMount() {
        const callsClient = getCallsClient();
        if (!callsClient) {
            logErr('callsClient should be defined');
            return;
        }

        logDebug('fetching call state via HTTP');
        this.props.fetchCallState(callsClient.channelID).then(() => resyncLiveCallState(callsClient.channelID));

        // keyboard shortcuts
        window.addEventListener('keydown', this.handleKBShortcuts, true);
        window.addEventListener('keyup', this.handleKeyUp, true);
        window.addEventListener('blur', this.handleBlur, true);

        // slide the chat drawer out when core's own close controls are used
        window.addEventListener('keydown', this.interceptChatClose, true);
        window.addEventListener('click', this.interceptChatClose, true);

        // onClient registers a CallClient listener and records its teardown so
        // componentWillUnmount can detach it. The CallClient lives in the opener
        // window, so without explicit off() its listeners accumulate per mount.
        // Closing a popped-out window runs no unmount, so pagehide detaches them too.
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const onClient = (event: string, handler: (...args: any[]) => void) => {
            callsClient.on(event, handler);
            this.callClientUnsubscribers.push(() => callsClient.off(event, handler));
        };
        window.addEventListener('pagehide', this.releaseCallClient);

        // One derived sharer covers local and remote alike. The track is null
        // while a remote share is announced but not yet subscribed, and a
        // follow-up emission fills it in.
        onClient(CALL_EVENT.SCREEN_SHARING_CHANGED, (session: ScreenSharingSession | null) => {
            this.setState({screenTrack: session?.track ?? null});
        });

        // The popout has its own Redux store. Inline, the main window already syncs the room into this store.
        const inPopout = Boolean(window.opener);
        this.callClientUnsubscribers.push(this.props.syncCallClientToStore(callsClient, {
            roomState: inPopout,
            captions: inPopout,
            callState: false,
        }));

        onClient(CALL_EVENT.DEVICE_FALLBACK, (device: MediaDeviceInfo) => {
            if (device.kind === 'audioinput') {
                this.setState({
                    alerts: {
                        ...this.state.alerts,
                        audioInputDeviceFallback: {
                            active: true,
                            show: true,
                            args: {
                                deviceLabel: device.label,
                                i: (text: React.ReactNode) => <i>{text}</i>,
                            },
                        },
                    },
                });
            } else if (device.kind === 'audiooutput') {
                this.setState({
                    alerts: {
                        ...this.state.alerts,
                        audioOutputDeviceFallback: {
                            active: true,
                            show: true,
                            args: {
                                deviceLabel: device.label,
                                i: (text: React.ReactNode) => <i>{text}</i>,
                            },
                        },
                    },
                });
            }
        });

        onClient(CALL_EVENT.MIC_STATUS_CHANGED, (micStatus: DeviceStatus) => {
            this.setState({micStatus});
        });
        onClient(CALL_EVENT.CAMERA_ERROR, (err: CameraError) => {
            this.setCameraErrorAlert(CAMERA_ERROR_ALERT_IDS[err]);
        });
        onClient(CALL_EVENT.DEVICE_CHANGE, (audioDevices: MediaDevices) => {
            this.setAudioDevices(audioDevices);
        });
        onClient(CALL_EVENT.ERROR, (err: Error) => {
            if (err?.message === AudioInputPermissionsErr.message) {
                this.setState({
                    alerts: {
                        ...this.state.alerts,
                        missingAudioInputPermissions: {
                            active: true,
                            show: true,
                        },
                    },
                });
            }
        });

        onClient(CALL_EVENT.INIT_AUDIO, () => {
            this.setState({
                alerts: {
                    ...this.state.alerts,
                    missingAudioInputPermissions: {
                        active: false,
                        show: false,
                    },
                },
            });
        });
        this.setAudioDevices(callsClient.getAudioDevices());

        const screenTrack = callsClient.getLocalScreenTrack() || callsClient.getRemoteScreenTrack();

        // eslint-disable-next-line react/no-did-mount-set-state
        this.setState({
            micStatus: callsClient.getMicStatus(),
            alerts: {
                ...this.state.alerts,
                missingAudioInputPermissions: {
                    ...this.state.alerts.missingAudioInputPermissions,
                    active: false,
                    show: false,
                },
            },
            screenTrack,
        });

        if (window.opener) {
            // core styling for rhs in expanded window
            document.body.classList.add('app__body');

            if (this.props.selectRhsPost) {
                // global rhs supported

                if (this.props.threadID) {
                    // prefetch to get initial unreads
                    this.props.prefetchThread(this.props.threadID);
                }
            }

            if (window.opener.currentCallData.missingScreenPermissions) {
                this.setMissingScreenPermissions(true);
            }
        }
    }

    closeChat = async () => {
        if (this.chatClosing) {
            return;
        }
        this.chatClosing = true;
        try {
            await chatDrawerCloseMotion();
        } finally {
            this.chatClosing = false;
        }
        if (this.isChatOpen()) {
            this.props.closeRhs?.();
        }
    };

    interceptChatClose = (ev: Event) => {
        if (!this.props.closeRhs || !this.isChatOpen() || !isChatDrawerCloseRequest(ev)) {
            return;
        }
        ev.preventDefault();
        ev.stopPropagation();
        void this.closeChat();
    };

    toggleChat = async () => {
        if (this.isChatOpen()) {
            await this.closeChat();
        } else if (this.props.channelTeam && this.props.channelTeam.id !== this.props.currentTeamID) {
            // go to call thread in channels
            this.props.history.push(`/${this.props.channelTeam.name}/pl/${this.props.threadID}`);
        } else if (this.props.threadID) {
            // open thread
            this.chatOpenedFromButton = true;
            this.props.selectRhsPost?.(this.props.threadID);
        }
    };

    releaseCallClient = () => {
        this.callClientUnsubscribers.forEach((unsubscribe) => unsubscribe());
        this.callClientUnsubscribers = [];
    };

    public componentWillUnmount() {
        window.removeEventListener('keydown', this.handleKBShortcuts, true);
        window.removeEventListener('keyup', this.handleKeyUp, true);
        window.removeEventListener('blur', this.handleBlur, true);
        window.removeEventListener('keydown', this.interceptChatClose, true);
        window.removeEventListener('click', this.interceptChatClose, true);
        this.#unlockNavigation?.();

        window.removeEventListener('pagehide', this.releaseCallClient);
        this.releaseCallClient();
        window.clearTimeout(this.chatFocusTimer);
        window.clearTimeout(this.connectionNoticeRearmTimer);
    }

    dismissRecordingPrompt = (minDismissedAt = 0) => {
        if (!this.props.channel) {
            logErr('channel should be defined');
            return;
        }

        const dismissedAt = Math.max(serverDismissedAt(this.props.callRecording, this.props.callHostChangeAt), minDismissedAt);

        // Dismiss our prompt.
        this.props.recordingPromptDismissedAt(this.props.channel.id, dismissedAt);

        // Dismiss the parent window's prompt.
        window.opener?.callActions?.setRecordingPromptDismissedAt(this.props.channel.id, dismissedAt);
    };

    onRemove = (sessionID: string, userID: string) => {
        this.setState({
            removeConfirmation: {
                sessionID,
                userID,
            },
        });
    };

    onRemoveConfirm = () => {
        logDebug(`ExpandedView.onRemoveConfirm: host removing session ${this.state.removeConfirmation?.sessionID}`);
        hostRemove(this.props.channel?.id, this.state.removeConfirmation?.sessionID);
        this.setState({
            removeConfirmation: null,
        });
    };

    onRemoveCancel = () => {
        this.setState({
            removeConfirmation: null,
        });
    };

    dismissAlert = (alertID: string) => {
        // A failed share isn't a lasting state: browsers report a cancelled picker the same way as
        // a denial, so dismissing it also clears the share button's badge, in both windows.
        if (alertID === 'missingScreenPermissions') {
            this.setMissingScreenPermissions(false, true);
            return;
        }

        this.setState((prevState) => ({
            alerts: {
                ...prevState.alerts,
                [alertID]: {
                    ...prevState.alerts[alertID],
                    show: false,
                },
            },
        }));
    };

    // In the call window, permission, device and network warnings sit in the header,
    // which only shows in video mode.
    getHeaderWarnings = (): HeaderWarning[] => {
        const {formatMessage} = this.props.intl;

        const alertWarnings = Object.entries(this.state.alerts)
            .filter(([, alertState]) => alertState.show)
            .map(([alertID, alertState]): HeaderWarning => {
                const alertConfig = CallAlertConfigs[alertID];
                return {
                    id: alertID,
                    tone: alertConfig.type,
                    icon: alertConfig.icon,
                    message: formatMessage(alertConfig.bannerText, alertState.args),
                    onDismiss: alertConfig.dismissable ? () => this.dismissAlert(alertID) : undefined,
                };
            });

        const connectionNotice = this.getConnectionNotice();
        const connectionWarnings: HeaderWarning[] = connectionNotice ? [{
            id: 'ownConnection',
            tone: CallAlertType.Warning,
            icon: 'alert-outline',
            message: formatMessage(connectionNotice),
            onDismiss: this.dismissOwnConnectionNotice,
        }] : [];

        return [
            ...alertWarnings.filter((warning) => ALERTS_BEFORE_CONNECTION_NOTICE.has(warning.id)),
            ...connectionWarnings,
            ...alertWarnings.filter((warning) => !ALERTS_BEFORE_CONNECTION_NOTICE.has(warning.id)),
        ];
    };

    getConnectionNotice = () => ownConnectionNotice(this.props.ownConnectionState, this.state.dismissedConnectionState, this.isVideoMode());

    shouldRenderAlertBanner = () => {
        return Boolean(this.getConnectionNotice()) || Object.values(this.state.alerts).some((alert) => alert.show);
    };

    // Outside video mode there is no header, so the notice for your own connection is a banner like the alerts.
    renderConnectionNoticeBanner = (connectionNotice: MessageDescriptor) => (
        <GlobalBanner
            type={CallAlertType.Warning}
            icon='alert-outline'
            body={this.props.intl.formatMessage(connectionNotice)}
            onClose={this.dismissOwnConnectionNotice}
        />
    );

    renderAlert = (alertID: string, alertState: CallAlertState) => {
        const alertConfig = CallAlertConfigs[alertID];
        const onClose = alertConfig.dismissable ? () => this.dismissAlert(alertID) : undefined;

        return (
            <GlobalBanner
                {...alertConfig}
                icon={alertConfig.icon}
                body={this.props.intl.formatMessage(alertConfig.bannerText, alertState.args)}
                onClose={onClose}
            />
        );
    };

    // Only one banner fits: a microphone or screen sharing alert, then the notice for your own connection, then any other alert.
    renderAlertBanner = () => {
        const shownAlerts = Object.entries(this.state.alerts).filter(([, alertState]) => alertState.show);
        const priorityAlert = shownAlerts.find(([alertID]) => ALERTS_BEFORE_CONNECTION_NOTICE.has(alertID));
        const connectionNotice = this.getConnectionNotice();
        const [firstAlert] = shownAlerts;

        if (priorityAlert) {
            return this.renderAlert(...priorityAlert);
        }
        if (connectionNotice) {
            return this.renderConnectionNoticeBanner(connectionNotice);
        }
        if (firstAlert) {
            return this.renderAlert(...firstAlert);
        }
        return null;
    };

    renderScreenSharingPlayer = () => {
        const isSharing = this.props.screenSharingSession?.session_id === this.props.currentSession?.session_id;
        const {formatMessage} = this.props.intl;

        const heightAllowance = this.shouldRenderAlertBanner() ? 164 : 124;

        let profile;
        if (!isSharing) {
            for (let i = 0; i < this.props.sessions.length; i++) {
                if (this.props.sessions[i].session_id === this.props.screenSharingSession?.session_id) {
                    profile = this.props.profiles[this.props.sessions[i].user_id];
                    break;
                }
            }
            if (!profile) {
                return null;
            }
        }

        const msg = isSharing ? formatMessage({defaultMessage: 'You\'re sharing your screen'}) : formatMessage({defaultMessage: 'You\'re viewing {presenterName}\'s screen'}, {presenterName: getUserDisplayName(profile)});

        return (
            <div
                style={{
                    ...this.style.screenContainer,

                    // Account for when we display an alert banner.
                    maxHeight: `calc(100vh - ${heightAllowance}px)`,
                }}
            >
                <StyledMediaController
                    gesturesDisabled={true}
                >
                    <ScreenSharePlayer
                        track={this.state.screenTrack}
                        slot='media'
                        muted={true}
                        autoPlay={true}
                        onClick={(ev) => ev.preventDefault()}
                        controls={false}
                    />
                    <StyledMediaControlBar>
                        <StyledMediaFullscreenButton>
                            <CompassIcon
                                slot='enter'
                                icon='arrow-expand-all'
                            />
                            <CompassIcon
                                slot='exit'
                                icon='arrow-collapse'
                            />
                        </StyledMediaFullscreenButton>
                    </StyledMediaControlBar>
                </StyledMediaController>
                <span style={this.style.screenSharingMsg}>
                    <ScreenIcon
                        fill={'rgba(255, 255, 255, 0.56)'}
                        style={{width: '12px', height: '12px'}}
                    />
                    {msg}
                </span>
            </div>
        );
    };

    renderParticipantsRHSList = () => {
        return this.props.sessions.map((session) => (
            <CallParticipantRHS
                key={'participants_rhs_profile_' + session.session_id}
                session={session}
                profile={this.props.profiles[session.user_id]}
                isYou={this.props.currentSession?.session_id === session.session_id}
                isHost={this.props.callHostID === session.user_id}
                isSharingScreen={this.props.screenSharingSession?.session_id === session.session_id}
                iAmHost={this.props.currentSession?.user_id === this.props.callHostID}
                callID={this.props.channel?.id}
                onRemove={() => this.onRemove(session.session_id, session.user_id)}
            />
        ));
    };

    renderRecordingBadge = () => {
        // This should not render if:
        // - The recording has not been initialized yet OR if it has ended.
        if (!this.props.callRecording?.init_at || this.props.callRecording?.end_at) {
            return null;
        }

        const isHost = this.props.callHostID === this.props.currentUserID;
        const hasRecStarted = this.props.callRecording?.start_at;

        // If the recording has not started yet then we only render if the user
        // is the host, in which case we'll show the loading spinner.
        if (!isHost && !hasRecStarted) {
            return null;
        }

        if (this.props.callRecording?.err) {
            return null;
        }

        const badge = (
            <Badge
                id={'calls-recording-badge'}
                text={'REC'}
                textSize={12}
                lineHeight={16}
                gap={4}
                margin={'0 8px 0 0'}
                padding={'6px 8px'}
                icon={(<RecordCircleIcon style={{width: '12px', height: '12px'}}/>)}
                hoverIcon={(<RecordSquareIcon style={{width: '12px', height: '12px'}}/>)}
                bgColor={hasRecStarted ? '#D24B4E' : 'rgba(221, 223, 228, 0.04)'}
                loading={!hasRecStarted}
            />
        );

        if (hasRecStarted && isHost) {
            const {formatMessage} = this.props.intl;
            return (
                <OverlayTrigger
                    placement='bottom'
                    key={'badge-stop-recording'}
                    overlay={
                        <Tooltip id='tooltip-badge-stop-recording'>
                            {formatMessage({defaultMessage: 'Click to stop'})}
                        </Tooltip>
                    }
                >

                    <button
                        className='style--none'
                        onClick={() => this.onRecordToggle()}
                        aria-label={formatMessage({defaultMessage: 'Click to stop recording'})}
                    >
                        {badge}
                    </button>
                </OverlayTrigger>
            );
        }

        return badge;
    };

    render() {
        return (
            <MotionConfig reducedMotion='user'>
                {this.renderCallWindow()}
            </MotionConfig>
        );
    }

    renderCallWindow() {
        if ((!this.props.show || !window.callsClient) && !window.opener) {
            return null;
        }

        const callsClient = getCallsClient();
        if (!callsClient) {
            return null;
        }

        const {formatMessage} = this.props.intl;

        const {micStatus} = this.state;
        const noScreenPermissions = this.state.alerts.missingScreenPermissions.active;
        const isMuted = this.isMuted();

        const sharingID = this.props.screenSharingSession?.session_id;
        const isSharing = Boolean(sharingID) && sharingID === this.props.currentSession?.session_id;

        let shareScreenTooltipText = isSharing ? formatMessage({defaultMessage: 'Stop presenting'}) : formatMessage({defaultMessage: 'Start presenting'});
        if (noScreenPermissions) {
            shareScreenTooltipText = formatMessage(CallAlertConfigs.missingScreenPermissions.tooltipText!);
        }
        const shareScreenTooltipSubtext = noScreenPermissions ? formatMessage(CallAlertConfigs.missingScreenPermissions.tooltipSubtext!) : '';

        const participantsText = this.state.showParticipantsList ? formatMessage({defaultMessage: 'Hide participants list'}) : formatMessage({defaultMessage: 'Show participants list'});

        const showChatThread = this.props.isRhsOpen && this.props.rhsSelectedThreadID === this.props.threadID;
        let chatToolTipText = showChatThread ? formatMessage({defaultMessage: 'Hide chat'}) : formatMessage({defaultMessage: 'Show chat'});

        const chatToolTipSubtext = '';
        const chatDisabled = this.props.channelTeam && this.props.channelTeam.id !== this.props.currentTeamID;
        if (chatDisabled) {
            chatToolTipText = formatMessage({
                defaultMessage: 'Chat unavailable: different team selected. Click here to switch back to {channelName} in {teamName}.',
            }, {
                channelName: this.props.channelDisplayName,
                teamName: this.props.channelTeam!.display_name,
            });
        }

        const globalRhsSupported = Boolean(this.props.selectRhsPost);

        const isChatUnread = Boolean(this.props.threadUnreadReplies);

        const isHost = this.props.callHostID === this.props.currentUserID;
        const hostControlsAvailable = this.props.hostControlsAllowed && (isHost || this.props.isAdmin);
        const showMuteOthers = hostControlsAvailable && this.props.sessions.some((s) => s.unmuted && s.user_id !== this.props.currentUserID);

        const isDM = isDMChannel(this.props.channel);
        const callView: CallView = this.state.callView ?? (isDM ? 'speaker' : 'grid');
        const isHandRaised = this.isHandRaised();
        const raiseHandText = isHandRaised ? formatMessage({defaultMessage: 'Lower hand'}) : formatMessage({defaultMessage: 'Raise hand'});

        // See the matching comment in the widget: keep the leave control a menu while its menu is
        // open, so a session count change can't unmount it mid-interaction and eat the click.
        const showLeaveMenu = !isDM &&
            (isHost || this.props.isAdmin) &&
            (this.props.sessions.length > 1 || this.state.leaveMenuOpen);

        const isRecording = isHost && this.props.isRecording;

        const ShareIcon = isSharing ? UnshareScreenIcon : ShareScreenIcon;

        // A ringing DM call hasn't been answered yet, so hanging up cancels it rather than leaving it.
        const leaveCallTooltipText = this.props.isDMCalling ? formatMessage({defaultMessage: 'Cancel call'}) : formatMessage({defaultMessage: 'Leave call'});
        const closeViewLabel = formatMessage({defaultMessage: 'Close window'});

        const videoMode = this.isVideoMode();

        // A share always takes the stage. Otherwise it follows the widget's camera rule, with the participants grid in its place.
        const showVideoStage = videoMode && (Boolean(this.props.screenSharingSession) || showCameras({
            videoMode,
            isDMCalling: this.props.isDMCalling,
            clientConnecting: this.props.clientConnecting,
            isCameraOn: this.props.isCameraOn,
            isOtherCameraOn: this.props.isOtherCameraOn,
        }));
        const callName = this.props.connectedDMUser ? getUserDisplayName(this.props.connectedDMUser) : this.props.channelDisplayName;
        const micDevices = getSelectableDevices(this.state.audioInputs);
        const speakerDevices = getSelectableDevices(this.state.audioOutputs);
        const recordItem = isHost && this.props.recordingsEnabled ? {
            isRecording,
            disabled: this.props.isDMCalling,
            onToggle: () => this.onRecordToggle(),
        } : undefined;

        return (
            <div
                ref={this.expandedRootRef}
                id='calls-expanded-view'
                style={globalRhsSupported ? this.style.root : {
                    ...this.style.root,
                    position: 'absolute',
                    top: 0,
                    left: 0,
                }}
            >
                <div style={this.style.main}>
                    {videoMode ? (
                        <CallHeader
                            title={formatMessage({defaultMessage: 'Call · {name}'}, {name: callName})}
                            clientConnecting={this.props.clientConnecting}
                            participantCount={isDM ? undefined : this.props.sessions.length}
                            recordingBadge={this.renderRecordingBadge()}
                            isSharing={isSharing}
                            sharingText={getOwnSharingText(this.state.screenTrack, formatMessage)}
                            onStopSharing={this.onShareScreenToggle}
                            onCollapse={this.onCloseViewClick}
                            warnings={this.getHeaderWarnings()}
                            view={callView}
                            onViewChange={this.onViewChange}
                            viewDisabled={!showVideoStage}
                        />
                    ) : this.renderAlertBanner()}

                    {!videoMode &&
                    <div
                        data-testid={'calls-expanded-view-top-container'}
                        style={this.style.topContainer}
                    >
                        {this.renderRecordingBadge()}
                        <CallStatusTimer clientConnecting={this.props.clientConnecting}/>

                        <div style={this.style.headerSpreader}/>
                        <ExpandedIncomingCallContainer/>

                        <OverlayTrigger
                            placement='bottom'
                            key={'close-window'}
                            overlay={
                                <Tooltip id='tooltip-close-window'>
                                    {closeViewLabel}
                                </Tooltip>
                            }
                        >
                            <CloseViewButton
                                className='style--none'
                                onClick={this.onCloseViewClick}
                                aria-label={closeViewLabel}
                            >
                                <CollapseIcon
                                    style={{
                                        width: '20px',
                                        height: '20px',
                                    }}
                                />
                            </CloseViewButton>
                        </OverlayTrigger>
                    </div>
                    }

                    <LazyMotion
                        features={domAnimation}
                        strict={true}
                    >
                        <AnimatePresence
                            mode='popLayout'
                            initial={false}
                        >
                            {showVideoStage && isDM && this.props.currentSession &&
                            <m.div
                                key='video-stage'
                                className='ExpandedView__media'
                                {...mediaExit(MORPH_STEP_MS)}
                            >
                                <MediaPresence>
                                    <DMVideoStage
                                        selfSessionID={this.props.currentSession.session_id}
                                        otherSessionID={this.props.otherSessions[0]?.session_id}
                                        view={callView}
                                    />
                                </MediaPresence>
                            </m.div>
                            }

                            {showVideoStage && !isDM && this.props.currentSession && this.props.channel &&
                            <m.div
                                key='group-video-stage'
                                className='ExpandedView__media'
                                {...mediaExit(0)}
                            >
                                <MediaPresence>
                                    <GroupVideoStage
                                        selfSessionID={this.props.currentSession.session_id}
                                        sessionIDs={this.props.sessions.map((s) => s.session_id)}
                                        view={callView}
                                        callID={this.props.channel.id}
                                        callHostID={this.props.callHostID}
                                        onParticipantRemove={this.onRemove}
                                    />
                                </MediaPresence>
                            </m.div>
                            }

                            {!showVideoStage && !this.props.screenSharingSession && this.props.currentSession && this.props.channel &&
                            <m.div
                                key='participants-grid'
                                className='ExpandedView__media'
                                {...mediaExit(0)}
                            >
                                <MediaPresence>
                                    <ParticipantsGrid
                                        callID={this.props.channel.id}
                                        callHostID={this.props.callHostID}
                                        currentSessionID={this.props.currentSession.session_id}
                                        currentUserID={this.props.currentUserID}
                                        profiles={this.props.profiles}
                                        sessions={this.props.sessions}
                                        onParticipantRemove={this.onRemove}
                                        morphAvatars={videoMode && isDM}
                                    />
                                </MediaPresence>
                            </m.div>
                            }
                        </AnimatePresence>
                    </LazyMotion>

                    {!videoMode && this.props.screenSharingSession && this.renderScreenSharingPlayer()}

                    {this.state.showLiveCaptions &&
                        <LiveCaptionsOverlay>
                            <LiveCaptionsStream/>
                        </LiveCaptionsOverlay>
                    }
                    {this.props.currentSession &&
                    <div className='ExpandedView__reactionRiseAnchor'>
                        <LazyMotion
                            features={domAnimation}
                            strict={true}
                        >
                            <ReactionRiseMotion sessionIDs={[this.props.currentSession.session_id]}/>
                        </LazyMotion>
                    </div>
                    }
                    <div
                        id='calls-expanded-view-controls'
                        style={this.style.controls}
                    >
                        <div style={{flex: '1', display: 'flex', justifyContent: 'flex-start'}}>
                            {!isDMChannel(this.props.channel) && (
                                <ControlsButton
                                    id='calls-popout-participants-button'
                                    ariaLabel={participantsText}
                                    ariaControls='rhs-participant-list'
                                    ariaExpanded={this.state.showParticipantsList}
                                    onToggle={() => this.onParticipantsListToggle()}
                                    tooltipText={participantsText}
                                    shortcut={reverseKeyMappings.popout[PARTICIPANTS_LIST_TOGGLE][0]}
                                    bgColor={this.state.showParticipantsList ? 'white' : ''}
                                    bgColorHover={this.state.showParticipantsList ? 'rgba(255, 255, 255, 0.92)' : ''}
                                    iconFill={this.state.showParticipantsList ? 'rgba(var(--calls-bg-rgb), 0.80)' : ''}
                                    iconFillHover={this.state.showParticipantsList ? 'var(--calls-bg)' : ''}
                                    icon={
                                        <ParticipantsIcon
                                            style={{
                                                width: '20px',
                                                height: '20px',
                                            }}
                                        />
                                    }
                                    text={`${this.props.sessions.length}`}
                                />
                            )}
                        </div>

                        <div style={this.style.centerControls}>
                            <DeviceControl
                                id='calls-popout-mic'
                                toggleId='calls-popout-mute-button'
                                toggleTestId={isMuted ? 'calls-popout-muted' : 'calls-popout-unmuted'}
                                kind='audioinput'
                                className='DeviceControl--popout'
                                active={!isMuted}
                                status={micStatus}
                                onToggle={this.onMuteToggle}
                                devices={micDevices}
                                selectedDeviceId={getSelectedAudioDeviceId(micDevices, this.state.currentAudioInputDevice ?? callsClient.currentAudioInputDevice)}
                                onSelectDevice={this.onAudioInputDeviceClick}
                                outputDevices={speakerDevices}
                                selectedOutputDeviceId={getSelectedAudioDeviceId(speakerDevices, this.state.currentAudioOutputDevice ?? callsClient.currentAudioOutputDevice)}
                                onSelectOutputDevice={this.onAudioOutputDeviceClick}
                                disabled={this.props.clientConnecting}
                                shortcut={reverseKeyMappings.popout[MUTE_UNMUTE][0]}
                                menuOpen={this.state.deviceMenu === 'audioinput'}
                                onMenuOpenChange={(open) => this.onDeviceMenuChange('audioinput', open)}
                            />
                            {videoMode && (
                                <CameraControl
                                    id='calls-popout-camera'
                                    className='DeviceControl--popout'
                                    cameraOn={this.props.isCameraOn}
                                    disabled={this.props.clientConnecting}
                                    menuOpen={this.state.deviceMenu === 'videoinput'}
                                    onMenuOpenChange={(open) => this.onDeviceMenuChange('videoinput', open)}
                                />
                            )}

                            {this.props.allowScreenSharing &&
                                <ControlsButton
                                    id='calls-popout-screenshare-button'
                                    ariaLabel={shareScreenTooltipText}
                                    onToggle={() => this.onShareScreenToggle()}
                                    tooltipText={shareScreenTooltipText}
                                    tooltipSubtext={shareScreenTooltipSubtext}
                                    // eslint-disable-next-line no-undefined
                                    shortcut={noScreenPermissions ? undefined : reverseKeyMappings.popout[SHARE_UNSHARE_SCREEN][0]}
                                    bgColor={isSharing ? 'rgba(var(--dnd-indicator-rgb), 0.16)' : ''}
                                    bgColorHover={isSharing ? 'rgba(var(--dnd-indicator-rgb), 0.20)' : ''}
                                    iconFill={isSharing ? 'rgba(var(--dnd-indicator-rgb), 0.80)' : ''}
                                    iconFillHover={isSharing ? 'var(--dnd-indicator)' : ''}
                                    icon={
                                        <ShareIcon
                                            style={{
                                                width: '20px',
                                                height: '20px',
                                            }}
                                        />
                                    }
                                    unavailable={noScreenPermissions}
                                    disabled={Boolean(sharingID) && !isSharing}
                                />
                            }

                            {!isDM && (
                                <ControlsButton
                                    id='calls-popout-raise-hand-button'
                                    dataTestId={isHandRaised ? 'lower-hand-button' : 'raise-hand-button'}
                                    ariaLabel={raiseHandText}
                                    ariaPressed={isHandRaised}
                                    onToggle={this.onRaiseHandToggle}
                                    tooltipText={raiseHandText}
                                    shortcut={reverseKeyMappings.popout[RAISE_LOWER_HAND][0]}
                                    bgColor={isHandRaised ? 'white' : ''}
                                    bgColorHover={isHandRaised ? 'rgba(255, 255, 255, 0.92)' : ''}
                                    iconFill={isHandRaised ? 'rgba(var(--calls-bg-rgb), 0.80)' : ''}
                                    iconFillHover={isHandRaised ? 'var(--calls-bg)' : ''}
                                    icon={isHandRaised ? <HandRightIcon size={20}/> : <HandRightOutlineIcon size={20}/>}
                                />
                            )}

                            <ReactionButton ref={this.emojiButtonRef}/>

                            {globalRhsSupported && (
                                <ControlsButton
                                    id='calls-popout-chat-button'
                                    ariaLabel={chatToolTipText}
                                    onToggle={this.toggleChat}
                                    tooltipText={chatToolTipText}
                                    tooltipSubtext={chatToolTipSubtext}
                                    bgColor={showChatThread ? 'white' : ''}
                                    bgColorHover={showChatThread ? 'rgba(255, 255, 255, 0.92)' : ''}
                                    iconFill={showChatThread ? 'rgba(var(--calls-bg-rgb), 0.80)' : ''}
                                    iconFillHover={showChatThread ? 'var(--calls-bg)' : ''}
                                    icon={
                                        <CallThreadIcon>
                                            <ChatThreadIcon
                                                style={{width: '20px', height: '20px'}}
                                            />
                                            {!chatDisabled && isChatUnread && (
                                                <UnreadIndicator mentions={this.props.threadUnreadMentions}/>
                                            )}
                                        </CallThreadIcon>
                                    }
                                    unavailable={chatDisabled}
                                />
                            )}

                            <CallSettingsButton
                                onLiveCaptionsToggle={this.onLiveCaptionsToggle}
                                showLiveCaptions={this.state.showLiveCaptions}
                                recordItem={recordItem}
                            />
                        </div>
                        <div style={{flex: '1', display: 'flex', justifyContent: 'flex-end'}}>
                            {showLeaveMenu ? (
                                <DotMenu
                                    id='calls-popout-leave-button'
                                    ariaLabel={leaveCallTooltipText}
                                    icon={<LeaveCallIcon style={{fill: 'white', width: '20px', height: '20px'}}/>}
                                    dotMenuButton={LeaveCallButton}
                                    dropdownMenu={StyledDropdownMenu}
                                    placement={'top-end'}
                                    strategy={'fixed'}
                                    shortcut={reverseKeyMappings.widget[LEAVE_CALL][0]}
                                    tooltipText={leaveCallTooltipText}
                                    onOpenChange={this.onLeaveMenuOpen}
                                >
                                    <LeaveCallMenu
                                        channelID={callsClient.channelID}
                                        isHost={isHost}
                                        numParticipants={this.props.sessions.length}
                                        leaveCall={this.onDisconnectClick}
                                    />
                                </DotMenu>
                            ) : (
                                <OverlayTrigger
                                    placement='top'
                                    overlay={<Tooltip id='calls-popout-leave-button-tooltip'>{leaveCallTooltipText}</Tooltip>}
                                >
                                    <LeaveCallButton
                                        id='calls-popout-leave-button'
                                        $isActive={false}
                                        onClick={this.onDisconnectClick}
                                        role='button'
                                        aria-label={leaveCallTooltipText}
                                    >
                                        <LeaveCallIcon style={{fill: 'white', width: '20px', height: '20px'}}/>
                                    </LeaveCallButton>
                                </OverlayTrigger>
                            )}
                        </div>
                    </div>
                </div>
                {this.state.showParticipantsList &&
                    <ul
                        id='rhs-participant-list'
                        data-testid={'rhs-participant-list'}
                        style={this.style.rhs}
                    >
                        <div
                            data-testid={'rhs-participant-list-header'}
                            style={this.style.rhsHeaderContainer}
                        >
                            <div style={this.style.rhsHeader}>
                                <span>{formatMessage({defaultMessage: 'Participants'})}</span>
                                <ToTheRight/>
                                {showMuteOthers &&
                                    <MuteOthersButton
                                        onClick={() => {
                                            if (!this.props.channel) {
                                                logErr('channel should be defined');
                                                return;
                                            }
                                            logDebug('ExpandedView: host muting all other participants');
                                            hostMuteOthers(this.props.channel.id);
                                        }}
                                    >
                                        <MutedIcon
                                            fill='var(--button-bg)'
                                            style={{width: '12px', height: '12px'}}
                                        />
                                        {formatMessage({defaultMessage: 'Mute others'})}
                                    </MuteOthersButton>
                                }
                                <CloseButton
                                    className='style--none'
                                    onClick={() => this.onParticipantsListToggle()}
                                    aria-label={participantsText}
                                >
                                    <CompassIcon icon='close'/>
                                </CloseButton>
                            </div>
                        </div>
                        {this.renderParticipantsRHSList()}
                    </ul>
                }
                {globalRhsSupported &&
                    <>
                        <ExpandedViewGlobalsStyle
                            callThreadSelected={this.props.rhsSelectedThreadID === this.props.threadID}
                        />
                        <TemporaryClassChatDrawerOpenMotion open={this.isChatOpen()}/>
                    </>
                }

                <ReactionOverlay>
                    {videoMode && <CallNoticeStack currentSessionID={this.props.currentSession?.session_id}/>}
                    <ReactionStream/>
                    <RecordingInfoPrompt
                        isHost={this.props.callHostID === this.props.currentUserID}
                        hostChangeAt={this.props.callHostChangeAt}
                        recording={this.props.callRecording}
                        recordingMaxDuration={this.props.recordingMaxDuration}
                        onDecline={this.onDisconnectClick}
                        promptDismissed={this.dismissRecordingPrompt}
                        transcriptionsEnabled={this.props.transcriptionsEnabled}
                    />
                    {this.state.showFirefoxScreenShareWarning &&
                        <GenericModal
                            id='calls-firefox-screenshare-warning'
                            modalHeaderText={this.props.intl.formatMessage({defaultMessage: 'Screen share will stop when this window is closed'})}
                            confirmButtonText={this.props.intl.formatMessage({defaultMessage: 'Share screen'})}
                            cancelButtonText={this.props.intl.formatMessage({defaultMessage: 'Cancel'})}
                            showCancel={true}
                            onHide={() => this.setState({showFirefoxScreenShareWarning: false})}
                            handleCancel={() => this.setState({showFirefoxScreenShareWarning: false})}
                            handleConfirm={() => {
                                this.setState({showFirefoxScreenShareWarning: false});
                                void this.doShareScreen();
                            }}
                        >
                            {this.props.intl.formatMessage({defaultMessage: 'Starting a screen share from the expanded view in Firefox means the share will automatically stop if you close this window. To share without this limitation, close the expanded view and share from the main window.'})}
                        </GenericModal>
                    }
                    {Boolean(this.state.removeConfirmation) &&
                        Boolean(this.props.sessionsMap[this.state.removeConfirmation?.sessionID || '']) &&
                        <RemoveConfirmation
                            profile={this.props.profiles[this.state.removeConfirmation?.userID || '']}
                            onConfirm={this.onRemoveConfirm}
                            onCancel={this.onRemoveCancel}
                        />
                    }
                </ReactionOverlay>
            </div>
        );
    }
}

export const isActiveElementInteractable = () => {
    const el = document.activeElement;
    if (!el) {
        return false;
    }

    // contenteditable covers the rich text (WYSIWYG) composer, which isn't a textarea.
    return ['INPUT', 'SELECT', 'BUTTON', 'TEXTAREA'].includes(el.tagName) || (el instanceof HTMLElement && el.isContentEditable);
};

const UnreadIndicator = ({mentions}: { mentions?: number }) => {
    return (
        <UnreadDot
            $padding={mentions ? '0.5px 2px' : ''}
        >
            {mentions &&
                <MentionsCounter>{mentions > 99 ? untranslatable('99+') : mentions}</MentionsCounter>
            }
        </UnreadDot>
    );
};

const ExpandedViewGlobalsStyle = createGlobalStyle<{ callThreadSelected: boolean }>`
    body.app__body #root {
        > #global-header,
        > .team-sidebar,
        > .app-bar,
        > #channel_view .channel__wrap,
        > button,
        > #SidebarContainer {
            display: none;
        }

        display: flex;

        > .announcement-bar {
            display: none;
        }

        > .main-wrapper {
            position: absolute;
            display: flex;
            margin: 0;
            padding: 0;
            border-radius: 0;
            border: 0;
            width: 100%;
            height: 100%;

            // The drawer is transparent while it slides, so this frame would otherwise show the sidebar color.
            background: var(--calls-bg);
        }

        #sidebar-right #sbrSearchFormContainer {
            // mobile search not supported in expanded view or expanded window
            // TODO move to hideMobileSearchBarInRHS prop of Search component in mattermost-webapp
            display: none;
        }

        #sidebar-right {
          position: relative;
        }

        .channel-view-inner {
            padding: 0;
        }

        .sidebar--right.sidebar--right--width-holder {
            display: none;
        }

        ${({callThreadSelected}) => !callThreadSelected && css`
            .sidebar--right {
                display: none;
            }
        `}

        #sidebar-right {
            border: 0;
        }
    }
`;

const ToTheRight = styled.div`
    margin-left: auto;
`;

const MuteOthersButton = styled.button`
    display: flex;
    padding: 8px 8px;
    margin-right: 6px;
    gap: 6px;
    font-family: 'Open Sans', sans-serif;
    font-size: 11px;
    font-weight: 600;
    line-height: 16px;
    color: var(--button-bg);
    align-items: center;

    border: none;
    background: none;
    border-radius: 4px;

    &:hover {
        background: rgba(var(--button-bg-rgb), 0.08);
    }

    i {
        font-size: 14px;
    }
`;

const CloseButton = styled.button`
    display: flex;
    align-items: center;
    justify-content: center;
    color: rgba(var(--center-channel-color-rgb), 0.56);
    width: 32px;
    height: 32px;
    border-radius: 4px;

    &:hover {
        background: rgba(var(--center-channel-color-rgb), 0.08);
        color: rgba(var(--center-channel-color-rgb), 0.72);
        fill: rgba(var(--center-channel-color-rgb), 0.72);
    }

    i {
        display: inline-flex;
        align-items: center;
        justify-content: center;
        font-size: 18px;
    }
`;

const CloseViewButton = styled.button`
    display: flex;
    align-items: center;
    justify-content: center;
    background: none;
    padding: 10px;
    border-radius: 4px;

    svg {
        fill: rgba(255, 255, 255, 0.64);
    }

    &:hover {
        background: rgba(255, 255, 255, 0.08);

        svg {
            fill: rgba(255, 255, 255, 0.72);
        }
    }

    &:active {
        background: rgba(255, 255, 255, 0.16);

        svg {
            fill: rgba(255, 255, 255, 0.80);
        }
    }
`;

const ReactionOverlay = styled.div`
    position: absolute;

    // Clears the controls bar and the name label in a video tile's bottom-left corner.
    bottom: 112px;
    display: flex;
    flex-direction: column;
    gap: 12px;
    pointer-events: none;
    z-index: 102;
`;

const LiveCaptionsOverlay = styled.div`
    position: absolute;
    width: calc(100%);
    display: flex;
    justify-content: center;
    bottom: 96px;
    z-index: auto;
`;

const LeaveCallButton = styled(DotMenuButton)`
    display: inline-flex;
    border: none;
    box-sizing: border-box;
    min-width: 40px;
    height: 40px;
    border-radius: var(--radius-s);
    padding: 0 10px;
    align-items: center;
    justify-content: center;
    cursor: pointer;
    background: var(--dnd-indicator);
    width: unset;

    &:hover {
        background: linear-gradient(0deg, var(--error-text), var(--error-text)), linear-gradient(0deg, rgba(0, 0, 0, 0.08), rgba(0, 0, 0, 0.08));
        background-blend-mode: multiply;
    }
`;

const StyledDropdownMenu = styled(DropdownMenu)`
    margin-bottom: 2px;
    border-radius: 8px;
`;
