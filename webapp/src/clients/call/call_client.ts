// Copyright (c) 2020-present Mattermost, Inc. All Rights Reserved.
// See LICENSE.txt for license information.

/* eslint-disable max-lines */

import type {EmojiData} from '@mattermost/calls-common/lib/types';
import {EventEmitter} from 'events';
import {
    ConnectionQuality,
    ConnectionState,
    DisconnectReason,
    LocalAudioTrack,
    LocalParticipant,
    LocalTrack,
    LocalTrackPublication,
    LocalVideoTrack,
    MediaDeviceFailure,
    Participant,
    ParticipantKind,
    RemoteParticipant,
    RemoteTrack,
    RemoteTrackPublication,
    Room as LiveKitRoom,
    RoomEvent,
    ScreenShareCaptureOptions,
    SubscriptionError,
    Track,
    TrackEvent,
    TrackPublication,
} from 'livekit-client';
import RestClient from 'src/clients/rest';
import {AudioInputPermissionsErr} from 'src/components/error_modal/error_messages';
import {
    STORAGE_CALLS_CLIENT_STATS_KEY,
    STORAGE_CALLS_DEFAULT_AUDIO_INPUT_KEY,
    STORAGE_CALLS_DEFAULT_AUDIO_OUTPUT_KEY,
    STORAGE_CALLS_DEFAULT_VIDEO_INPUT_KEY,
} from 'src/constants';
import {dtmfCode, DTMFDigit} from 'src/dtmf';
import {flushLogsToAccumulated, logDebug, logErr, logInfo, logWarn} from 'src/log';
import {parseRTCStats} from 'src/rtc_stats';
import {CallsClientStats, MediaDevices, ShareScreenError, ShareScreenResult, TrackMetadata} from 'src/types/types';
import {getPersistentStorage, getPluginPath, getScreenStream, isFirefox, lowerHandOnUnmute} from 'src/utils';

import {
    AUDIO_CAPTURE_DEFAULTS,
    CALL_ATTRIBUTES,
    CALL_EVENT,
    CALL_MESSAGE_TOPICS,
    CALL_TOKEN_API_PATH,
    CAMERA_CAPTURE_DEFAULTS,
    CAMERA_MULTI_PARTY_PUBLISH_OPTIONS,
    CAMERA_MULTI_PARTY_RESOLUTION,
    CAMERA_PUBLISH_OPTIONS,
    HOST_CONTROL_ACTIONS,
    ROOM_PUBLISH_DEFAULTS,
    SCREEN_SHARE_AUDIO_CAPTURE_OPTIONS,
    SCREEN_SHARE_AUDIO_PUBLISH_OPTIONS,
    USER_ID_SESSION_ID_SEPARATOR,
} from './constants';
import {createLowerHandOnUnmute} from './lower_hand_on_unmute';
import {
    CallRoomMetadata,
    CameraError,
    CameraState,
    CameraTrack,
    CaptionPayload,
    ConnectPayload,
    DeviceStatus,
    HostControlPayload,
    LiveKitSessionResponse,
    ReactionPayload,
    RemoteAudioPlayback,
    ScreenShareTrack,
    ScreenSharingSession,
} from './types';
import {parseReactionPayload} from './validation';
import {formatVideoStats, VideoStatsDirection, videoStatsFromReport, VideoStatsLogTracker} from './video_stats';

// A video track's stats report from one poll, kept with what's needed to log it.
type VideoStatsSample = {
    sid: string;
    label: string;
    direction: VideoStatsDirection;
    muted: boolean;
    report: RTCStatsReport;
};

// trackMetadata extracts the diagnostic fields getStats() reports for a track,
// from its underlying MediaStreamTrack, for the --- Call Stats --- block.
function trackMetadata(track: LocalTrack | RemoteTrack): TrackMetadata {
    const mst = track.mediaStreamTrack;
    return {
        streamID: track.mediaStream?.id ?? '',
        id: mst.id,
        kind: mst.kind,
        label: mst.label,
        enabled: mst.enabled,
        readyState: mst.readyState,
    };
}

// mergeStatsReports flattens the per-track RTCStatsReports returned by the
// LiveKit SDK into a single map keyed by stat id. RTCRtpSender/Receiver.getStats()
// each return the full chain for their RTP stream — including the shared
// transport and candidate-pair entries — so the same candidate-pair id appears
// in every report on a given PeerConnection; keying by id dedupes those while
// preserving the distinct publisher/subscriber transports. The result is a
// Map, which satisfies RTCStatsReport (a ReadonlyMap) for parseRTCStats().
function mergeStatsReports(reports: RTCStatsReport[]): RTCStatsReport {
    // RTCStatsReport is a ReadonlyMap<string, any>; the per-stat value type is
    // inherently any (it varies by stat type), matching the DOM lib definition.
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const merged = new Map<string, any>();
    for (const report of reports) {
        report.forEach((stat, id) => {
            merged.set(id, stat);
        });
    }
    return merged;
}

// How often we sample RTC stats during a live call, so a last-known-good sample
// is available to log if the call is torn down remotely. Matches the v1 client's
// RTCMonitor cadence.
const STATS_POLL_INTERVAL_MS = 10_000;

const CAMERA_ERROR_BY_FAILURE: Record<MediaDeviceFailure, CameraError> = {
    [MediaDeviceFailure.PermissionDenied]: CameraError.PermissionDenied,
    [MediaDeviceFailure.NotFound]: CameraError.NotFound,
    [MediaDeviceFailure.DeviceInUse]: CameraError.DeviceInUse,
    [MediaDeviceFailure.Other]: CameraError.Other,
};

export function toCameraError(err: unknown): CameraError {
    const failure = MediaDeviceFailure.getFailure(err);
    if (!failure) {
        return CameraError.Other;
    }

    // LiveKit may add failure types this client doesn't know yet.
    const cameraError = CAMERA_ERROR_BY_FAILURE[failure];
    if (!cameraError) {
        logWarn('CallClient: unknown media device failure', failure);
        return CameraError.Other;
    }
    return cameraError;
}

type CameraWatch = {onChange?: () => void};

// getMicStatus reports these in order: blocked, then missing, then starting.
type MicState = {
    blocked: boolean;
    missing: boolean;
    starting: boolean;
};

export default class CallClient extends EventEmitter {
    public channelID = '';
    public initTime = 0;
    public currentAudioInputDevice: MediaDeviceInfo | null = null;
    public currentAudioOutputDevice: MediaDeviceInfo | null = null;

    private room: LiveKitRoom | null = null;
    private roomConnected = false;
    private disconnecting = false;
    private disconnected = false;
    private disconnectCompleted: Promise<void> | null = null;
    private disconnectReason?: DisconnectReason;
    private connectPayload: ConnectPayload | null = null;

    // Lowers the local raised hand after staying unmuted (user setting). Only
    // driven by the local participant's own mic mute/unmute transitions.
    private lowerHandTimer = createLowerHandOnUnmute({
        isEnabled: lowerHandOnUnmute,
        ownHandRaisedAt: () => Number(this.room?.localParticipant.attributes?.[CALL_ATTRIBUTES.RAISED_HAND]) || 0,

        // unraiseHand handles and logs its own errors.
        lowerHand: () => this.unraiseHand(),
    });

    // Server-minted session id from the join request. Held here rather than read
    // back off the LiveKit identity so it is available before the room connects.
    private sessionID = '';

    // The transcriber bot's user id, from the join response. Caption data
    // messages are only trusted from this sender.
    private botUserID = '';

    // The screen share last emitted, so a recompute that finds the same sharer
    // and video track stays silent instead of re-rendering every consumer.
    private screenSharingSessionID: string | null = null;
    private screenShareTrack: ScreenShareTrack | null = null;

    // The camera state last emitted per session, so handlers that land on the
    // same state stay silent.
    private cameraStates = new Map<string, CameraState>();

    // In group message and channel calls, remote cameras are received only while a tile on screen shows
    // them, counted per session because the widget and the popped-out window can show the same camera at
    // once. autoSubscribe stays on, so audio and screen shares never depend on this; a camera nobody
    // watches is unsubscribed when it appears. DM calls leave subscriptions to LiveKit.
    // Each watch can also follow the camera's state, so a tile hears only its own session.
    private cameraWatchers = new Map<string, Set<CameraWatch>>();

    // Set on connect: group message and channel calls capture and send cameras at 360p.
    private isNonDMChannel = false;
    private cameraPublishOptions = CAMERA_PUBLISH_OPTIONS;
    private cameraResolution = CAMERA_CAPTURE_DEFAULTS.resolution;

    // Whether the local camera being off is our doing. LiveKit mutes the camera
    // itself when it can't restart it on the same device, and that is how an
    // unplugged camera shows up.
    private localCameraOffRequested = true;

    // The camera turn-on in progress. The widget and the popout share this client, so a second
    // request joins it rather than capturing the camera twice.
    private cameraStarting: Promise<void> | null = null;

    // The camera we put the capture on, kept so a switch LiveKit makes on its own can be undone.
    private chosenCameraDeviceId?: string;
    private turningOffMovedCamera = false;

    // Most recent periodic stats sample, captured while the call is live. On a
    // remote-initiated teardown (host ends the call, network drop) the peer
    // connections are already gone by the time we learn about it, so this is the
    // best stats we can log for forensics. See startStatsPolling().
    private lastStats: CallsClientStats | null = null;
    private statsPollTimer: ReturnType<typeof setInterval> | null = null;
    private videoStatsLog = new VideoStatsLogTracker();

    // Mutex for ensureMicrophoneTrack — set synchronously before the first await so
    // concurrent callers are blocked immediately.
    private micTrackEnsureInProgress = false;

    private micState: MicState = {blocked: false, missing: false, starting: true};

    // Cached enumerated audio devices so we can call getAudioDevices() synchronously
    private audioDevices: MediaDevices = {inputs: [], outputs: []};

    private remoteAudioPlaybacks = new Map<RemoteTrack, RemoteAudioPlayback>();

    constructor() {
        super();

        const room = new LiveKitRoom({
            audioCaptureDefaults: AUDIO_CAPTURE_DEFAULTS,
            videoCaptureDefaults: CAMERA_CAPTURE_DEFAULTS,

            // adaptiveStream/dynacast are disabled so screen shares always send
            // full resolution (MM-69110). adaptiveStream picks a subscriber's
            // layer from the rendered element size, but it observes via
            // ResizeObserver in the window that owns the track — it cannot
            // measure the popout's <video> (separate window) and only ever sees
            // the tiny widget preview, so it pinned everyone to the lowest
            // simulcast layer (540p). Screen share wants sharp text regardless
            // of pane size, so element-driven adaptation is the wrong tradeoff
            // here. dynacast is off too so the high layer is always encoded.
            dynacast: false,
            adaptiveStream: false,
            disconnectOnPageLeave: true,
            publishDefaults: ROOM_PUBLISH_DEFAULTS,
        });
        this.room = room;
        room.on(RoomEvent.Connected, this.handleConnected.bind(this));
        room.on(RoomEvent.ConnectionStateChanged, this.handleConnectionStateChanged.bind(this));
        room.on(RoomEvent.Reconnecting, this.handleReconnecting.bind(this));
        room.on(RoomEvent.Reconnected, this.handleReconnected.bind(this));
        room.on(RoomEvent.Disconnected, this.handleDisconnected.bind(this));
        room.on(RoomEvent.LocalTrackPublished, this.handleLocalTrackPublished.bind(this));
        room.on(RoomEvent.LocalTrackUnpublished, this.handleLocalTrackUnpublished.bind(this));
        room.on(RoomEvent.TrackPublished, this.handleRemoteTrackPublished.bind(this));
        room.on(RoomEvent.TrackSubscribed, this.handleRemoteTrackSubscribed.bind(this));
        room.on(RoomEvent.TrackUnsubscribed, this.handleRemoteTrackUnsubscribed.bind(this));
        room.on(RoomEvent.TrackUnpublished, this.handleRemoteTrackUnpublished.bind(this));
        room.on(RoomEvent.TrackMuted, this.handleTrackMuted.bind(this));
        room.on(RoomEvent.TrackUnmuted, this.handleTrackUnmuted.bind(this));
        room.on(RoomEvent.ParticipantConnected, this.handleParticipantConnected.bind(this));
        room.on(RoomEvent.ParticipantDisconnected, this.handleParticipantDisconnected.bind(this));
        room.on(RoomEvent.ParticipantAttributesChanged, this.handleParticipantAttributesChanged.bind(this));
        room.on(RoomEvent.RoomMetadataChanged, this.handleRoomMetadataChanged.bind(this));
        room.on(RoomEvent.ActiveSpeakersChanged, this.handleActiveSpeakersChanged.bind(this));
        room.on(RoomEvent.DataReceived, this.handleDataReceivedFromParticipant.bind(this));
        room.on(RoomEvent.MediaDevicesChanged, this.handleMediaDevicesChanged.bind(this));
        room.on(RoomEvent.MediaDevicesError, this.handleMediaDevicesError.bind(this));
        room.on(RoomEvent.ActiveDeviceChanged, this.handleActiveDeviceChanged.bind(this));
        room.on(RoomEvent.ConnectionQualityChanged, this.handleConnectionQualityChanged.bind(this));
        room.on(RoomEvent.TrackSubscriptionFailed, this.handleTrackSubscriptionFailed.bind(this));
        room.on(RoomEvent.EncryptionError, this.handleEncryptionError.bind(this));
        room.on(RoomEvent.AudioPlaybackStatusChanged, this.handleRemoteAudioPlaybackStatusChanged.bind(this));
    }

    // trackPubSummary returns a compact, log-friendly view of a track publication.
    // We deliberately avoid logging the raw LiveKit publication object: it serializes
    // to several KB (EventEmitter internals, logger config, full trackInfo/options),
    // which floods the client log buffer. Media-performance fields (bitrate, bytes,
    // jitter) are intentionally omitted — those belong to the RTC stats report.
    // Remote publications also carry subscription/permission state, which has no
    // local equivalent and is not surfaced by getStats().
    private trackPubSummary(pub: TrackPublication) {
        const summary: Record<string, unknown> = {
            sid: pub.trackSid,
            source: pub.source,
            kind: pub.kind,
            muted: pub.isMuted,
            mimeType: pub.mimeType,
        };
        if (pub instanceof RemoteTrackPublication) {
            summary.subscribed = pub.isSubscribed;
            summary.permission = pub.permissionStatus;
        }
        return summary;
    }

    // localVideoPubSummary adds what a published camera or screen share was set
    // up to send: the capture's size and frame rate, whether it's simulcast, and
    // the highest bitrate and frame rate its encodings allow. The encoder hasn't
    // produced frames yet, so the actual values come from the first stats poll
    // (see logVideoStatsChanges).
    private localVideoPubSummary(pub: LocalTrackPublication) {
        const summary = this.trackPubSummary(pub);
        const track = pub.track;
        if (!track) {
            return summary;
        }

        const settings = track.mediaStreamTrack.getSettings();
        summary.capture = `${settings.width}x${settings.height}@${Math.round(settings.frameRate ?? 0)}`;
        summary.simulcast = pub.simulcasted;

        const encodings = track.sender?.getParameters().encodings ?? [];
        const maxOf = (values: (number | undefined)[]) => {
            const set = values.filter((v): v is number => v !== undefined);
            return set.length ? Math.max(...set) : undefined;
        };
        summary.maxBitrate = maxOf(encodings.map((e) => e.maxBitrate));
        summary.maxFps = maxOf(encodings.map((e) => e.maxFramerate));
        return summary;
    }

