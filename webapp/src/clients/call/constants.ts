// Copyright (c) 2020-present Mattermost, Inc. All Rights Reserved.
// See LICENSE.txt for license information.

import {
    AudioCaptureOptions,
    AudioPresets,
    ConnectionQuality,
    ScreenSharePresets,
    TrackPublishDefaults,
    TrackPublishOptions,
    VideoCaptureOptions,
    VideoPresets,
} from 'livekit-client';

/**
 * CallClient emitted public event names.
 */
export const CALL_EVENT = {
    CONNECTED: 'connect',
    DISCONNECTING: 'disconnecting',
    DISCONNECTED: 'close',
    RECONNECTING: 'reconnecting',
    RECONNECTED: 'reconnected',
    ERROR: 'error',
    INIT_AUDIO: 'initaudio',

    // MIC_STATUS_CHANGED carries the local mic's DeviceStatus, also readable with getMicStatus().
    MIC_STATUS_CHANGED: 'micStatusChanged',
    MUTE: 'mute',
    UNMUTE: 'unmute',
    USERS_VOICE_ACTIVITY_CHANGED: 'usersVoiceActivityChanged',
    REMOTE_AUDIO_PLAYBACK_BLOCKED: 'remoteAudioPlaybackBlocked',
    REMOTE_AUDIO_PLAYBACK_UNBLOCKED: 'remoteAudioPlaybackUnblocked',
    USER_JOINED: 'userJoined',
    USER_LEFT: 'userLeft',
    DEVICE_CHANGE: 'devicechange',
    DEVICE_FALLBACK: 'devicefallback',
    QUALITY_CHANGED: 'qualityChanged',

    // REMOTE_QUALITY_CHANGED carries another participant's connection quality
    // (sessionID, userID, quality). QUALITY_CHANGED stays for our own.
    REMOTE_QUALITY_CHANGED: 'remoteQualityChanged',
    RAISE_HAND: 'raiseHand',
    LOWER_HAND: 'lowerHand',
    REACTION: 'reaction',

    // CAPTION carries a live caption (sessionID, userID, text) from the bot.
    CAPTION: 'caption',

    // CALL_STATE is the full snapshot returned by the join request. It arrives
    // before the room connects, so consumers can seed their store knowing no
    // LiveKit-sourced state has been emitted yet.
    CALL_STATE: 'callState',

    // Call-level state that LiveKit cannot supply on its own, delivered through
    // room metadata: on connect and again on every change.
    HOST_CHANGED: 'hostChanged',
    JOB_STATE: 'jobState',

    // SCREEN_SHARING_CHANGED carries the single derived screen sharer, or null
    // when nobody is sharing. Recomputed from LiveKit track state on every
    // screen event rather than assigned per event, so it is order-independent
    // and self-healing.
    SCREEN_SHARING_CHANGED: 'screenSharingChanged',

    // CAMERA_CHANGED carries a participant's camera state (sessionID, userID,
    // CameraState), derived from LiveKit publication state. It covers on, off
    // and loading-to-ready.
    CAMERA_CHANGED: 'cameraChanged',

    // CAMERA_ERROR carries a CameraError when the local camera fails to start
    // or is lost mid-call.
    CAMERA_ERROR: 'cameraError',

    // CAMERA_DEVICE_CHANGED fires when the camera LiveKit captures from changes,
    // read with getActiveVideoInputDeviceId(). It carries nothing.
    CAMERA_DEVICE_CHANGED: 'cameraDeviceChanged',

    // Phone legs bridged in over SIP are not call participants (no USER_JOINED/
    // USER_LEFT). Their progress is reported through these two events instead,
    // carrying the SIP_CALL_STATUS attribute value.
    SIP_STATUS_CHANGED: 'sipStatusChanged',
    SIP_LEFT: 'sipLeft',
} as const;

