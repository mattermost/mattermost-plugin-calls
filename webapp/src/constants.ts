// Copyright (c) 2020-present Mattermost, Inc. All Rights Reserved.
// See LICENSE.txt for license information.

import {defineMessage, MessageDescriptor} from 'react-intl';
import {CallAlertConfig, CallAlertStatesDefault, CallAlertType} from 'src/types/types';

export const MAX_NUM_REACTIONS_IN_REACTION_STREAM = 50;
export const REACTION_TIMEOUT_IN_REACTION_STREAM = 10000;
export const JOINED_USER_NOTIFICATION_TIMEOUT = 5000;
export const MAX_CHANNEL_LINK_TOOLTIP_NAMES = 8;
export const RING_LENGTH = 30000;
export const RINGBACK_TONE_TIMEOUT = 30_000;

// Matches sipOutboundRingingTimeout server-side.
export const PHONE_RINGBACK_TONE_TIMEOUT = 60_000;
export const DEFAULT_RING_SOUND = 'Calm';
export const CALL_EVENT_POST_TYPE = 'custom_calls';
export const CALL_RECORDING_POST_TYPE = 'custom_calls_recording';
export const CALL_TRANSCRIPTION_POST_TYPE = 'custom_calls_transcription';
export const LIVE_CAPTION_TIMEOUT = 5000;
export const HOST_CONTROL_NOTICE_TIMEOUT = 5000;

// How long a legacy Desktop app (<= 5.6.0) gets to answer a join with calls-joined-call or calls-error. It answers
// once the widget has connected, which can wait on a microphone permission prompt.
export const LEGACY_DESKTOP_JOIN_TIMEOUT_MS = 60_000;

// From mattermost-webapp/webapp/channels/src/utils/constants.tsx, importing causes tsc to throw fits.
export const MESSAGE_DISPLAY = 'message_display';
export const MESSAGE_DISPLAY_COMPACT = 'compact';
export const MESSAGE_DISPLAY_DEFAULT = 'clean';

// The JobTypes from server/public/job.go
export const JOB_TYPE_RECORDING = 'recording';
export const JOB_TYPE_TRANSCRIBING = 'transcribing';
export const JOB_TYPE_CAPTIONING = 'captioning';

export const CallAlertConfigs: { [key: string]: CallAlertConfig } = {
    missingAudioInput: {
        type: CallAlertType.Error,
        icon: 'microphone-off',
        bannerText: defineMessage({defaultMessage: 'Unable to find a valid audio input device. Try plugging in an audio input device.'}),
        tooltipText: defineMessage({defaultMessage: 'No audio input devices'}),
        tooltipSubtext: defineMessage({defaultMessage: 'Try plugging in an audio input device.'}),
        dismissable: true,
    },
    missingAudioInputPermissions: {
        type: CallAlertType.Error,
        icon: 'microphone-off',
        bannerText: defineMessage({defaultMessage: 'Allow microphone access to Mattermost.'}),
        tooltipText: defineMessage({defaultMessage: 'No audio input permissions'}),
        tooltipSubtext: defineMessage({defaultMessage: 'Allow microphone access to Mattermost.'}),
        dismissable: true,
    },
    missingScreenPermissions: {
        type: CallAlertType.Error,
        icon: 'monitor-off',
        bannerText: defineMessage({defaultMessage: 'Screen sharing access is not currently allowed or was canceled.'}),
        tooltipText: defineMessage({defaultMessage: 'No screen sharing permissions'}),
        tooltipSubtext: defineMessage({defaultMessage: 'Allow screen sharing access to Mattermost.'}),
        dismissable: true,
    },
    screenShareBlockedByRemote: {
        type: CallAlertType.Info,
        icon: 'monitor-off',
        bannerText: defineMessage({defaultMessage: 'Someone else is already sharing their screen.'}),
        dismissable: true,
    },
    screenShareCaptureError: {
        type: CallAlertType.Error,
        icon: 'monitor-off',
        bannerText: defineMessage({defaultMessage: 'Unable to start screen sharing.'}),
        dismissable: true,
    },
    screenShareAudioMissing: {
        type: CallAlertType.Info,
        icon: 'speaker',
        bannerText: defineMessage({defaultMessage: 'Your screen is being shared without audio.'}),
        dismissable: true,
    },
    screenShareAudioMissingMacOS: {
        type: CallAlertType.Info,
        icon: 'speaker',
        bannerText: defineMessage({defaultMessage: 'Your screen is being shared without audio. Check that Mattermost is allowed System Audio Recording in System Settings › Privacy & Security.'}),
        dismissable: true,
    },
    audioInputDeviceFallback: {
        type: CallAlertType.Info,
        icon: 'microphone',
        bannerText: defineMessage({defaultMessage: 'The audio input device has changed to <i>{deviceLabel}</i>.'}),
        dismissable: true,
    },
    audioOutputDeviceFallback: {
        type: CallAlertType.Info,
        icon: 'speaker',
        bannerText: defineMessage({defaultMessage: 'The audio output device has changed to <i>{deviceLabel}</i>.'}),
        dismissable: true,
    },
    remoteAudioPlaybackBlocked: {
        type: CallAlertType.Warning,
        icon: 'speaker',
        bannerText: defineMessage({defaultMessage: 'Your browser blocked call audio.'}),
        actionText: defineMessage({defaultMessage: 'Enable audio'}),
        dismissable: false,
    },
    cameraPermissionDenied: {
        type: CallAlertType.Error,
        icon: 'video-outline',
        bannerText: defineMessage({defaultMessage: 'Allow camera access to Mattermost to turn on your camera.'}),
        tooltipText: defineMessage({defaultMessage: 'No camera permissions'}),
        tooltipSubtext: defineMessage({defaultMessage: 'Allow camera access to Mattermost.'}),
        dismissable: true,
    },
    cameraNotFound: {
        type: CallAlertType.Error,
        icon: 'video-outline',
        bannerText: defineMessage({defaultMessage: 'No camera found. Try plugging in a camera.'}),
        tooltipText: defineMessage({defaultMessage: 'No camera found'}),
        tooltipSubtext: defineMessage({defaultMessage: 'Try plugging in a camera.'}),
        dismissable: true,
    },
    cameraInUse: {
        type: CallAlertType.Error,
        icon: 'video-outline',
        bannerText: defineMessage({defaultMessage: 'Your camera is being used by another app.'}),
        dismissable: true,
    },
    cameraDisconnected: {
        type: CallAlertType.Warning,
        icon: 'video-outline',
        bannerText: defineMessage({defaultMessage: 'Your camera was disconnected.'}),
        dismissable: true,
    },
    cameraSwitchedBySystem: {
        type: CallAlertType.Warning,
        icon: 'video-outline',
        bannerText: defineMessage({defaultMessage: 'Your camera was turned off to protect your privacy because your computer switched to a different camera.'}),
        dismissable: true,
    },
    cameraSavedNotConnected: {
        type: CallAlertType.Warning,
        icon: 'video-outline',
        bannerText: defineMessage({defaultMessage: 'Your previously selected camera isn\'t connected. Choose a camera to turn on video.'}),
        dismissable: true,
    },
    cameraFailed: {
        type: CallAlertType.Error,
        icon: 'video-outline',
        bannerText: defineMessage({defaultMessage: 'Unable to turn on your camera.'}),
        dismissable: true,
    },
};