    // trackSummary is the equivalent compact view for a subscribed remote track.
    // For video it adds the size and simulcast the sender announced; the
    // received size and frame rate come from the first stats poll.
    private trackSummary(track: RemoteTrack, pub?: RemoteTrackPublication) {
        const summary: Record<string, unknown> = {
            sid: track.sid,
            source: track.source,
            kind: track.kind,
            streamState: track.streamState,
        };
        if (pub?.kind === Track.Kind.Video) {
            summary.dimensions = pub.dimensions ? `${pub.dimensions.width}x${pub.dimensions.height}` : undefined;
            summary.simulcast = pub.simulcasted;
        }
        return summary;
    }

    // True while the LiveKit room is connected and we haven't torn down. Note this
    // reflects the media plane only; the call state snapshot arrives from the join
    // request before this flips, and host/job state follows over room metadata.
    public get isConnected(): boolean {
        return this.roomConnected && !this.disconnected;
    }

    public get isDisconnected(): boolean {
        return this.disconnected;
    }

    // Back-compat aliases for the calls-recorder, which polls
    // window.callsClient.connected and .closed to decide when to start/stop the
    // ffmpeg capture. The recorder is media-stack-agnostic and shared across
    // versions, so we satisfy its existing contract here rather than couple it to
    // the v2 LiveKit naming.
    public get connected(): boolean {
        return this.isConnected;
    }

    public get closed(): boolean {
        return this.isDisconnected;
    }

    public async connect(connectPayload: ConnectPayload): Promise<void> {
        if (this.roomConnected) {
            throw new Error('CallClient: room already connected');
        }

        if (!this.room) {
            throw new Error('CallClient: room not initialized');
        }

        this.connectPayload = connectPayload;
        this.channelID = connectPayload.channelID;
        this.applyCameraQuality(Boolean(connectPayload.isNonDMChannel));

        let token: string;
        let url: string;
        try {
            // One round trip mints the session, creates the call if we are the
            // first joiner, and returns the state snapshot. The session id comes
            // from the server rather than from a WebSocket connection, which is
            // what lets us join with no Calls WebSocket at all.
            const response = connectPayload.session ?? await this.createSession(connectPayload);

            // The user left while the join request was in flight, and teardown has already run.
            if (this.disconnecting) {
                logDebug('CallClient: connect aborted by concurrent disconnect (after session create)');
                return;
            }

            token = response.token;
            url = response.url;
            this.sessionID = response.session_id;
            this.botUserID = response.bot_user_id ?? '';

            if (!token || !url || !this.sessionID) {
                throw new Error('CallClient: incomplete session response from join API');
            }

            logDebug('CallClient: session ready', {
                source: connectPayload.session ? 'phone_dial' : 'join_api',
                url,
                sessionID: this.sessionID,
            });

            // Emitted before the room connects, so consumers seed their store
            // ahead of any LiveKit-sourced state.
            if (response.call_state) {
                this.emit(CALL_EVENT.CALL_STATE, response.call_state);
            }
        } catch (err) {
            // The user left while the join request was in flight, and teardown has already run.
            if (this.disconnecting) {
                logDebug('CallClient: connect aborted by concurrent disconnect (during session create)');
                return;
            }

            logErr('CallClient: session create error', err);
            this.connectPayload = null;

            this.emit(CALL_EVENT.ERROR, err);
            throw err;
        }

        try {
            await this.room.prepareConnection(url, token);
        } catch (prepareErr) {
            // A disconnect() may have raced in during the awaits above.
            if (this.disconnecting) {
                logDebug('CallClient: connect aborted by concurrent disconnect (during prepareConnection)');
                return;
            }

            logWarn('CallClient: prepareConnection failed though it is non-fatal', prepareErr);
        }

        // The user left while prepareConnection was in flight, and teardown has already run.
        if (this.disconnecting) {
            logDebug('CallClient: connect aborted by concurrent disconnect (during prepareConnection)');
            return;
        }

        try {
            await this.room.connect(url, token);
            this.roomConnected = true;

            logDebug('CallClient: room connected');
        } catch (err) {
            // A cancel during room.connect() makes LiveKit reject with a Cancelled error.
            if (this.disconnecting) {
                logDebug('CallClient: connect aborted by concurrent disconnect (during room.connect)');
                return;
            }

            // The server deleted the room mid-connect because the call ended, and the DISCONNECTED handlers
            // have already cleaned up. That isn't a failed join. LiveKit also disconnects the room when the
            // connection itself fails, and that is one.
            if (this.disconnected && this.disconnectReason === DisconnectReason.ROOM_DELETED) {
                logDebug('CallClient: connect aborted by room disconnect (during room.connect)');
                return;
            }

            logErr('CallClient: room connection error', err);
            this.roomConnected = false;
            this.connectPayload = null;
            this.room = null;

            // The session row was created by the join request but never confirmed,
            // since LiveKit has no participant to report. It stays invisible to the
            // channel and is reaped by the reconciliation sweep (MM-69510).
            this.emit(CALL_EVENT.ERROR, err);
            throw err;
        }
    }

    // The single public entry point to end a call. In the normal case it ONLY
    // initiates a LiveKit disconnect and does no teardown itself; all teardown —
    // including the final stats/log flush — is driven by the resulting
    // RoomEvent.Disconnected -> handleDisconnected().
    public disconnect(): Promise<void> {
        // Already torn down — nothing to wait for.
        if (this.disconnected) {
            return Promise.resolve();
        }

        // A leave is already in progress, so wait for it rather than leaving again.
        if (this.disconnectCompleted) {
            return this.disconnectCompleted;
        }

        this.disconnecting = true;
        this.disconnectCompleted = new Promise<void>((resolve) => this.once(CALL_EVENT.DISCONNECTED, () => resolve()));
        this.emit(CALL_EVENT.DISCONNECTING);

        if (this.room && this.room.state !== ConnectionState.Disconnected) {
            const room = this.room;
            room.disconnect().catch((err) => {
                logErr('CallClient: room disconnect failed, tearing down directly', err);
                if (this.disconnected) {
                    return;
                }

                // DISCONNECTING has already ended any phone call, so finish leaving here. LiveKit stops
                // our tracks only once it has disconnected, so stop them to release the mic, camera and screen.
                for (const publication of room.localParticipant.trackPublications.values()) {
                    publication.track?.stop();
                }
                this.handleDisconnected(DisconnectReason.CLIENT_INITIATED);
            });
        } else {
            // room.disconnect() will not emit the event in this state, so run
            // handleDisconnected directly to ensure teardown still occurs.
            this.handleDisconnected(DisconnectReason.CLIENT_INITIATED);
        }

        return this.disconnectCompleted;
    }

    // startStatsPolling samples RTC stats on an interval while the call is live,
    // keeping the latest in lastStats. This is the sole stats source flushed at
    // teardown: by the time we learn a call ended (especially a remote teardown)
    // the peer connections are gone, so a fresh read is not possible.
    private startStatsPolling(): void {
        this.stopStatsPolling();
        this.videoStatsLog.clear();

        // Take an immediate sample rather than waiting a full interval, so a call
        // that fails early still has stats — in particular the ICE candidate pairs,
        // which are the key diagnostic for a connection that never stabilized.
        void this.pollStats();

        this.statsPollTimer = setInterval(() => {
            this.pollRemoteAudioPlayback();
            void this.pollStats();
        }, STATS_POLL_INTERVAL_MS);
    }

    private stopStatsPolling(): void {
        if (this.statsPollTimer) {
            clearInterval(this.statsPollTimer);
            this.statsPollTimer = null;
        }
    }

    // pollStats captures one stats sample into lastStats. Arrow-bound so it can be
    // handed directly to setInterval. Failures are logged at debug and swallowed —
    // a transient read failure just means we keep the previous sample.
    private pollStats = async (): Promise<void> => {
        try {
            const sample = await this.sampleStats();
            if (sample) {
                this.lastStats = sample.stats;
                this.logVideoStatsChanges(sample.videoSamples);
            }
        } catch (err) {
            logDebug('CallClient: periodic stats capture failed', err);
        }
    };

    public isMicTrackPublished(): boolean {
        return Boolean(this.room?.localParticipant.getTrackPublication(Track.Source.Microphone));
    }

    public getMicStatus(): DeviceStatus {
        const {blocked, missing, starting} = this.micState;
        if (blocked) {
            return 'blocked';
        }
        if (missing) {
            return 'missing';
        }
        return starting ? 'starting' : 'ready';
    }

    private updateMicState(update: Partial<MicState>) {
        const previous = this.getMicStatus();
        this.micState = {...this.micState, ...update};
        const status = this.getMicStatus();
        if (status !== previous) {
            logDebug(`CallClient: mic status changed to '${status}'`);
            this.emit(CALL_EVENT.MIC_STATUS_CHANGED, status);
        }
    }

    // Every audio device list goes out through here, so the mic status follows it. A mic
    // plugged in after none were found is captured again, so it starts again.
    private emitDeviceChange() {
        const missing = this.audioDevices.inputs.length === 0;
        if (missing) {
            this.updateMicState({missing, starting: false});
        } else if (this.micState.missing && !this.isMicTrackPublished()) {
            this.updateMicState({missing, starting: true});
        } else {
            this.updateMicState({missing});
        }
        this.emit(CALL_EVENT.DEVICE_CHANGE, this.audioDevices);
    }

    public async mute(): Promise<void> {
        const pub = this.room?.localParticipant.getTrackPublication(Track.Source.Microphone);
        if (!pub) {
            logWarn('CallClient: mute called with no mic track published');
            return;
        }
        if (pub.isMuted) {
            this.reEmitLocalMicState(true);
            return;
        }
        try {
            await pub.mute();
        } catch (err) {
            logErr('CallClient: muting microphone failed', err);
        }
    }

    public async unmute(): Promise<void> {
        const pub = this.room?.localParticipant.getTrackPublication(Track.Source.Microphone);
        if (!pub) {
            logWarn('CallClient: unmute called with no mic track published');
            return;
        }
        if (!pub.isMuted) {
            this.reEmitLocalMicState(false);
            return;
        }
        try {
            await pub.unmute();
        } catch (err) {
            logErr('CallClient: unmuting microphone failed', err);
        }
    }

    // LiveKit drops a mute or unmute that matches the track's current state without
    // emitting anything, so a UI showing the wrong state would never be corrected.
    private reEmitLocalMicState(muted: boolean) {
        const {userID, sessionID} = this.parseUserIdAndSessionIdFromIdentity(this.room!.localParticipant);
        logWarn(`CallClient: mic already ${muted ? 'muted' : 'unmuted'}, re-emitting state`);
        this.emit(muted ? CALL_EVENT.MUTE : CALL_EVENT.UNMUTE, sessionID, userID);
    }

    public async raiseHand(): Promise<void> {
        if (!this.room || !this.roomConnected) {
            return;
        }

        try {
            await this.room.localParticipant.setAttributes({[CALL_ATTRIBUTES.RAISED_HAND]: String(Date.now())});
        } catch (err) {
            logErr('CallClient: raising hand failed', err);
        }
    }

    public async unraiseHand(): Promise<void> {
        if (!this.room || !this.roomConnected) {
            return;
        }

        try {
            await this.room.localParticipant.setAttributes({[CALL_ATTRIBUTES.RAISED_HAND]: ''});
        } catch (err) {
            logErr('CallClient: unraising hand failed', err);
        }
    }

    public async shareScreen(sourceID?: string, withAudio?: boolean): Promise<ShareScreenResult> {
        const fail = (reason: ShareScreenError): ShareScreenResult => [null, reason];

        if (!this.room || !this.roomConnected) {
            return fail('not-connected');
        }

        // If we're already sharing, return the existing track.
        if (this.room.localParticipant.getTrackPublication(Track.Source.ScreenShare)) {
            logDebug('CallClient: you are already sharing screen');
            const track = this.getLocalScreenTrack();
            if (track) {
                return [track, null];
            }
            return fail('capture-error');
        }

        // If another participant is already sharing, report it distinctly so callers can show a
        // targeted notice rather than the generic permission-denied error.
        if (this.remoteScreenSharerExists()) {
            logDebug('CallClient: another participant is already sharing screen');
            return fail('already-sharing');
        }

        try {
            const shareErr = window.desktop ?
                await this.shareScreenInDesktop(sourceID, withAudio) :
                await this.shareScreenInBrowser(withAudio);
            if (shareErr) {
                return fail(shareErr);
            }

            const track = this.getLocalScreenTrack();
            logDebug('CallClient: screen share track started', {sourceID, withAudio, trackID: track?.mediaStreamTrack.id});
            if (track) {
                return [track, null];
            }
            return fail('capture-error');
        } catch (err) {
            if (MediaDeviceFailure.getFailure(err) === MediaDeviceFailure.PermissionDenied) {
                logDebug('CallClient: screen share was either cancelled or permissions were denied');
                return fail('permission-denied');
            }
            logErr('CallClient: sharing screen failed', {
                failure: MediaDeviceFailure.getFailure(err),
                sourceID,
                withAudio,
            }, err);
            return fail('capture-error');
        }
    }

    // shareScreenWithStream publishes an already-captured screen stream. Use this when
    // getDisplayMedia was called in the focused window (e.g. the popout) and the stream
    // needs to be published to the room that lives in the opener.
    // Firefox blocks getDisplayMedia in an unfocused window; the caller captures in the
    // focused popout and delegates the publish step here.
    public async shareScreenWithStream(stream: MediaStream): Promise<boolean> {
        if (!this.room || !this.roomConnected) {
            stream.getTracks().forEach((t) => t.stop());
            return false;
        }

        // Bail if we're already sharing to avoid publishing a duplicate ScreenShare track.
        if (this.room.localParticipant.getTrackPublication(Track.Source.ScreenShare)) {
            stream.getTracks().forEach((t) => t.stop());
            return false;
        }

        const tracks: LocalTrack[] = [];
        const [videoTrack] = stream.getVideoTracks();
        if (videoTrack) {
            const screenVideo = new LocalVideoTrack(videoTrack, undefined, false);
            screenVideo.source = Track.Source.ScreenShare;
            tracks.push(screenVideo);
        }
        const [audioTrack] = stream.getAudioTracks();
        if (audioTrack) {
            const screenAudio = new LocalAudioTrack(audioTrack, undefined, false);
            screenAudio.source = Track.Source.ScreenShareAudio;
            tracks.push(screenAudio);
        }

        try {
            // The stream was captured in the popout, so the picker has already been
            // through; publishScreenTracks does the competing-share check.
            if (await this.publishScreenTracks(tracks)) {
                stream.getTracks().forEach((t) => t.stop());
                return false;
            }

            logDebug('CallClient: shareScreenWithStream published', {streamID: stream.id});
            return true;
        } catch (err) {
            // The caller captured this stream and handed it over, so releasing it is
            // ours to do — and it is not necessarily the same set of tracks we
            // wrapped for publishing.
            stream.getTracks().forEach((t) => t.stop());
            logErr('CallClient: shareScreenWithStream failed', err);
            return false;
        }
    }