export const CALL_ATTRIBUTES = {
    RAISED_HAND: 'raised_hand',

    /** SIP_CALL_STATUS is set by the LiveKit SIP bridge on the phone participant's attributes:
     * - dialing: outbound call placed, no ringing or answer from the callee's phone yet.
     * - ringing: the phone is ringing. Outbound: the provider reported ringing (SIP 180/183).
     *   Inbound: the caller hears ringing until someone in the room can take the call.
     * - automation: outbound call answered but still sending DTMF digits; becomes active when done.
     * - active: call answered and in progress. Outbound: the callee picked up. Inbound: the bridge
     *   answered once someone in the room could hear it; with a PIN, joins as active after the PIN.
     * - hangup: the phone side hung up or cancelled, or LiveKit ended the call (e.g. max duration).
     *   Not set when the call is rejected, unanswered or fails, or when the participant is removed
     *   from the room (how the plugin ends calls); the status keeps its last value in those cases.
     */
    SIP_CALL_STATUS: 'sip.callStatus',
} as const;

export const CALL_MESSAGE_TOPICS = {
    REACTION: 'reaction',

    // CAPTION carries a live caption published by the transcriber bot. Lossy.
    CAPTION: 'caption',

    // HOST_CONTROL carries host commands the server cannot enforce through the
    // LiveKit admin API. Sent by the server, so these messages have no sending
    // participant. Mirrors livekitTopicHostControl server-side.
    HOST_CONTROL: 'host_control',
} as const;

/**
 * Actions carried by a HOST_CONTROL message.
 *
 * Stopping a screen share is the only one today: MutePublishedTrack leaves the
 * capture running and the browser's sharing indicator lit, so only the client
 * can actually tear the track down.
 */
export const HOST_CONTROL_ACTIONS = {
    STOP_SCREENSHARE: 'stop_screenshare',
} as const;

export {ConnectionQuality as CONNECTION_QUALITY};

// Plugin call API routes
export const CALL_TOKEN_API_PATH = 'livekit-token';
export const USER_ID_SESSION_ID_SEPARATOR = '___';

// Defaults for every track in the room; *_PUBLISH_OPTIONS override them per
// track. The audio fields end up as the mic's voice settings.
//
// On short upload bandwidth the browser favours higher-priority tracks, so the
// screen share keeps sharp text while the camera gives way. Chrome reads a
// simulcast track's priority from its lowest layer, derived from this encoding.
export const ROOM_PUBLISH_DEFAULTS: TrackPublishDefaults = {
    dtx: true,
    red: true,
    audioPreset: AudioPresets.speech,
    screenShareEncoding: {...ScreenSharePresets.h1080fps15.encoding, priority: 'high'},
};

export const AUDIO_CAPTURE_DEFAULTS: AudioCaptureOptions = {
    autoGainControl: true,
    echoCancellation: true,
    noiseSuppression: true,
};

// Shared screen audio is often music or video, which voice processing distorts.
// restrictOwnAudio (Chromium-only) keeps the call's own playback out of the capture.
export const SCREEN_SHARE_AUDIO_CAPTURE_OPTIONS: AudioCaptureOptions = {
    autoGainControl: false,
    echoCancellation: false,
    noiseSuppression: false,
    voiceIsolation: false,
    restrictOwnAudio: true,
};

// Stereo puts Chrome's Opus encoder in music mode. DTX would cut out quiet
// passages; it's set explicitly because LiveKit only disables it for stereo
// when unset. RED stays on from the defaults for loss protection.
export const SCREEN_SHARE_AUDIO_PUBLISH_OPTIONS: TrackPublishOptions = {
    forceStereo: true,
    audioPreset: AudioPresets.musicStereo,
    dtx: false,
};

export const CAMERA_CAPTURE_DEFAULTS: VideoCaptureOptions = {
    resolution: VideoPresets.h720.resolution,
};

// Passed to each camera publish rather than set in publishDefaults, which
// applies to every track and would change screen share too.
export const CAMERA_PUBLISH_OPTIONS: TrackPublishOptions = {
    simulcast: false,
    videoEncoding: {...VideoPresets.h720.encoding, priority: 'low'},
};
// Group message and channel calls show many cameras at once, so each one is
// captured and sent at 360p to keep a full grid light to download and decode.
export const CAMERA_MULTI_PARTY_RESOLUTION = VideoPresets.h360.resolution;

export const CAMERA_MULTI_PARTY_PUBLISH_OPTIONS: TrackPublishOptions = {
    simulcast: false,
    videoEncoding: {...VideoPresets.h360.encoding, priority: 'low'},
};