// Microphone and screen sharing problems need the user to act, so they outrank the notice for your own connection.
export const ALERTS_BEFORE_CONNECTION_NOTICE: ReadonlySet<string> = new Set<keyof typeof CallAlertStatesDefault>([
    'missingAudioInput',
    'missingAudioInputPermissions',
    'missingScreenPermissions',
    'screenShareBlockedByRemote',
    'screenShareCaptureError',
]);

export const CallRecordingDisclaimerStrings: {[key: string]: {[key: string]: MessageDescriptor}} = {
    host: {
        header: defineMessage({defaultMessage: 'You\'re recording'}),
        body: defineMessage({defaultMessage: 'Consider letting everyone know that this meeting is being recorded.'}),
    },
    participant: {
        header: defineMessage({defaultMessage: 'Recording is in progress'}),
        body: defineMessage({defaultMessage: 'The host has started recording this meeting. By staying in the meeting, you give consent to being recorded.'}),
    },
};

export const CallTranscribingDisclaimerStrings: {[key: string]: {[key: string]: MessageDescriptor}} = {
    host: {
        header: defineMessage({defaultMessage: 'Recording and transcription has started'}),
        body: defineMessage({defaultMessage: 'Consider letting everyone know that this meeting is being recorded and transcribed.'}),
    },
    participant: {
        header: defineMessage({defaultMessage: 'Recording and transcription is in progress'}),
        body: defineMessage({defaultMessage: 'The host has started recording and transcription for this meeting. By staying in the meeting, you give consent to being recorded and transcribed.'}),
    },
};

export const DisabledCallsErr = new Error('Cannot start or join call: calls are disabled in this channel.');

export const supportedLocales = [];

// Local/Session storage keys
export const STORAGE_CALLS_CLIENT_STATS_KEY = 'calls_client_stats';
export const STORAGE_CALLS_CLIENT_LOGS_KEY = 'calls_client_logs';
export const STORAGE_CALLS_DEFAULT_AUDIO_INPUT_KEY = 'calls_default_audio_input';
export const STORAGE_CALLS_DEFAULT_AUDIO_OUTPUT_KEY = 'calls_default_audio_output';
export const STORAGE_CALLS_DEFAULT_VIDEO_INPUT_KEY = 'calls_default_video_input';
export const STORAGE_CALLS_MIRROR_VIDEO = 'calls_mirror_video';
export const STORAGE_CALLS_SHARE_AUDIO_WITH_SCREEN = 'calls_share_audio_with_screen';
export const STORAGE_CALLS_LOWER_HAND_ON_UNMUTE = 'calls_lower_hand_on_unmute';

// How long the user needs to stay unmuted before their raised hand is
// automatically lowered (when the setting is enabled).
export const LOWER_HAND_ON_UNMUTE_DELAY_MS = 3000;

// Log buffer size limit
export const MAX_ACCUMULATED_LOG_SIZE = 1024 * 1024; // 1 MB