    // shareScreenInBrowser captures the screen and publishes it, re-checking for a
    // competing share in between.
    //
    // setScreenShareEnabled() would be shorter, but it opens the picker and
    // publishes in one step, leaving no seam to check in. The user can sit in the
    // picker for seconds, which is easily long enough for someone else to start
    // sharing — so the check has to happen after the picker resolves, immediately
    // before publishing. createScreenTracks() captures without publishing, which
    // gives us that seam.
    private async shareScreenInBrowser(withAudio?: boolean): Promise<ShareScreenError | null> {
        if (!this.room) {
            return 'capture-error';
        }

        // Only hint systemAudio when audio capture is actually requested.
        const captureOptions: ScreenShareCaptureOptions = withAudio ?
            {audio: SCREEN_SHARE_AUDIO_CAPTURE_OPTIONS, systemAudio: 'include'} :
            {audio: false};

        const tracks = await this.room.localParticipant.createScreenTracks(captureOptions);
        if (tracks.length === 0) {
            return 'capture-error';
        }

        return this.publishScreenTracks(tracks);
    }

    // shareScreenInDesktop captures and publishes the source already chosen via
    // Electron's desktopCapturer picker. LiveKit's setScreenShareEnabled() would
    // call getDisplayMedia() and ignore the chosen sourceID, so we capture that
    // specific source ourselves (getScreenStream uses getUserMedia +
    // chromeMediaSourceId) and publish the tracks tagged as ScreenShare,
    // mirroring LiveKit's own createScreenTracks().
    private async shareScreenInDesktop(sourceID?: string, withAudio?: boolean): Promise<ShareScreenError | null> {
        if (!this.room) {
            return 'capture-error';
        }

        const screenStream = await getScreenStream(sourceID, withAudio);
        if (!screenStream) {
            return 'capture-error';
        }

        const tracks: LocalTrack[] = [];
        const [videoTrack] = screenStream.getVideoTracks();
        if (videoTrack) {
            const screenVideo = new LocalVideoTrack(videoTrack, undefined, false);
            screenVideo.source = Track.Source.ScreenShare;
            tracks.push(screenVideo);
        }
        const [audioTrack] = screenStream.getAudioTracks();
        if (audioTrack) {
            const screenAudio = new LocalAudioTrack(audioTrack, undefined, false);
            screenAudio.source = Track.Source.ScreenShareAudio;
            tracks.push(screenAudio);
        }

        return this.publishScreenTracks(tracks);
    }

    // publishScreenTracks publishes already-captured screen tracks, bailing if
    // someone else started sharing while we were capturing.
    //
    // Re-checking here rather than only before capture is what collapses the
    // double-share window from the user's entire picker time down to SFU
    // propagation. The server arbitrates whatever still slips through.
    private async publishScreenTracks(tracks: LocalTrack[]): Promise<ShareScreenError | null> {
        const stopAll = () => tracks.forEach((track) => track.stop());

        if (!this.room || !this.roomConnected) {
            stopAll();
            return 'not-connected';
        }

        if (this.remoteScreenSharerExists()) {
            logDebug('CallClient: another participant started sharing while we were capturing');
            stopAll();
            return 'already-sharing';
        }

        const published: LocalTrack[] = [];
        try {
            // Sequential, so the video publication lands before its audio: consumers
            // key the share on the video track and treat audio as an addition to it.
            await tracks.reduce(
                (chain, track) => chain.then(async () => {
                    const isAudio = track.source === Track.Source.ScreenShareAudio;
                    track.mediaStreamTrack.contentHint = isAudio ? 'music' : 'detail';
                    await this.room!.localParticipant.publishTrack(track, isAudio ? SCREEN_SHARE_AUDIO_PUBLISH_OPTIONS : undefined);
                    published.push(track);
                }),
                Promise.resolve(),
            );
            return null;
        } catch (err) {
            // Roll back any partial publishes so we don't leave a live ScreenShare
            // track behind, which would desync us from LiveKit. Use allSettled so a
            // teardown failure can't mask the original publish error, which is what
            // we actually want to surface.
            await Promise.allSettled(published.map((track) => this.room!.localParticipant.unpublishTrack(track, true)));
            stopAll();
            throw err;
        }
    }

    // Whether any remote participant holds a live screen-share publication.
    private remoteScreenSharerExists(): boolean {
        if (!this.room) {
            return false;
        }

        for (const remoteParticipant of this.room.remoteParticipants.values()) {
            if (remoteParticipant.getTrackPublication(Track.Source.ScreenShare)) {
                return true;
            }
        }
        return false;
    }

    public async unshareScreen(): Promise<void> {
        if (!this.room || !this.roomConnected) {
            return;
        }

        try {
            // handleLocalTrackUnpublished fires and recomputes the screen sharer.
            // The server learns about it from the track_unpublished webhook, so
            // there is nothing to tell it here.
            await this.room.localParticipant.setScreenShareEnabled(false);
        } catch (err) {
            logErr('CallClient: unsharing screen failed', err);
        }
    }

    public async setAudioInputDevice(device: MediaDeviceInfo, store: boolean = true): Promise<void> {
        if (!this.room) {
            return;
        }

        if (!this.roomConnected) {
            return;
        }

        // LiveKit handles the published-track swap; no manual replaceTrack needed.
        // Only persist and update state after the switch succeeds, so a failure
        // leaves the previous active device intact (no UI/state inconsistency).
        try {
            await this.room.switchActiveDevice('audioinput', device.deviceId, true);

            if (store) {
                window.localStorage.setItem(STORAGE_CALLS_DEFAULT_AUDIO_INPUT_KEY, JSON.stringify({
                    deviceId: device.deviceId,
                    label: device.label,
                }));
            }
            this.currentAudioInputDevice = device;

            logDebug('CallClient: audio input device switch successful', {deviceId: device.deviceId, label: device.label});
            this.emitDeviceChange();
        } catch (err) {
            logErr('CallClient: audio input device switch failed',
                {requestedDeviceId: device.deviceId, requestedLabel: device.label, errName: (err instanceof Error) ? err.name : 'unknown', err});
        }
    }

    public isCameraEnabled(): boolean {
        return this.room?.localParticipant.isCameraEnabled ?? false;
    }

    public getActiveVideoInputDeviceId(): string | undefined {
        return this.isCameraEnabled() ? this.room?.getActiveDevice('videoinput') : undefined;
    }

    // Mirrors LiveKit's own check: an empty source list allows every source.
    public canPublishCamera(): boolean {
        const permissions = this.room?.localParticipant.permissions;
        if (!permissions?.canPublish) {
            return false;
        }
        const sources = permissions.canPublishSources;
        return sources.length === 0 || sources.includes(Track.sourceToProto(Track.Source.Camera));
    }

    public enableCamera(): Promise<void> {
        this.cameraStarting ??= this.turnOnCamera().finally(() => {
            this.cameraStarting = null;
        });
        return this.cameraStarting;
    }

    // Captures with an exact deviceId when the IDs are visible, so that a later
    // capture can't land on another camera. While they're hidden, the capture
    // asks for the saved camera by its old ID, and then checks what opened.
    private async turnOnCamera(): Promise<void> {
        const room = this.room;
        if (!room || !this.roomConnected) {
            logWarn('CallClient: enableCamera called while not connected');
            return;
        }
        if (!this.canPublishCamera()) {
            logWarn('CallClient: enableCamera called without permission to publish the camera');
            return;
        }
        if (this.isCameraEnabled()) {
            return;
        }

        try {
            // Firefox also holds enumerateDevices until the window has focus, so our camera
            // track comes back without listing devices while it's still on the saved camera.
            // Removed when calls run in one window: MM-72928.
            if (isFirefox() && CallClient.firefoxOnlyCameraTrackReusable(room)) {
                this.localCameraOffRequested = false;
                await room.localParticipant.setCameraEnabled(true);
                this.logCameraState('enableCamera');
                return;
            }

            // Not asking LiveKit to unlock labels, which opens the camera just to
            // list it. Until permission is granted the IDs can be empty, so the
            // capture asks for the saved camera by its old ID, and the opened
            // camera is checked once the capture has unlocked the IDs.
            const devices = await LiveKitRoom.getLocalDevices('videoinput', false);
            if (devices.length === 0) {
                logDebug('CallClient: no camera found');
                this.emit(CALL_EVENT.CAMERA_ERROR, CameraError.NotFound);
                return;
            }
            const deviceId = CallClient.getSelectedVideoInputDeviceId(devices);
            if (!deviceId && CallClient.readStoredVideoInputDevice() && devices.some((dev) => dev.deviceId)) {
                logDebug('CallClient: previously selected camera not connected, turning on no other camera');
                this.emit(CALL_EVENT.CAMERA_ERROR, CameraError.SavedCameraNotConnected);
                return;
            }
            if (deviceId) {
                this.chosenCameraDeviceId = deviceId;
            }

            this.localCameraOffRequested = false;

            if (isFirefox()) {
                // Our own camera track: see firefoxOnlyPublishCameraTrack. Removed with MM-72928.
                const cameraTrack = room.localParticipant.getTrackPublication(Track.Source.Camera)?.track as LocalVideoTrack | undefined;
                if (cameraTrack) {
                    if (CallClient.firefoxOnlyCameraNeedsCapture(cameraTrack, deviceId)) {
                        logDebug('CallClient: capturing the camera again', {deviceId});
                        await cameraTrack.restartTrack({resolution: this.cameraResolution, ...(deviceId ? {deviceId: {exact: deviceId}} : {})});
                    }
                    await room.localParticipant.setCameraEnabled(true);
                } else if (deviceId) {
                    await this.firefoxOnlyPublishCameraTrack(room, {exact: deviceId});
                } else {
                    this.chosenCameraDeviceId = await this.firefoxOnlyPublishCameraTrack(room, CallClient.storedCameraPreference());
                    if (!this.chosenCameraDeviceId) {
                        return;
                    }

                    // Not awaited: Firefox holds enumerateDevices until the window has focus, and
                    // turning the camera off waits for the turn-on to finish.
                    this.firefoxOnlySaveOpenedCamera(this.chosenCameraDeviceId);
                    return;
                }
            } else if (deviceId || room.localParticipant.getTrackPublication(Track.Source.Camera)) {
                // Turning the camera back on unmutes the existing publication, which
                // ignores the capture options, so point it at the device first. On a
                // muted track this only updates its constraints.
                if (deviceId && room.localParticipant.getTrackPublication(Track.Source.Camera)) {
                    await room.switchActiveDevice('videoinput', deviceId, true);
                }
                await room.localParticipant.setCameraEnabled(true, deviceId ? {deviceId: {exact: deviceId}} : undefined, this.cameraPublishOptions);
            } else {
                this.chosenCameraDeviceId = await this.publishConfirmedCamera(room);
                return;
            }

            this.logCameraState('enableCamera', {requested: deviceId, inventory: devices});
        } catch (err) {
            this.localCameraOffRequested = true;
            this.emitCameraError('enabling camera failed', err);
        }
    }

    // Firefox only: captures the camera once and keeps it published, like the mic.
    // LiveKit restarts captures on mute, which can delay Firefox turn-on by waiting for focus.
    // Our own track is disabled when muted, avoiding recapture while Firefox powers it off.
    // Other browsers keep the camera active when disabled, so they use LiveKit's tracks instead.
    // Removed when calls run in one window: MM-72928.
    // Returns the camera it sent, or undefined when it sent none.
    private async firefoxOnlyPublishCameraTrack(room: LiveKitRoom, deviceId?: ConstrainDOMString): Promise<string | undefined> {
        const [captured] = await room.localParticipant.createTracks({
            video: deviceId ? {deviceId} : true,
        });
        if (this.stopCameraIfLeft(room, captured)) {
            return undefined;
        }
        const cameraTrack = new LocalVideoTrack(captured.mediaStreamTrack, captured.constraints, true);
        cameraTrack.source = Track.Source.Camera;
        try {
            await room.localParticipant.publishTrack(cameraTrack, {...this.cameraPublishOptions, source: Track.Source.Camera});
            logDebug('CallClient: published the camera track');
            return cameraTrack.mediaStreamTrack.getSettings().deviceId;
        } catch (err) {
            cameraTrack.stop();
            throw err;
        }
    }

    // Firefox only: hidden IDs mean access isn't remembered, so the permission prompt and its
    // camera picker were just shown, and the camera it opened is the user's choice. Removed
    // with MM-72928.
    private async firefoxOnlySaveOpenedCamera(opened: string | undefined): Promise<void> {
        try {
            const inventory = await LiveKitRoom.getLocalDevices('videoinput', false);
            const picked = inventory.find((dev) => dev.deviceId && dev.deviceId === opened);
            if (picked) {
                CallClient.storeVideoInputDevice(picked);
            } else {
                logDebug('CallClient: camera picked in the prompt not found in the camera list', {opened});
            }
            this.logCameraState('enableCamera', {savedAsChoice: Boolean(picked), inventory});
        } catch (err) {
            logWarn('CallClient: saving the camera picked in the prompt failed', err);
        }
    }

    // Our camera track can come back as it is while it's live on the saved camera, or on any
    // camera when none is saved.
    private static firefoxOnlyCameraTrackReusable(room: LiveKitRoom) {
        const cameraTrack = room.localParticipant.getTrackPublication(Track.Source.Camera)?.track as LocalVideoTrack | undefined;
        if (!cameraTrack) {
            return false;
        }
        return !CallClient.firefoxOnlyCameraNeedsCapture(cameraTrack, CallClient.readStoredVideoInputDevice()?.deviceId);
    }

    // Our camera track keeps its capture while it's off, so it only needs a new one when the
    // camera was unplugged, which ends it, or another camera was picked while it was off.
    private static firefoxOnlyCameraNeedsCapture(cameraTrack: LocalVideoTrack, deviceId?: string) {
        const mediaStreamTrack = cameraTrack.mediaStreamTrack;
        if (mediaStreamTrack.readyState === 'ended') {
            return true;
        }
        return Boolean(deviceId && mediaStreamTrack.getSettings().deviceId !== deviceId);
    }

    // Mutes rather than unpublishes. LiveKit stops the camera it captured, so the light goes
    // off; on Firefox our own track is only disabled, and Firefox turns the light off itself.
    // A turn-on in progress finishes first, or its late publish would leave the camera on, and
    // only then is the off marked as ours, since the turn-on clears that mark.
    public async disableCamera(): Promise<void> {
        await this.cameraStarting;
        if (!this.room) {
            return;
        }

        this.localCameraOffRequested = true;
        try {
            await this.room.localParticipant.setCameraEnabled(false);
            logDebug('CallClient: camera disabled');
        } catch (err) {
            logErr('CallClient: disabling camera failed', err);
        }
    }

