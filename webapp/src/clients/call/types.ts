// Copyright (c) 2020-present Mattermost, Inc. All Rights Reserved.
// See LICENSE.txt for license information.

import type {CallJobState, CallState, EmojiData} from '@mattermost/calls-common/lib/types';
import type {VideoTrack} from 'livekit-client';

/**
 * Response from POST /livekit-token, which mints the call session and returns
 * everything needed to join in a single round trip. Reading the call state from
 * the writer here is what keeps replica lag from hiding the just-created session.
 */
export type LiveKitSessionResponse = {
    session_id: string;
    token: string;
    url: string;
    bot_user_id?: string;
    call_state: CallState;
};

/**
 * LiveKit room metadata, which carries the call-level state clients cannot
 * derive from LiveKit itself. Delivered on connect and again on every change,
 * so it needs no separate resync path. Mirrors callRoomMetadata server-side.
 */
export type CallRoomMetadata = {
    host_id: string;
    recording?: CallJobState;
    transcription?: CallJobState;
    live_captions?: CallJobState;
};

/**
 * Body of a host_control data message. The action field rather than a topic per
 * command: any host action the LiveKit admin API cannot carry out has this same
 * shape, since the server has to ask the client to do it.
 */
export type HostControlPayload = {
    action: string;
};

/**
 * The video of a screen share. Its audio is played separately, like any other
 * remote audio, so it is not part of what consumers render.
 */
export type ScreenShareTrack = VideoTrack;

/**
 * The single screen share being presented, derived from LiveKit track state.
 *
 * `track` is null while a remote share has been announced but not yet
 * subscribed, so consumers rendering video should tolerate that and wait for the
 * follow-up emission.
 */
export type ScreenSharingSession = {
    sessionID: string;
    userID: string;
    isLocal: boolean;
    track: ScreenShareTrack | null;
};

export enum CameraState {
    Off = 'off',
    Loading = 'loading',
    Ready = 'ready',
}

/**
 * A participant's camera, read from its LiveKit publication. `track` is null
 * unless the state is Ready.
 */
export type CameraTrack = {
    state: CameraState;
    track: VideoTrack | null;
};

/**
 * A mic or camera's availability. starting: being set up and can't be used yet.
 * blocked: access was denied. missing: no device was found.
 */
export type DeviceStatus = 'starting' | 'ready' | 'blocked' | 'missing';

/**
 * The first four values match LiveKit's MediaDeviceFailure. The rest are ours:
 * a camera lost mid-call, the camera we turn off because LiveKit moved it to
 * another camera, and a previously selected camera that isn't connected, when we
 * turn on no other camera in its place.
 */
export enum CameraError {
    PermissionDenied = 'PermissionDenied',
    NotFound = 'NotFound',
    DeviceInUse = 'DeviceInUse',
    Other = 'Other',
    Disconnected = 'Disconnected',
    SwitchedBySystem = 'SwitchedBySystem',
    SavedCameraNotConnected = 'SavedCameraNotConnected',
}

/**
 * A remote audio track we play through an element created by LiveKit's attach().
 */
export type RemoteAudioPlayback = {
    element: HTMLMediaElement;
    userID: string;
    onPlaybackStarted: () => void;
    onPlaybackFailed: (err?: Error) => void;

    // Watchdog state: the element's currentTime at the previous check, and
    // whether we already reported it as stuck.
    lastCurrentTime: number;
    stuck: boolean;
};

export type ConnectPayload = {
    channelID: string;
    title?: string;
    threadID?: string;

    /**
     * jobID is set only for bot connections (recording / transcription).
     */
    jobID?: string;

    /**
     * session is set when the server has already created the session, as
     * POST /phone-call does, so connect must not create a second one.
     */
    session?: LiveKitSessionResponse;

    /**
     * isNonDMChannel is set for group message and channel calls, where cameras
     * are captured and sent at a lower resolution, and received only when shown.
     */
    isNonDMChannel?: boolean;
}

export type CaptionPayload = {
    session_id: string;
    text: string;
};

export type ReactionPayload = {
    emojiData: EmojiData;
    timestamp: number;
};