    // Saved only once the switch succeeds, so a failure keeps the previous choice. The camera
    // is chosen before the switch, whose ActiveDeviceChanged would otherwise look like LiveKit's.
    public async setVideoInputDevice(device: MediaDeviceInfo): Promise<void> {
        const previousChoice = this.chosenCameraDeviceId;
        this.chosenCameraDeviceId = device.deviceId;
        try {
            if (this.room?.localParticipant.getTrackPublication(Track.Source.Camera)) {
                const switched = await this.room.switchActiveDevice('videoinput', device.deviceId, true);
                if (!switched) {
                    this.chosenCameraDeviceId = previousChoice;
                    logWarn('CallClient: camera device switch did not take effect', {deviceId: device.deviceId, label: device.label});
                    return;
                }
            }

            CallClient.storeVideoInputDevice(device);
            this.logCameraState('setVideoInputDevice', {requested: device.deviceId});
        } catch (err) {
            this.chosenCameraDeviceId = previousChoice;
            this.emitCameraError('switching camera device failed', err);
        }
    }

    // Chrome and Safari, while the browser hides device IDs: the saved camera is asked for by its
    // old ID, but the browser may open another one. The capture is checked once it has unlocked
    // the IDs and is sent to the call only when it's the saved camera, so another camera never
    // reaches the call or a recording (see AGENTS.md). With nothing saved, whatever opens is sent.
    private async publishConfirmedCamera(room: LiveKitRoom): Promise<string | undefined> {
        const stored = CallClient.readStoredVideoInputDevice();
        let [track] = await room.localParticipant.createTracks({video: stored ? {deviceId: {ideal: stored.deviceId}} : true}) as LocalVideoTrack[];
        try {
            let inventory: MediaDeviceInfo[] | undefined;
            let switched = false;
            if (stored) {
                try {
                    inventory = await LiveKitRoom.getLocalDevices('videoinput', false);
                } catch (err) {
                    logWarn('CallClient: listing cameras to check the capture failed, not sending it', err);
                    return this.dropUnconfirmedCamera(track, CameraError.Other);
                }

                const saved = CallClient.matchStoredVideoInputDevice(inventory);
                if (!saved) {
                    return this.dropUnconfirmedCamera(track, CameraError.SavedCameraNotConnected);
                }
                if (saved.deviceId !== track.mediaStreamTrack.getSettings().deviceId) {
                    track.stop();
                    [track] = await room.localParticipant.createTracks({video: {deviceId: {exact: saved.deviceId}}}) as LocalVideoTrack[];
                    switched = true;
                }
            }

            if (this.stopCameraIfLeft(room, track)) {
                return undefined;
            }
            track.source = Track.Source.Camera;
            await room.localParticipant.publishTrack(track, {...this.cameraPublishOptions, source: Track.Source.Camera});
            this.logCameraState('enableCamera', {switched, inventory});
            return track.mediaStreamTrack.getSettings().deviceId;
        } catch (err) {
            track.stop();
            throw err;
        }
    }

    // A camera can finish opening after the user has left the call. It's stopped there and never
    // sent, even when LiveKit failed to disconnect and the old room could still take it.
    private stopCameraIfLeft(room: LiveKitRoom, track: LocalTrack): boolean {
        if (this.room === room && !this.disconnecting) {
            return false;
        }
        logDebug('CallClient: camera opened after leaving the call, stopping it');
        track.stop();
        return true;
    }

    private dropUnconfirmedCamera(track: LocalVideoTrack, cameraError: CameraError): undefined {
        track.stop();
        this.localCameraOffRequested = true;
        this.emit(CALL_EVENT.CAMERA_ERROR, cameraError);
        return undefined;
    }

    // What the browser opened against what was asked for, the saved choice, and the camera list
    // in order: LiveKit follows the OS default only from the first camera in the list. The saved
    // client log caps each object at 256 characters, so IDs are shortened and the camera list,
    // as a string, is left uncapped.
    private logCameraState(source: string, {requested, switched, savedAsChoice, inventory}: {requested?: string; switched?: boolean; savedAsChoice?: boolean; inventory?: MediaDeviceInfo[]} = {}) {
        const shortID = (deviceId?: string) => deviceId?.slice(0, 8);
        const track = this.room?.localParticipant.getTrackPublication(Track.Source.Camera)?.track?.mediaStreamTrack;
        const opened = track?.getSettings?.().deviceId;
        const stored = CallClient.readStoredVideoInputDevice();
        const state = {
            source,
            requested: shortID(requested),
            opened: shortID(opened),
            chosen: shortID(this.chosenCameraDeviceId),
            active: shortID(this.room?.getActiveDevice('videoinput')),
            switched,
            savedAsChoice,
            requestedMatchesOpened: requested ? requested === opened : undefined,
            trackState: track?.readyState,
            stored: shortID(stored?.deviceId),
            storedLabel: stored?.label,
            openedLabel: track?.label,
        };
        if (inventory) {
            logDebug('CallClient: camera state', state, `cameras: ${inventory.map(({deviceId, label}) => `${shortID(deviceId)} ${label}`).join(', ')}`);
        } else {
            logDebug('CallClient: camera state', state);
        }
    }

    private emitCameraError(message: string, err: unknown) {
        const cameraError = toCameraError(err);
        if (cameraError === CameraError.PermissionDenied) {
            logDebug(`CallClient: ${message}, camera permission denied`);
        } else {
            logErr(`CallClient: ${message}`, {cameraError, err});
        }
        this.emit(CALL_EVENT.CAMERA_ERROR, cameraError);
    }

    public async setAudioOutputDevice(device: MediaDeviceInfo, store: boolean = true): Promise<void> {
        if (store) {
            window.localStorage.setItem(STORAGE_CALLS_DEFAULT_AUDIO_OUTPUT_KEY, JSON.stringify({
                deviceId: device.deviceId,
                label: device.label,
            }));
        }
        this.currentAudioOutputDevice = device;

        logDebug('CallClient: audio output device change requested', {deviceId: device.deviceId, label: device.label});

        // Emitted before switching so the picker updates even if the switch is slow or fails.
        this.emitDeviceChange();

        // Applies to every attached remote audio element, and LiveKit keeps the
        // device for elements attached later.
        try {
            const activeDeviceSwitched = await this.room?.switchActiveDevice('audiooutput', device.deviceId);
            logDebug('CallClient: audio output device switched', {deviceId: device.deviceId, activeDeviceSwitched});
        } catch (err) {
            logWarn('CallClient: switching audio output device failed', {deviceId: device.deviceId, error: (err as Error)?.message});
        }
    }

    public async sendReaction(emojiData: EmojiData) {
        if (!this.room || !this.roomConnected) {
            return;
        }

        const localParticipant = this.room.localParticipant;
        const {userID, sessionID} = this.parseUserIdAndSessionIdFromIdentity(this.room.localParticipant);
        const timestamp = Date.now();

        try {
            const reactionPayload: ReactionPayload = {emojiData, timestamp};
            const encodedReactionPayload = new TextEncoder().encode(JSON.stringify(reactionPayload));
            await localParticipant.publishData(encodedReactionPayload, {reliable: true, topic: CALL_MESSAGE_TOPICS.REACTION});

            logDebug('CallClient: reaction sent successfully', {emojiData, timestamp});
            this.emit(CALL_EVENT.REACTION, sessionID, userID, emojiData, timestamp);
        } catch (err) {
            logErr('CallClient: reactions failed to send', err);
        }
    }

    // Unlike the other senders this rejects on failure, so the dial pad can tell
    // the user a digit didn't go out. The digit itself isn't logged since it may
    // be part of a PIN.
    public async sendDTMF(digit: DTMFDigit): Promise<void> {
        if (!this.room || !this.roomConnected) {
            throw new Error('CallClient: cannot send DTMF, not connected');
        }

        try {
            await this.room.localParticipant.publishDtmf(dtmfCode(digit), digit);
        } catch (err) {
            logErr('CallClient: sending DTMF failed', err);
            throw err;
        }
    }

    // Getters return safe defaults rather than throwing — they're called from
    // component lifecycle (componentDidMount), not user gestures, so they
    // must always be safe to invoke regardless of feature implementation state.
    public getAudioDevices(): MediaDevices {
        return this.audioDevices;
    }

    public getLocalScreenTrack(): ScreenShareTrack | null {
        if (!this.room) {
            return null;
        }
        return this.getScreenShareTrack(this.room.localParticipant);
    }

    public getRemoteScreenTrack(): ScreenShareTrack | null {
        if (!this.room) {
            return null;
        }

        // Only one participant is allowed to share at a time; first match wins.
        for (const p of this.room.remoteParticipants.values()) {
            const track = this.getScreenShareTrack(p);
            if (track) {
                return track;
            }
        }
        return null;
    }

    // Every camera capture, ours or LiveKit's, starts from the room's capture defaults.
    private applyCameraQuality(isNonDMChannel: boolean) {
        this.isNonDMChannel = isNonDMChannel;
        this.cameraPublishOptions = isNonDMChannel ? CAMERA_MULTI_PARTY_PUBLISH_OPTIONS : CAMERA_PUBLISH_OPTIONS;
        this.cameraResolution = isNonDMChannel ? CAMERA_MULTI_PARTY_RESOLUTION : CAMERA_CAPTURE_DEFAULTS.resolution;
        if (this.room) {
            this.room.options.videoCaptureDefaults = {...CAMERA_CAPTURE_DEFAULTS, resolution: this.cameraResolution};
        }
    }

    // Keeps the session's camera received until released, and calls onChange whenever its
    // camera state changes.
    public watchCamera(sessionID: string, onChange?: () => void): () => void {
        const watch: CameraWatch = {onChange};
        const watches = this.cameraWatchers.get(sessionID) ?? new Set();
        watches.add(watch);
        this.cameraWatchers.set(sessionID, watches);
        this.syncCameraSubscriptionForSession(sessionID);

        let released = false;
        return () => {
            if (released) {
                return;
            }
            released = true;
            const current = this.cameraWatchers.get(sessionID);
            current?.delete(watch);
            if (current?.size === 0) {
                this.cameraWatchers.delete(sessionID);
            }
            this.syncCameraSubscriptionForSession(sessionID);
        };
    }

    // Called from LiveKit's event handlers, so one failing watcher can't break them or the others.
    private notifyCameraWatchers(sessionID: string) {
        for (const {onChange} of [...(this.cameraWatchers.get(sessionID) ?? [])]) {
            try {
                onChange?.();
            } catch (err) {
                logErr('CallClient: a camera watcher failed', err);
            }
        }
    }

    private syncCameraSubscriptionForSession(sessionID: string) {
        const participant = this.participantForSession(sessionID);
        if (participant && participant !== this.room?.localParticipant) {
            this.syncCameraSubscription(participant as RemoteParticipant);
        }
    }

    private syncCameraSubscription(participant: RemoteParticipant) {
        if (!this.isNonDMChannel || this.isBotParticipant(participant) || this.isSipParticipant(participant)) {
            return;
        }
        const publication = participant.getTrackPublication(Track.Source.Camera) as RemoteTrackPublication | undefined;
        if (!publication) {
            return;
        }
        const {sessionID} = this.parseUserIdAndSessionIdFromIdentity(participant);
        const wanted = (this.cameraWatchers.get(sessionID)?.size ?? 0) > 0;
        if (publication.isDesired !== wanted) {
            publication.setSubscribed(wanted);

            // The derived state changes with the subscription, and LiveKit may not send another event for it.
            this.emitCameraState(participant);
        }
    }

    // LiveKit restores the subscriptions it had before a reconnect, which may no longer match the tiles on screen.
    private syncAllCameraSubscriptions() {
        for (const participant of this.room?.remoteParticipants.values() ?? []) {
            this.syncCameraSubscription(participant);
        }
    }

    public getCameraTrack(sessionID: string): CameraTrack {
        const participant = this.participantForSession(sessionID);
        return participant ? this.cameraTrackFor(participant) : {state: CameraState.Off, track: null};
    }

    public getRemoteVoiceTracks(): MediaStreamTrack[] {
        if (!this.room) {
            return [];
        }

        const remoteVoiceTracks: MediaStreamTrack[] = [];
        for (const remoteParticipant of this.room.remoteParticipants.values()) {
            for (const audioTrackPublicationOfRemoteParticipant of remoteParticipant.audioTrackPublications.values()) {
                if (audioTrackPublicationOfRemoteParticipant.source !== Track.Source.Microphone || !audioTrackPublicationOfRemoteParticipant.isSubscribed) {
                    continue;
                }

                if (audioTrackPublicationOfRemoteParticipant.track?.mediaStreamTrack?.readyState === 'live') {
                    remoteVoiceTracks.push(audioTrackPublicationOfRemoteParticipant.track.mediaStreamTrack);
                }
            }
        }
        return remoteVoiceTracks;
    }

    public async getStats(): Promise<CallsClientStats | null> {
        return (await this.sampleStats())?.stats ?? null;
    }

    // sampleStats reads every track's stats report once. Besides the merged
    // call stats, it returns the video reports still paired with their track,
    // which the merge loses, for logVideoStatsChanges.
    private async sampleStats(): Promise<{stats: CallsClientStats; videoSamples: VideoStatsSample[]} | null> {
        if (!this.room) {
            return null;
        }

        const tracksInfo: TrackMetadata[] = [];
        const reports: RTCStatsReport[] = [];
        const videoSamples: VideoStatsSample[] = [];

        const collect = async (track: LocalTrack | RemoteTrack, video?: Omit<VideoStatsSample, 'report'>) => {
            tracksInfo.push(trackMetadata(track));
            try {
                const report = await track.getRTCStatsReport();
                if (report) {
                    reports.push(report);
                    if (video) {
                        videoSamples.push({...video, report});
                    }
                }
            } catch (err) {
                logWarn(`CallClient: failed to get RTC stats for track ${track.sid} (${track.source})`, err);
            }
        };

        // Our published tracks (microphone, camera, screen video/audio).
        const collecting: Promise<void>[] = [];
        for (const pub of this.room.localParticipant.trackPublications.values()) {
            if (pub.track) {
                const video = pub.kind === Track.Kind.Video ? {
                    sid: pub.trackSid,
                    label: `local ${pub.source}`,
                    direction: 'local' as const,
                    muted: pub.isMuted,
                } : undefined;
                collecting.push(collect(pub.track, video));
            }
        }

        // Tracks we're subscribed to from remote participants.
        for (const participant of this.room.remoteParticipants.values()) {
            for (const pub of participant.trackPublications.values()) {
                if (pub.track) {
                    const video = pub.kind === Track.Kind.Video ? {
                        sid: pub.trackSid,
                        label: `remote ${pub.source} for user ${this.parseUserIdAndSessionIdFromIdentity(participant).userID}`,
                        direction: 'remote' as const,
                        muted: pub.isMuted,
                    } : undefined;
                    collecting.push(collect(pub.track, video));
                }
            }
        }

        await Promise.all(collecting);

        return {
            stats: {
                initTime: this.initTime,
                channelID: this.channelID,
                tracksInfo,
                rtcStats: reports.length ? parseRTCStats(mergeStatsReports(reports)) : null,
            },
            videoSamples,
        };
    }

    // logVideoStatsChanges writes a line for each video track whose resolution,
    // frame rate, simulcast layers, quality limitation or freeze count moved
    // since it was last logged, at most once a minute per track. Muted tracks are
    // skipped and forgotten, so they log afresh once unmuted.
    private logVideoStatsChanges(samples: VideoStatsSample[]) {
        const now = Date.now();
        const live = new Set<string>();
        for (const {sid, label, direction, muted, report} of samples) {
            if (muted) {
                continue;
            }
            const snapshot = videoStatsFromReport(report, direction);
            if (!snapshot) {
                continue;
            }
            live.add(sid);
            if (this.videoStatsLog.shouldLog(sid, snapshot, now)) {
                logDebug(`CallClient: video stats changed (${label})`, formatVideoStats(sid, snapshot));
            }
        }
        this.videoStatsLog.retain(live);
    }

    // Server-minted at join and stable for the lifetime of the client, so it
    // survives both a LiveKit reconnect and the room being released at teardown.
    public getSessionID() {
        return this.sessionID || null;
    }

    // The session currently presenting a screen share, or null if nobody is.
    // Derived from LiveKit track state, so every client agrees on it.
    public getCurrentScreenSharingSessionID(): string | null {
        return this.screenSharingSessionID;
    }

    // Whether a phone leg, bridged in over SIP, is in the room.
    // It can either be one or many SIP participants.
    public hasSIPParticipant(): boolean {
        if (!this.room) {
            return false;
        }

        for (const remoteParticipant of this.room.remoteParticipants.values()) {
            if (this.isSipParticipant(remoteParticipant)) {
                return true;
            }
        }
        return false;
    }

    // ------------------------------------------------------------
    // Private methods
    // ------------------------------------------------------------

    private handleConnected() {
        if (!this.room) {
            return;
        }

        this.roomConnected = true;
        this.initTime = Date.now();

        // Start sampling RTC stats so we have a last-known-good snapshot to log if
        // the call is torn down remotely (see lastStats / startStatsPolling).
        this.startStatsPolling();

        // Capture and publish the mic track in the background so connection
        // handling is not blocked by the user's interaction.
        void this.ensureMicrophoneTrack();

        // Seed the initial state for everyone already in the room (local + remote):
        // USER_JOINED creates the session, then the LiveKit-owned fields (mic mute +
        // raised hand) are layered on top.
        const localParticipant = this.room.localParticipant;

        // The recording/transcribing bot joins as local participant too; filter it
        // out the same way we do for remote bots below.
        if (!this.isBotParticipant(localParticipant)) {
            const {userID: localUserId, sessionID: localSessionID} = this.parseUserIdAndSessionIdFromIdentity(localParticipant);
            this.emit(CALL_EVENT.USER_JOINED, localSessionID, localUserId, true);
            this.emitLiveKitOwnedState(localParticipant);
        }

        for (const remoteParticipant of this.room.remoteParticipants.values()) {
            // The bot is not a call participant; keep it out of the list.
            if (this.isBotParticipant(remoteParticipant)) {
                continue;
            }
            if (this.isSipParticipant(remoteParticipant)) {
                this.emitSipCallStatus(remoteParticipant);
                continue;
            }
            const {userID: remoteUserId, sessionID: remoteSessionID} = this.parseUserIdAndSessionIdFromIdentity(remoteParticipant);
            this.emit(CALL_EVENT.USER_JOINED, remoteSessionID, remoteUserId, true);
            this.emitLiveKitOwnedState(remoteParticipant);
        }

        // Room metadata is delivered on connect, so the current host and job state
        // are already on the room object. Applying it here is what makes metadata
        // need no companion resync path.
        this.emitRoomMetadata(this.room.metadata);

        // The screen share, likewise: a share already in progress has its track
        // published, so derive from that rather than waiting for an event that
        // has already fired.
        this.emitScreenSharingSession();

        this.syncAllCameraSubscriptions();

        logDebug(`CallClient: connected and seeded initial state for ${this.room.remoteParticipants.size + 1} participant(s)`);
        this.emit(CALL_EVENT.CONNECTED);
    }

    /**
     * Fires when the server publishes new room metadata, which carries the
     * call-level state LiveKit cannot supply: who the host is and whether a job
     * is running.
     */
    private handleRoomMetadataChanged(metadata: string) {
        this.emitRoomMetadata(metadata);
    }

    private emitRoomMetadata(metadata?: string) {
        if (!metadata) {
            return;
        }

        let parsed: CallRoomMetadata;
        try {
            parsed = JSON.parse(metadata) as CallRoomMetadata;
        } catch (err) {
            logErr('CallClient: failed to parse room metadata', err, 'metadata:', metadata);
            return;
        }

        if (parsed.host_id) {
            this.emit(CALL_EVENT.HOST_CHANGED, parsed.host_id);
        }

        // Each job is emitted separately: consumers key their store on the job
        // type, which is carried inside the job state itself.
        for (const job of [parsed.recording, parsed.transcription, parsed.live_captions]) {
            if (job) {
                this.emit(CALL_EVENT.JOB_STATE, job);
            }
        }

        logDebug('CallClient: room metadata applied', parsed);
    }

    /**
     * Emits the LiveKit-owned per-participant state — mic mute, raised hand and
     * camera — that the server does not track. Layered on top of an
     * already-created session; does NOT emit USER_JOINED.
     */
    private emitLiveKitOwnedState(participant: Participant) {
        const {userID, sessionID} = this.parseUserIdAndSessionIdFromIdentity(participant);

        const isMicMuted = participant.getTrackPublication(Track.Source.Microphone)?.isMuted ?? true;
        this.emit(isMicMuted ? CALL_EVENT.MUTE : CALL_EVENT.UNMUTE, sessionID, userID);

        const raisedHand = Number(participant.attributes?.[CALL_ATTRIBUTES.RAISED_HAND]);
        if (raisedHand > 0) {
            this.emit(CALL_EVENT.RAISE_HAND, sessionID, userID, raisedHand);
        } else {
            this.emit(CALL_EVENT.LOWER_HAND, sessionID, userID);
        }

        this.emitCameraState(participant, {force: true});
    }

    /**
     * Re-emits the LiveKit-owned mute, raised-hand and camera state for every current
     * participant, without re-emitting USER_JOINED (so existing sessions keep their
     * reaction state). Used by the expanded-view popout to overlay accurate
     * state on top of its WS call_state seed, which carries stale unmuted/raised_hand
     * because the server no longer tracks those fields after the LiveKit migration.
     */
    public reSyncMuteAndHandState() {
        if (!this.room) {
            return;
        }

        this.emitLiveKitOwnedState(this.room.localParticipant);
        for (const remoteParticipant of this.room.remoteParticipants.values()) {
            this.emitLiveKitOwnedState(remoteParticipant);
        }
    }

    // Captures the mic with createTracks, so the Room's AUDIO_CAPTURE_DEFAULTS apply, then
    // pre-publishes it to LiveKit in a muted state. Pre-publishing means subsequent mute/unmute
    // operations only require a LiveKit signal — no new getUserMedia call — which is
    // critical for Firefox, where getUserMedia is blocked in unfocused windows such as
    // the popout. The main window is always focused at join time, so capture is safe here.
    // The saved mic is captured up front because switching device on the muted track
    // later would make the first unmute capture again.
    // Idempotent: skips publication if a mic track is already published (e.g. on hot-plug).
    private async ensureMicrophoneTrack() {
        const room = this.room;
        if (!room) {
            return;
        }
        if (this.micTrackEnsureInProgress) {
            logDebug('CallClient: ensureMicrophoneTrack already in progress, skipping');
            return;
        }
        this.micTrackEnsureInProgress = true;
        let notFound = false;
        try {
            logDebug('CallClient: ensuring microphone track');
            const storedInputDeviceId = await this.getStoredAudioInputDeviceId();
            const [micTrack] = await room.localParticipant.createTracks({
                audio: storedInputDeviceId ? {deviceId: {ideal: storedInputDeviceId}} : true,
            });

            if (micTrack && this.room &&
                !this.room.localParticipant.getTrackPublication(Track.Source.Microphone)) {
                try {
                    // A track muted before publishing is published muted, so it never shows as unmuted.
                    await micTrack.mute();
                    await this.room.localParticipant.publishTrack(micTrack);
                    logDebug('CallClient: pre-published muted mic track');
                } catch (publishErr) {
                    micTrack.stop();
                    logErr('CallClient: failed to pre-publish muted mic track', publishErr);
                }
            } else if (micTrack) {
                micTrack.stop();
            }

            logDebug('CallClient: microphone permission granted');

            // enumerateDevices() returns devices with empty labels
            // until getUserMedia has resolved successfully.
            await this.enumerateDevices();

            // Restore the user's last-selected device now that the inventory
            // has real labels and deviceIds. Matching against the pre-grant
            // stub list would either miss the entry or pin a phantom
            // "default" deviceId that no longer maps to anything.
            logDebug('CallClient: restoring stored audio devices from localStorage (post-permission)');
            const storedInput = this.getStoredAudioDevice('input');
            logDebug('CallClient: storedInput resolved to', storedInput ? {deviceId: storedInput.deviceId, label: storedInput.label} : null);
            if (storedInput) {
                const micDeviceId = await this.room?.localParticipant.getTrackPublication(Track.Source.Microphone)?.track?.getDeviceId(false);
                if (micDeviceId === storedInput.deviceId) {
                    this.currentAudioInputDevice = storedInput;
                    logDebug('CallClient: mic already captured on the stored input device');
                } else {
                    await this.setAudioInputDevice(storedInput, false);
                }
            }
            const storedOutput = this.getStoredAudioDevice('output');
            logDebug('CallClient: storedOutput resolved to', storedOutput ? {deviceId: storedOutput.deviceId, label: storedOutput.label} : null);
            if (storedOutput) {
                await this.setAudioOutputDevice(storedOutput, false);
            }

            this.emitDeviceChange();

            this.updateMicState({blocked: false, starting: false});
            this.emit(CALL_EVENT.INIT_AUDIO);
        } catch (err) {
            if (MediaDeviceFailure.getFailure(err) === MediaDeviceFailure.PermissionDenied) {
                logDebug('CallClient: requesting microphone permission denied by user');
                this.updateMicState({blocked: true, starting: false});
                this.emit(CALL_EVENT.ERROR, AudioInputPermissionsErr);
            } else if (MediaDeviceFailure.getFailure(err) === MediaDeviceFailure.NotFound) {
                logDebug('CallClient: no audio input device found');
                notFound = true;
            } else {
                logErr('CallClient: failed to request microphone permission', err);
                this.updateMicState({starting: false});
                this.emit(CALL_EVENT.ERROR, err);
            }
        } finally {
            this.micTrackEnsureInProgress = false;
        }

        if (notFound) {
            // Enumerate and emit outside the micTrackEnsureInProgress mutex so a concurrent
            // MediaDevicesChanged (e.g. user plugs in a mic immediately after joining) is not blocked.
            // DEVICE_CHANGE triggers the missing-audio-input alert in the UI.
            await this.enumerateDevices();
            this.emitDeviceChange();
            this.updateMicState({starting: false});
        }
    }

    private handleConnectionStateChanged(state: ConnectionState) {
        logDebug(`CallClient: connection state changed to '${state}'`);
    }

    private handleReconnecting() {
        logInfo('CallClient: reconnecting to room');

        this.emit(CALL_EVENT.RECONNECTING);
    }

    private handleReconnected() {
        logDebug('CallClient: reconnected to room');

        this.syncAllCameraSubscriptions();

        this.emit(CALL_EVENT.RECONNECTED);
    }

    private handleDisconnected(reason?: DisconnectReason) {
        const disconnectReason = reason ? DisconnectReason[reason] : 'unknown';
        logDebug(`CallClient: room disconnected with reason '${disconnectReason}'`);

        if (this.disconnected) {
            return;
        }

        this.disconnected = true;
        this.disconnectReason = reason;
        this.roomConnected = false;
        this.connectPayload = null;

        this.stopStatsPolling();
        this.lowerHandTimer.dispose();
        this.detachAllRemoteAudio();
        this.cameraStates.clear();
        this.cameraWatchers.clear();
        this.localCameraOffRequested = true;

        this.emit(CALL_EVENT.DISCONNECTED, reason);

        // Sever our EventEmitter listeners from the room before releasing the reference.
        // LiveKit's internal devicechange listener uses a WeakRef/AbortController pattern
        // that defeats its own removeEventListener, so the native OS event keeps reaching
        // the Room and re-emitting MediaDevicesChanged long after the call ends. Calling
        // removeAllListeners() here ensures our handleMediaDevicesChanged (→ enumerateDevices
        // → log) stops firing even while the Room object awaits GC.
        const room = this.room;
        this.room = null;
        room?.removeAllListeners();

        // Persist final diagnostics: the last periodic stats sample (lastStats is
        // null for a call torn down within the first poll interval) folded into the
        // log buffer that `/call logs` uploads, plus a copy under
        // STORAGE_CALLS_CLIENT_STATS_KEY for `/call stats`, mirroring the v1 client.
        // When this call captured no sample, clear the key so `/call stats` shows
        // empty rather than leaking a previous call's stats.
        flushLogsToAccumulated(this.lastStats);
        if (this.lastStats) {
            getPersistentStorage().setItem(STORAGE_CALLS_CLIENT_STATS_KEY, JSON.stringify(this.lastStats));
        } else {
            getPersistentStorage().removeItem(STORAGE_CALLS_CLIENT_STATS_KEY);
        }
    }

    /**
     * Fires when:
     * - our mic track is created and published.
     * - our camera is turned on for the first time.
     * - we start sharing our screen.
     * Since this is for us, we are already subscribed to our own tracks as soon as we publish them.
     */
    private handleLocalTrackPublished(localTrackPublication: LocalTrackPublication, localParticipant: LocalParticipant) {
        if (localTrackPublication.source === Track.Source.Camera) {
            logDebug('CallClient: local camera track published', this.localVideoPubSummary(localTrackPublication));
            this.emitCameraState(localParticipant);
        }

        if (localTrackPublication.source === Track.Source.Microphone) {
            const {userID, sessionID} = this.parseUserIdAndSessionIdFromIdentity(localParticipant);
            this.emit(localTrackPublication.isMuted ? CALL_EVENT.MUTE : CALL_EVENT.UNMUTE, sessionID, userID);

            const micPubs = Array.from(localParticipant.audioTrackPublications.values()).filter(
                (p) => p.source === Track.Source.Microphone,
            );
            if (micPubs.length > 1) {
                logWarn('CallClient: multiple mic tracks published — mute control may be unreliable',
                    micPubs.map((p) => this.trackPubSummary(p)));
            }

            logDebug(`CallClient: local voice stream published for user ${userID}`, this.trackPubSummary(localTrackPublication));

            // The mic is usually the first track on the transport, so sample now to
            // capture ICE candidate pairs as soon as they exist (see startStatsPolling).
            void this.pollStats();
        }

        // LiveKit publishes ScreenShare and ScreenShareAudio as two separate tracks,
        // so this fires once per source.
        if (localTrackPublication.source === Track.Source.ScreenShare || localTrackPublication.source === Track.Source.ScreenShareAudio) {
            const summary = localTrackPublication.kind === Track.Kind.Video ? this.localVideoPubSummary(localTrackPublication) : this.trackPubSummary(localTrackPublication);
            logDebug('CallClient: local screen share track published', summary);
            this.emitScreenSharingSession();
        }
    }

    /**
     * Fires when:
     * - our mic or camera track is fully torn down (disconnect, explicit unpublish).
     * - we stop sharing our screen.
     * - the browser's native "Stop sharing" bar ends the capture. LiveKit unpublishes
     *   ended screen tracks itself, so we don't set an onended handler of our own.
     */
    private handleLocalTrackUnpublished(localTrackPublication: LocalTrackPublication, localParticipant: LocalParticipant) {
        const {userID, sessionID} = this.parseUserIdAndSessionIdFromIdentity(localParticipant);

        if (localTrackPublication.source === Track.Source.Camera) {
            logDebug(`CallClient: local camera track unpublished for user ${userID}`, this.trackPubSummary(localTrackPublication));
            this.emitCameraState(localParticipant, {state: CameraState.Off});
        }

        if (localTrackPublication.source === Track.Source.Microphone) {
            this.emit(CALL_EVENT.MUTE, sessionID, userID);
            logDebug(`CallClient: local voice stream unpublished for user ${userID}`, this.trackPubSummary(localTrackPublication));
        }

        if (localTrackPublication.source === Track.Source.ScreenShare || localTrackPublication.source === Track.Source.ScreenShareAudio) {
            logDebug(`CallClient: local screen share stream unpublished for user ${userID}`, this.trackPubSummary(localTrackPublication));
            this.emitScreenSharingSession();
        }

        // A browser may end only the screen video, which would leave its audio
        // published with no share to belong to. Skipped while the video is still
        // live (e.g. LiveKit's temporary unpublish on reconnect).
        if (localTrackPublication.source === Track.Source.ScreenShare && localTrackPublication.track?.mediaStreamTrack.readyState === 'ended') {
            const screenAudio = localParticipant.getTrackPublication(Track.Source.ScreenShareAudio);
            if (screenAudio?.track) {
                logDebug('CallClient: unpublishing screen share audio left behind by its video', this.trackPubSummary(screenAudio));
                localParticipant.unpublishTrack(screenAudio.track, true).catch((err: Error) => {
                    logErr('CallClient: unpublishing leftover screen share audio failed', err);
                });
            }
        }
    }

    /**
     * Fires when:
     * - a remote participant publishes a mic track (e.g., they unmute for the first time).
     * - a remote participant turns their camera on for the first time.
     * - a remote participant publishes a screen-share track.
     */
    private handleRemoteTrackPublished(remoteTrackPublication: RemoteTrackPublication, remoteParticipant: RemoteParticipant) {
        const {userID, sessionID} = this.parseUserIdAndSessionIdFromIdentity(remoteParticipant);

        if (remoteTrackPublication.source === Track.Source.Camera) {
            logDebug(`CallClient: remote camera stream announced for user ${userID}`, this.trackPubSummary(remoteTrackPublication));
            this.syncCameraSubscription(remoteParticipant);
            this.emitCameraState(remoteParticipant);
        }

        if (remoteTrackPublication.source === Track.Source.Microphone) {
            this.emit(remoteTrackPublication.isMuted ? CALL_EVENT.MUTE : CALL_EVENT.UNMUTE, sessionID, userID);
            logDebug(`CallClient: remote voice stream published for user ${userID}`, this.trackPubSummary(remoteTrackPublication));
        }

        if (remoteTrackPublication.source === Track.Source.ScreenShare || remoteTrackPublication.source === Track.Source.ScreenShareAudio) {
            // Screen-share publications do not carry stream state before subscription:
            // `remoteTrackPublication.track` is undefined here, so the recompute names
            // the sharer with a null track and the follow-up on subscription fills it in.
            logDebug(`CallClient: remote screen share stream announced (awaiting subscription) for user ${userID}`, this.trackPubSummary(remoteTrackPublication));
            this.emitScreenSharingSession();
        }
    }

    /**
     * Fires when
     * - a remote participant's audio bits start flowing to us (mic or screen-share audio). We play it through LiveKit's attach().
     * - a remote participant's screen-share video starts flowing to us. The track goes to the widget for `<video>` playback.
     * - a remote participant's camera starts flowing to us. Tiles read it through getCameraTrack.
     */
    private handleRemoteTrackSubscribed(remoteTrack: RemoteTrack, remoteTrackPublication: RemoteTrackPublication, remoteParticipant: RemoteParticipant) {
        const {userID} = this.parseUserIdAndSessionIdFromIdentity(remoteParticipant);

        if (remoteTrack.source === Track.Source.Microphone || remoteTrack.source === Track.Source.ScreenShareAudio) {
            this.attachRemoteAudio(remoteTrack, userID);
        }

        if (remoteTrack.source === Track.Source.Camera) {
            logDebug(`CallClient: remote camera stream subscribed for user ${userID}`, this.trackSummary(remoteTrack, remoteTrackPublication));
            this.emitCameraState(remoteParticipant);
        }

        if (remoteTrack.source === Track.Source.ScreenShare || remoteTrack.source === Track.Source.ScreenShareAudio) {
            logDebug(`CallClient: remote screen share stream subscribed for user ${userID}`, this.trackSummary(remoteTrack, remoteTrackPublication));
            this.emitScreenSharingSession();
        }
    }

    /**
     * Fires when a remote track we were subscribed to goes away without the
     * publication being removed. Folded into the same recompute so the derived
     * sharer never outlives the media.
     */
    private handleRemoteTrackUnsubscribed(remoteTrack: RemoteTrack, remoteTrackPublication: RemoteTrackPublication, remoteParticipant: RemoteParticipant) {
        this.detachRemoteAudio(remoteTrack);

        // LiveKit fires this before clearing the publication's track, so the
        // state is not derived from the publication here.
        if (remoteTrack.source === Track.Source.Camera) {
            const {userID} = this.parseUserIdAndSessionIdFromIdentity(remoteParticipant);
            logDebug(`CallClient: remote camera stream unsubscribed for user ${userID}`, this.trackSummary(remoteTrack));
            this.emitCameraState(remoteParticipant, {state: remoteTrackPublication.isMuted ? CameraState.Off : CameraState.Loading});
        }

        if (remoteTrack.source === Track.Source.ScreenShare || remoteTrack.source === Track.Source.ScreenShareAudio) {
            const {userID} = this.parseUserIdAndSessionIdFromIdentity(remoteParticipant);
            logDebug(`CallClient: remote screen share stream unsubscribed for user ${userID}`, this.trackSummary(remoteTrack));
            this.emitScreenSharingSession();
        }
    }

    /**
     * Fires when -
     * a remote participant tears down their mic or camera track (rare; usually only on leave).
     * a remote participant tears down their screen-share track.
     */
    private handleRemoteTrackUnpublished(remoteTrackPublication: RemoteTrackPublication, remoteParticipant: RemoteParticipant) {
        const {userID, sessionID} = this.parseUserIdAndSessionIdFromIdentity(remoteParticipant);

        if (remoteTrackPublication.source === Track.Source.Camera) {
            logDebug(`CallClient: remote camera stream unpublished for user ${userID}`, this.trackPubSummary(remoteTrackPublication));
            this.emitCameraState(remoteParticipant, {state: CameraState.Off});
        }

        if (remoteTrackPublication.source === Track.Source.Microphone) {
            this.emit(CALL_EVENT.MUTE, sessionID, userID);
            logDebug(`CallClient: remote voice stream unpublished for user ${userID}`, this.trackPubSummary(remoteTrackPublication));
        }

        if (remoteTrackPublication.source === Track.Source.ScreenShare || remoteTrackPublication.source === Track.Source.ScreenShareAudio) {
            logDebug(`CallClient: remote screen share stream unpublished for user ${userID}`, this.trackPubSummary(remoteTrackPublication));
            this.emitScreenSharingSession();
        }
    }

    // attachRemoteAudio plays a remote audio track through an element created by
    // LiveKit, which calls play() and reports blocked autoplay to the room.
    private attachRemoteAudio(remoteTrack: RemoteTrack, userID: string) {
        if (this.remoteAudioPlaybacks.has(remoteTrack)) {
            return;
        }

        const element = remoteTrack.attach();
        element.style.display = 'none';
        element.setAttribute('data-testid', remoteTrack.mediaStreamTrack.id);
        document.body.appendChild(element);

        const logContext = {userID, ...this.trackSummary(remoteTrack)};
        const onPlaybackStarted = () => {
            logDebug('CallClient: remote audio playback started', logContext);
        };
        const onPlaybackFailed = (err?: Error) => {
            logWarn('CallClient: remote audio playback failed', {...logContext, error: err?.name});
        };
        remoteTrack.on(TrackEvent.AudioPlaybackStarted, onPlaybackStarted);
        remoteTrack.on(TrackEvent.AudioPlaybackFailed, onPlaybackFailed);

        this.remoteAudioPlaybacks.set(remoteTrack, {
            element,
            userID,
            onPlaybackStarted,
            onPlaybackFailed,
            lastCurrentTime: -1,
            stuck: false,
        });

        logDebug('CallClient: remote audio attached', {
            ...logContext,
            trackID: remoteTrack.mediaStreamTrack.id,
            sinkId: (element as HTMLMediaElement & {sinkId?: string}).sinkId,
            attachedCount: this.remoteAudioPlaybacks.size,
        });
    }

    private detachRemoteAudio(remoteTrack: RemoteTrack) {
        const playback = this.remoteAudioPlaybacks.get(remoteTrack);
        if (!playback) {
            return;
        }
        this.remoteAudioPlaybacks.delete(remoteTrack);

        remoteTrack.off(TrackEvent.AudioPlaybackStarted, playback.onPlaybackStarted);
        remoteTrack.off(TrackEvent.AudioPlaybackFailed, playback.onPlaybackFailed);
        remoteTrack.detach(playback.element);
        playback.element.remove();

        logDebug('CallClient: remote audio detached', {
            userID: playback.userID,
            ...this.trackSummary(remoteTrack),
            attachedCount: this.remoteAudioPlaybacks.size,
        });
    }

    private detachAllRemoteAudio() {
        for (const remoteTrack of Array.from(this.remoteAudioPlaybacks.keys())) {
            this.detachRemoteAudio(remoteTrack);
        }
    }

    // pollRemoteAudioPlayback catches elements that stopped playing without an
    // error. LiveKit only logs an AbortError at debug level, so a play() interrupted
    // by fast leave/re-join would otherwise leave the element paused and silent.
    private pollRemoteAudioPlayback() {
        for (const [remoteTrack, playback] of this.remoteAudioPlaybacks) {
            const {element} = playback;
            if (remoteTrack.mediaStreamTrack.readyState !== 'live' || remoteTrack.isMuted || remoteTrack.mediaStreamTrack.muted) {
                playback.lastCurrentTime = element.currentTime;
                continue;
            }

            const stuck = element.paused || element.currentTime <= playback.lastCurrentTime;
            playback.lastCurrentTime = element.currentTime;

            if (!stuck) {
                if (playback.stuck) {
                    playback.stuck = false;
                    logInfo('CallClient: remote audio playback recovered', {userID: playback.userID, ...this.trackSummary(remoteTrack)});
                }
                continue;
            }

            if (playback.stuck) {
                continue;
            }
            playback.stuck = true;

            const context = {
                userID: playback.userID,
                ...this.trackSummary(remoteTrack),
                paused: element.paused,
                muted: element.muted,
                readyState: element.readyState,
                sinkId: (element as HTMLMediaElement & {sinkId?: string}).sinkId,
                userAgent: navigator.userAgent,
            };
            logWarn('CallClient: remote audio element is not playing, retrying play()', context);
            element.play().catch((err: Error) => {
                logWarn('CallClient: remote audio play() retry failed', {...context, error: err?.name});
            });
        }
    }

    private handleRemoteAudioPlaybackStatusChanged(canPlayback: boolean) {
        logInfo(`CallClient: audio playback status changed, canPlaybackAudio: ${canPlayback}`);
        this.emit(canPlayback ? CALL_EVENT.REMOTE_AUDIO_PLAYBACK_UNBLOCKED : CALL_EVENT.REMOTE_AUDIO_PLAYBACK_BLOCKED);
    }

    public get canPlaybackAudio(): boolean {
        return this.room?.canPlaybackAudio ?? true;
    }

    // startAudio resumes remote audio after the browser blocked autoplay. It must
    // be called from a user gesture handler.
    public async startAudio(): Promise<void> {
        if (!this.room) {
            return;
        }

        try {
            await this.room.startAudio();
            logInfo('CallClient: audio playback started by user gesture');
        } catch (err) {
            logErr('CallClient: starting audio playback failed', err);
        }
    }

    /**
     * Fires when any participant (local or remote) mutes an existing mic or camera publication.
     * Emits MUTE or CAMERA_CHANGED keyed by that participant's sid + identity.
     */
    private handleTrackMuted(trackPublication: TrackPublication, participant: Participant) {
        if (trackPublication.source === Track.Source.Camera) {
            const {userID} = this.parseUserIdAndSessionIdFromIdentity(participant);
            logDebug(`CallClient: camera muted for user ${userID}`, this.trackPubSummary(trackPublication));
            this.emitCameraState(participant);

            if (participant === this.room?.localParticipant && !this.localCameraOffRequested) {
                this.localCameraOffRequested = true;
                logWarn('CallClient: camera stopped without being turned off, treating it as disconnected', this.trackPubSummary(trackPublication));
                this.emit(CALL_EVENT.CAMERA_ERROR, CameraError.Disconnected);
            }
        }

        if (trackPublication.source === Track.Source.Microphone) {
            const {userID, sessionID} = this.parseUserIdAndSessionIdFromIdentity(participant);
            this.emit(CALL_EVENT.MUTE, sessionID, userID);

            if (participant === this.room?.localParticipant) {
                this.lowerHandTimer.onMute();
            }

            logDebug(`CallClient: track muted for user ${userID}`, this.trackPubSummary(trackPublication));
        }
    }

    /**
     * Fires when any participant (local or remote) unmutes an existing mic or camera publication.
     * Emits UNMUTE or CAMERA_CHANGED keyed by that participant's sid + identity.
     */
    private handleTrackUnmuted(trackPublication: TrackPublication, participant: Participant) {
        if (trackPublication.source === Track.Source.Camera) {
            const {userID} = this.parseUserIdAndSessionIdFromIdentity(participant);
            logDebug(`CallClient: camera unmuted for user ${userID}`, this.trackPubSummary(trackPublication));
            this.emitCameraState(participant);
        }

        if (trackPublication.source === Track.Source.Microphone) {
            const {userID, sessionID} = this.parseUserIdAndSessionIdFromIdentity(participant);
            this.emit(CALL_EVENT.UNMUTE, sessionID, userID);

            // Only a real RoomEvent.TrackUnmuted for the local participant arms
            // the timer. The synthetic UNMUTE events emitted on connect and by
            // reSyncMuteAndHandState don't go through here.
            if (participant === this.room?.localParticipant) {
                this.lowerHandTimer.onUnmute();
            }

            logDebug(`CallClient: track unmuted for user ${userID}`, this.trackPubSummary(trackPublication));
        }
    }

    /**
     * Fires when a remote participant joins the room (after we have already connected).
     * Emits USER_JOINED so the dispatcher can populate Redux + play the join sound.
     */
    private handleParticipantConnected(remoteParticipant: RemoteParticipant) {
        // The bot is not a call participant; keep it out of the list.
        if (this.isBotParticipant(remoteParticipant)) {
            return;
        }
        if (this.isSipParticipant(remoteParticipant)) {
            logDebug('CallClient: phone participant connected', {identity: remoteParticipant.identity});
            this.emitSipCallStatus(remoteParticipant);
            return;
        }
        const {userID, sessionID} = this.parseUserIdAndSessionIdFromIdentity(remoteParticipant);
        this.emit(CALL_EVENT.USER_JOINED, sessionID, userID);

        logDebug(`CallClient: participant connected ${userID}`);
    }

    /**
     * Fires when a remote participant leaves the room.
     * Emits USER_LEFT so the dispatcher can drop the session from Redux.
     */
    private handleParticipantDisconnected(remoteParticipant: RemoteParticipant) {
        // The bot was never added to the list (see handleParticipantConnected),
        // so we don't emit USER_LEFT for it.
        if (this.isBotParticipant(remoteParticipant)) {
            logDebug('CallClient: participant disconnected', {
                type: 'bot',
                identity: remoteParticipant.identity,
            });
            return;
        }

        if (this.isSipParticipant(remoteParticipant)) {
            const status = remoteParticipant.attributes?.[CALL_ATTRIBUTES.SIP_CALL_STATUS] ?? '';
            logDebug('CallClient: participant disconnected', {
                type: 'phone',
                identity: remoteParticipant.identity,
                reason: status,
            });
            this.emit(CALL_EVENT.SIP_LEFT, status);
            return;
        }

        if (this.isHumanParticipant(remoteParticipant)) {
            const {userID, sessionID} = this.parseUserIdAndSessionIdFromIdentity(remoteParticipant);
            logDebug('CallClient: participant disconnected', {
                type: 'human',
                identity: remoteParticipant.identity,
            });
            this.emitCameraState(remoteParticipant, {state: CameraState.Off});
            this.cameraStates.delete(sessionID);
            this.emit(CALL_EVENT.USER_LEFT, sessionID, userID);

            // A disconnect removes the participant's publications without firing
            // trackUnpublished, so a sharer leaving is only visible here.
            this.emitScreenSharingSession();
        }
    }

    /**
     * Fires when any participant's attributes change, this includes the local participant as well
     */
    private handleParticipantAttributesChanged(changedAttributes: Participant['attributes'], participant: Participant) {
        if (!participant) {
            return;
        }

        if (this.isSipParticipant(participant)) {
            if (CALL_ATTRIBUTES.SIP_CALL_STATUS in changedAttributes) {
                this.emitSipCallStatus(participant);
            }
            return;
        }

        if ((CALL_ATTRIBUTES.RAISED_HAND in changedAttributes)) {
            const {userID, sessionID} = this.parseUserIdAndSessionIdFromIdentity(participant);
            const isHandRaised = changedAttributes[CALL_ATTRIBUTES.RAISED_HAND]?.length > 0;

            // Lowered by any means (manually, or by the timer itself): stop a pending auto-lower.
            if (!isHandRaised && participant === this.room?.localParticipant) {
                this.lowerHandTimer.cancel();
            }

            if (isHandRaised) {
                this.emit(CALL_EVENT.RAISE_HAND, sessionID, userID, Number(changedAttributes[CALL_ATTRIBUTES.RAISED_HAND]));
            } else {
                this.emit(CALL_EVENT.LOWER_HAND, sessionID, userID);
            }

            logDebug(`CallClient: attributes changed for user ${userID}`, changedAttributes);
        }
    }

    /**
     * Fires when a participant publishes a data message.
     */
    private handleDataReceivedFromParticipant(payload: Uint8Array, participant?: RemoteParticipant, _kind?: number, topic?: string) {
        if (topic === CALL_MESSAGE_TOPICS.HOST_CONTROL) {
            // Sent by the server through the admin API, so it has no sending
            // participant. LiveKit stamps the real sender on participant-published
            // packets, so a sender here means a peer is spoofing a host command.
            if (participant) {
                logWarn('CallClient: host control ignored, sent by a participant', {senderIdentity: participant.identity});
                return;
            }
            this.handleHostControl(payload);
            return;
        }

        // Everything below is participant-to-participant.
        if (!participant) {
            if (topic === CALL_MESSAGE_TOPICS.CAPTION) {
                logWarn('CallClient: caption ignored, no sender participant');
            }
            return;
        }

        if (topic === CALL_MESSAGE_TOPICS.CAPTION) {
            this.handleCaption(payload, participant);
            return;
        }

        if (topic === CALL_MESSAGE_TOPICS.REACTION) {
            const {userID, sessionID} = this.parseUserIdAndSessionIdFromIdentity(participant);
            try {
                const reaction = parseReactionPayload(JSON.parse(new TextDecoder().decode(payload)));
                if (!reaction) {
                    logWarn(`CallClient: reaction ignored, invalid payload from user ${userID}`);
                    return;
                }
                const {emojiData, timestamp} = reaction;

                this.emit(CALL_EVENT.REACTION, sessionID, userID, emojiData, timestamp);

                logDebug(`CallClient: reaction received from user ${userID}`, emojiData);
            } catch (err) {
                logErr(`CallClient: reactions received from user ${userID} failed to parse`, err);
            }
        }
    }

    /**
     * Handles a live caption published by the transcriber bot. The server stamps
     * the real sender identity on data packets, so it is checked against the bot
     * user id from the join response. The bot participant attribute is not
     * trusted: participants can overwrite their own attributes.
     */
    private handleCaption(payload: Uint8Array, participant: RemoteParticipant) {
        const {userID: senderUserID} = this.parseUserIdAndSessionIdFromIdentity(participant);
        if (!this.botUserID || senderUserID !== this.botUserID) {
            logWarn('CallClient: caption ignored, sender is not the bot', {
                senderIdentity: participant.identity,
                senderUserID,
                botUserID: this.botUserID,
            });
            return;
        }

        let sessionID: string;
        let text: string;
        try {
            ({session_id: sessionID, text} = JSON.parse(new TextDecoder().decode(payload)) as CaptionPayload);
        } catch (err) {
            logErr('CallClient: caption failed to parse', err);
            return;
        }

        if (typeof sessionID !== 'string' || typeof text !== 'string' || !text) {
            logWarn('CallClient: caption ignored, invalid payload', {
                sessionIDType: typeof sessionID,
                textType: typeof text,
                textLength: typeof text === 'string' ? text.length : 0,
            });
            return;
        }

        const speaker = this.participantForSession(sessionID);
        if (!speaker) {
            logWarn('CallClient: caption ignored, unknown session', sessionID);
            return;
        }

        // The text is deliberately not logged: it is call content.
        const speakerUserID = this.parseUserIdAndSessionIdFromIdentity(speaker).userID;
        logDebug('CallClient: caption received', {sessionID, userID: speakerUserID, textLength: text.length});

        this.emit(CALL_EVENT.CAPTION, sessionID, speakerUserID, text);
    }

    private participantForSession(sessionID: string): Participant | undefined {
        if (!this.room) {
            return undefined;
        }
        return [this.room.localParticipant, ...this.room.remoteParticipants.values()]
            .find((p) => !this.isBotParticipant(p) && !this.isSipParticipant(p) && this.parseUserIdAndSessionIdFromIdentity(p).sessionID === sessionID);
    }

    /**
     * Carries out a host command the server cannot enforce itself. Stopping a
     * screen share is the only one: muting the track would leave the capture
     * running and the browser's sharing indicator lit, so the client has to tear
     * it down. Once it does, the track_unpublished webhook clears server state.
     */
    private handleHostControl(payload: Uint8Array) {
        let action: string;
        try {
            ({action} = JSON.parse(new TextDecoder().decode(payload)) as HostControlPayload);
        } catch (err) {
            logErr('CallClient: host control message failed to parse', err);
            return;
        }

        logDebug('CallClient: host control message received', action);

        switch (action) {
        case HOST_CONTROL_ACTIONS.STOP_SCREENSHARE:
            void this.unshareScreen();
            break;
        default:
            logWarn('CallClient: unhandled host control action', action);
        }
    }

    /**
     * Fires when LiveKit encounters an error while attempting to create a media track.
     * It throws for any device error, could be audio, video, or screen share.
     */
    private handleMediaDevicesError(err: Error, kind?: MediaDeviceKind) {
        // Camera failures are reported through CAMERA_ERROR.
        if (kind === 'videoinput') {
            return;
        }

        if (MediaDeviceFailure.getFailure(err) === MediaDeviceFailure.PermissionDenied) {
            // We already handle this error type in the respective handlers
            return;
        }

        logErr('CallClient: media device error occurred', {
            failure: MediaDeviceFailure.getFailure(err),
            kind,
        }, err);
        this.updateMicState({starting: false});
        this.emit(CALL_EVENT.ERROR, err);
    }

    // Fires when the SDK fails to subscribe to a remote track — the media-layer
    // cause behind "I can't hear/see someone". Logged for forensics; LiveKit
    // retries subscription on its own, so we don't surface it to the user.
    private handleTrackSubscriptionFailed(trackSid: string, participant: RemoteParticipant, reason?: SubscriptionError) {
        const {userID, sessionID} = this.parseUserIdAndSessionIdFromIdentity(participant);
        const reasonName = reason === undefined ? 'unknown' : SubscriptionError[reason];
        logErr(`CallClient: track subscription failed for track ${trackSid} from user ${userID} (session ${sessionID}), reason: ${reasonName}`);
    }

    // Fires on an E2EE failure. Calls does not enable end-to-end encryption today,
    // so this should not occur — logged defensively in case it ever does.
    private handleEncryptionError(err: Error, participant?: Participant) {
        const who = participant ? ` for user ${this.parseUserIdAndSessionIdFromIdentity(participant).userID}` : '';
        logErr(`CallClient: encryption error${who}`, err);
    }

    /**
     * Fires when LiveKit switches the active device for a kind — either because we
     * called switchActiveDevice ourselves, or because LiveKit fell back internally
     * (e.g., system default tracking). Keep our cached currentAudioInputDevice in
     * sync so the picker UI reflects what LiveKit is actually using.
     */
    private handleActiveDeviceChanged(kind: MediaDeviceKind, deviceId: string) {
        if (kind === 'audioinput') {
            const match = this.audioDevices.inputs.find((d) => d.deviceId === deviceId);
            if (match && match.deviceId !== this.currentAudioInputDevice?.deviceId) {
                this.currentAudioInputDevice = match;
                logDebug('CallClient: active audio input device changed by LiveKit', {deviceId: match.deviceId, label: match.label});
                this.emitDeviceChange();
            }
        } else if (kind === 'videoinput') {
            this.keepChosenCamera(deviceId);

            // LiveKit emits ActiveDeviceChanged inside switchActiveDevice, so a throwing
            // listener would otherwise fail the switch and the camera turn-on with it.
            try {
                this.emit(CALL_EVENT.CAMERA_DEVICE_CHANGED);
            } catch (err) {
                logErr('CallClient: a camera device listener failed', err);
            }
        }
    }

    // The camera never moves to a camera the user didn't pick (see AGENTS.md): another camera can
    // point at something private, and the call may be recorded. LiveKit moves it on its own when
    // the OS default changes, if the camera in use was first in the device list, as when another
    // app opens a different camera, and recaptures on another camera when the one in use is
    // unplugged. Either way the camera is turned off at once, before anything else, and the user
    // is told why. A turn-on in progress is left alone, since it settles on a camera itself, and
    // events that arrive while the camera is being turned off are ignored, so it runs once.
    private keepChosenCamera(deviceId: string) {
        const room = this.room;
        const chosen = this.chosenCameraDeviceId;
        if (room && chosen && deviceId !== chosen && !this.turningOffMovedCamera && !this.cameraStarting && this.isCameraEnabled()) {
            this.turnOffMovedCamera(room, chosen, deviceId);
        }
    }

    private async turnOffMovedCamera(room: LiveKitRoom, chosen: string, moved: string) {
        this.turningOffMovedCamera = true;
        try {
            this.localCameraOffRequested = true;
            const turningOff = room.localParticipant.setCameraEnabled(false).catch((err) => logErr('CallClient: turning off the moved camera failed', err));

            let unplugged = false;
            try {
                const cameras = await LiveKitRoom.getLocalDevices('videoinput', false);
                unplugged = !cameras.some((camera) => camera.deviceId === chosen);
            } catch (err) {
                logWarn('CallClient: listing cameras after LiveKit moved the camera failed', err);
            }
            await turningOff;

            logWarn('CallClient: camera moved by LiveKit, turned it off', {from: chosen, to: moved, unplugged});
            this.emit(CALL_EVENT.CAMERA_ERROR, unplugged ? CameraError.Disconnected : CameraError.SwitchedBySystem);
        } finally {
            this.turningOffMovedCamera = false;
        }
    }

    /**
     * Fires whenever LiveKit recomputes who's currently speaking, with everyone it hears, loudest first.
     * e.g. N users speaking -> N session IDs
     * conversely if no one is speaking -> empty array
     */
    private handleActiveSpeakersChanged(participants: Participant[]) {
        const sessionIDs = participants.map((participant) => this.parseUserIdAndSessionIdFromIdentity(participant).sessionID);
        this.emit(CALL_EVENT.USERS_VOICE_ACTIVITY_CHANGED, sessionIDs);
    }

    /**
     * Fires when the OS-level set of media devices changes (plug/unplug, permission grant).
     * Re-enumerates, falls back to the first mic if the active one disappeared, syncs the
     * speaker LiveKit is using, and broadcasts the new inventory so picker UIs refresh.
     */
    private async handleMediaDevicesChanged() {
        if (this.isCameraEnabled()) {
            LiveKitRoom.getLocalDevices('videoinput', false)
                .then((inventory) => this.logCameraState('devicechange', {inventory}))
                .catch((err) => logWarn('CallClient: listing cameras on devicechange failed', err));
        }

        const prevInputCount = this.audioDevices.inputs.length;
        await this.enumerateDevices();

        // If the first mic appeared and no track is published yet, capture and publish
        // from the main window so Firefox popout unmute has no getUserMedia race.
        if (prevInputCount === 0 && this.audioDevices.inputs.length > 0 &&
            !this.room?.localParticipant.getTrackPublication(Track.Source.Microphone)) {
            void this.ensureMicrophoneTrack();
        }

        if (this.currentAudioInputDevice) {
            const stillPresent = this.audioDevices.inputs.some((dev) => dev.deviceId === this.currentAudioInputDevice?.deviceId);
            if (!stillPresent) {
                const unplugged = this.currentAudioInputDevice;
                const fallback = this.audioDevices.inputs[0] ?? null;
                logWarn('CallClient: active audio input device removed, falling back to system default',
                    {removed: {deviceId: unplugged.deviceId, label: unplugged.label}, fallback: fallback ? {deviceId: fallback.deviceId, label: fallback.label} : null});
                if (fallback) {
                    await this.setAudioInputDevice(fallback, false);
                    if (this.currentAudioInputDevice?.deviceId === fallback.deviceId) {
                        this.emit(CALL_EVENT.DEVICE_FALLBACK, fallback);
                    }
                } else {
                    this.currentAudioInputDevice = null;
                }
            }
        }

        this.syncAudioOutputDevice();

        this.emitDeviceChange();
    }

    /**
     * LiveKit moves audio off an unplugged speaker by itself, except on Safari where the
     * sound follows the system default, so we only mirror the speaker it is using.
     */
    private syncAudioOutputDevice() {
        const previous = this.currentAudioOutputDevice;
        if (!previous) {
            return;
        }

        const outputs = this.audioDevices.outputs;
        const activeId = this.room?.getActiveDevice('audiooutput');
        const listedPrevious = outputs.find((dev) => dev.deviceId === previous.deviceId);
        const current = outputs.find((dev) => dev.deviceId === activeId) ?? listedPrevious ?? outputs[0] ?? null;
        this.currentAudioOutputDevice = current;

        if (!listedPrevious) {
            logWarn('CallClient: active audio output device removed, falling back to system default',
                {removed: {deviceId: previous.deviceId, label: previous.label}, fallback: current ? {deviceId: current.deviceId, label: current.label} : null});
            if (current) {
                this.emit(CALL_EVENT.DEVICE_FALLBACK, current);
            }
        }
    }

    /**
     * Fires when LiveKit publishes a new ConnectionQuality value for any participant.
     * Our own quality goes out as QUALITY_CHANGED, everyone else's as REMOTE_QUALITY_CHANGED.
     */
    private handleConnectionQualityChanged(quality: ConnectionQuality, participant: Participant) {
        if (!this.room) {
            return;
        }

        if (this.room.localParticipant === participant) {
            this.emit(CALL_EVENT.QUALITY_CHANGED, quality);
            return;
        }

        if (this.isBotParticipant(participant) || this.isSipParticipant(participant)) {
            return;
        }

        const {userID, sessionID} = this.parseUserIdAndSessionIdFromIdentity(participant);
        this.emit(CALL_EVENT.REMOTE_QUALITY_CHANGED, sessionID, userID, quality);
    }

    private async createSession(connectPayload: ConnectPayload): Promise<LiveKitSessionResponse> {
        return RestClient.fetch<LiveKitSessionResponse>(
            `${getPluginPath()}/${CALL_TOKEN_API_PATH}`,
            {
                method: 'POST',
                body: JSON.stringify({
                    channel_id: connectPayload.channelID,
                    title: connectPayload.title,
                    thread_id: connectPayload.threadID,
                    job_id: connectPayload.jobID,
                }),
            },
        );
    }

    /**
     * Recomputes which screen share is being presented and emits it if anything
     * changed.
     *
     * Derived on every screen event rather than assigned by each event, because
     * screen events are unordered and can be dropped or duplicated. Assigning the
     * slot from whichever event arrived last meant two simultaneous shares left
     * viewers rendering different screens, and one sharer stopping blanked
     * everyone watching the other. Recomputing from scratch is idempotent,
     * order-independent and self-healing.
     *
     * When two participants do share at once the lowest session id wins. The
     * tie-break only has to be a total order every client computes identically —
     * LiveKit publications carry no timestamp, so "whoever started first" is not
     * available to us. Keyed on session id, never user id, since the same person
     * on two devices is two sharers.
     */
    private emitScreenSharingSession() {
        if (!this.room) {
            return;
        }

        const candidates: Participant[] = [];
        if (this.room.localParticipant.getTrackPublication(Track.Source.ScreenShare)) {
            candidates.push(this.room.localParticipant);
        }
        for (const remoteParticipant of this.room.remoteParticipants.values()) {
            if (remoteParticipant.getTrackPublication(Track.Source.ScreenShare)) {
                candidates.push(remoteParticipant);
            }
        }

        let winner: Participant | null = null;
        let winnerSessionID: string | null = null;
        for (const candidate of candidates) {
            const {sessionID} = this.parseUserIdAndSessionIdFromIdentity(candidate);
            if (winnerSessionID === null || sessionID < winnerSessionID) {
                winner = candidate;
                winnerSessionID = sessionID;
            }
        }

        if (candidates.length > 1) {
            logWarn(`CallClient: ${candidates.length} concurrent screen shares, presenting session ${winnerSessionID}`);
        }

        // Keyed on the sharer and the video track object only. The share's audio
        // plays on its own (see attachRemoteAudio), so audio coming or going is
        // not a change consumers need to hear about. A publication with no track
        // yet (announced, not subscribed) yields null, so subscription registers
        // as a change and re-emits with the track.
        const track = winner ? this.getScreenShareTrack(winner) : null;

        if (winnerSessionID === this.screenSharingSessionID && track === this.screenShareTrack) {
            return;
        }
        this.screenSharingSessionID = winnerSessionID;
        this.screenShareTrack = track;

        if (!winner) {
            logDebug('CallClient: no screen share being presented');
            this.emit(CALL_EVENT.SCREEN_SHARING_CHANGED, null);
            return;
        }

        const {userID, sessionID} = this.parseUserIdAndSessionIdFromIdentity(winner);
        const session: ScreenSharingSession = {
            sessionID,
            userID,
            isLocal: winner === this.room.localParticipant,
            track,
        };

        logDebug('CallClient: screen share presented', {sessionID, userID, isLocal: session.isLocal, hasTrack: Boolean(track)});
        this.emit(CALL_EVENT.SCREEN_SHARING_CHANGED, session);
    }

    private getScreenShareTrack(participant: Participant): ScreenShareTrack | null {
        return participant.getTrackPublication(Track.Source.ScreenShare)?.videoTrack ?? null;
    }

    private cameraTrackFor(participant: Participant): CameraTrack {
        const publication = participant.getTrackPublication(Track.Source.Camera);
        if (!publication || publication.isMuted) {
            return {state: CameraState.Off, track: null};
        }
        if (!publication.isSubscribed || !publication.videoTrack) {
            return {state: CameraState.Loading, track: null};
        }
        return {state: CameraState.Ready, track: publication.videoTrack};
    }

    // Emits CAMERA_CHANGED when the participant's camera state differs from the
    // last one emitted. `state` overrides the derived one for events that fire
    // before LiveKit updates the publication; `force` re-emits for resyncs.
    private emitCameraState(participant: Participant, {state, force = false}: {state?: CameraState; force?: boolean} = {}) {
        if (this.isBotParticipant(participant) || this.isSipParticipant(participant)) {
            return;
        }

        const {userID, sessionID} = this.parseUserIdAndSessionIdFromIdentity(participant);
        const cameraState = state ?? this.cameraTrackFor(participant).state;
        if (!force && this.cameraStates.get(sessionID) === cameraState) {
            return;
        }
        this.cameraStates.set(sessionID, cameraState);

        logDebug('CallClient: camera state changed', {sessionID, userID, state: cameraState});
        this.emit(CALL_EVENT.CAMERA_CHANGED, sessionID, userID, cameraState);
        this.notifyCameraWatchers(sessionID);
    }

    /**
     * Whether a participant is the recording/transcribing bot, by comparing the
     * user id in its identity with the bot user id from the join response. Both
     * are server-controlled; participant attributes are not, since participants
     * can overwrite their own. Used to keep the bot out of the participant list
     * (no USER_JOINED/USER_LEFT, no join/leave sound or tile).
     */
    private isBotParticipant(p: Participant): boolean {
        return Boolean(this.botUserID) && this.parseUserIdAndSessionIdFromIdentity(p).userID === this.botUserID;
    }

    private isSipParticipant(p: Participant): boolean {
        return p.kind === ParticipantKind.SIP;
    }

    private emitSipCallStatus(p: Participant) {
        const status = p.attributes?.[CALL_ATTRIBUTES.SIP_CALL_STATUS];
        if (!status) {
            return;
        }
        logDebug('CallClient: phone call status changed', {identity: p.identity, status});
        this.emit(CALL_EVENT.SIP_STATUS_CHANGED, status);
    }

    private isHumanParticipant(p: Participant): boolean {
        return p.kind === ParticipantKind.STANDARD;
    }

    private parseUserIdAndSessionIdFromIdentity(p: Participant): {userID: string; sessionID: string} {
        const parts = p.identity.split(USER_ID_SESSION_ID_SEPARATOR);
        if (parts.length !== 2) {
            return {userID: '', sessionID: p.identity};
        }

        const [userID, sessionID] = parts;
        return {
            userID,
            sessionID,
        };
    }

    /**
     * Lists audio devices without a call, e.g. for user settings. Unlike enumerateDevices,
     * it asks for mic permission when the browser hides device labels.
     */
    public static async getLocalAudioDevices(): Promise<MediaDevices> {
        // One kind at a time, so the browser shows at most one permission prompt.
        // Safari before 18.4 and iOS never list speakers, so the output lookup briefly captures
        // the mic every time. On iOS that can mute an active call's mic if this runs mid-call.
        const inputs = await LiveKitRoom.getLocalDevices('audioinput');
        const outputs = await LiveKitRoom.getLocalDevices('audiooutput');
        return {inputs, outputs};
    }

    /**
     * Lists cameras without a call, e.g. for user settings. Doesn't ask for camera
     * permission by default, since that opens the camera just to read labels; until
     * access is granted the browser can return devices with empty labels and IDs.
     */
    public static async getLocalVideoDevices(requestPermissions = false): Promise<MediaDeviceInfo[]> {
        return LiveKitRoom.getLocalDevices('videoinput', requestPermissions);
    }

    private async enumerateDevices(): Promise<MediaDevices> {
        try {
            // LiveKitRoom.getLocalDevices wraps navigator.mediaDevices.enumerateDevices
            const [inputs, outputs] = await Promise.all([
                LiveKitRoom.getLocalDevices('audioinput', false),
                LiveKitRoom.getLocalDevices('audiooutput', false),
            ]);
            this.audioDevices = {inputs, outputs};

            // Log the resolved counts so a "zero audio input devices" condition
            // (which silently disables the mic button) can be confirmed directly
            // from downloaded logs rather than inferred from absent log lines.
            logDebug(`CallClient: enumerated audio devices: ${inputs.length} input(s), ${outputs.length} output(s)`);
        } catch (err) {
            logErr('CallClient: enumerating devices failed', err);
        }
        return this.audioDevices;
    }

    /**
     * Reads the user's last-selected device for `kind` from localStorage. Tolerates the
     * legacy raw-string format stored before MM-63274.
     */
    private readStoredAudioDevice(kind: 'input' | 'output'): {deviceId: string; label?: string} | null {
        const storageKey = kind === 'input' ? STORAGE_CALLS_DEFAULT_AUDIO_INPUT_KEY : STORAGE_CALLS_DEFAULT_AUDIO_OUTPUT_KEY;
        const data = window.localStorage.getItem(storageKey);
        if (!data) {
            return null;
        }

        let stored: {deviceId: string; label?: string};
        try {
            stored = JSON.parse(data);
        } catch {
            // Backwards compatibility for the pre-MM-63274 raw-string format.
            stored = {deviceId: data};
        }

        return stored.deviceId ? stored : null;
    }

    /**
     * Matches the user's last-selected device for `kind` against `devices`, the freshly
     * enumerated list by default.
     */
    private getStoredAudioDevice(
        kind: 'input' | 'output',
        devices = kind === 'input' ? this.audioDevices.inputs : this.audioDevices.outputs,
    ): MediaDeviceInfo | null {
        const stored = this.readStoredAudioDevice(kind);
        if (!stored) {
            return null;
        }

        const matches = devices.filter((dev) => dev.deviceId === stored.deviceId || dev.label === stored.label);
        if (matches.length === 0) {
            logDebug(`CallClient: stored audio ${kind} device not found in current inventory`, {deviceId: stored.deviceId, label: stored.label});
            return null;
        }
        if (matches.length > 1) {
            logDebug(`CallClient: multiple audio ${kind} devices matched stored selection, disambiguating by deviceId`, {deviceId: stored.deviceId, label: stored.label});
            return matches.find((dev) => dev.deviceId === stored.deviceId) ?? null;
        }
        return matches[0];
    }

    /**
     * The stored input to capture the mic on. It is matched against a fresh list because
     * this.audioDevices is only filled after capture, and since the browser can hide device
     * IDs until permission is granted, an unmatched stored ID is still used as a preference.
     */
    private async getStoredAudioInputDeviceId(): Promise<string | undefined> {
        const stored = this.readStoredAudioDevice('input');
        if (!stored) {
            return undefined;
        }

        try {
            const inputs = await LiveKitRoom.getLocalDevices('audioinput', false);
            return this.getStoredAudioDevice('input', inputs)?.deviceId ?? stored.deviceId;
        } catch (err) {
            logWarn('CallClient: listing audio inputs failed, using the stored input as is', err);
            return stored.deviceId;
        }
    }

    /**
     * The camera the client captures from: the saved one, matched by deviceId and then by
     * label since the browser can change device IDs between sessions. With nothing saved, the
     * first camera. A saved camera that isn't connected gives none, since another camera is
     * never turned on in its place (see AGENTS.md). Cameras without an ID are skipped, since
     * they can't be captured exactly.
     */
    public static getSelectedVideoInputDeviceId(devices: MediaDeviceInfo[]): string | undefined {
        if (CallClient.readStoredVideoInputDevice()) {
            return CallClient.matchStoredVideoInputDevice(devices)?.deviceId;
        }
        return devices.find((dev) => dev.deviceId)?.deviceId;
    }

    private static matchStoredVideoInputDevice(devices: MediaDeviceInfo[]): MediaDeviceInfo | undefined {
        const stored = CallClient.readStoredVideoInputDevice();
        if (!stored) {
            return undefined;
        }

        const selectable = devices.filter((dev) => dev.deviceId);
        const match = selectable.find((dev) => dev.deviceId === stored.deviceId) ??
            selectable.find((dev) => Boolean(stored.label) && dev.label === stored.label);
        if (!match) {
            logDebug('CallClient: stored camera device not found in current inventory', {deviceId: stored.deviceId, label: stored.label});
        }
        return match;
    }

    // Browsers usually keep a camera's ID for a site, so the saved ID can still find the
    // camera while the IDs are hidden.
    private static storedCameraPreference(): {ideal: string} | undefined {
        const stored = CallClient.readStoredVideoInputDevice();
        return stored ? {ideal: stored.deviceId} : undefined;
    }

    private static storeVideoInputDevice({deviceId, label}: {deviceId: string; label: string}) {
        window.localStorage.setItem(STORAGE_CALLS_DEFAULT_VIDEO_INPUT_KEY, JSON.stringify({deviceId, label}));
    }

    // Kept apart from the audio helpers: the camera has no legacy raw-string format.
    private static readStoredVideoInputDevice(): {deviceId: string; label?: string} | null {
        const data = window.localStorage.getItem(STORAGE_CALLS_DEFAULT_VIDEO_INPUT_KEY);
        if (!data) {
            return null;
        }

        try {
            const stored = JSON.parse(data) as {deviceId?: string; label?: string} | null;
            return stored?.deviceId ? {deviceId: stored.deviceId, label: stored.label} : null;
        } catch (err) {
            logWarn('CallClient: stored camera device failed to parse', err);
            return null;
        }
    }
}
