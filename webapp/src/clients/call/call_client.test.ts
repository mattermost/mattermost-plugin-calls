// Copyright (c) 2020-present Mattermost, Inc. All Rights Reserved.
// See LICENSE.txt for license information.

import type {EmojiData} from '@mattermost/calls-common/lib/types';
import {
    AudioPresets,
    ConnectionQuality,
    ConnectionState,
    DisconnectReason,
    LocalAudioTrack,
    LocalVideoTrack,
    MediaDeviceFailure,
    ParticipantKind,
    Room,
    RoomEvent,
    ScreenSharePresets,
    Track,
    TrackEvent,
    VideoPresets,
} from 'livekit-client';
import RestClient from 'src/clients/rest';
import {AudioInputPermissionsErr} from 'src/components/error_modal/error_messages';
import {
    LOWER_HAND_ON_UNMUTE_DELAY_MS,
    STORAGE_CALLS_CLIENT_LOGS_KEY,
    STORAGE_CALLS_CLIENT_STATS_KEY,
    STORAGE_CALLS_DEFAULT_AUDIO_INPUT_KEY,
    STORAGE_CALLS_DEFAULT_AUDIO_OUTPUT_KEY,
    STORAGE_CALLS_DEFAULT_VIDEO_INPUT_KEY,
    STORAGE_CALLS_LOWER_HAND_ON_UNMUTE,
} from 'src/constants';
import * as log from 'src/log';
import {flushLogsToAccumulated} from 'src/log';
import {getPersistentStorage, getScreenStream, isFirefox} from 'src/utils';

import CallClient from './call_client';
import {
    AUDIO_CAPTURE_DEFAULTS,
    CALL_EVENT,
    CALL_MESSAGE_TOPICS,
    CAMERA_CAPTURE_DEFAULTS,
    CAMERA_MULTI_PARTY_PUBLISH_OPTIONS,
    CAMERA_MULTI_PARTY_RESOLUTION,
    CAMERA_PUBLISH_OPTIONS,
    SCREEN_SHARE_AUDIO_PUBLISH_OPTIONS,
} from './constants';
import {CameraError, CameraState, type LiveKitSessionResponse} from './types';

jest.mock('livekit-client', () => {
    const actual = jest.requireActual('livekit-client');
    const RoomMock = jest.fn() as unknown as jest.Mock & {
        getLocalDevices: jest.Mock;
    };

    // Production code reads devices via the static Room.getLocalDevices wrapper,
    // but tests stub navigator.mediaDevices.enumerateDevices. Bridge the two so
    // existing tests keep working.
    RoomMock.getLocalDevices = jest.fn(async (kind?: MediaDeviceKind) => {
        const devices = await navigator.mediaDevices.enumerateDevices();
        return kind ? devices.filter((d) => d.kind === kind) : devices;
    });

    // Lightweight stand-ins for the screen-share track wrappers so the desktop
    // path can be exercised without jsdom/WebRTC. Production code sets `.source`
    // on the instance, so a plain mutable object is enough. stop() delegates to
    // the underlying MediaStreamTrack as the real wrappers do, which is what
    // releases the capture when a publish is abandoned.
    const localTrackMock = (mediaStreamTrack: MediaStreamTrack) => ({
        mediaStreamTrack,
        source: undefined,
        stop: jest.fn(() => mediaStreamTrack.stop?.()),
    });
    const LocalVideoTrackMock = jest.fn().mockImplementation(localTrackMock);
    const LocalAudioTrackMock = jest.fn().mockImplementation(localTrackMock);

    return {
        ...actual,
        Room: RoomMock,
        LocalVideoTrack: LocalVideoTrackMock,
        LocalAudioTrack: LocalAudioTrackMock,
    };
});

jest.mock('src/utils', () => ({
    ...jest.requireActual('src/utils'),
    getScreenStream: jest.fn(),
    isFirefox: jest.fn(() => false),
}));

jest.mock('src/clients/rest', () => ({
    __esModule: true,
    default: {
        fetch: jest.fn(),
    },
}));

// Mock factory for a Room instance — captures every `room.on(event, handler)`
// call so tests can fire events back through the registered handler.
type RoomEventHandler = (...args: any[]) => void;

type MockRoom = {
    on: jest.Mock;
    state?: ConnectionState;
    connect: jest.Mock;
    prepareConnection: jest.Mock;
    disconnect: jest.Mock;
    removeAllListeners: jest.Mock;
    switchActiveDevice: jest.Mock;
    getActiveDevice: jest.Mock;
    startAudio: jest.Mock;
    canPlaybackAudio: boolean;
    localParticipant: any;
    remoteParticipants: Map<string, any>;
    options: {videoCaptureDefaults: Record<string, unknown>};
    metadata?: string;
    fire: RoomEventHandler;
};

function createMockRoom(): MockRoom {
    const handlers = new Map<string, RoomEventHandler>();
    const room: MockRoom = {
        on: jest.fn((event: string, handler: RoomEventHandler) => {
            handlers.set(event, handler);
            return room;
        }),
        connect: jest.fn().mockResolvedValue(null),
        prepareConnection: jest.fn().mockResolvedValue(null),
        disconnect: jest.fn().mockResolvedValue(null),
        removeAllListeners: jest.fn().mockReturnValue(null),
        switchActiveDevice: jest.fn().mockResolvedValue(null),
        getActiveDevice: jest.fn(),
        startAudio: jest.fn().mockResolvedValue(undefined),
        canPlaybackAudio: true,
        localParticipant: {
            sid: 'me-sid',
            identity: 'me-id___me-session',
            getTrackPublication: jest.fn(),
            setMicrophoneEnabled: jest.fn().mockResolvedValue(null),
            setCameraEnabled: jest.fn().mockResolvedValue(null),
            isCameraEnabled: false,
            permissions: {canPublish: true, canPublishSources: []},
            setScreenShareEnabled: jest.fn().mockResolvedValue(null),
            createScreenTracks: jest.fn().mockResolvedValue([]),
            createTracks: jest.fn().mockResolvedValue([]),
            publishTrack: jest.fn().mockResolvedValue(null),
            unpublishTrack: jest.fn().mockResolvedValue(null),
            setAttributes: jest.fn().mockResolvedValue(undefined),
            publishData: jest.fn().mockResolvedValue(undefined),
            publishDtmf: jest.fn().mockResolvedValue(undefined),
            audioTrackPublications: new Map(),
            videoTrackPublications: new Map(),
            trackPublications: new Map(),
            attributes: {},
        },
        remoteParticipants: new Map(),
        options: {videoCaptureDefaults: {...CAMERA_CAPTURE_DEFAULTS}},
        fire: (event: string, ...args: any[]) => {
            const handler = handlers.get(event);
            if (!handler) {
                throw new Error(`No handler registered for room event: ${event}`);
            }
            handler(...args);
        },
    };
    return room;
}

// A remote audio track whose attach() hands back a real <audio> element, as
// LiveKit's does. fire() replays a TrackEvent through the registered handler.
type TrackEventHandler = (...args: any[]) => void;

function makeRemoteAudioTrack(source: Track.Source, id = 'remote-audio') {
    const element = document.createElement('audio');
    const handlers = new Map<string, TrackEventHandler>();
    return {
        sid: `${id}-sid`,
        kind: Track.Kind.Audio,
        source,
        isMuted: false,
        streamState: 'active',
        mediaStreamTrack: {id, readyState: 'live', muted: false} as unknown as MediaStreamTrack,
        element,
        attach: jest.fn(() => element),
        detach: jest.fn(() => element),
        on: jest.fn((event: string, handler: TrackEventHandler) => {
            handlers.set(event, handler);
        }),
        off: jest.fn((event: string) => {
            handlers.delete(event);
        }),
        fire: (event: string, ...args: any[]) => handlers.get(event)?.(...args),
    };
}

// A mic track as createTracks hands it back. mute() flips isMuted as LiveKit's does,
// so a test can tell whether the track was muted before it was published.
function makeMicTrack(deviceId = 'mic-1') {
    const track = {
        source: Track.Source.Microphone,
        isMuted: false,
        mute: jest.fn(async () => {
            track.isMuted = true;
        }),
        stop: jest.fn(),
        getDeviceId: jest.fn().mockResolvedValue(deviceId),
    };
    return track;
}

// The shape POST /livekit-token returns: session id, LiveKit credentials and the
// call state snapshot, all in one round trip.
const sessionResponse = {
    session_id: 'me-session',
    token: 'fake-token',
    url: 'wss://fake.url',
    call_state: {id: 'call-id', sessions: []},
};

beforeAll(() => {
    Object.defineProperty(navigator, 'mediaDevices', {
        value: {
            getUserMedia: jest.fn().mockResolvedValue({
                getTracks: () => [],
            }),
            enumerateDevices: jest.fn().mockResolvedValue([]),
            addEventListener: jest.fn(),
            removeEventListener: jest.fn(),
        },
        configurable: true,
        writable: true,
    });
});

beforeEach(() => {
    window.localStorage.clear();
    (navigator.mediaDevices.enumerateDevices as jest.Mock).mockResolvedValue([]);
});

describe('CallClient', () => {
    let client: CallClient;
    let mockRoom: MockRoom;

    beforeEach(() => {
        mockRoom = createMockRoom();
        (Room as unknown as jest.Mock).mockImplementation(() => mockRoom);
        (RestClient.fetch as jest.Mock).mockResolvedValue({...sessionResponse});

        client = new CallClient();
    });

    afterEach(() => {
        // handleConnected starts a stats-polling interval; clear it so tests that
        // fire RoomEvent.Connected without disconnecting don't leak a live timer.
        (client as unknown as {stopStatsPolling(): void}).stopStatsPolling();
        jest.clearAllMocks();
    });

    describe('initial state', () => {
        it('initializes fields to defaults', () => {
            expect(client.channelID).toBe('');
            expect(client.initTime).toBe(0);
            expect(client.getSessionID()).toBeNull();
            expect(Room).toHaveBeenCalledTimes(1);
        });
    });

    describe('connect', () => {
        it('creates the session over HTTP and calls room.connect with the returned credentials', async () => {
            await client.connect({channelID: 'test-channel', title: 'Test Call', threadID: 'thread-id'});

            expect(RestClient.fetch).toHaveBeenCalledWith(
                expect.stringContaining('livekit-token'),
                expect.objectContaining({
                    method: 'POST',
                    body: JSON.stringify({
                        channel_id: 'test-channel',
                        title: 'Test Call',
                        thread_id: 'thread-id',
                    }),
                }),
            );
            expect(mockRoom.connect).toHaveBeenCalledWith('wss://fake.url', 'fake-token');
        });

        it('takes the session id from the join response, so it is known before the room connects', async () => {
            const connectPromise = client.connect({channelID: 'test-channel'});
            await connectPromise;

            expect(client.getSessionID()).toBe('me-session');
        });

        it('emits the call state snapshot from the join response', async () => {
            const listener = jest.fn();
            client.on(CALL_EVENT.CALL_STATE, listener);

            await client.connect({channelID: 'test-channel'});

            expect(listener).toHaveBeenCalledWith(sessionResponse.call_state);
        });

        it('joins with a session the server already created instead of creating another', async () => {
            const session: LiveKitSessionResponse = {
                session_id: 'phone-session',
                token: 'phone-token',
                url: 'wss://phone.url',
                call_state: {
                    id: 'phone-call-id',
                    start_at: 1,
                    sessions: [],
                    thread_id: '',
                    post_id: '',
                    screen_sharing_session_id: '',
                    owner_id: 'me-id',
                    host_id: 'me-id',
                },
            };
            const listener = jest.fn();
            client.on(CALL_EVENT.CALL_STATE, listener);

            await client.connect({channelID: 'bot-dm', session});

            expect(RestClient.fetch).not.toHaveBeenCalledWith(expect.stringContaining('livekit-token'), expect.anything());
            expect(mockRoom.connect).toHaveBeenCalledWith('wss://phone.url', 'phone-token');
            expect(client.getSessionID()).toBe('phone-session');
            expect(listener).toHaveBeenCalledWith(session.call_state);
        });

        it('throws if a room is already connected', async () => {
            await client.connect({channelID: 'test-channel'});
            await expect(client.connect({channelID: 'test-channel'})).rejects.toThrow('already connected');
        });

        it('throws and emits ERROR if the join response is incomplete', async () => {
            (RestClient.fetch as jest.Mock).mockResolvedValueOnce({session_id: '', token: '', url: ''});
            const errorListener = jest.fn();
            client.on(CALL_EVENT.ERROR, errorListener);

            await expect(client.connect({channelID: 'test-channel'})).rejects.toThrow('incomplete session response');
            expect(errorListener).toHaveBeenCalledWith(expect.any(Error));
        });

        it('emits ERROR when room.connect rejects', async () => {
            mockRoom.connect.mockRejectedValueOnce(new Error('network down'));
            const errorListener = jest.fn();
            client.on(CALL_EVENT.ERROR, errorListener);

            await expect(client.connect({channelID: 'test-channel'})).rejects.toThrow('network down');
            expect(errorListener).toHaveBeenCalledWith(expect.any(Error));
            expect((client as unknown as {room: unknown}).room).toBeNull();
        });

        // A phone call the other side refuses ends on the server while the caller is still connecting.
        test('resolves without ERROR when the room is deleted while connecting', async () => {
            mockRoom.connect.mockImplementationOnce(async () => {
                mockRoom.fire(RoomEvent.Disconnected, DisconnectReason.ROOM_DELETED);
                throw new Error('room connection has been cancelled');
            });
            const errorListener = jest.fn();
            const disconnectedListener = jest.fn();
            client.on(CALL_EVENT.ERROR, errorListener);
            client.on(CALL_EVENT.DISCONNECTED, disconnectedListener);

            await expect(client.connect({channelID: 'test-channel'})).resolves.toBeUndefined();
            expect(disconnectedListener).toHaveBeenCalledWith(DisconnectReason.ROOM_DELETED);
            expect(errorListener).not.toHaveBeenCalled();
            expect(client.isConnected).toBe(false);
        });

        // LiveKit disconnects the room before rejecting when it can't reach the server.
        test('emits ERROR when the connection fails and LiveKit disconnects the room', async () => {
            mockRoom.connect.mockImplementationOnce(async () => {
                mockRoom.fire(RoomEvent.Disconnected, DisconnectReason.UNKNOWN_REASON);
                throw new Error('could not establish signal connection');
            });
            const errorListener = jest.fn();
            client.on(CALL_EVENT.ERROR, errorListener);

            await expect(client.connect({channelID: 'test-channel'})).rejects.toThrow('could not establish signal connection');
            expect(errorListener).toHaveBeenCalledWith(expect.any(Error));
        });
    });

    describe('isConnected / isDisconnected getters', () => {
        it('isConnected is false before connect, true once the room is connected, and isDisconnected flips on disconnect', async () => {
            expect(client.isConnected).toBe(false);
            expect(client.isDisconnected).toBe(false);

            await client.connect({channelID: 'test-channel'});
            expect(client.isConnected).toBe(true);
            expect(client.isDisconnected).toBe(false);

            mockRoom.fire(RoomEvent.Disconnected);
            expect(client.isConnected).toBe(false);
            expect(client.isDisconnected).toBe(true);
        });
    });

    describe('disconnect', () => {
        it('on a connected room, delegates to room.disconnect() so the LiveKit event drives teardown', async () => {
            await client.connect({channelID: 'test-channel'});
            mockRoom.state = ConnectionState.Connected;

            const disconnectedListener = jest.fn();
            client.on(CALL_EVENT.DISCONNECTED, disconnectedListener);

            client.disconnect();
            expect(mockRoom.disconnect).toHaveBeenCalled();

            // Teardown is driven by the resulting RoomEvent.Disconnected, not synchronously here.
            mockRoom.fire(RoomEvent.Disconnected);
            expect(client.isDisconnected).toBe(true);
            expect(disconnectedListener).toHaveBeenCalled();
        });

        it('emits DISCONNECTING as soon as a disconnect starts, before DISCONNECTED', async () => {
            await client.connect({channelID: 'test-channel'});
            mockRoom.state = ConnectionState.Connected;

            const events: string[] = [];
            client.on(CALL_EVENT.DISCONNECTING, () => events.push(CALL_EVENT.DISCONNECTING));
            client.on(CALL_EVENT.DISCONNECTED, () => events.push(CALL_EVENT.DISCONNECTED));

            client.disconnect();
            expect(events).toEqual([CALL_EVENT.DISCONNECTING]);

            mockRoom.fire(RoomEvent.Disconnected);
            expect(events).toEqual([CALL_EVENT.DISCONNECTING, CALL_EVENT.DISCONNECTED]);
        });

        it('does not emit DISCONNECTING once already torn down', async () => {
            await client.connect({channelID: 'test-channel'});
            mockRoom.fire(RoomEvent.Disconnected);

            const disconnectingListener = jest.fn();
            client.on(CALL_EVENT.DISCONNECTING, disconnectingListener);

            await client.disconnect();

            expect(disconnectingListener).not.toHaveBeenCalled();
        });

        it('does not emit DISCONNECTING on a remote teardown', async () => {
            await client.connect({channelID: 'test-channel'});

            const disconnectingListener = jest.fn();
            client.on(CALL_EVENT.DISCONNECTING, disconnectingListener);

            mockRoom.fire(RoomEvent.Disconnected, DisconnectReason.ROOM_DELETED);

            expect(disconnectingListener).not.toHaveBeenCalled();
        });

        // Builds a publication whose track returns the given stats report, and seeds
        // a single poll sample into lastStats — the same path the interval drives.
        const seedStatsSample = async (channelID: string, ssrc: number, bytesSent: number) => {
            const report = new Map<string, any>([
                ['out-1', {id: 'out-1', type: 'outbound-rtp', ssrc, kind: 'audio', bytesSent}],
            ]);
            mockRoom.localParticipant.trackPublications = new Map([
                ['pub-0', {track: {
                    sid: 'mic',
                    source: 'microphone',
                    kind: 'audio',
                    mediaStream: {id: 's'},
                    mediaStreamTrack: {id: 'm', kind: 'audio', label: '', enabled: true, readyState: 'live'},
                    getRTCStatsReport: jest.fn().mockResolvedValue(report),
                }}],
            ]);
            client.channelID = channelID;
            await (client as any).pollStats();
        };

        it('flushes the last sampled stats on a clean (user-initiated) disconnect', async () => {
            await client.connect({channelID: 'clean'});
            mockRoom.state = ConnectionState.Connected;
            mockRoom.fire(RoomEvent.Connected);

            await seedStatsSample('clean', 99, 42);

            const storage = getPersistentStorage();
            storage.removeItem(STORAGE_CALLS_CLIENT_STATS_KEY);
            storage.removeItem(STORAGE_CALLS_CLIENT_LOGS_KEY);

            client.disconnect();
            expect(mockRoom.disconnect).toHaveBeenCalled();

            // Teardown (and the stats/log flush) is driven by the resulting room event.
            mockRoom.fire(RoomEvent.Disconnected);

            const stored = JSON.parse(storage.getItem(STORAGE_CALLS_CLIENT_STATS_KEY) || '{}');
            expect(stored.channelID).toBe('clean');
            expect(stored.rtcStats.ssrcStats[99].local.out).toMatchObject({bytesSent: 42});
            expect(storage.getItem(STORAGE_CALLS_CLIENT_LOGS_KEY)).toContain('--- Call Stats ---');
        });

        it('samples stats while connected and logs the last sample on remote teardown', async () => {
            await client.connect({channelID: 'remote-end'});
            mockRoom.fire(RoomEvent.Connected);

            // Polling is active while the call is connected.
            expect((client as any).statsPollTimer).not.toBeNull();

            await seedStatsSample('remote-end', 7, 123);

            const storage = getPersistentStorage();
            storage.removeItem(STORAGE_CALLS_CLIENT_STATS_KEY);
            storage.removeItem(STORAGE_CALLS_CLIENT_LOGS_KEY);

            // Remote teardown: Disconnected arrives without disconnect() being called,
            // so a fresh getStats() could no longer reach the (gone) peer connections.
            mockRoom.fire(RoomEvent.Disconnected);

            // Polling stopped, and the last sample was persisted + folded into the log buffer.
            expect((client as any).statsPollTimer).toBeNull();
            const stored = JSON.parse(storage.getItem(STORAGE_CALLS_CLIENT_STATS_KEY) || '{}');
            expect(stored.channelID).toBe('remote-end');
            expect(stored.rtcStats.ssrcStats[7].local.out).toMatchObject({bytesSent: 123});
            expect(storage.getItem(STORAGE_CALLS_CLIENT_LOGS_KEY)).toContain('--- Call Stats ---');
        });

        it('clears stale persisted stats when the call tears down before any sample', () => {
            const storage = getPersistentStorage();

            // Stats left over from an earlier call.
            storage.setItem(STORAGE_CALLS_CLIENT_STATS_KEY, JSON.stringify({channelID: 'old-call'}));

            // Disconnect before RoomEvent.Connected ever fired (failed/cancelled join):
            // polling never started, so lastStats is null and there is no fresh sample.
            mockRoom.fire(RoomEvent.Disconnected);

            // The stale entry is cleared rather than served by a later `/call stats`.
            expect(storage.getItem(STORAGE_CALLS_CLIENT_STATS_KEY)).toBeNull();
        });

        it('takes an immediate stats sample with ICE candidate pairs on connect', async () => {
            await client.connect({channelID: 'ice'});

            // A subscribed track present at connect time, whose report carries a
            // candidate pair — so the very first sample includes ICE stats.
            const report = new Map<string, any>([
                ['cp-1', {id: 'cp-1', type: 'candidate-pair', state: 'succeeded', nominated: true, localCandidateId: 'lc', remoteCandidateId: 'rc'}],
                ['lc', {id: 'lc', type: 'local-candidate', candidateType: 'host'}],
                ['rc', {id: 'rc', type: 'remote-candidate', candidateType: 'srflx'}],
            ]);
            mockRoom.localParticipant.trackPublications = new Map([
                ['pub-0', {track: {
                    sid: 'mic',
                    source: 'microphone',
                    kind: 'audio',
                    mediaStream: {id: 's'},
                    mediaStreamTrack: {id: 'm', kind: 'audio', label: '', enabled: true, readyState: 'live'},
                    getRTCStatsReport: jest.fn().mockResolvedValue(report),
                }}],
            ]);

            // handleConnected starts polling, which takes an immediate sample.
            mockRoom.fire(RoomEvent.Connected);

            // Let the immediate poll's microtasks settle — no timer advance needed.
            await new Promise((resolve) => setImmediate(resolve));

            expect((client as any).lastStats.rtcStats.iceStats.succeeded).toHaveLength(1);
            expect((client as any).lastStats.rtcStats.iceStats.succeeded[0]).toMatchObject({
                local: {candidateType: 'host'},
                remote: {candidateType: 'srflx'},
            });
        });

        it('samples stats when the local mic publishes (first track on the transport)', async () => {
            await client.connect({channelID: 'mic-publish'});
            client.channelID = 'mic-publish';

            const report = new Map<string, any>([
                ['out-1', {id: 'out-1', type: 'outbound-rtp', ssrc: 55, kind: 'audio', bytesSent: 9}],
            ]);
            mockRoom.localParticipant.trackPublications = new Map([
                ['pub-0', {track: {
                    sid: 'mic',
                    source: 'microphone',
                    kind: 'audio',
                    mediaStream: {id: 's'},
                    mediaStreamTrack: {id: 'm', kind: 'audio', label: '', enabled: true, readyState: 'live'},
                    getRTCStatsReport: jest.fn().mockResolvedValue(report),
                }}],
            ]);

            // Fire LocalTrackPublished for the mic, which should trigger an immediate sample.
            mockRoom.fire(
                RoomEvent.LocalTrackPublished,
                {source: Track.Source.Microphone, isMuted: false, trackSid: 'mic', kind: 'audio', mimeType: 'audio/opus', track: {mediaStreamTrack: {id: 'm'}}},
                mockRoom.localParticipant,
            );

            await new Promise((resolve) => setImmediate(resolve));

            expect((client as any).lastStats.rtcStats.ssrcStats[55].local.out).toMatchObject({bytesSent: 9});
        });

        it('calls room.removeAllListeners() on disconnect to stop post-call devicechange events', async () => {
            await client.connect({channelID: 'test-channel'});
            mockRoom.state = ConnectionState.Connected;

            client.disconnect();
            mockRoom.fire(RoomEvent.Disconnected);

            expect(mockRoom.removeAllListeners).toHaveBeenCalled();
        });

        test('emits DISCONNECTED while the room is still set, so listeners can read getSessionID()', async () => {
            // index.tsx's DISCONNECTED listener calls getSessionID() to dispatch leaveUser for the
            // local session. getSessionID() reads this.room, so releasing the room before the emit
            // makes it return null and silently drops that dispatch.
            await client.connect({channelID: 'test-channel'});
            mockRoom.state = ConnectionState.Connected;

            const sessionIDAtEmit = jest.fn();
            client.on(CALL_EVENT.DISCONNECTED, () => sessionIDAtEmit(client.getSessionID()));

            client.disconnect();
            mockRoom.fire(RoomEvent.Disconnected);

            expect(sessionIDAtEmit).toHaveBeenCalledWith('me-session');
        });

        it('before the room connects, tears down directly (livekit room.disconnect would not emit)', () => {
            // The room sits in its initial Disconnected state for the whole pre-connect window;
            // livekit room.disconnect() is a silent no-op there, so disconnect() must drive
            // teardown itself or the call is left stuck on "Connecting…" (MM-69034).
            mockRoom.state = ConnectionState.Disconnected;

            const disconnectedListener = jest.fn();
            client.on(CALL_EVENT.DISCONNECTED, disconnectedListener);

            expect(client.isDisconnected).toBe(false);
            client.disconnect();

            expect(mockRoom.disconnect).not.toHaveBeenCalled();
            expect(client.isDisconnected).toBe(true);
            expect(disconnectedListener).toHaveBeenCalled();
        });

        // A new call starts only once the previous one has torn down (Switch call).
        test('resolves only after DISCONNECTED', async () => {
            await client.connect({channelID: 'test-channel'});
            mockRoom.state = ConnectionState.Connected;

            const order: string[] = [];
            client.on(CALL_EVENT.DISCONNECTED, () => order.push('disconnected'));

            const disconnected = client.disconnect().then(() => order.push('resolved'));
            await new Promise((resolve) => setTimeout(resolve, 0));
            expect(order).toEqual([]);

            mockRoom.fire(RoomEvent.Disconnected);
            await disconnected;
            expect(order).toEqual(['disconnected', 'resolved']);
        });

        test('a second disconnect during teardown waits for the first without leaving again', async () => {
            await client.connect({channelID: 'test-channel'});
            mockRoom.state = ConnectionState.Connected;

            const disconnectingListener = jest.fn();
            const disconnectedListener = jest.fn();
            client.on(CALL_EVENT.DISCONNECTING, disconnectingListener);
            client.on(CALL_EVENT.DISCONNECTED, disconnectedListener);

            const first = client.disconnect();
            const second = client.disconnect();

            expect(second).toBe(first);
            expect(disconnectingListener).toHaveBeenCalledTimes(1);
            expect(mockRoom.disconnect).toHaveBeenCalledTimes(1);

            mockRoom.fire(RoomEvent.Disconnected);
            await expect(second).resolves.toBeUndefined();
            expect(disconnectedListener).toHaveBeenCalledTimes(1);
        });

        test('finishes leaving and stops the local tracks when LiveKit fails to disconnect', async () => {
            await client.connect({channelID: 'test-channel'});
            mockRoom.state = ConnectionState.Connected;

            const mic = {stop: jest.fn()};
            const camera = {stop: jest.fn()};
            mockRoom.localParticipant.trackPublications = new Map([
                ['mic-sid', {track: mic}],
                ['camera-sid', {track: camera}],
                ['unpublished-sid', {track: undefined}],
            ]);
            mockRoom.disconnect.mockRejectedValueOnce(new Error('could not close the connection'));

            const errorListener = jest.fn();
            const disconnectedListener = jest.fn();
            client.on(CALL_EVENT.ERROR, errorListener);
            client.on(CALL_EVENT.DISCONNECTED, disconnectedListener);

            await expect(client.disconnect()).resolves.toBeUndefined();
            expect(mic.stop).toHaveBeenCalled();
            expect(camera.stop).toHaveBeenCalled();
            expect(disconnectedListener).toHaveBeenCalledWith(DisconnectReason.CLIENT_INITIATED);
            expect(client.isDisconnected).toBe(true);
            expect(errorListener).not.toHaveBeenCalled();
        });

        test('does not tear down twice when LiveKit disconnects and then rejects', async () => {
            await client.connect({channelID: 'test-channel'});
            mockRoom.state = ConnectionState.Connected;

            const mic = {stop: jest.fn()};
            mockRoom.localParticipant.trackPublications = new Map([['mic-sid', {track: mic}]]);

            let rejectDisconnect: (e: Error) => void = () => {};
            mockRoom.disconnect.mockReturnValueOnce(new Promise((_, reject) => {
                rejectDisconnect = reject;
            }));

            const disconnectedListener = jest.fn();
            client.on(CALL_EVENT.DISCONNECTED, disconnectedListener);

            const disconnected = client.disconnect();
            mockRoom.fire(RoomEvent.Disconnected);
            rejectDisconnect(new Error('could not close the connection'));
            await disconnected;
            await new Promise((resolve) => setTimeout(resolve, 0));

            expect(disconnectedListener).toHaveBeenCalledTimes(1);
            expect(mic.stop).not.toHaveBeenCalled();
        });

        describe('leaving while Connecting', () => {
            test('ends quietly when the join request fails after the Leave', async () => {
                mockRoom.state = ConnectionState.Disconnected;

                // Hold the join request open so the user can leave while still Connecting.
                let rejectSession: (e: Error) => void = () => {};
                (RestClient.fetch as jest.Mock).mockImplementationOnce(
                    () => new Promise((_resolve, reject) => {
                        rejectSession = reject;
                    }),
                );

                const errorListener = jest.fn();
                client.on(CALL_EVENT.ERROR, errorListener);

                const connectPromise = client.connect({channelID: 'test-channel'});

                // The user leaves before the room connected → direct teardown.
                client.disconnect();

                rejectSession(new Error('request aborted'));

                await expect(connectPromise).resolves.toBeUndefined();
                expect(errorListener).not.toHaveBeenCalled();
                expect(client.isDisconnected).toBe(true);
            });

            test('ends quietly, without the call state, when the join request succeeds after the Leave', async () => {
                mockRoom.state = ConnectionState.Disconnected;

                let resolveSession: (response: unknown) => void = () => {};
                (RestClient.fetch as jest.Mock).mockImplementationOnce(
                    () => new Promise((resolve) => {
                        resolveSession = resolve;
                    }),
                );

                const callStateListener = jest.fn();
                const errorListener = jest.fn();
                client.on(CALL_EVENT.CALL_STATE, callStateListener);
                client.on(CALL_EVENT.ERROR, errorListener);

                const connectPromise = client.connect({channelID: 'test-channel'});
                client.disconnect();
                resolveSession({...sessionResponse});

                await expect(connectPromise).resolves.toBeUndefined();
                expect(callStateListener).not.toHaveBeenCalled();
                expect(errorListener).not.toHaveBeenCalled();
                expect(mockRoom.prepareConnection).not.toHaveBeenCalled();
                expect(mockRoom.connect).not.toHaveBeenCalled();
            });

            test('stops before connecting the room when the Leave comes during prepareConnection', async () => {
                mockRoom.state = ConnectionState.Disconnected;
                mockRoom.prepareConnection.mockImplementationOnce(async () => {
                    client.disconnect();
                });

                const errorListener = jest.fn();
                client.on(CALL_EVENT.ERROR, errorListener);

                await expect(client.connect({channelID: 'test-channel'})).resolves.toBeUndefined();
                expect(mockRoom.connect).not.toHaveBeenCalled();
                expect(errorListener).not.toHaveBeenCalled();
                expect(client.isDisconnected).toBe(true);
            });

            test('ends quietly when the Leave cancels room.connect', async () => {
                // LiveKit rejects the pending connect as cancelled and then reports the room disconnected.
                mockRoom.connect.mockImplementationOnce(async () => {
                    mockRoom.state = ConnectionState.Connecting;
                    client.disconnect();
                    throw new Error('Client initiated disconnect');
                });
                mockRoom.disconnect.mockImplementationOnce(async () => {
                    mockRoom.fire(RoomEvent.Disconnected, DisconnectReason.CLIENT_INITIATED);
                });

                const errorListener = jest.fn();
                const disconnectedListener = jest.fn();
                client.on(CALL_EVENT.ERROR, errorListener);
                client.on(CALL_EVENT.DISCONNECTED, disconnectedListener);

                await expect(client.connect({channelID: 'test-channel'})).resolves.toBeUndefined();
                expect(mockRoom.disconnect).toHaveBeenCalledTimes(1);
                expect(disconnectedListener).toHaveBeenCalledTimes(1);
                expect(disconnectedListener).toHaveBeenCalledWith(DisconnectReason.CLIENT_INITIATED);
                expect(errorListener).not.toHaveBeenCalled();
            });
        });
    });

    describe('Connected event', () => {
        it('exposes isConnected === true to CONNECTED subscribers even when Connected fires mid-connect', async () => {
            // Real LiveKit emits RoomEvent.Connected synchronously inside room.connect(),
            // before that promise resolves and before connect() can flip this.connected.
            // Reproduce that ordering by firing it from within the mocked connect(): a
            // CONNECTED subscriber must still observe isConnected === true.
            let observedIsConnected: boolean | undefined;
            client.on(CALL_EVENT.CONNECTED, () => {
                observedIsConnected = client.isConnected;
            });

            mockRoom.connect.mockImplementationOnce(async () => {
                mockRoom.fire(RoomEvent.Connected);
                return null;
            });

            await client.connect({channelID: 'test-channel'});

            expect(observedIsConnected).toBe(true);
        });

        it('treats absent mic publication as muted', async () => {
            mockRoom.localParticipant.getTrackPublication.mockReturnValue(null);
            const muteListener = jest.fn();
            client.on(CALL_EVENT.MUTE, muteListener);

            await client.connect({channelID: 'test-channel'});
            mockRoom.fire(RoomEvent.Connected);

            // session_id and user_id are parsed out of participant.identity ("userID___sessionID").
            expect(muteListener).toHaveBeenCalledWith('me-session', 'me-id');
        });

        it('seeds USER_JOINED + MUTE for each remote participant in the room', async () => {
            mockRoom.localParticipant.getTrackPublication.mockReturnValue({isMuted: false});
            mockRoom.remoteParticipants.set('r1', {
                sid: 'r1-sid',
                identity: 'remote-1___r1-session',
                getTrackPublication: jest.fn(() => ({isMuted: true, isDesired: true, setSubscribed: jest.fn()})),
            });
            mockRoom.remoteParticipants.set('r2', {
                sid: 'r2-sid',
                identity: 'remote-2___r2-session',
                getTrackPublication: jest.fn(() => ({isMuted: false, isDesired: true, setSubscribed: jest.fn()})),
            });

            const userJoinedListener = jest.fn();
            const muteListener = jest.fn();
            const unmuteListener = jest.fn();
            client.on(CALL_EVENT.USER_JOINED, userJoinedListener);
            client.on(CALL_EVENT.MUTE, muteListener);
            client.on(CALL_EVENT.UNMUTE, unmuteListener);

            await client.connect({channelID: 'test-channel'});
            mockRoom.fire(RoomEvent.Connected);

            expect(userJoinedListener).toHaveBeenCalledWith('r1-session', 'remote-1', true);
            expect(muteListener).toHaveBeenCalledWith('r1-session', 'remote-1');
            expect(userJoinedListener).toHaveBeenCalledWith('r2-session', 'remote-2', true);
            expect(unmuteListener).toHaveBeenCalledWith('r2-session', 'remote-2');
        });
    });

    describe('camera subscriptions', () => {
        // Like LiveKit's, the publication reads as unsubscribed as soon as it's no longer wanted.
        const makeCameraPub = (videoTrack: unknown = null) => ({
            source: Track.Source.Camera,
            isMuted: false,
            isDesired: true,
            isSubscribed: Boolean(videoTrack),
            videoTrack,
            setSubscribed: jest.fn(function setSubscribed(this: {isDesired: boolean; isSubscribed: boolean; videoTrack: unknown}, wanted: boolean) {
                this.isDesired = wanted;
                this.isSubscribed = wanted && Boolean(this.videoTrack);
            }),
        });

        const makeRemote = (sessionID: string, cameraPub?: ReturnType<typeof makeCameraPub>) => ({
            sid: `${sessionID}-sid`,
            identity: `user-${sessionID}___${sessionID}`,
            kind: ParticipantKind.STANDARD,
            attributes: {},
            getTrackPublication: jest.fn((source: Track.Source) => (source === Track.Source.Camera ? cameraPub : undefined)),
        });

        test('unsubscribes a remote camera nobody watches when it is published', async () => {
            await client.connect({channelID: 'test-channel', isNonDMChannel: true});
            const pub = makeCameraPub();

            mockRoom.fire(RoomEvent.TrackPublished, pub, makeRemote('p1', pub));

            expect(pub.setSubscribed).toHaveBeenCalledWith(false);
        });

        test('subscribes when a tile starts watching and unsubscribes after the last watcher releases', async () => {
            await client.connect({channelID: 'test-channel', isNonDMChannel: true});
            const pub = makeCameraPub();
            mockRoom.remoteParticipants.set('p1', makeRemote('p1', pub));
            mockRoom.fire(RoomEvent.TrackPublished, pub, mockRoom.remoteParticipants.get('p1'));
            pub.setSubscribed.mockClear();

            const releaseWidget = client.watchCamera('p1');
            const releasePopout = client.watchCamera('p1');
            expect(pub.setSubscribed).toHaveBeenCalledWith(true);

            pub.setSubscribed.mockClear();
            releaseWidget();
            expect(pub.setSubscribed).not.toHaveBeenCalled();

            releasePopout();
            expect(pub.setSubscribed).toHaveBeenCalledWith(false);

            pub.setSubscribed.mockClear();
            releasePopout();
            releaseWidget();
            client.watchCamera('p1');
            expect(pub.setSubscribed).toHaveBeenCalledTimes(1);
            expect(pub.setSubscribed).toHaveBeenCalledWith(true);
        });

        test('subscribes a camera published after the watch started', async () => {
            await client.connect({channelID: 'test-channel', isNonDMChannel: true});
            client.watchCamera('p1');

            const pub = makeCameraPub();
            pub.isDesired = false;
            const remote = makeRemote('p1', pub);
            mockRoom.remoteParticipants.set('p1', remote);
            mockRoom.fire(RoomEvent.TrackPublished, pub, remote);

            expect(pub.setSubscribed).toHaveBeenCalledWith(true);
        });

        test('applies camera subscriptions for everyone already in the room on connect and after a reconnect', async () => {
            const watched = makeCameraPub();
            const unwatched = makeCameraPub();
            mockRoom.remoteParticipants.set('p1', makeRemote('p1', watched));
            mockRoom.remoteParticipants.set('p2', makeRemote('p2', unwatched));

            await client.connect({channelID: 'test-channel', isNonDMChannel: true});
            client.watchCamera('p1');
            mockRoom.fire(RoomEvent.Connected);
            expect(unwatched.setSubscribed).toHaveBeenCalledWith(false);

            // LiveKit restores what it had before the reconnect, not what the tiles want now.
            watched.isDesired = false;
            unwatched.isDesired = true;
            watched.setSubscribed.mockClear();
            unwatched.setSubscribed.mockClear();
            mockRoom.fire(RoomEvent.Reconnected);

            expect(watched.setSubscribed).toHaveBeenCalledWith(true);
            expect(unwatched.setSubscribed).toHaveBeenCalledWith(false);
        });

        test('leaves microphone and screen share publications alone', async () => {
            await client.connect({channelID: 'test-channel', isNonDMChannel: true});
            const mic = {source: Track.Source.Microphone, isMuted: false, isDesired: true, setSubscribed: jest.fn()};
            const share = {source: Track.Source.ScreenShare, isMuted: false, isDesired: true, setSubscribed: jest.fn()};

            mockRoom.fire(RoomEvent.TrackPublished, mic, makeRemote('p1'));
            mockRoom.fire(RoomEvent.TrackPublished, share, makeRemote('p1'));

            expect(mic.setSubscribed).not.toHaveBeenCalled();
            expect(share.setSubscribed).not.toHaveBeenCalled();
        });

        test('watching my own session changes no subscription', async () => {
            await client.connect({channelID: 'test-channel', isNonDMChannel: true});
            const pub = makeCameraPub();
            mockRoom.localParticipant.getTrackPublication.mockImplementation((source: Track.Source) => (source === Track.Source.Camera ? pub : undefined));

            const release = client.watchCamera('me-session');
            release();

            expect(pub.setSubscribed).not.toHaveBeenCalled();
        });

        test('leaves DM camera subscriptions to LiveKit', async () => {
            await client.connect({channelID: 'test-channel'});
            const pub = makeCameraPub();
            mockRoom.remoteParticipants.set('p1', makeRemote('p1', pub));

            mockRoom.fire(RoomEvent.TrackPublished, pub, mockRoom.remoteParticipants.get('p1'));
            const release = client.watchCamera('p1');
            release();
            mockRoom.fire(RoomEvent.Connected);
            mockRoom.fire(RoomEvent.Reconnected);

            expect(pub.setSubscribed).not.toHaveBeenCalled();
        });

        test('tells each watcher only about its own session, until released', async () => {
            await client.connect({channelID: 'test-channel', isNonDMChannel: true});
            const pub = makeCameraPub({sid: 'remote-camera', source: Track.Source.Camera});
            const remote = makeRemote('p1', pub);
            mockRoom.remoteParticipants.set('p1', remote);
            const onP1 = jest.fn();
            const onP2 = jest.fn();
            const release = client.watchCamera('p1', onP1);
            client.watchCamera('p2', onP2);
            onP1.mockClear();

            mockRoom.fire(RoomEvent.TrackSubscribed, pub.videoTrack, pub, remote);
            expect(onP1).toHaveBeenCalledTimes(1);
            expect(client.getCameraTrack('p1').state).toBe(CameraState.Ready);
            expect(onP2).not.toHaveBeenCalled();

            release();
            onP1.mockClear();
            mockRoom.fire(RoomEvent.TrackMuted, pub, remote);
            expect(onP1).not.toHaveBeenCalled();
        });

        test('a failing camera watcher does not stop the others', async () => {
            await client.connect({channelID: 'test-channel', isNonDMChannel: true});
            const pub = makeCameraPub({sid: 'remote-camera', source: Track.Source.Camera});
            const remote = makeRemote('p1', pub);
            mockRoom.remoteParticipants.set('p1', remote);
            client.watchCamera('p1', () => {
                throw new TypeError("Cannot read properties of null (reading 'getItem')");
            });
            const onChange = jest.fn();
            client.watchCamera('p1', onChange);
            onChange.mockClear();

            mockRoom.fire(RoomEvent.TrackSubscribed, pub.videoTrack, pub, remote);

            expect(onChange).toHaveBeenCalledTimes(1);
        });

        test('reports the camera state again after changing its subscription', async () => {
            await client.connect({channelID: 'test-channel', isNonDMChannel: true});
            const cameraChanged = jest.fn();
            client.on(CALL_EVENT.CAMERA_CHANGED, cameraChanged);
            const pub = makeCameraPub({sid: 'remote-camera', source: Track.Source.Camera});
            const remote = makeRemote('p1', pub);
            mockRoom.remoteParticipants.set('p1', remote);

            const release = client.watchCamera('p1');
            mockRoom.fire(RoomEvent.TrackSubscribed, pub.videoTrack, pub, remote);
            expect(cameraChanged).toHaveBeenLastCalledWith('p1', 'user-p1', CameraState.Ready);

            release();
            expect(cameraChanged).toHaveBeenLastCalledWith('p1', 'user-p1', CameraState.Loading);

            client.watchCamera('p1');
            expect(cameraChanged).toHaveBeenLastCalledWith('p1', 'user-p1', CameraState.Ready);
        });
    });

    describe('TrackMuted / TrackUnmuted', () => {
        it('emits MUTE with (session_id, user_id) parsed from identity when mic track is muted', async () => {
            await client.connect({channelID: 'test-channel'});
            const muteListener = jest.fn();
            client.on(CALL_EVENT.MUTE, muteListener);

            mockRoom.fire(
                RoomEvent.TrackMuted,
                {source: Track.Source.Microphone},
                {sid: 'p1-sid', identity: 'user1___p1-session'},
            );

            expect(muteListener).toHaveBeenCalledWith('p1-session', 'user1');
        });

        it('emits UNMUTE with (session_id, user_id) parsed from identity when mic track is unmuted', async () => {
            await client.connect({channelID: 'test-channel'});
            const unmuteListener = jest.fn();
            client.on(CALL_EVENT.UNMUTE, unmuteListener);

            mockRoom.fire(
                RoomEvent.TrackUnmuted,
                {source: Track.Source.Microphone},
                {sid: 'p1-sid', identity: 'user1___p1-session'},
            );

            expect(unmuteListener).toHaveBeenCalledWith('p1-session', 'user1');
        });

        it('does not emit when a non-microphone track is muted', async () => {
            await client.connect({channelID: 'test-channel'});
            const muteListener = jest.fn();
            client.on(CALL_EVENT.MUTE, muteListener);

            mockRoom.fire(
                RoomEvent.TrackMuted,
                {source: Track.Source.ScreenShare},
                {sid: 'p1-sid', identity: 'user1___p1-session'},
            );

            expect(muteListener).not.toHaveBeenCalled();
        });
    });

    describe('lower hand on unmute', () => {
        const DELAY = LOWER_HAND_ON_UNMUTE_DELAY_MS;
        const micPub = {source: Track.Source.Microphone};

        beforeEach(() => {
            jest.useFakeTimers();
            window.localStorage.setItem(STORAGE_CALLS_LOWER_HAND_ON_UNMUTE, 'on');
        });

        afterEach(() => {
            jest.useRealTimers();
            window.localStorage.removeItem(STORAGE_CALLS_LOWER_HAND_ON_UNMUTE);
        });

        const raiseOwnHand = () => {
            mockRoom.localParticipant.attributes = {raised_hand: String(Date.now())};
        };

        it('lowers the hand after the local participant stays unmuted', async () => {
            await client.connect({channelID: 'test-channel'});
            raiseOwnHand();

            mockRoom.fire(RoomEvent.TrackUnmuted, micPub, mockRoom.localParticipant);
            jest.advanceTimersByTime(DELAY - 1);
            expect(mockRoom.localParticipant.setAttributes).not.toHaveBeenCalled();

            jest.advanceTimersByTime(1);
            expect(mockRoom.localParticipant.setAttributes).toHaveBeenCalledWith({raised_hand: ''});
        });

        it('does not arm for a remote participant unmuting', async () => {
            await client.connect({channelID: 'test-channel'});
            raiseOwnHand();

            mockRoom.fire(RoomEvent.TrackUnmuted, micPub, {sid: 'p1-sid', identity: 'user1___p1-session'});
            jest.advanceTimersByTime(DELAY * 2);
            expect(mockRoom.localParticipant.setAttributes).not.toHaveBeenCalled();
        });

        it('does not arm from the synthetic UNMUTE emitted by reSyncMuteAndHandState', async () => {
            await client.connect({channelID: 'test-channel'});
            mockRoom.localParticipant.getTrackPublication.mockReturnValue({isMuted: false});
            raiseOwnHand();

            client.reSyncMuteAndHandState();
            jest.advanceTimersByTime(DELAY * 2);
            expect(mockRoom.localParticipant.setAttributes).not.toHaveBeenCalled();
        });

        it('cancels when the local participant mutes during the delay', async () => {
            await client.connect({channelID: 'test-channel'});
            raiseOwnHand();

            mockRoom.fire(RoomEvent.TrackUnmuted, micPub, mockRoom.localParticipant);
            jest.advanceTimersByTime(DELAY - 1);
            mockRoom.fire(RoomEvent.TrackMuted, micPub, mockRoom.localParticipant);
            jest.advanceTimersByTime(DELAY * 2);
            expect(mockRoom.localParticipant.setAttributes).not.toHaveBeenCalled();
        });

        it('cancels on disconnect', async () => {
            await client.connect({channelID: 'test-channel'});
            raiseOwnHand();

            mockRoom.fire(RoomEvent.TrackUnmuted, micPub, mockRoom.localParticipant);
            mockRoom.fire(RoomEvent.Disconnected);
            jest.advanceTimersByTime(DELAY * 2);
            expect(mockRoom.localParticipant.setAttributes).not.toHaveBeenCalled();
        });

        it('does not lower the hand when the setting is disabled during the delay', async () => {
            await client.connect({channelID: 'test-channel'});
            raiseOwnHand();

            mockRoom.fire(RoomEvent.TrackUnmuted, micPub, mockRoom.localParticipant);
            window.localStorage.setItem(STORAGE_CALLS_LOWER_HAND_ON_UNMUTE, 'off');
            jest.advanceTimersByTime(DELAY * 2);
            expect(mockRoom.localParticipant.setAttributes).not.toHaveBeenCalled();
        });

        it('does nothing when the hand is not raised at unmute time', async () => {
            await client.connect({channelID: 'test-channel'});

            mockRoom.fire(RoomEvent.TrackUnmuted, micPub, mockRoom.localParticipant);
            jest.advanceTimersByTime(DELAY * 2);
            expect(mockRoom.localParticipant.setAttributes).not.toHaveBeenCalled();
        });

        it('cancels when the hand is lowered manually during the delay', async () => {
            await client.connect({channelID: 'test-channel'});
            raiseOwnHand();

            mockRoom.fire(RoomEvent.TrackUnmuted, micPub, mockRoom.localParticipant);
            jest.advanceTimersByTime(DELAY - 1);

            // The user lowers the hand themselves; LiveKit reports the attribute change.
            mockRoom.localParticipant.attributes = {raised_hand: ''};
            mockRoom.fire(RoomEvent.ParticipantAttributesChanged, {raised_hand: ''}, mockRoom.localParticipant);

            mockRoom.localParticipant.setAttributes.mockClear();
            jest.advanceTimersByTime(DELAY * 2);
            expect(mockRoom.localParticipant.setAttributes).not.toHaveBeenCalled();
        });

        it('does not lower a hand that was lowered and raised again during the delay', async () => {
            await client.connect({channelID: 'test-channel'});
            raiseOwnHand();

            mockRoom.fire(RoomEvent.TrackUnmuted, micPub, mockRoom.localParticipant);
            jest.advanceTimersByTime(DELAY - 1);

            mockRoom.localParticipant.attributes = {raised_hand: ''};
            mockRoom.fire(RoomEvent.ParticipantAttributesChanged, {raised_hand: ''}, mockRoom.localParticipant);
            jest.advanceTimersByTime(1000);
            raiseOwnHand();
            mockRoom.fire(RoomEvent.ParticipantAttributesChanged, {raised_hand: '1'}, mockRoom.localParticipant);

            mockRoom.localParticipant.setAttributes.mockClear();
            jest.advanceTimersByTime(DELAY * 2);
            expect(mockRoom.localParticipant.setAttributes).not.toHaveBeenCalled();
        });
    });

    describe('TrackPublished / TrackUnpublished (remote)', () => {
        it('emits MUTE for a freshly-published muted mic publication', async () => {
            await client.connect({channelID: 'test-channel'});
            const muteListener = jest.fn();
            client.on(CALL_EVENT.MUTE, muteListener);

            mockRoom.fire(
                RoomEvent.TrackPublished,
                {source: Track.Source.Microphone, isMuted: true},
                {sid: 'p1-sid', identity: 'user1___p1-session'},
            );

            expect(muteListener).toHaveBeenCalledWith('p1-session', 'user1');
        });

        it('emits UNMUTE for a freshly-published unmuted mic publication (covers first-unmute)', async () => {
            await client.connect({channelID: 'test-channel'});
            const unmuteListener = jest.fn();
            client.on(CALL_EVENT.UNMUTE, unmuteListener);

            mockRoom.fire(
                RoomEvent.TrackPublished,
                {source: Track.Source.Microphone, isMuted: false},
                {sid: 'p1-sid', identity: 'user1___p1-session'},
            );

            expect(unmuteListener).toHaveBeenCalledWith('p1-session', 'user1');
        });

        it('emits MUTE when a remote unpublishes (no track == muted)', async () => {
            await client.connect({channelID: 'test-channel'});
            const muteListener = jest.fn();
            client.on(CALL_EVENT.MUTE, muteListener);

            mockRoom.fire(
                RoomEvent.TrackUnpublished,
                {source: Track.Source.Microphone},
                {sid: 'p1-sid', identity: 'user1___p1-session'},
            );

            expect(muteListener).toHaveBeenCalledWith('p1-session', 'user1');
        });
    });

    describe('LocalTrackPublished / LocalTrackUnpublished', () => {
        it('emits UNMUTE when local mic is published unmuted', async () => {
            await client.connect({channelID: 'test-channel'});
            const unmuteListener = jest.fn();
            client.on(CALL_EVENT.UNMUTE, unmuteListener);

            const mediaStreamTrack = {} as MediaStreamTrack;
            mockRoom.fire(
                RoomEvent.LocalTrackPublished,
                {
                    source: Track.Source.Microphone,
                    isMuted: false,
                    track: {mediaStreamTrack},
                },
                mockRoom.localParticipant,
            );

            // session_id and user_id are parsed out of participant.identity ("userID___sessionID").
            expect(unmuteListener).toHaveBeenCalledWith('me-session', 'me-id');
        });

        it('emits MUTE on local unpublish', async () => {
            await client.connect({channelID: 'test-channel'});
            const muteListener = jest.fn();
            client.on(CALL_EVENT.MUTE, muteListener);

            mockRoom.fire(
                RoomEvent.LocalTrackUnpublished,
                {source: Track.Source.Microphone},
                mockRoom.localParticipant,
            );

            // session_id and user_id are parsed out of participant.identity ("userID___sessionID").
            expect(muteListener).toHaveBeenCalledWith('me-session', 'me-id');
        });

        it('does nothing for non-microphone local tracks', async () => {
            await client.connect({channelID: 'test-channel'});
            const muteListener = jest.fn();
            const unmuteListener = jest.fn();
            client.on(CALL_EVENT.MUTE, muteListener);
            client.on(CALL_EVENT.UNMUTE, unmuteListener);

            mockRoom.fire(
                RoomEvent.LocalTrackPublished,
                {source: Track.Source.ScreenShare},
                mockRoom.localParticipant,
            );

            expect(muteListener).not.toHaveBeenCalled();
            expect(unmuteListener).not.toHaveBeenCalled();
        });
    });

    describe('remote audio playback', () => {
        const participant = {sid: 'p1-sid', identity: 'user1___p1-session', getTrackPublication: () => null};

        afterEach(() => {
            document.body.innerHTML = '';
        });

        function setPlaybackState(element: HTMLMediaElement, state: {paused: boolean; currentTime: number}) {
            Object.defineProperty(element, 'paused', {get: () => state.paused, configurable: true});
            Object.defineProperty(element, 'currentTime', {get: () => state.currentTime, configurable: true});
        }

        it.each([
            Track.Source.Microphone,
            Track.Source.ScreenShareAudio,
        ])('attaches %s tracks through LiveKit and adds a hidden element to the page', async (source) => {
            await client.connect({channelID: 'test-channel'});
            const track = makeRemoteAudioTrack(source, 'track-1');

            mockRoom.fire(RoomEvent.TrackSubscribed, track, {}, participant);

            expect(track.attach).toHaveBeenCalledTimes(1);
            expect(document.body.contains(track.element)).toBe(true);
            expect(track.element.getAttribute('data-testid')).toBe('track-1');
            expect(track.element.style.display).toBe('none');
        });

        it('does not attach video tracks', async () => {
            await client.connect({channelID: 'test-channel'});
            const attach = jest.fn();

            mockRoom.fire(RoomEvent.TrackSubscribed, {source: Track.Source.ScreenShare, mediaStreamTrack: {}, attach}, {}, participant);

            expect(attach).not.toHaveBeenCalled();
        });

        it('attaches a track only once if it is subscribed twice', async () => {
            await client.connect({channelID: 'test-channel'});
            const track = makeRemoteAudioTrack(Track.Source.Microphone);

            mockRoom.fire(RoomEvent.TrackSubscribed, track, {}, participant);
            mockRoom.fire(RoomEvent.TrackSubscribed, track, {}, participant);

            expect(track.attach).toHaveBeenCalledTimes(1);
        });

        it('detaches and removes the element when the track is unsubscribed', async () => {
            await client.connect({channelID: 'test-channel'});
            const track = makeRemoteAudioTrack(Track.Source.ScreenShareAudio);
            mockRoom.fire(RoomEvent.TrackSubscribed, track, {}, participant);

            mockRoom.fire(RoomEvent.TrackUnsubscribed, track, {}, participant);

            expect(track.detach).toHaveBeenCalledWith(track.element);
            expect(track.off).toHaveBeenCalledTimes(2);
            expect(document.body.contains(track.element)).toBe(false);
        });

        it('removes every element when the room disconnects', async () => {
            await client.connect({channelID: 'test-channel'});
            const mic = makeRemoteAudioTrack(Track.Source.Microphone, 'mic');
            const screenAudio = makeRemoteAudioTrack(Track.Source.ScreenShareAudio, 'screen-audio');
            mockRoom.fire(RoomEvent.TrackSubscribed, mic, {}, participant);
            mockRoom.fire(RoomEvent.TrackSubscribed, screenAudio, {}, participant);

            mockRoom.fire(RoomEvent.Disconnected, DisconnectReason.CLIENT_INITIATED);

            expect(document.body.contains(mic.element)).toBe(false);
            expect(document.body.contains(screenAudio.element)).toBe(false);
        });

        it('logs the error name when LiveKit reports a playback failure', async () => {
            await client.connect({channelID: 'test-channel'});
            const track = makeRemoteAudioTrack(Track.Source.ScreenShareAudio);
            mockRoom.fire(RoomEvent.TrackSubscribed, track, {}, participant);
            const warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => {});

            const err = new Error('play() failed');
            err.name = 'NotAllowedError';
            track.fire(TrackEvent.AudioPlaybackFailed, err);

            expect(warnSpy).toHaveBeenCalledWith(
                expect.any(String),
                'CallClient: remote audio playback failed',
                expect.objectContaining({error: 'NotAllowedError', source: Track.Source.ScreenShareAudio}),
            );

            warnSpy.mockRestore();
        });

        it('emits REMOTE_AUDIO_PLAYBACK_BLOCKED and REMOTE_AUDIO_PLAYBACK_UNBLOCKED as the room playback status changes', async () => {
            await client.connect({channelID: 'test-channel'});
            const blockedListener = jest.fn();
            const unblockedListener = jest.fn();
            client.on(CALL_EVENT.REMOTE_AUDIO_PLAYBACK_BLOCKED, blockedListener);
            client.on(CALL_EVENT.REMOTE_AUDIO_PLAYBACK_UNBLOCKED, unblockedListener);

            mockRoom.fire(RoomEvent.AudioPlaybackStatusChanged, false);
            expect(blockedListener).toHaveBeenCalledTimes(1);
            expect(unblockedListener).not.toHaveBeenCalled();

            mockRoom.fire(RoomEvent.AudioPlaybackStatusChanged, true);
            expect(unblockedListener).toHaveBeenCalledTimes(1);
            expect(blockedListener).toHaveBeenCalledTimes(1);
        });

        it('reads canPlaybackAudio from the room', async () => {
            await client.connect({channelID: 'test-channel'});
            mockRoom.canPlaybackAudio = false;

            expect(client.canPlaybackAudio).toBe(false);
        });

        it('startAudio calls room.startAudio and logs a failure instead of throwing', async () => {
            await client.connect({channelID: 'test-channel'});
            const errorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});

            await client.startAudio();
            expect(mockRoom.startAudio).toHaveBeenCalledTimes(1);

            mockRoom.startAudio.mockRejectedValueOnce(new Error('still blocked'));
            await expect(client.startAudio()).resolves.toBeUndefined();
            expect(errorSpy).toHaveBeenCalledWith(expect.any(String), 'CallClient: starting audio playback failed', expect.any(Error));

            errorSpy.mockRestore();
        });

        describe('playback watchdog', () => {
            function check() {
                (client as unknown as {pollRemoteAudioPlayback(): void}).pollRemoteAudioPlayback();
            }

            it('warns once and retries play() when an element is paused', async () => {
                await client.connect({channelID: 'test-channel'});
                const track = makeRemoteAudioTrack(Track.Source.ScreenShareAudio);
                mockRoom.fire(RoomEvent.TrackSubscribed, track, {}, participant);
                setPlaybackState(track.element, {paused: true, currentTime: 0});
                const play = jest.fn().mockResolvedValue(undefined);
                track.element.play = play;
                const warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => {});

                check();
                check();

                expect(play).toHaveBeenCalledTimes(1);
                const stuckWarnings = warnSpy.mock.calls.filter((args) => args[1] === 'CallClient: remote audio element is not playing, retrying play()');
                expect(stuckWarnings).toHaveLength(1);
                expect(stuckWarnings[0][2]).toEqual(expect.objectContaining({paused: true, source: Track.Source.ScreenShareAudio}));

                warnSpy.mockRestore();
            });

            it('warns when currentTime stops moving even though the element is not paused', async () => {
                await client.connect({channelID: 'test-channel'});
                const track = makeRemoteAudioTrack(Track.Source.Microphone);
                mockRoom.fire(RoomEvent.TrackSubscribed, track, {}, participant);
                const state = {paused: false, currentTime: 5};
                setPlaybackState(track.element, state);
                const play = jest.fn().mockResolvedValue(undefined);
                track.element.play = play;

                check();
                expect(play).not.toHaveBeenCalled();

                check();
                expect(play).toHaveBeenCalledTimes(1);
            });

            it('logs recovery and can warn again after the element plays', async () => {
                await client.connect({channelID: 'test-channel'});
                const track = makeRemoteAudioTrack(Track.Source.Microphone);
                mockRoom.fire(RoomEvent.TrackSubscribed, track, {}, participant);
                const state = {paused: true, currentTime: 0};
                setPlaybackState(track.element, state);
                const play = jest.fn().mockResolvedValue(undefined);
                track.element.play = play;
                const infoSpy = jest.spyOn(console, 'info').mockImplementation(() => {});
                const warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => {});

                check();
                state.paused = false;
                state.currentTime = 10;
                check();
                state.paused = true;
                check();

                expect(infoSpy).toHaveBeenCalledWith(expect.any(String), 'CallClient: remote audio playback recovered', expect.anything());
                expect(play).toHaveBeenCalledTimes(2);

                infoSpy.mockRestore();
                warnSpy.mockRestore();
            });

            it('skips tracks the remote participant has muted', async () => {
                await client.connect({channelID: 'test-channel'});
                const track = makeRemoteAudioTrack(Track.Source.Microphone);
                track.isMuted = true;
                mockRoom.fire(RoomEvent.TrackSubscribed, track, {}, participant);
                setPlaybackState(track.element, {paused: true, currentTime: 0});
                const play = jest.fn().mockResolvedValue(undefined);
                track.element.play = play;

                check();

                expect(play).not.toHaveBeenCalled();
            });
        });
    });

    describe('ParticipantConnected / ParticipantDisconnected', () => {
        it('emits USER_JOINED (no isFromInitialSync) for live remote join', async () => {
            await client.connect({channelID: 'test-channel'});
            const userJoinedListener = jest.fn();
            client.on(CALL_EVENT.USER_JOINED, userJoinedListener);

            mockRoom.fire(RoomEvent.ParticipantConnected, {sid: 'p1-sid', identity: 'user1___p1-session'});

            expect(userJoinedListener).toHaveBeenCalledWith('p1-session', 'user1');
        });

        it('emits USER_LEFT when a remote participant disconnects', async () => {
            await client.connect({channelID: 'test-channel'});
            const userLeftListener = jest.fn();
            client.on(CALL_EVENT.USER_LEFT, userLeftListener);

            mockRoom.fire(RoomEvent.ParticipantDisconnected, {sid: 'p1-sid', identity: 'user1___p1-session', kind: ParticipantKind.STANDARD});

            expect(userLeftListener).toHaveBeenCalledWith('p1-session', 'user1');
        });

        it('emits SIP_LEFT with the last call status instead of USER_LEFT when the phone participant leaves', async () => {
            await client.connect({channelID: 'test-channel'});
            const userLeftListener = jest.fn();
            const sipLeftListener = jest.fn();
            client.on(CALL_EVENT.USER_LEFT, userLeftListener);
            client.on(CALL_EVENT.SIP_LEFT, sipLeftListener);

            mockRoom.fire(RoomEvent.ParticipantDisconnected, {
                sid: 'sip-sid',
                identity: 'sip:+15550100',
                kind: ParticipantKind.SIP,
                attributes: {'sip.callStatus': 'ringing'},
            });

            expect(sipLeftListener).toHaveBeenCalledWith('ringing');
            expect(userLeftListener).not.toHaveBeenCalled();
        });

        it('emits SIP_LEFT with an empty status when the phone participant never reported one', async () => {
            await client.connect({channelID: 'test-channel'});
            const sipLeftListener = jest.fn();
            client.on(CALL_EVENT.SIP_LEFT, sipLeftListener);

            mockRoom.fire(RoomEvent.ParticipantDisconnected, {
                sid: 'sip-sid',
                identity: 'sip:+15550100',
                kind: ParticipantKind.SIP,
            });

            expect(sipLeftListener).toHaveBeenCalledWith('');
        });
    });

    describe('bot participant filtering', () => {
        const botID = 'bot-id';
        const bot = {sid: 'bot-sid', identity: `${botID}___bot-session`, kind: ParticipantKind.STANDARD, getTrackPublication: jest.fn()};
        const impostor = {sid: 'x-sid', identity: 'user1___x-session', kind: ParticipantKind.STANDARD, attributes: {bot: 'true'}, getTrackPublication: jest.fn()};

        let userJoinedListener: jest.Mock;
        let userLeftListener: jest.Mock;

        beforeEach(() => {
            (RestClient.fetch as jest.Mock).mockResolvedValue({...sessionResponse, bot_user_id: botID});
            userJoinedListener = jest.fn();
            userLeftListener = jest.fn();
            client.on(CALL_EVENT.USER_JOINED, userJoinedListener);
            client.on(CALL_EVENT.USER_LEFT, userLeftListener);
        });

        it('leaves the bot out of the initial roster but keeps a participant that sets the bot attribute', async () => {
            mockRoom.remoteParticipants.set(bot.sid, bot);
            mockRoom.remoteParticipants.set(impostor.sid, impostor);

            await client.connect({channelID: 'test-channel'});
            mockRoom.fire(RoomEvent.Connected);

            expect(userJoinedListener).not.toHaveBeenCalledWith('bot-session', botID, true);
            expect(userJoinedListener).toHaveBeenCalledWith('x-session', 'user1', true);
        });

        it('does not add the bot itself to its own roster', async () => {
            (RestClient.fetch as jest.Mock).mockResolvedValue({...sessionResponse, bot_user_id: 'me-id'});

            await client.connect({channelID: 'test-channel'});
            mockRoom.fire(RoomEvent.Connected);

            expect(userJoinedListener).not.toHaveBeenCalledWith('me-session', 'me-id', true);
        });

        it('ignores the bot joining and leaving', async () => {
            await client.connect({channelID: 'test-channel'});

            mockRoom.fire(RoomEvent.ParticipantConnected, bot);
            mockRoom.fire(RoomEvent.ParticipantDisconnected, bot);

            expect(userJoinedListener).not.toHaveBeenCalled();
            expect(userLeftListener).not.toHaveBeenCalled();
        });

        it('reports a participant that sets the bot attribute joining and leaving', async () => {
            await client.connect({channelID: 'test-channel'});

            mockRoom.fire(RoomEvent.ParticipantConnected, impostor);
            mockRoom.fire(RoomEvent.ParticipantDisconnected, impostor);

            expect(userJoinedListener).toHaveBeenCalledWith('x-session', 'user1');
            expect(userLeftListener).toHaveBeenCalledWith('x-session', 'user1');
        });
    });

    describe('phone participant status', () => {
        it('emits SIP_STATUS_CHANGED instead of USER_JOINED when the phone participant connects', async () => {
            await client.connect({channelID: 'test-channel'});
            const userJoinedListener = jest.fn();
            const statusListener = jest.fn();
            client.on(CALL_EVENT.USER_JOINED, userJoinedListener);
            client.on(CALL_EVENT.SIP_STATUS_CHANGED, statusListener);

            mockRoom.fire(RoomEvent.ParticipantConnected, {
                sid: 'sip-sid',
                identity: 'sip:+15550100',
                kind: ParticipantKind.SIP,
                attributes: {'sip.callStatus': 'dialing'},
            });

            expect(statusListener).toHaveBeenCalledWith('dialing');
            expect(userJoinedListener).not.toHaveBeenCalled();
        });

        it('does not emit a status when the phone participant connects without one', async () => {
            await client.connect({channelID: 'test-channel'});
            const statusListener = jest.fn();
            client.on(CALL_EVENT.SIP_STATUS_CHANGED, statusListener);

            mockRoom.fire(RoomEvent.ParticipantConnected, {
                sid: 'sip-sid',
                identity: 'sip:+15550100',
                kind: ParticipantKind.SIP,
                attributes: {},
            });

            expect(statusListener).not.toHaveBeenCalled();
        });

        it('seeds SIP_STATUS_CHANGED for a phone participant already in the room on connect', async () => {
            mockRoom.remoteParticipants.set('sip', {
                sid: 'sip-sid',
                identity: 'sip:+15550100',
                kind: ParticipantKind.SIP,
                attributes: {'sip.callStatus': 'ringing'},
                getTrackPublication: jest.fn(() => null),
            });
            const userJoinedListener = jest.fn();
            const statusListener = jest.fn();
            client.on(CALL_EVENT.USER_JOINED, userJoinedListener);
            client.on(CALL_EVENT.SIP_STATUS_CHANGED, statusListener);

            await client.connect({channelID: 'test-channel'});
            mockRoom.fire(RoomEvent.Connected);

            expect(statusListener).toHaveBeenCalledWith('ringing');
            expect(userJoinedListener).not.toHaveBeenCalledWith(expect.anything(), '', expect.anything());
            expect(userJoinedListener).toHaveBeenCalledTimes(1);
        });

        it('emits SIP_STATUS_CHANGED when the phone participant status attribute changes', async () => {
            await client.connect({channelID: 'test-channel'});
            const statusListener = jest.fn();
            const raiseListener = jest.fn();
            client.on(CALL_EVENT.SIP_STATUS_CHANGED, statusListener);
            client.on(CALL_EVENT.RAISE_HAND, raiseListener);

            mockRoom.fire(
                RoomEvent.ParticipantAttributesChanged,
                {'sip.callStatus': 'active', raised_hand: '1700000000000'},
                {sid: 'sip-sid', identity: 'sip:+15550100', kind: ParticipantKind.SIP, attributes: {'sip.callStatus': 'active'}},
            );

            expect(statusListener).toHaveBeenCalledWith('active');
            expect(raiseListener).not.toHaveBeenCalled();
        });

        it('ignores other attribute changes on the phone participant', async () => {
            await client.connect({channelID: 'test-channel'});
            const statusListener = jest.fn();
            client.on(CALL_EVENT.SIP_STATUS_CHANGED, statusListener);

            mockRoom.fire(
                RoomEvent.ParticipantAttributesChanged,
                {'sip.trunkID': 'trunk'},
                {sid: 'sip-sid', identity: 'sip:+15550100', kind: ParticipantKind.SIP, attributes: {'sip.callStatus': 'active'}},
            );

            expect(statusListener).not.toHaveBeenCalled();
        });
    });

    describe('hasSIPParticipant', () => {
        it('is true only while a SIP participant is in the room', async () => {
            await client.connect({channelID: 'test-channel'});
            mockRoom.remoteParticipants.set('user1___p1-session', {identity: 'user1___p1-session', kind: ParticipantKind.STANDARD});
            expect(client.hasSIPParticipant()).toBe(false);

            mockRoom.remoteParticipants.set('sip:+15550100', {identity: 'sip:+15550100', kind: ParticipantKind.SIP});
            expect(client.hasSIPParticipant()).toBe(true);

            mockRoom.remoteParticipants.delete('sip:+15550100');
            expect(client.hasSIPParticipant()).toBe(false);
        });
    });

    describe('raise / lower hand (participant attributes)', () => {
        it('raiseHand sets the raised_hand attribute to a positive timestamp', async () => {
            await client.connect({channelID: 'test-channel'});

            await client.raiseHand();

            expect(mockRoom.localParticipant.setAttributes).toHaveBeenCalledTimes(1);
            const arg = mockRoom.localParticipant.setAttributes.mock.calls[0][0];
            expect(Number(arg.raised_hand)).toBeGreaterThan(0);
        });

        it('unraiseHand clears the raised_hand attribute', async () => {
            await client.connect({channelID: 'test-channel'});

            await client.unraiseHand();

            expect(mockRoom.localParticipant.setAttributes).toHaveBeenCalledWith({raised_hand: ''});
        });

        it('does nothing when the room is not connected', async () => {
            await client.raiseHand();
            await client.unraiseHand();

            expect(mockRoom.localParticipant.setAttributes).not.toHaveBeenCalled();
        });

        it('emits RAISE_HAND (session_id, user_id, timestamp) when raised_hand becomes positive', async () => {
            await client.connect({channelID: 'test-channel'});
            const raiseListener = jest.fn();
            client.on(CALL_EVENT.RAISE_HAND, raiseListener);

            mockRoom.fire(
                RoomEvent.ParticipantAttributesChanged,
                {raised_hand: '1700000000000'},
                {sid: 'p1-sid', identity: 'user1___p1-session'},
            );

            expect(raiseListener).toHaveBeenCalledWith('p1-session', 'user1', 1700000000000);
        });

        it('emits LOWER_HAND when raised_hand is cleared', async () => {
            await client.connect({channelID: 'test-channel'});
            const lowerListener = jest.fn();
            client.on(CALL_EVENT.LOWER_HAND, lowerListener);

            mockRoom.fire(
                RoomEvent.ParticipantAttributesChanged,
                {raised_hand: ''},
                {sid: 'p1-sid', identity: 'user1___p1-session'},
            );

            expect(lowerListener).toHaveBeenCalledWith('p1-session', 'user1');
        });

        it('ignores attribute changes that do not touch raised_hand', async () => {
            await client.connect({channelID: 'test-channel'});
            const raiseListener = jest.fn();
            const lowerListener = jest.fn();
            client.on(CALL_EVENT.RAISE_HAND, raiseListener);
            client.on(CALL_EVENT.LOWER_HAND, lowerListener);

            mockRoom.fire(
                RoomEvent.ParticipantAttributesChanged,
                {some_other_attr: 'x'},
                {sid: 'p1-sid', identity: 'user1___p1-session'},
            );

            expect(raiseListener).not.toHaveBeenCalled();
            expect(lowerListener).not.toHaveBeenCalled();
        });

        it('seeds RAISE_HAND on connect for a remote participant whose hand is already raised', async () => {
            mockRoom.localParticipant.getTrackPublication.mockReturnValue({isMuted: false});
            mockRoom.remoteParticipants.set('r1', {
                sid: 'r1-sid',
                identity: 'remote-1___r1-session',
                getTrackPublication: jest.fn(() => ({isMuted: false, isDesired: true, setSubscribed: jest.fn()})),
                attributes: {raised_hand: '1700000000123'},
            });
            const raiseListener = jest.fn();
            client.on(CALL_EVENT.RAISE_HAND, raiseListener);

            await client.connect({channelID: 'test-channel'});
            mockRoom.fire(RoomEvent.Connected);

            expect(raiseListener).toHaveBeenCalledWith('r1-session', 'remote-1', 1700000000123);
        });
    });

    describe('reactions (data messages)', () => {
        const emoji: EmojiData = {name: '+1', unified: '1f44d', literal: '👍'};

        it('publishes a reaction as a reliable data message on the reaction topic', async () => {
            await client.connect({channelID: 'test-channel'});

            await client.sendReaction(emoji);

            expect(mockRoom.localParticipant.publishData).toHaveBeenCalledTimes(1);
            const [payload, opts] = mockRoom.localParticipant.publishData.mock.calls[0];
            expect(opts).toEqual(expect.objectContaining({reliable: true, topic: 'reaction'}));

            const decoded = JSON.parse(new TextDecoder().decode(payload));
            expect(decoded.emojiData).toEqual(emoji);
            expect(typeof decoded.timestamp).toBe('number');
        });

        it('locally echoes the sender\'s own reaction (publishData does not loop back)', async () => {
            await client.connect({channelID: 'test-channel'});
            const reactionListener = jest.fn();
            client.on(CALL_EVENT.REACTION, reactionListener);

            await client.sendReaction(emoji);

            expect(reactionListener).toHaveBeenCalledWith('me-session', 'me-id', emoji, expect.any(Number));
        });

        it('does nothing when the room is not connected', async () => {
            await client.sendReaction(emoji);

            expect(mockRoom.localParticipant.publishData).not.toHaveBeenCalled();
        });

        it('emits REACTION on DataReceived for the reaction topic', async () => {
            await client.connect({channelID: 'test-channel'});
            const reactionListener = jest.fn();
            client.on(CALL_EVENT.REACTION, reactionListener);

            const payload = new TextEncoder().encode(JSON.stringify({emojiData: emoji, timestamp: 1700000000000}));
            mockRoom.fire(
                RoomEvent.DataReceived,
                payload,
                {sid: 'p1-sid', identity: 'user1___p1-session'},
                undefined,
                'reaction',
            );

            expect(reactionListener).toHaveBeenCalledWith('p1-session', 'user1', emoji, 1700000000000);
        });

        it.each([
            ['missing emojiData', {timestamp: 1}],
            ['null emojiData', {emojiData: null, timestamp: 1}],
            ['string emojiData', {emojiData: 'x', timestamp: 1}],
            ['missing unified', {emojiData: {name: 'x'}, timestamp: 1}],
            ['non-string unified', {emojiData: {name: 'x', unified: 5}, timestamp: 1}],
            ['non-hex unified', {emojiData: {name: 'x', unified: '<img>'}, timestamp: 1}],
            ['non-string name', {emojiData: {name: {a: 1}, unified: '1f44d'}, timestamp: 1}],
            ['oversized name', {emojiData: {name: 'x'.repeat(1000), unified: '1f44d'}, timestamp: 1}],
            ['non-string literal', {emojiData: {name: 'x', unified: '1f44d', literal: {}}, timestamp: 1}],
            ['missing timestamp', {emojiData: {name: 'x', unified: '1f44d'}}],
            ['non-numeric timestamp', {emojiData: {name: 'x', unified: '1f44d'}, timestamp: 'now'}],
            ['null payload', null],
            ['array payload', []],
        ])('drops a malformed reaction: %s', async (_desc, body) => {
            await client.connect({channelID: 'test-channel'});
            const reactionListener = jest.fn();
            client.on(CALL_EVENT.REACTION, reactionListener);

            mockRoom.fire(
                RoomEvent.DataReceived,
                new TextEncoder().encode(JSON.stringify(body)),
                {sid: 'p1-sid', identity: 'user1___p1-session'},
                undefined,
                'reaction',
            );

            expect(reactionListener).not.toHaveBeenCalled();
        });

        it('drops a reaction that is not valid JSON', async () => {
            await client.connect({channelID: 'test-channel'});
            const reactionListener = jest.fn();
            client.on(CALL_EVENT.REACTION, reactionListener);

            mockRoom.fire(
                RoomEvent.DataReceived,
                new TextEncoder().encode('{not json'),
                {sid: 'p1-sid', identity: 'user1___p1-session'},
                undefined,
                'reaction',
            );

            expect(reactionListener).not.toHaveBeenCalled();
        });

        it('strips unknown fields from a valid reaction', async () => {
            await client.connect({channelID: 'test-channel'});
            const reactionListener = jest.fn();
            client.on(CALL_EVENT.REACTION, reactionListener);

            mockRoom.fire(
                RoomEvent.DataReceived,
                new TextEncoder().encode(JSON.stringify({emojiData: {...emoji, extra: 'x'}, timestamp: 1})),
                {sid: 'p1-sid', identity: 'user1___p1-session'},
                undefined,
                'reaction',
            );

            expect(reactionListener).toHaveBeenCalledWith('p1-session', 'user1', emoji, 1);
        });

        it('ignores DataReceived for other topics', async () => {
            await client.connect({channelID: 'test-channel'});
            const reactionListener = jest.fn();
            client.on(CALL_EVENT.REACTION, reactionListener);

            const payload = new TextEncoder().encode(JSON.stringify({emojiData: emoji, timestamp: 1}));
            mockRoom.fire(
                RoomEvent.DataReceived,
                payload,
                {sid: 'p1-sid', identity: 'user1___p1-session'},
                undefined,
                'some-other-topic',
            );

            expect(reactionListener).not.toHaveBeenCalled();
        });
    });

    describe('captions (data messages)', () => {
        const botID = 'bot-id';
        const bot = {sid: 'bot-sid', identity: `${botID}___bot-session`, attributes: {bot: 'true'}};
        const speaker = {sid: 'p1-sid', identity: 'user1___p1-session', attributes: {}};

        const encode = (body: unknown) => new TextEncoder().encode(typeof body === 'string' ? body : JSON.stringify(body));

        let listener: jest.Mock;

        beforeEach(async () => {
            (RestClient.fetch as jest.Mock).mockResolvedValue({...sessionResponse, bot_user_id: botID});
            await client.connect({channelID: 'test-channel'});
            mockRoom.remoteParticipants.set(speaker.sid, speaker);
            listener = jest.fn();
            client.on(CALL_EVENT.CAPTION, listener);
        });

        it('emits CAPTION for a message from the bot about a known session', () => {
            mockRoom.fire(RoomEvent.DataReceived, encode({session_id: 'p1-session', text: 'hello'}), bot, undefined, 'caption');

            expect(listener).toHaveBeenCalledWith('p1-session', 'user1', 'hello');
        });

        it('emits CAPTION for the local participant session', () => {
            mockRoom.fire(RoomEvent.DataReceived, encode({session_id: 'me-session', text: 'hi'}), bot, undefined, 'caption');

            expect(listener).toHaveBeenCalledWith('me-session', 'me-id', 'hi');
        });

        it('ignores a sender that is not the bot, even if it sets the bot attribute', () => {
            const impostor = {sid: 'x-sid', identity: 'user1___p1-session', attributes: {bot: 'true'}};
            mockRoom.fire(RoomEvent.DataReceived, encode({session_id: 'p1-session', text: 'fake'}), impostor, undefined, 'caption');

            expect(listener).not.toHaveBeenCalled();
        });

        it('ignores messages without a sender participant', () => {
            mockRoom.fire(RoomEvent.DataReceived, encode({session_id: 'p1-session', text: 'x'}), undefined, undefined, 'caption');

            expect(listener).not.toHaveBeenCalled();
        });

        it('ignores unknown session ids', () => {
            mockRoom.fire(RoomEvent.DataReceived, encode({session_id: 'nope', text: 'x'}), bot, undefined, 'caption');

            expect(listener).not.toHaveBeenCalled();
        });

        it('ignores the bot\'s own session id', () => {
            mockRoom.remoteParticipants.set(bot.sid, bot);
            mockRoom.fire(RoomEvent.DataReceived, encode({session_id: 'bot-session', text: 'x'}), bot, undefined, 'caption');

            expect(listener).not.toHaveBeenCalled();
        });

        it.each([
            ['malformed JSON', '{not json'],
            ['empty text', {session_id: 'p1-session', text: ''}],
            ['non-string text', {session_id: 'p1-session', text: 5}],
            ['missing session_id', {text: 'x'}],
        ])('ignores %s', (_name, body) => {
            mockRoom.fire(RoomEvent.DataReceived, encode(body), bot, undefined, 'caption');

            expect(listener).not.toHaveBeenCalled();
        });

        describe('logging', () => {
            let warnSpy: jest.SpyInstance;
            let debugSpy: jest.SpyInstance;

            beforeEach(() => {
                warnSpy = jest.spyOn(log, 'logWarn').mockImplementation(() => {});
                debugSpy = jest.spyOn(log, 'logDebug').mockImplementation(() => {});
            });

            afterEach(() => {
                warnSpy.mockRestore();
                debugSpy.mockRestore();
            });

            it('logs every rejection, not just the first', () => {
                const impostor = {sid: 'x-sid', identity: 'user1___p1-session', attributes: {}};
                mockRoom.fire(RoomEvent.DataReceived, encode({session_id: 'p1-session', text: 'a'}), impostor, undefined, 'caption');
                mockRoom.fire(RoomEvent.DataReceived, encode({session_id: 'p1-session', text: 'b'}), impostor, undefined, 'caption');

                expect(warnSpy).toHaveBeenCalledTimes(2);
                expect(warnSpy).toHaveBeenCalledWith('CallClient: caption ignored, sender is not the bot', expect.objectContaining({senderUserID: 'user1', botUserID: botID}));
            });

            it.each([
                ['no sender', encode({session_id: 'p1-session', text: 'x'}), undefined, 'no sender participant'],
                ['invalid payload', encode({text: 'x'}), bot, 'invalid payload'],
                ['unknown session', encode({session_id: 'nope', text: 'x'}), bot, 'unknown session'],
            ])('logs a warning for %s', (_name, payload, sender, expected) => {
                mockRoom.fire(RoomEvent.DataReceived, payload, sender, undefined, 'caption');

                expect(warnSpy).toHaveBeenCalledTimes(1);
                expect(warnSpy.mock.calls[0][0]).toContain(expected);
            });

            it('logs accepted captions without the text', () => {
                mockRoom.fire(RoomEvent.DataReceived, encode({session_id: 'p1-session', text: 'secret words'}), bot, undefined, 'caption');

                expect(debugSpy).toHaveBeenCalledWith('CallClient: caption received', {sessionID: 'p1-session', userID: 'user1', textLength: 12});
                expect(JSON.stringify(debugSpy.mock.calls)).not.toContain('secret words');
            });
        });

        it('ignores everything when the join response carried no bot_user_id', async () => {
            const other = new CallClient();
            (RestClient.fetch as jest.Mock).mockResolvedValue({...sessionResponse});
            await other.connect({channelID: 'test-channel'});
            const otherListener = jest.fn();
            other.on(CALL_EVENT.CAPTION, otherListener);

            mockRoom.fire(RoomEvent.DataReceived, encode({session_id: 'p1-session', text: 'x'}), {identity: '___bot-session'}, undefined, 'caption');

            expect(otherListener).not.toHaveBeenCalled();
        });
    });

    describe('sendDTMF', () => {
        it('publishes the digit with its DTMF event code', async () => {
            await client.connect({channelID: 'test-channel'});

            await client.sendDTMF('5');
            await client.sendDTMF('*');
            await client.sendDTMF('#');

            expect(mockRoom.localParticipant.publishDtmf.mock.calls).toEqual([
                [5, '5'],
                [10, '*'],
                [11, '#'],
            ]);
        });

        it('rejects when the room is not connected', async () => {
            await expect(client.sendDTMF('1')).rejects.toThrow();

            expect(mockRoom.localParticipant.publishDtmf).not.toHaveBeenCalled();
        });

        it('rejects when publishing fails, and still sends later digits', async () => {
            await client.connect({channelID: 'test-channel'});
            mockRoom.localParticipant.publishDtmf.mockRejectedValueOnce(new Error('data channel closed'));

            await expect(client.sendDTMF('1')).rejects.toThrow('data channel closed');
            await expect(client.sendDTMF('2')).resolves.toBeUndefined();

            expect(mockRoom.localParticipant.publishDtmf).toHaveBeenLastCalledWith(2, '2');
        });
    });

    describe('reSyncMuteAndHandState (popout overlay)', () => {
        it('re-emits mute + raised-hand for all participants WITHOUT USER_JOINED', async () => {
            mockRoom.localParticipant.getTrackPublication.mockReturnValue({isMuted: false});
            mockRoom.localParticipant.attributes = {};
            mockRoom.remoteParticipants.set('r1', {
                sid: 'r1-sid',
                identity: 'remote-1___r1-session',
                getTrackPublication: jest.fn(() => ({isMuted: true, isDesired: true, setSubscribed: jest.fn()})),
                attributes: {raised_hand: '1700000000999'},
            });

            await client.connect({channelID: 'test-channel'});

            const userJoinedListener = jest.fn();
            const muteListener = jest.fn();
            const unmuteListener = jest.fn();
            const raiseListener = jest.fn();
            const lowerListener = jest.fn();
            client.on(CALL_EVENT.USER_JOINED, userJoinedListener);
            client.on(CALL_EVENT.MUTE, muteListener);
            client.on(CALL_EVENT.UNMUTE, unmuteListener);
            client.on(CALL_EVENT.RAISE_HAND, raiseListener);
            client.on(CALL_EVENT.LOWER_HAND, lowerListener);

            client.reSyncMuteAndHandState();

            expect(unmuteListener).toHaveBeenCalledWith('me-session', 'me-id');
            expect(muteListener).toHaveBeenCalledWith('r1-session', 'remote-1');
            expect(raiseListener).toHaveBeenCalledWith('r1-session', 'remote-1', 1700000000999);
            expect(lowerListener).toHaveBeenCalledWith('me-session', 'me-id');

            // Must NOT re-create sessions — that would reset reaction state.
            expect(userJoinedListener).not.toHaveBeenCalled();
        });
    });

    describe('MediaDevicesError', () => {
        it('emits ERROR with the underlying error', async () => {
            await client.connect({channelID: 'test-channel'});
            const errorListener = jest.fn();
            client.on(CALL_EVENT.ERROR, errorListener);

            const err = new Error('mic unplugged');
            mockRoom.fire(RoomEvent.MediaDevicesError, err);

            expect(errorListener).toHaveBeenCalledWith(err);
        });
    });

    describe('getRemoteVoiceTracks', () => {
        it('returns empty array before the room is connected', () => {
            expect(client.getRemoteVoiceTracks()).toEqual([]);
        });

        it('returns live mic tracks from remote participants', async () => {
            const liveTrack = {readyState: 'live'} as MediaStreamTrack;
            mockRoom.remoteParticipants.set('p1', {
                audioTrackPublications: new Map([
                    [
                        't1',
                        {
                            source: Track.Source.Microphone,
                            isSubscribed: true,
                            track: {mediaStreamTrack: liveTrack},
                        },
                    ],
                ]),
            });

            await client.connect({channelID: 'test-channel'});

            expect(client.getRemoteVoiceTracks()).toEqual([liveTrack]);
        });

        it('skips ended, unsubscribed, and non-mic tracks', async () => {
            mockRoom.remoteParticipants.set('p1', {
                audioTrackPublications: new Map([
                    [
                        'ended',
                        {
                            source: Track.Source.Microphone,
                            isSubscribed: true,
                            track: {mediaStreamTrack: {readyState: 'ended'}},
                        },
                    ],
                    [
                        'unsub',
                        {
                            source: Track.Source.Microphone,
                            isSubscribed: false,
                            track: {mediaStreamTrack: {readyState: 'live'}},
                        },
                    ],
                    [
                        'nonmic',
                        {
                            source: Track.Source.ScreenShareAudio,
                            isSubscribed: true,
                            track: {mediaStreamTrack: {readyState: 'live'}},
                        },
                    ],
                ]),
            });

            await client.connect({channelID: 'test-channel'});

            expect(client.getRemoteVoiceTracks()).toEqual([]);
        });
    });

    describe('ActiveSpeakersChanged', () => {
        it('emits USERS_VOICE_ACTIVITY_CHANGED with the session IDs in LiveKit\'s loudest-first order', async () => {
            await client.connect({channelID: 'test-channel'});
            const listener = jest.fn();
            client.on(CALL_EVENT.USERS_VOICE_ACTIVITY_CHANGED, listener);

            mockRoom.fire(RoomEvent.ActiveSpeakersChanged, [
                {sid: 'p1-sid', identity: 'u1___p1-session'},
                {sid: 'p2-sid', identity: 'u2___p2-session'},
            ]);

            expect(listener).toHaveBeenCalledWith(['p1-session', 'p2-session']);
        });

        it('emits an empty list when no one is speaking', async () => {
            await client.connect({channelID: 'test-channel'});
            const listener = jest.fn();
            client.on(CALL_EVENT.USERS_VOICE_ACTIVITY_CHANGED, listener);

            mockRoom.fire(RoomEvent.ActiveSpeakersChanged, []);

            expect(listener).toHaveBeenCalledWith([]);
        });
    });

    describe('ConnectionQualityChanged', () => {
        it('emits QUALITY_CHANGED for the local participant', async () => {
            await client.connect({channelID: 'test-channel'});
            const listener = jest.fn();
            client.on(CALL_EVENT.QUALITY_CHANGED, listener);

            mockRoom.fire(RoomEvent.ConnectionQualityChanged, ConnectionQuality.Poor, mockRoom.localParticipant);

            expect(listener).toHaveBeenCalledWith(ConnectionQuality.Poor);
        });

        it('ignores quality updates for remote participants', async () => {
            await client.connect({channelID: 'test-channel'});
            const listener = jest.fn();
            client.on(CALL_EVENT.QUALITY_CHANGED, listener);

            mockRoom.fire(RoomEvent.ConnectionQualityChanged, ConnectionQuality.Poor, {sid: 'r1-sid', identity: 'r1___r1-session'});

            expect(listener).not.toHaveBeenCalled();
        });
    });

    describe('audio devices', () => {
        const inputDevice: MediaDeviceInfo = {
            deviceId: 'mic-1',
            kind: 'audioinput',
            label: 'Built-in Mic',
            groupId: 'g1',
            toJSON: () => ({}),
        } as MediaDeviceInfo;

        const inputDevice2: MediaDeviceInfo = {
            deviceId: 'mic-2',
            kind: 'audioinput',
            label: 'USB Mic',
            groupId: 'g2',
            toJSON: () => ({}),
        } as MediaDeviceInfo;

        const outputDevice: MediaDeviceInfo = {
            deviceId: 'spk-1',
            kind: 'audiooutput',
            label: 'Built-in Speakers',
            groupId: 'g3',
            toJSON: () => ({}),
        } as MediaDeviceInfo;

        const outputDevice2: MediaDeviceInfo = {
            deviceId: 'spk-2',
            kind: 'audiooutput',
            label: 'USB Headset',
            groupId: 'g4',
            toJSON: () => ({}),
        } as MediaDeviceInfo;

        it('returns empty audio devices before any enumeration', () => {
            expect(client.getAudioDevices()).toEqual({inputs: [], outputs: []});
        });

        describe('getLocalAudioDevices', () => {
            const getLocalDevices = Room.getLocalDevices as jest.Mock;

            it('lists inputs, then outputs, with the default permission behavior', async () => {
                let resolveInputs: (devices: MediaDeviceInfo[]) => void = () => {};
                getLocalDevices.mockImplementationOnce(() => new Promise((resolve) => {
                    resolveInputs = resolve;
                }));
                getLocalDevices.mockImplementationOnce(async () => [outputDevice]);

                const devices = CallClient.getLocalAudioDevices();

                expect(getLocalDevices).toHaveBeenCalledTimes(1);
                expect(getLocalDevices).toHaveBeenCalledWith('audioinput');

                resolveInputs([inputDevice]);

                await expect(devices).resolves.toEqual({inputs: [inputDevice], outputs: [outputDevice]});
                expect(getLocalDevices).toHaveBeenCalledTimes(2);
                expect(getLocalDevices).toHaveBeenLastCalledWith('audiooutput');
            });

            it('does not list outputs when listing inputs fails', async () => {
                const err = new DOMException('denied', 'NotAllowedError');
                getLocalDevices.mockRejectedValueOnce(err);

                await expect(CallClient.getLocalAudioDevices()).rejects.toBe(err);
                expect(getLocalDevices).toHaveBeenCalledTimes(1);
            });
        });

        it('partitions enumerated devices into inputs and outputs after connect', async () => {
            (navigator.mediaDevices.enumerateDevices as jest.Mock).mockResolvedValue([
                inputDevice,
                outputDevice,
                inputDevice2,
            ]);

            await client.connect({channelID: 'test-channel'});

            // Enumeration runs from handleConnected → ensureMicrophoneTrack,
            // which only fires after LiveKit emits Connected.
            mockRoom.fire(RoomEvent.Connected);
            await new Promise((resolve) => setTimeout(resolve, 0));

            expect(client.getAudioDevices()).toEqual({
                inputs: [inputDevice, inputDevice2],
                outputs: [outputDevice],
            });
        });

        it('logs the resolved audio input/output device counts after enumeration', async () => {
            (navigator.mediaDevices.enumerateDevices as jest.Mock).mockResolvedValue([
                inputDevice,
                outputDevice,
                inputDevice2,
            ]);
            const debugSpy = jest.spyOn(console, 'debug').mockImplementation(() => {});

            await client.connect({channelID: 'test-channel'});
            mockRoom.fire(RoomEvent.Connected);
            await new Promise((resolve) => setTimeout(resolve, 0));

            const logged = debugSpy.mock.calls.map((args) => args.join(' '));
            expect(logged).toEqual(expect.arrayContaining([expect.stringContaining('enumerated audio devices: 2 input(s), 1 output(s)')]));

            debugSpy.mockRestore();
        });

        it('logs zero input devices so the inert-mic-button condition is visible', async () => {
            (navigator.mediaDevices.enumerateDevices as jest.Mock).mockResolvedValue([outputDevice]);
            const debugSpy = jest.spyOn(console, 'debug').mockImplementation(() => {});

            await client.connect({channelID: 'test-channel'});
            mockRoom.fire(RoomEvent.Connected);
            await new Promise((resolve) => setTimeout(resolve, 0));

            const logged = debugSpy.mock.calls.map((args) => args.join(' '));
            expect(logged).toEqual(expect.arrayContaining([expect.stringContaining('enumerated audio devices: 0 input(s), 1 output(s)')]));

            debugSpy.mockRestore();
        });

        it('setAudioInputDevice persists, switches the LiveKit device, and emits DEVICE_CHANGE', async () => {
            await client.connect({channelID: 'test-channel'});
            const deviceChangeListener = jest.fn();
            client.on(CALL_EVENT.DEVICE_CHANGE, deviceChangeListener);

            await client.setAudioInputDevice(inputDevice);

            // The 3rd arg (exact=true) was added so LiveKit treats a missing
            // device as an error instead of silently falling back.
            expect(mockRoom.switchActiveDevice).toHaveBeenCalledWith('audioinput', 'mic-1', true);
            expect(client.currentAudioInputDevice).toBe(inputDevice);
            expect(window.localStorage.getItem(STORAGE_CALLS_DEFAULT_AUDIO_INPUT_KEY))
                .toBe(JSON.stringify({deviceId: 'mic-1', label: 'Built-in Mic'}));
            expect(deviceChangeListener).toHaveBeenCalled();
        });

        it('setAudioInputDevice leaves state unchanged when the LiveKit switch rejects', async () => {
            await client.connect({channelID: 'test-channel'});
            const deviceChangeListener = jest.fn();
            client.on(CALL_EVENT.DEVICE_CHANGE, deviceChangeListener);
            mockRoom.switchActiveDevice.mockRejectedValueOnce(new Error('device not found'));

            await client.setAudioInputDevice(inputDevice);

            expect(mockRoom.switchActiveDevice).toHaveBeenCalledWith('audioinput', 'mic-1', true);

            // The switch failed, so the previous active device and storage must be untouched.
            expect(client.currentAudioInputDevice).not.toBe(inputDevice);
            expect(window.localStorage.getItem(STORAGE_CALLS_DEFAULT_AUDIO_INPUT_KEY)).toBeNull();
            expect(deviceChangeListener).not.toHaveBeenCalled();
        });

        it('setAudioInputDevice with store=false skips the localStorage write', async () => {
            await client.connect({channelID: 'test-channel'});

            await client.setAudioInputDevice(inputDevice, false);

            expect(window.localStorage.getItem(STORAGE_CALLS_DEFAULT_AUDIO_INPUT_KEY)).toBeNull();
            expect(client.currentAudioInputDevice).toBe(inputDevice);
        });

        it('setAudioOutputDevice persists, switches the LiveKit audio output, and emits DEVICE_CHANGE', async () => {
            await client.connect({channelID: 'test-channel'});
            const deviceChangeListener = jest.fn();
            client.on(CALL_EVENT.DEVICE_CHANGE, deviceChangeListener);
            mockRoom.switchActiveDevice.mockClear();

            await client.setAudioOutputDevice(outputDevice);

            expect(mockRoom.switchActiveDevice).toHaveBeenCalledWith('audiooutput', 'spk-1');
            expect(client.currentAudioOutputDevice).toBe(outputDevice);
            expect(window.localStorage.getItem(STORAGE_CALLS_DEFAULT_AUDIO_OUTPUT_KEY))
                .toBe(JSON.stringify({deviceId: 'spk-1', label: 'Built-in Speakers'}));
            expect(deviceChangeListener).toHaveBeenCalled();
        });

        it('setAudioOutputDevice logs, rather than throws, when the browser cannot switch output', async () => {
            await client.connect({channelID: 'test-channel'});
            mockRoom.switchActiveDevice.mockRejectedValueOnce(new Error('cannot switch audio output, the current browser does not support it'));
            const warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => {});

            await expect(client.setAudioOutputDevice(outputDevice)).resolves.toBeUndefined();

            const logged = warnSpy.mock.calls.map((args) => args.join(' '));
            expect(logged).toEqual(expect.arrayContaining([expect.stringContaining('switching audio output device failed')]));
            expect(client.currentAudioOutputDevice).toBe(outputDevice);

            warnSpy.mockRestore();
        });

        it('restores stored input/output devices on connect when present in the enumerated list', async () => {
            window.localStorage.setItem(STORAGE_CALLS_DEFAULT_AUDIO_INPUT_KEY, JSON.stringify({deviceId: 'mic-2', label: 'USB Mic'}));
            window.localStorage.setItem(STORAGE_CALLS_DEFAULT_AUDIO_OUTPUT_KEY, JSON.stringify({deviceId: 'spk-1', label: 'Built-in Speakers'}));
            (navigator.mediaDevices.enumerateDevices as jest.Mock).mockResolvedValue([inputDevice, inputDevice2, outputDevice]);

            await client.connect({channelID: 'test-channel'});

            // Device restore runs from handleConnected → ensureMicrophoneTrack,
            // which only fires after LiveKit emits Connected.
            mockRoom.fire(RoomEvent.Connected);
            await new Promise((resolve) => setTimeout(resolve, 0));

            expect(client.currentAudioInputDevice).toBe(inputDevice2);
            expect(client.currentAudioOutputDevice).toBe(outputDevice);
            expect(mockRoom.switchActiveDevice).toHaveBeenCalledWith('audioinput', 'mic-2', true);
        });

        it('falls back to the first input when the active input is unplugged', async () => {
            (navigator.mediaDevices.enumerateDevices as jest.Mock).mockResolvedValue([inputDevice, inputDevice2]);
            await client.connect({channelID: 'test-channel'});
            await client.setAudioInputDevice(inputDevice);

            const fallbackListener = jest.fn();
            const deviceChangeListener = jest.fn();
            client.on(CALL_EVENT.DEVICE_FALLBACK, fallbackListener);
            client.on(CALL_EVENT.DEVICE_CHANGE, deviceChangeListener);

            (navigator.mediaDevices.enumerateDevices as jest.Mock).mockResolvedValue([inputDevice2]);
            mockRoom.fire(RoomEvent.MediaDevicesChanged);

            // Wait for the async handler to complete.
            await new Promise((resolve) => setTimeout(resolve, 0));

            expect(fallbackListener).toHaveBeenCalledWith(inputDevice2);
            expect(client.currentAudioInputDevice).toBe(inputDevice2);
            expect(deviceChangeListener).toHaveBeenCalled();
        });

        it('skips DEVICE_FALLBACK when switching to the fallback input fails', async () => {
            (navigator.mediaDevices.enumerateDevices as jest.Mock).mockResolvedValue([inputDevice, inputDevice2]);
            await client.connect({channelID: 'test-channel'});
            await client.setAudioInputDevice(inputDevice);

            const fallbackListener = jest.fn();
            const deviceChangeListener = jest.fn();
            client.on(CALL_EVENT.DEVICE_FALLBACK, fallbackListener);
            client.on(CALL_EVENT.DEVICE_CHANGE, deviceChangeListener);

            mockRoom.switchActiveDevice.mockRejectedValueOnce(new Error('device not found'));
            (navigator.mediaDevices.enumerateDevices as jest.Mock).mockResolvedValue([inputDevice2]);
            mockRoom.fire(RoomEvent.MediaDevicesChanged);
            await new Promise((resolve) => setTimeout(resolve, 0));

            expect(mockRoom.switchActiveDevice).toHaveBeenLastCalledWith('audioinput', 'mic-2', true);
            expect(fallbackListener).not.toHaveBeenCalled();
            expect(deviceChangeListener).toHaveBeenCalled();
        });

        it('emits only DEVICE_CHANGE when the device list changes but the active one is still present', async () => {
            (navigator.mediaDevices.enumerateDevices as jest.Mock).mockResolvedValue([inputDevice]);
            await client.connect({channelID: 'test-channel'});
            await client.setAudioInputDevice(inputDevice);

            const fallbackListener = jest.fn();
            const deviceChangeListener = jest.fn();
            client.on(CALL_EVENT.DEVICE_FALLBACK, fallbackListener);
            client.on(CALL_EVENT.DEVICE_CHANGE, deviceChangeListener);

            (navigator.mediaDevices.enumerateDevices as jest.Mock).mockResolvedValue([inputDevice, inputDevice2]);
            mockRoom.fire(RoomEvent.MediaDevicesChanged);
            await new Promise((resolve) => setTimeout(resolve, 0));

            expect(fallbackListener).not.toHaveBeenCalled();
            expect(deviceChangeListener).toHaveBeenCalled();
        });

        test.each([
            ['adopts the input LiveKit switched to and emits DEVICE_CHANGE', 'mic-2', 'mic-2', 1],
            ['ignores a switch to the input already in use', 'mic-1', 'mic-1', 0],
            ['ignores a switch to an input it does not know', 'mic-unknown', 'mic-1', 0],
        ])('on ActiveDeviceChanged it %s', async (_, switchedTo, expectedDeviceID, deviceChanges) => {
            (navigator.mediaDevices.enumerateDevices as jest.Mock).mockResolvedValue([inputDevice, inputDevice2]);
            await client.connect({channelID: 'test-channel'});
            await client.setAudioInputDevice(inputDevice);
            mockRoom.fire(RoomEvent.MediaDevicesChanged);
            await new Promise((resolve) => setTimeout(resolve, 0));
            const deviceChangeListener = jest.fn();
            client.on(CALL_EVENT.DEVICE_CHANGE, deviceChangeListener);

            mockRoom.fire(RoomEvent.ActiveDeviceChanged, 'audioinput', switchedTo);

            expect(client.currentAudioInputDevice?.deviceId).toBe(expectedDeviceID);
            expect(deviceChangeListener).toHaveBeenCalledTimes(deviceChanges);
        });

        it('clears the input without DEVICE_FALLBACK when the last input is unplugged', async () => {
            (navigator.mediaDevices.enumerateDevices as jest.Mock).mockResolvedValue([inputDevice]);
            await client.connect({channelID: 'test-channel'});
            await client.setAudioInputDevice(inputDevice);

            const fallbackListener = jest.fn();
            const deviceChangeListener = jest.fn();
            client.on(CALL_EVENT.DEVICE_FALLBACK, fallbackListener);
            client.on(CALL_EVENT.DEVICE_CHANGE, deviceChangeListener);

            (navigator.mediaDevices.enumerateDevices as jest.Mock).mockResolvedValue([]);
            mockRoom.fire(RoomEvent.MediaDevicesChanged);
            await new Promise((resolve) => setTimeout(resolve, 0));

            expect(client.currentAudioInputDevice).toBeNull();
            expect(fallbackListener).not.toHaveBeenCalled();
            expect(deviceChangeListener).toHaveBeenCalled();
        });

        describe('speaker sync on device change', () => {
            let fallbackListener: jest.Mock;
            let deviceChangeListener: jest.Mock;

            beforeEach(async () => {
                await client.connect({channelID: 'test-channel'});
                fallbackListener = jest.fn();
                deviceChangeListener = jest.fn();
                client.on(CALL_EVENT.DEVICE_FALLBACK, fallbackListener);
                client.on(CALL_EVENT.DEVICE_CHANGE, deviceChangeListener);
            });

            async function pickSpeaker(device: MediaDeviceInfo) {
                await client.setAudioOutputDevice(device);
                mockRoom.switchActiveDevice.mockClear();
                deviceChangeListener.mockClear();
            }

            // LiveKit runs its own speaker fallback before it emits MediaDevicesChanged,
            // so liveKitSpeakerId is the speaker it is already using.
            async function changeDevices(devices: MediaDeviceInfo[], liveKitSpeakerId?: string) {
                mockRoom.getActiveDevice.mockImplementation((kind: MediaDeviceKind) => (kind === 'audiooutput' ? liveKitSpeakerId : undefined));
                (navigator.mediaDevices.enumerateDevices as jest.Mock).mockResolvedValue(devices);
                mockRoom.fire(RoomEvent.MediaDevicesChanged);
                await new Promise((resolve) => setTimeout(resolve, 0));
            }

            it('follows the speaker LiveKit moved to when the active one is unplugged (Chrome/Firefox)', async () => {
                await pickSpeaker(outputDevice2);

                await changeDevices([outputDevice], 'spk-1');

                expect(mockRoom.switchActiveDevice).not.toHaveBeenCalled();
                expect(client.currentAudioOutputDevice).toBe(outputDevice);
                expect(fallbackListener).toHaveBeenCalledWith(outputDevice);
                expect(deviceChangeListener).toHaveBeenCalled();
            });

            it('falls back to the first speaker when LiveKit reports none (Safari)', async () => {
                await pickSpeaker(outputDevice2);

                await changeDevices([outputDevice]);

                expect(mockRoom.switchActiveDevice).not.toHaveBeenCalled();
                expect(client.currentAudioOutputDevice).toBe(outputDevice);
                expect(fallbackListener).toHaveBeenCalledWith(outputDevice);
            });

            it('leaves the speaker unset when none was ever picked', async () => {
                await changeDevices([outputDevice2], 'spk-2');

                expect(client.currentAudioOutputDevice).toBeNull();
                expect(fallbackListener).not.toHaveBeenCalled();
            });

            it('clears the speaker without DEVICE_FALLBACK when the last one is unplugged', async () => {
                await pickSpeaker(outputDevice);

                await changeDevices([], 'spk-1');

                expect(client.currentAudioOutputDevice).toBeNull();
                expect(fallbackListener).not.toHaveBeenCalled();
                expect(deviceChangeListener).toHaveBeenCalled();
            });

            it('follows LiveKit without DEVICE_FALLBACK when it moves the speaker while the old one is still listed (Firefox)', async () => {
                await pickSpeaker(outputDevice);

                await changeDevices([outputDevice2, outputDevice], 'spk-2');

                expect(mockRoom.switchActiveDevice).not.toHaveBeenCalled();
                expect(client.currentAudioOutputDevice).toBe(outputDevice2);
                expect(fallbackListener).not.toHaveBeenCalled();
                expect(deviceChangeListener).toHaveBeenCalled();
            });

            it('keeps the picked speaker when it is still listed and LiveKit reports one we do not list', async () => {
                await pickSpeaker(outputDevice2);

                await changeDevices([outputDevice, outputDevice2], 'default');

                expect(client.currentAudioOutputDevice).toBe(outputDevice2);
                expect(fallbackListener).not.toHaveBeenCalled();
            });
        });
    });

    describe('ensureMicrophoneTrack', () => {
        const builtInMic: MediaDeviceInfo = {
            deviceId: 'mic-1', kind: 'audioinput', label: 'Built-in Mic', groupId: 'g1', toJSON: () => ({}),
        } as MediaDeviceInfo;
        const usbMic: MediaDeviceInfo = {
            deviceId: 'mic-2', kind: 'audioinput', label: 'USB Mic', groupId: 'g2', toJSON: () => ({}),
        } as MediaDeviceInfo;

        function saveInput(deviceId: string, label: string) {
            window.localStorage.setItem(STORAGE_CALLS_DEFAULT_AUDIO_INPUT_KEY, JSON.stringify({deviceId, label}));
        }

        // Publishing makes the track the participant's mic publication, as LiveKit does.
        function publishAsMic() {
            const published: {pub?: {track: unknown; isMuted: boolean; mute: jest.Mock}} = {};
            mockRoom.localParticipant.publishTrack.mockImplementation(async (track: any) => {
                const pub = {track, isMuted: track.isMuted, mute: jest.fn()};
                published.pub = pub;
                mockRoom.localParticipant.getTrackPublication.mockImplementation(
                    (source: Track.Source) => (source === Track.Source.Microphone ? pub : undefined),
                );
                return pub;
            });
            return published;
        }

        async function join() {
            await client.connect({channelID: 'test-channel'});
            mockRoom.fire(RoomEvent.Connected);
            await new Promise((resolve) => setImmediate(resolve));
        }

        it('builds the Room with AUDIO_CAPTURE_DEFAULTS, which createTracks applies to the mic', () => {
            expect(Room).toHaveBeenCalledWith(expect.objectContaining({audioCaptureDefaults: AUDIO_CAPTURE_DEFAULTS}));
        });

        it('creates the mic with createTracks instead of getUserMedia and a hand-built LocalAudioTrack', async () => {
            const micTrack = makeMicTrack();
            mockRoom.localParticipant.createTracks.mockResolvedValueOnce([micTrack]);

            await join();

            expect(mockRoom.localParticipant.createTracks).toHaveBeenCalledTimes(1);
            expect(navigator.mediaDevices.getUserMedia).not.toHaveBeenCalled();
            expect(LocalAudioTrack).not.toHaveBeenCalled();
            expect(mockRoom.localParticipant.publishTrack).toHaveBeenCalledWith(micTrack);
        });

        it('publishes the mic already muted, with no publication-level mute afterwards', async () => {
            const micTrack = makeMicTrack();
            mockRoom.localParticipant.createTracks.mockResolvedValueOnce([micTrack]);
            const published = publishAsMic();

            await join();

            expect(micTrack.mute).toHaveBeenCalledTimes(1);
            expect(published.pub?.isMuted).toBe(true);
            expect(published.pub?.mute).not.toHaveBeenCalled();
        });

        it('stops the new track without publishing it when a mic was published during capture', async () => {
            const micTrack = makeMicTrack();
            mockRoom.localParticipant.createTracks.mockImplementationOnce(async () => {
                mockRoom.localParticipant.getTrackPublication.mockReturnValue({track: makeMicTrack()});
                return [micTrack];
            });

            await join();

            expect(micTrack.stop).toHaveBeenCalled();
            expect(mockRoom.localParticipant.publishTrack).not.toHaveBeenCalled();
        });

        it('stops the track when publishing fails, and still emits INIT_AUDIO', async () => {
            const micTrack = makeMicTrack();
            mockRoom.localParticipant.createTracks.mockResolvedValueOnce([micTrack]);
            mockRoom.localParticipant.publishTrack.mockRejectedValueOnce(new Error('publish failed'));
            const initAudioListener = jest.fn();
            client.on(CALL_EVENT.INIT_AUDIO, initAudioListener);

            await join();

            expect(micTrack.stop).toHaveBeenCalled();
            expect(initAudioListener).toHaveBeenCalled();
        });

        it('emits AudioInputPermissionsErr and publishes nothing when mic permission is denied', async () => {
            mockRoom.localParticipant.createTracks.mockRejectedValueOnce(Object.assign(new Error('Permission denied'), {name: 'NotAllowedError'}));
            const errorListener = jest.fn();
            client.on(CALL_EVENT.ERROR, errorListener);

            await join();

            expect(errorListener).toHaveBeenCalledWith(AudioInputPermissionsErr);
            expect(mockRoom.localParticipant.publishTrack).not.toHaveBeenCalled();
        });

        it('emits no error and fires DEVICE_CHANGE when no mic is found', async () => {
            mockRoom.localParticipant.createTracks.mockRejectedValueOnce(Object.assign(new Error('Requested device not found'), {name: 'NotFoundError'}));
            const errorListener = jest.fn();
            const deviceChangeListener = jest.fn();
            client.on(CALL_EVENT.ERROR, errorListener);
            client.on(CALL_EVENT.DEVICE_CHANGE, deviceChangeListener);

            await join();

            expect(errorListener).not.toHaveBeenCalled();
            expect(deviceChangeListener).toHaveBeenCalledWith({inputs: [], outputs: []});
            expect(mockRoom.localParticipant.publishTrack).not.toHaveBeenCalled();
        });

        describe('saved input device', () => {
            it('requests any mic when none is saved', async () => {
                await join();

                expect(mockRoom.localParticipant.createTracks).toHaveBeenCalledWith({audio: true});
            });

            it('requests the saved mic as a preference, not an exact match', async () => {
                saveInput('mic-2', 'USB Mic');
                (navigator.mediaDevices.enumerateDevices as jest.Mock).mockResolvedValue([builtInMic, usbMic]);

                await join();

                expect(mockRoom.localParticipant.createTracks).toHaveBeenCalledWith({audio: {deviceId: {ideal: 'mic-2'}}});
            });

            it('finds the saved mic by label when its ID has changed', async () => {
                saveInput('old-mic-2', 'USB Mic');
                (navigator.mediaDevices.enumerateDevices as jest.Mock).mockResolvedValue([builtInMic, usbMic]);

                await join();

                expect(mockRoom.localParticipant.createTracks).toHaveBeenCalledWith({audio: {deviceId: {ideal: 'mic-2'}}});
            });

            it('still requests the saved mic when the browser hides device IDs before permission', async () => {
                saveInput('mic-2', 'USB Mic');
                (navigator.mediaDevices.enumerateDevices as jest.Mock).mockResolvedValue([
                    {deviceId: '', kind: 'audioinput', label: '', groupId: '', toJSON: () => ({})},
                ]);

                await join();

                expect(mockRoom.localParticipant.createTracks).toHaveBeenCalledWith({audio: {deviceId: {ideal: 'mic-2'}}});
            });

            it('publishes whichever mic the browser falls back to when the saved one is missing', async () => {
                saveInput('gone-mic', 'Unplugged Mic');
                (navigator.mediaDevices.enumerateDevices as jest.Mock).mockResolvedValue([builtInMic]);
                const micTrack = makeMicTrack('mic-1');
                mockRoom.localParticipant.createTracks.mockResolvedValueOnce([micTrack]);
                publishAsMic();
                const errorListener = jest.fn();
                const initAudioListener = jest.fn();
                client.on(CALL_EVENT.ERROR, errorListener);
                client.on(CALL_EVENT.INIT_AUDIO, initAudioListener);

                await join();

                expect(mockRoom.localParticipant.createTracks).toHaveBeenCalledWith({audio: {deviceId: {ideal: 'gone-mic'}}});
                expect(mockRoom.localParticipant.publishTrack).toHaveBeenCalledWith(micTrack);
                expect(mockRoom.switchActiveDevice).not.toHaveBeenCalled();
                expect(errorListener).not.toHaveBeenCalled();
                expect(initAudioListener).toHaveBeenCalled();
            });

            it('still requests the saved mic and publishes it when listing devices fails', async () => {
                saveInput('mic-2', 'USB Mic');
                (Room.getLocalDevices as jest.Mock).mockRejectedValueOnce(new Error('enumerateDevices failed'));
                (navigator.mediaDevices.enumerateDevices as jest.Mock).mockResolvedValue([builtInMic, usbMic]);
                const micTrack = makeMicTrack('mic-2');
                mockRoom.localParticipant.createTracks.mockResolvedValueOnce([micTrack]);
                publishAsMic();
                const initAudioListener = jest.fn();
                client.on(CALL_EVENT.INIT_AUDIO, initAudioListener);

                await join();

                expect(mockRoom.localParticipant.createTracks).toHaveBeenCalledWith({audio: {deviceId: {ideal: 'mic-2'}}});
                expect(mockRoom.localParticipant.publishTrack).toHaveBeenCalledWith(micTrack);
                expect(initAudioListener).toHaveBeenCalled();
            });

            it('does not switch device again when the mic was captured on the saved one', async () => {
                saveInput('mic-2', 'USB Mic');
                (navigator.mediaDevices.enumerateDevices as jest.Mock).mockResolvedValue([builtInMic, usbMic]);
                mockRoom.localParticipant.createTracks.mockResolvedValueOnce([makeMicTrack('mic-2')]);
                publishAsMic();

                await join();

                expect(mockRoom.switchActiveDevice).not.toHaveBeenCalled();
                expect(client.currentAudioInputDevice).toBe(usbMic);
            });

            it('still switches to the saved mic when the browser captured another one', async () => {
                saveInput('mic-2', 'USB Mic');
                (navigator.mediaDevices.enumerateDevices as jest.Mock).mockResolvedValue([builtInMic, usbMic]);
                mockRoom.localParticipant.createTracks.mockResolvedValueOnce([makeMicTrack('mic-1')]);
                publishAsMic();

                await join();

                expect(mockRoom.switchActiveDevice).toHaveBeenCalledWith('audioinput', 'mic-2', true);
                expect(client.currentAudioInputDevice).toBe(usbMic);
            });
        });

        describe('mic status', () => {
            const settle = () => new Promise((resolve) => setTimeout(resolve, 0));
            let statuses: string[];

            beforeEach(() => {
                statuses = [];
                client.on(CALL_EVENT.MIC_STATUS_CHANGED, (status: string) => statuses.push(status));
                client.on(CALL_EVENT.ERROR, jest.fn());
            });

            test('is starting until the mic is set up, then ready', async () => {
                expect(client.getMicStatus()).toBe('starting');
                (navigator.mediaDevices.enumerateDevices as jest.Mock).mockResolvedValue([builtInMic]);
                mockRoom.localParticipant.createTracks.mockResolvedValueOnce([makeMicTrack()]);
                publishAsMic();

                await join();

                expect(client.getMicStatus()).toBe('ready');
                expect(statuses).toEqual(['ready']);
            });

            test.each([
                ['blocked when permission is denied', 'NotAllowedError', [builtInMic], 'blocked'],
                ['missing when no mic is found', 'NotFoundError', [], 'missing'],
                ['ready after any other capture error', 'AbortError', [builtInMic], 'ready'],
            ])('is %s', async (_, errorName, devices, expected) => {
                (navigator.mediaDevices.enumerateDevices as jest.Mock).mockResolvedValue(devices);
                mockRoom.localParticipant.createTracks.mockRejectedValueOnce(Object.assign(new Error('capture failed'), {name: errorName}));

                await join();
                await settle();

                expect(client.getMicStatus()).toBe(expected);
                expect(statuses).toEqual([expected]);
            });

            test('stays blocked rather than missing when the browser also lists no inputs', async () => {
                mockRoom.localParticipant.createTracks.mockRejectedValueOnce(Object.assign(new Error('denied'), {name: 'NotAllowedError'}));
                await join();

                (navigator.mediaDevices.enumerateDevices as jest.Mock).mockResolvedValue([]);
                mockRoom.fire(RoomEvent.MediaDevicesChanged);
                await settle();

                expect(client.getMicStatus()).toBe('blocked');
            });

            test('starts again when a mic is plugged in after none were found, until it is set up', async () => {
                (navigator.mediaDevices.enumerateDevices as jest.Mock).mockResolvedValue([]);
                mockRoom.localParticipant.createTracks.mockRejectedValueOnce(Object.assign(new Error('none'), {name: 'NotFoundError'}));
                await join();
                await settle();

                (navigator.mediaDevices.enumerateDevices as jest.Mock).mockResolvedValue([builtInMic]);
                mockRoom.localParticipant.createTracks.mockResolvedValueOnce([makeMicTrack()]);
                publishAsMic();
                mockRoom.fire(RoomEvent.MediaDevicesChanged);
                await settle();
                await settle();

                expect(statuses).toEqual(['missing', 'starting', 'ready']);
            });

            test('stops starting when a plugged in mic is listed but capturing it finds nothing', async () => {
                (navigator.mediaDevices.enumerateDevices as jest.Mock).mockResolvedValue([]);
                mockRoom.localParticipant.createTracks.mockRejectedValueOnce(Object.assign(new Error('none'), {name: 'NotFoundError'}));
                await join();
                await settle();

                (navigator.mediaDevices.enumerateDevices as jest.Mock).mockResolvedValue([builtInMic]);
                mockRoom.localParticipant.createTracks.mockRejectedValueOnce(Object.assign(new Error('not ready'), {name: 'NotFoundError'}));
                mockRoom.fire(RoomEvent.MediaDevicesChanged);
                await settle();
                await settle();

                expect(statuses).toEqual(['missing', 'starting', 'ready']);
            });

            test('device changes leave a working mic ready', async () => {
                (navigator.mediaDevices.enumerateDevices as jest.Mock).mockResolvedValue([builtInMic]);
                mockRoom.localParticipant.createTracks.mockResolvedValueOnce([makeMicTrack()]);
                publishAsMic();
                await join();

                (navigator.mediaDevices.enumerateDevices as jest.Mock).mockResolvedValue([builtInMic, usbMic]);
                mockRoom.fire(RoomEvent.MediaDevicesChanged);
                await settle();

                expect(statuses).toEqual(['ready']);
            });
        });

        it('mutex prevents double publishTrack when Connected and MediaDevicesChanged race concurrently (Safari)', async () => {
            // Safari does not expose mic devices via enumerateDevices() until permission is
            // granted, so the initial input count is 0. When the user clicks Allow, Safari
            // fires mediadeviceschange — which triggers a second ensureMicrophoneTrack() call
            // while the first (from handleConnected) is still suspended inside createTracks().
            // Both calls would otherwise race past the !getTrackPublication guard and publish
            // two tracks. The micTrackEnsureInProgress mutex must block the second call.

            let resolveCreateTracks!: (tracks: unknown[]) => void;

            // First createTracks call (from handleConnected) is deferred until we manually
            // resolve it. Second call (if the mutex fails) would resolve immediately with a
            // track, proving a second publishTrack was attempted.
            mockRoom.localParticipant.createTracks
                .mockReturnValueOnce(new Promise((resolve) => {
                    resolveCreateTracks = resolve;
                }))
                .mockResolvedValueOnce([makeMicTrack()]);

            // Simulate Safari: no inputs visible before permission.
            (navigator.mediaDevices.enumerateDevices as jest.Mock).mockResolvedValue([]);

            await client.connect({channelID: 'test-channel'});

            // RoomEvent.Connected triggers the first ensureMicrophoneTrack(), which suspends
            // at the deferred createTracks and sets micTrackEnsureInProgress = true.
            mockRoom.fire(RoomEvent.Connected);

            // Permission is granted — Safari fires mediadeviceschange with the new input.
            // handleMediaDevicesChanged sees prevInputCount=0 → newCount=1 → no published
            // track → calls ensureMicrophoneTrack() again. The mutex must block it.
            const safariInputDevice: MediaDeviceInfo = {
                deviceId: 'mic-1', kind: 'audioinput', label: 'Built-in Mic', groupId: 'g1', toJSON: () => ({}),
            } as MediaDeviceInfo;
            (navigator.mediaDevices.enumerateDevices as jest.Mock).mockResolvedValue([safariInputDevice]);
            mockRoom.fire(RoomEvent.MediaDevicesChanged);

            // Let handleMediaDevicesChanged's enumerateDevices await settle.
            await new Promise((resolve) => setTimeout(resolve, 0));

            // Resolve createTracks — the first ensureMicrophoneTrack() completes and
            // publishes exactly one track.
            resolveCreateTracks([makeMicTrack()]);
            await new Promise((resolve) => setImmediate(resolve));

            expect(mockRoom.localParticipant.publishTrack).toHaveBeenCalledTimes(1);
        });
    });

    describe('room metadata', () => {
        const metadata = {
            host_id: 'host-user',
            recording: {type: 'recording', init_at: 1, start_at: 2, end_at: 0},
        };

        it('applies the metadata already on the room when it connects', async () => {
            mockRoom.metadata = JSON.stringify(metadata);
            const hostListener = jest.fn();
            const jobListener = jest.fn();
            client.on(CALL_EVENT.HOST_CHANGED, hostListener);
            client.on(CALL_EVENT.JOB_STATE, jobListener);

            await client.connect({channelID: 'test-channel'});
            mockRoom.fire(RoomEvent.Connected);

            // Metadata is delivered on connect, which is what lets it need no
            // separate resync path.
            expect(hostListener).toHaveBeenCalledWith('host-user');
            expect(jobListener).toHaveBeenCalledWith(metadata.recording);
        });

        it('applies subsequent metadata changes', async () => {
            await client.connect({channelID: 'test-channel'});
            const hostListener = jest.fn();
            client.on(CALL_EVENT.HOST_CHANGED, hostListener);

            mockRoom.fire(RoomEvent.RoomMetadataChanged, JSON.stringify({host_id: 'new-host'}));

            expect(hostListener).toHaveBeenCalledWith('new-host');
        });

        it('survives unparseable metadata without emitting', async () => {
            await client.connect({channelID: 'test-channel'});
            const hostListener = jest.fn();
            client.on(CALL_EVENT.HOST_CHANGED, hostListener);

            mockRoom.fire(RoomEvent.RoomMetadataChanged, 'not json');

            expect(hostListener).not.toHaveBeenCalled();
        });
    });

    describe('host control messages', () => {
        const encode = (payload: unknown) => new TextEncoder().encode(JSON.stringify(payload));

        it('stops the local screen share on a stop_screenshare command', async () => {
            await client.connect({channelID: 'test-channel'});

            // The server sends this through the admin API, so there is no sending
            // participant — the handler must not treat that as a reason to drop it.
            mockRoom.fire(
                RoomEvent.DataReceived,
                encode({action: 'stop_screenshare'}),
                undefined,
                undefined,
                CALL_MESSAGE_TOPICS.HOST_CONTROL,
            );

            await new Promise((resolve) => setImmediate(resolve));

            expect(mockRoom.localParticipant.setScreenShareEnabled).toHaveBeenCalledWith(false);
        });

        it('ignores a host command sent by a participant', async () => {
            await client.connect({channelID: 'test-channel'});

            mockRoom.fire(
                RoomEvent.DataReceived,
                encode({action: 'stop_screenshare'}),
                {sid: 'p1-sid', identity: 'user1___p1-session'},
                undefined,
                CALL_MESSAGE_TOPICS.HOST_CONTROL,
            );

            await new Promise((resolve) => setImmediate(resolve));

            expect(mockRoom.localParticipant.setScreenShareEnabled).not.toHaveBeenCalled();
        });

        it('ignores an unknown action', async () => {
            await client.connect({channelID: 'test-channel'});

            mockRoom.fire(
                RoomEvent.DataReceived,
                encode({action: 'do_something_else'}),
                undefined,
                undefined,
                CALL_MESSAGE_TOPICS.HOST_CONTROL,
            );

            await new Promise((resolve) => setImmediate(resolve));

            expect(mockRoom.localParticipant.setScreenShareEnabled).not.toHaveBeenCalled();
        });
    });

    describe('screen share', () => {
        // Models LiveKit's behavior: by the time LocalTrackPublished / TrackSubscribed
        // fires, the participant's getTrackPublication already returns the publication.
        // A video publication's videoTrack is the same object as its track.
        function setLocalScreenPublications(video?: {mediaStreamTrack: MediaStreamTrack}, audio?: {mediaStreamTrack: MediaStreamTrack}) {
            mockRoom.localParticipant.getTrackPublication.mockImplementation((source: Track.Source) => {
                if (source === Track.Source.ScreenShare && video) {
                    return {source, track: video, videoTrack: video};
                }
                if (source === Track.Source.ScreenShareAudio && audio) {
                    return {source, track: audio};
                }
                return null;
            });
        }

        function makeRemoteParticipant(identity: string, video?: {mediaStreamTrack: MediaStreamTrack}, audio?: {mediaStreamTrack: MediaStreamTrack}) {
            return {
                identity,
                kind: ParticipantKind.STANDARD,
                getTrackPublication: jest.fn((source: Track.Source) => {
                    if (source === Track.Source.ScreenShare && video) {
                        return {source, track: video, videoTrack: video};
                    }
                    if (source === Track.Source.ScreenShareAudio && audio) {
                        return {source, track: audio};
                    }
                    return null;
                }),
            };
        }

        // Models createScreenTracks: hands back unpublished tracks, and publishing
        // one makes the participant's getTrackPublication return that same track
        // object, as LiveKit does.
        function stubCapture(video: MediaStreamTrack, audio?: MediaStreamTrack) {
            const tracks: any[] = [{mediaStreamTrack: video, source: Track.Source.ScreenShare, stop: jest.fn()}];
            if (audio) {
                tracks.push({mediaStreamTrack: audio, source: Track.Source.ScreenShareAudio, stop: jest.fn()});
            }
            mockRoom.localParticipant.createScreenTracks.mockResolvedValueOnce(tracks);

            let publishedVideo = false;
            let publishedAudio = false;
            mockRoom.localParticipant.publishTrack.mockImplementation((track: any) => {
                if (track.source === Track.Source.ScreenShare) {
                    publishedVideo = true;
                } else if (track.source === Track.Source.ScreenShareAudio) {
                    publishedAudio = true;
                }
                setLocalScreenPublications(
                    publishedVideo ? tracks[0] : undefined,
                    publishedAudio ? tracks[1] : undefined,
                );
                mockRoom.fire(RoomEvent.LocalTrackPublished, {source: track.source, track}, mockRoom.localParticipant);
                return Promise.resolve();
            });
            return tracks;
        }

        it('captures then publishes a screen video track and emits the derived sharer', async () => {
            await client.connect({channelID: 'test-channel'});

            const [capturedVideo] = stubCapture({} as MediaStreamTrack);

            const listener = jest.fn();
            client.on(CALL_EVENT.SCREEN_SHARING_CHANGED, listener);

            const [track] = await client.shareScreen('', false);

            expect(mockRoom.localParticipant.createScreenTracks).toHaveBeenCalledWith({audio: false});
            expect(listener).toHaveBeenCalledWith(expect.objectContaining({
                sessionID: 'me-session',
                userID: 'me-id',
                isLocal: true,
            }));

            // The event and the caller get the same LiveKit track to attach.
            expect(track).toBe(capturedVideo);
            expect(listener.mock.calls.at(-1)?.[0].track).toBe(capturedVideo);
        });

        it('hands out only the video track and does not re-emit when the share audio is published after it', async () => {
            await client.connect({channelID: 'test-channel'});

            const [capturedVideo] = stubCapture({} as MediaStreamTrack, {} as MediaStreamTrack);

            const listener = jest.fn();
            client.on(CALL_EVENT.SCREEN_SHARING_CHANGED, listener);

            const [track] = await client.shareScreen('', true);

            expect(mockRoom.localParticipant.publishTrack).toHaveBeenCalledTimes(2);
            expect(listener).toHaveBeenCalledTimes(1);
            expect(listener).toHaveBeenCalledWith(expect.objectContaining({track: capturedVideo}));
            expect(track).toBe(capturedVideo);
        });

        test('publishes the share audio with music options and a music hint, and the video with the defaults and a detail hint', async () => {
            await client.connect({channelID: 'test-channel'});

            const [capturedVideo, capturedAudio] = stubCapture({} as MediaStreamTrack, {} as MediaStreamTrack);

            await client.shareScreen('', true);

            expect(mockRoom.localParticipant.publishTrack).toHaveBeenNthCalledWith(1, capturedVideo, undefined);
            expect(mockRoom.localParticipant.publishTrack).toHaveBeenNthCalledWith(2, capturedAudio, SCREEN_SHARE_AUDIO_PUBLISH_OPTIONS);
            expect(capturedAudio.mediaStreamTrack.contentHint).toBe('music');
            expect(capturedVideo.mediaStreamTrack.contentHint).toBe('detail');
        });

        it('bails without publishing when someone else starts sharing while the picker is open', async () => {
            await client.connect({channelID: 'test-channel'});

            const captured: any = {mediaStreamTrack: {}, source: Track.Source.ScreenShare, stop: jest.fn()};

            // The competing share appears only once capture resolves, which is the
            // window the pre-capture check cannot see — the user was in the picker.
            mockRoom.localParticipant.createScreenTracks.mockImplementationOnce(() => {
                mockRoom.remoteParticipants.set('p1', makeRemoteParticipant('user1___p1-session', {mediaStreamTrack: {} as MediaStreamTrack}));
                return Promise.resolve([captured]);
            });

            const result = await client.shareScreen('', false);

            expect(result).toEqual([null, 'already-sharing']);
            expect(mockRoom.localParticipant.publishTrack).not.toHaveBeenCalled();

            // The capture is released rather than left running with nobody receiving it.
            expect(captured.stop).toHaveBeenCalled();
        });

        describe('desktop (Electron) source picker', () => {
            beforeEach(() => {
                (window as any).desktop = {version: '5.7.0'};
                (getScreenStream as jest.Mock).mockReset();
                (LocalVideoTrack as unknown as jest.Mock).mockClear();
                (LocalAudioTrack as unknown as jest.Mock).mockClear();
            });

            afterEach(() => {
                delete (window as any).desktop;
            });

            it('captures the chosen sourceID via getScreenStream and publishes it as a ScreenShare track', async () => {
                await client.connect({channelID: 'test-channel'});

                const videoTrack = {} as MediaStreamTrack;
                (getScreenStream as jest.Mock).mockResolvedValue({
                    getVideoTracks: () => [videoTrack],
                    getAudioTracks: () => [],
                });

                // Mirror LiveKit: publishing fires LocalTrackPublished and the participant's
                // getTrackPublication starts reflecting the new screen-share publication.
                mockRoom.localParticipant.publishTrack.mockImplementation((track: any) => {
                    if (track.source === Track.Source.ScreenShare) {
                        setLocalScreenPublications(track);
                        mockRoom.fire(
                            RoomEvent.LocalTrackPublished,
                            {source: Track.Source.ScreenShare, track: {mediaStreamTrack: videoTrack}},
                            mockRoom.localParticipant,
                        );
                    }
                    return Promise.resolve();
                });

                const listener = jest.fn();
                client.on(CALL_EVENT.SCREEN_SHARING_CHANGED, listener);

                const result = await client.shareScreen('screen:1:0', false);

                expect(getScreenStream).toHaveBeenCalledWith('screen:1:0', false);
                expect(mockRoom.localParticipant.createScreenTracks).not.toHaveBeenCalled();

                // Published the captured video track, tagged as ScreenShare.
                expect(LocalVideoTrack).toHaveBeenCalledWith(videoTrack, undefined, false);
                const publishedVideo = mockRoom.localParticipant.publishTrack.mock.calls[0][0];
                expect(publishedVideo.source).toBe(Track.Source.ScreenShare);

                expect(listener).toHaveBeenCalledWith(expect.objectContaining({
                    sessionID: 'me-session',
                    isLocal: true,
                }));
                expect(result[0]).toBe(publishedVideo);
            });

            it('also publishes the system-audio track as ScreenShareAudio when withAudio is true', async () => {
                await client.connect({channelID: 'test-channel'});

                const videoTrack = {} as MediaStreamTrack;
                const audioTrack = {} as MediaStreamTrack;
                (getScreenStream as jest.Mock).mockResolvedValue({
                    getVideoTracks: () => [videoTrack],
                    getAudioTracks: () => [audioTrack],
                });

                await client.shareScreen('screen:1:0', true);

                expect(getScreenStream).toHaveBeenCalledWith('screen:1:0', true);
                expect(LocalVideoTrack).toHaveBeenCalledWith(videoTrack, undefined, false);
                expect(LocalAudioTrack).toHaveBeenCalledWith(audioTrack, undefined, false);

                const sources = mockRoom.localParticipant.publishTrack.mock.calls.map((c: any[]) => c[0].source);
                expect(sources).toEqual([Track.Source.ScreenShare, Track.Source.ScreenShareAudio]);

                const options = mockRoom.localParticipant.publishTrack.mock.calls.map((c: any[]) => c[1]);
                expect(options).toEqual([undefined, SCREEN_SHARE_AUDIO_PUBLISH_OPTIONS]);
                expect(audioTrack.contentHint).toBe('music');
                expect(videoTrack.contentHint).toBe('detail');
            });

            it('returns capture-error without publishing when getScreenStream yields no stream', async () => {
                await client.connect({channelID: 'test-channel'});

                (getScreenStream as jest.Mock).mockResolvedValue(null);

                const result = await client.shareScreen('screen:1:0', false);

                expect(result).toEqual([null, 'capture-error']);
                expect(mockRoom.localParticipant.publishTrack).not.toHaveBeenCalled();
            });

            it('returns permission-denied when the desktop capture is denied', async () => {
                await client.connect({channelID: 'test-channel'});

                (getScreenStream as jest.Mock).mockRejectedValue(Object.assign(new Error('Permission denied'), {name: 'NotAllowedError'}));

                const result = await client.shareScreen('screen:1:0', false);

                expect(result).toEqual([null, 'permission-denied']);
                expect(mockRoom.localParticipant.publishTrack).not.toHaveBeenCalled();
            });
        });

        it('leaves the browser "Stop sharing" bar to LiveKit, which unpublishes the share', async () => {
            await client.connect({channelID: 'test-channel'});

            const videoTrack: any = {};
            const audioTrack: any = {};
            const [capturedVideo] = stubCapture(videoTrack, audioTrack);
            await client.shareScreen('', true);

            expect(videoTrack.onended).toBeUndefined();
            expect(audioTrack.onended).toBeUndefined();

            const listener = jest.fn();
            client.on(CALL_EVENT.SCREEN_SHARING_CHANGED, listener);

            // The bar ends both tracks and LiveKit's own ended listener unpublishes
            // each one, clearing its publication before firing LocalTrackUnpublished.
            setLocalScreenPublications(capturedVideo);
            mockRoom.fire(
                RoomEvent.LocalTrackUnpublished,
                {source: Track.Source.ScreenShareAudio},
                mockRoom.localParticipant,
            );
            setLocalScreenPublications();
            mockRoom.fire(
                RoomEvent.LocalTrackUnpublished,
                {source: Track.Source.ScreenShare},
                mockRoom.localParticipant,
            );

            expect(listener).toHaveBeenLastCalledWith(null);
            expect(client.getLocalScreenTrack()).toBeNull();
            expect(mockRoom.localParticipant.setScreenShareEnabled).not.toHaveBeenCalled();
        });

        it('clears the derived sharer on LocalTrackUnpublished for ScreenShare', async () => {
            await client.connect({channelID: 'test-channel'});

            const videoTrack = {} as MediaStreamTrack;
            stubCapture(videoTrack);
            await client.shareScreen();

            const listener = jest.fn();
            client.on(CALL_EVENT.SCREEN_SHARING_CHANGED, listener);

            // LiveKit clears the publication before firing LocalTrackUnpublished.
            setLocalScreenPublications();
            mockRoom.fire(
                RoomEvent.LocalTrackUnpublished,
                {source: Track.Source.ScreenShare},
                mockRoom.localParticipant,
            );

            expect(listener).toHaveBeenCalledWith(null);
            expect(client.getLocalScreenTrack()).toBeNull();
        });

        it('unpublishes and stops screen share audio left published when only the video is unpublished', async () => {
            await client.connect({channelID: 'test-channel'});

            const audioTrack = {} as MediaStreamTrack;
            stubCapture({} as MediaStreamTrack, audioTrack);
            await client.shareScreen('', true);

            const listener = jest.fn();
            client.on(CALL_EVENT.SCREEN_SHARING_CHANGED, listener);

            const screenAudio = {mediaStreamTrack: audioTrack};
            setLocalScreenPublications(undefined, screenAudio);
            mockRoom.fire(
                RoomEvent.LocalTrackUnpublished,
                {source: Track.Source.ScreenShare, track: {mediaStreamTrack: {readyState: 'ended'}}},
                mockRoom.localParticipant,
            );

            expect(listener).toHaveBeenCalledWith(null);
            expect(mockRoom.localParticipant.unpublishTrack).toHaveBeenCalledWith(screenAudio, true);
        });

        it('keeps screen share audio when LiveKit unpublishes a still-live video to republish it on reconnect', async () => {
            await client.connect({channelID: 'test-channel'});

            const audioTrack = {} as MediaStreamTrack;
            stubCapture({} as MediaStreamTrack, audioTrack);
            await client.shareScreen('', true);

            const screenAudio = {mediaStreamTrack: audioTrack, stop: jest.fn()};
            setLocalScreenPublications(undefined, screenAudio);
            mockRoom.fire(
                RoomEvent.LocalTrackUnpublished,
                {source: Track.Source.ScreenShare, track: {mediaStreamTrack: {readyState: 'live'}}},
                mockRoom.localParticipant,
            );

            expect(mockRoom.localParticipant.unpublishTrack).not.toHaveBeenCalled();
            expect(screenAudio.stop).not.toHaveBeenCalled();
        });

        it('recomputes the derived sharer when only the local ScreenShareAudio is unpublished', async () => {
            await client.connect({channelID: 'test-channel'});

            const [capturedVideo] = stubCapture({} as MediaStreamTrack, {} as MediaStreamTrack);
            await client.shareScreen('', true);

            const recompute = jest.spyOn(client as unknown as {emitScreenSharingSession(): void}, 'emitScreenSharingSession');
            const listener = jest.fn();
            client.on(CALL_EVENT.SCREEN_SHARING_CHANGED, listener);

            // The video is untouched, so the recompute finds nothing to tell consumers.
            setLocalScreenPublications(capturedVideo);
            mockRoom.fire(
                RoomEvent.LocalTrackUnpublished,
                {source: Track.Source.ScreenShareAudio},
                mockRoom.localParticipant,
            );

            expect(recompute).toHaveBeenCalledTimes(1);
            expect(listener).not.toHaveBeenCalled();
            expect(client.getLocalScreenTrack()).toBe(capturedVideo);

            // Screen events can be dropped, so when the audio event is the first to
            // find the video gone as well, it clears the sharer.
            setLocalScreenPublications();
            mockRoom.fire(
                RoomEvent.LocalTrackUnpublished,
                {source: Track.Source.ScreenShareAudio},
                mockRoom.localParticipant,
            );

            expect(listener).toHaveBeenCalledTimes(1);
            expect(listener).toHaveBeenCalledWith(null);
            expect(mockRoom.localParticipant.unpublishTrack).not.toHaveBeenCalled();
        });

        it('emits the derived sharer when a remote ScreenShare track is subscribed', async () => {
            await client.connect({channelID: 'test-channel'});
            const listener = jest.fn();
            client.on(CALL_EVENT.SCREEN_SHARING_CHANGED, listener);

            const video = {mediaStreamTrack: {} as MediaStreamTrack};
            const remoteParticipant = makeRemoteParticipant('user1___p1-session', video);
            mockRoom.remoteParticipants.set('p1', remoteParticipant);

            mockRoom.fire(
                RoomEvent.TrackSubscribed,
                {source: Track.Source.ScreenShare, ...video},
                {},
                remoteParticipant,
            );

            expect(listener).toHaveBeenCalledWith(expect.objectContaining({
                sessionID: 'p1-session',
                userID: 'user1',
                isLocal: false,
            }));
            const emitted = listener.mock.calls[0][0];
            expect(emitted.track).toBe(video);
        });

        it('names a remote sharer with a null track when announced, then emits the track once subscribed', async () => {
            await client.connect({channelID: 'test-channel'});

            const video = {mediaStreamTrack: {} as MediaStreamTrack};
            const remoteParticipant = makeRemoteParticipant('user1___p1-session');
            (remoteParticipant.getTrackPublication as jest.Mock).mockImplementation((source: Track.Source) => {
                return source === Track.Source.ScreenShare ? {source} : null;
            });
            mockRoom.remoteParticipants.set('p1', remoteParticipant);

            const listener = jest.fn();
            client.on(CALL_EVENT.SCREEN_SHARING_CHANGED, listener);

            mockRoom.fire(
                RoomEvent.TrackPublished,
                {source: Track.Source.ScreenShare},
                remoteParticipant,
            );

            (remoteParticipant.getTrackPublication as jest.Mock).mockImplementation((source: Track.Source) => {
                return source === Track.Source.ScreenShare ? {source, track: video, videoTrack: video} : null;
            });
            mockRoom.fire(
                RoomEvent.TrackSubscribed,
                {source: Track.Source.ScreenShare, ...video},
                {},
                remoteParticipant,
            );

            expect(listener).toHaveBeenCalledTimes(2);
            expect(listener.mock.calls[0][0]).toEqual(expect.objectContaining({sessionID: 'p1-session', track: null}));
            expect(listener.mock.calls[1][0]).toEqual(expect.objectContaining({sessionID: 'p1-session', track: video}));
        });

        it('does not re-emit when the remote share audio is subscribed after its video', async () => {
            await client.connect({channelID: 'test-channel'});

            const video = {mediaStreamTrack: {} as MediaStreamTrack};
            const audioTrack = {} as MediaStreamTrack;
            const remoteParticipant = makeRemoteParticipant('user1___p1-session', video);
            mockRoom.remoteParticipants.set('p1', remoteParticipant);

            const listener = jest.fn();
            client.on(CALL_EVENT.SCREEN_SHARING_CHANGED, listener);

            mockRoom.fire(
                RoomEvent.TrackSubscribed,
                {source: Track.Source.ScreenShare, ...video},
                {},
                remoteParticipant,
            );

            // Audio joins the participant's publications, then its event fires.
            (remoteParticipant.getTrackPublication as jest.Mock).mockImplementation((source: Track.Source) => {
                if (source === Track.Source.ScreenShare) {
                    return {source, trackSid: 'video-sid', track: video, videoTrack: video};
                }
                if (source === Track.Source.ScreenShareAudio) {
                    return {source, trackSid: 'audio-sid', track: {mediaStreamTrack: audioTrack}};
                }
                return null;
            });
            mockRoom.fire(
                RoomEvent.TrackSubscribed,
                {...makeRemoteAudioTrack(Track.Source.ScreenShareAudio), mediaStreamTrack: audioTrack},
                {},
                remoteParticipant,
            );

            // The audio plays through its own element instead.
            expect(listener).toHaveBeenCalledTimes(1);
            expect(listener).toHaveBeenCalledWith(expect.objectContaining({track: video}));
        });

        it('re-emits when the same sharer\'s video track object changes', async () => {
            await client.connect({channelID: 'test-channel'});

            const firstVideo = {mediaStreamTrack: {} as MediaStreamTrack};
            const secondVideo = {mediaStreamTrack: {} as MediaStreamTrack};
            const remoteParticipant = makeRemoteParticipant('user1___p1-session', firstVideo);
            mockRoom.remoteParticipants.set('p1', remoteParticipant);

            const listener = jest.fn();
            client.on(CALL_EVENT.SCREEN_SHARING_CHANGED, listener);

            mockRoom.fire(
                RoomEvent.TrackSubscribed,
                {source: Track.Source.ScreenShare, ...firstVideo},
                {},
                remoteParticipant,
            );

            (remoteParticipant.getTrackPublication as jest.Mock).mockImplementation((source: Track.Source) => {
                return source === Track.Source.ScreenShare ? {source, track: secondVideo, videoTrack: secondVideo} : null;
            });
            mockRoom.fire(
                RoomEvent.TrackSubscribed,
                {source: Track.Source.ScreenShare, ...secondVideo},
                {},
                remoteParticipant,
            );

            expect(listener).toHaveBeenCalledTimes(2);
            expect(listener.mock.calls[0][0].track).toBe(firstVideo);
            expect(listener.mock.calls[1][0]).toEqual(expect.objectContaining({sessionID: 'p1-session', track: secondVideo}));
        });

        it('clears the derived sharer when a remote ScreenShare track is unpublished', async () => {
            await client.connect({channelID: 'test-channel'});

            const remoteParticipant = makeRemoteParticipant('user1___p1-session', {mediaStreamTrack: {} as MediaStreamTrack});
            mockRoom.remoteParticipants.set('p1', remoteParticipant);
            mockRoom.fire(
                RoomEvent.TrackSubscribed,
                {source: Track.Source.ScreenShare, mediaStreamTrack: {}},
                {},
                remoteParticipant,
            );

            const listener = jest.fn();
            client.on(CALL_EVENT.SCREEN_SHARING_CHANGED, listener);

            // LiveKit drops the publication before firing TrackUnpublished.
            (remoteParticipant.getTrackPublication as jest.Mock).mockReturnValue(null);
            mockRoom.fire(
                RoomEvent.TrackUnpublished,
                {source: Track.Source.ScreenShare},
                remoteParticipant,
            );

            expect(listener).toHaveBeenCalledWith(null);
        });

        it('clears the derived sharer when the sharer disconnects, which fires no track event', async () => {
            await client.connect({channelID: 'test-channel'});

            const remoteParticipant = makeRemoteParticipant('user1___p1-session', {mediaStreamTrack: {} as MediaStreamTrack});
            mockRoom.remoteParticipants.set('p1', remoteParticipant);
            mockRoom.fire(
                RoomEvent.TrackSubscribed,
                {source: Track.Source.ScreenShare, mediaStreamTrack: {}},
                {},
                remoteParticipant,
            );

            const listener = jest.fn();
            client.on(CALL_EVENT.SCREEN_SHARING_CHANGED, listener);

            mockRoom.remoteParticipants.delete('p1');
            mockRoom.fire(RoomEvent.ParticipantDisconnected, remoteParticipant);

            expect(listener).toHaveBeenCalledWith(null);
        });

        it('presents the lowest session id when two participants share at once', async () => {
            await client.connect({channelID: 'test-channel'});

            const listener = jest.fn();
            client.on(CALL_EVENT.SCREEN_SHARING_CHANGED, listener);

            // Inserted highest-first so a correct result cannot come from map order.
            const late = makeRemoteParticipant('user2___zzz-session', {mediaStreamTrack: {} as MediaStreamTrack});
            const early = makeRemoteParticipant('user1___aaa-session', {mediaStreamTrack: {} as MediaStreamTrack});
            mockRoom.remoteParticipants.set('p2', late);
            mockRoom.remoteParticipants.set('p1', early);

            mockRoom.fire(
                RoomEvent.TrackSubscribed,
                {source: Track.Source.ScreenShare, mediaStreamTrack: {}},
                {},
                late,
            );

            expect(listener).toHaveBeenLastCalledWith(expect.objectContaining({sessionID: 'aaa-session'}));
        });

        it('does not re-emit when a recompute finds the same sharer and tracks', async () => {
            await client.connect({channelID: 'test-channel'});

            const videoTrack = {} as MediaStreamTrack;
            const remoteParticipant = makeRemoteParticipant('user1___p1-session', {mediaStreamTrack: videoTrack});
            mockRoom.remoteParticipants.set('p1', remoteParticipant);

            const listener = jest.fn();
            client.on(CALL_EVENT.SCREEN_SHARING_CHANGED, listener);

            const subscribe = () => mockRoom.fire(
                RoomEvent.TrackSubscribed,
                {source: Track.Source.ScreenShare, mediaStreamTrack: videoTrack},
                {},
                remoteParticipant,
            );
            subscribe();
            subscribe();

            // A duplicated event must not make every consumer re-render.
            expect(listener).toHaveBeenCalledTimes(1);
        });

        it('getRemoteScreenTrack finds the sharer among remoteParticipants', async () => {
            await client.connect({channelID: 'test-channel'});

            const video = {mediaStreamTrack: {} as MediaStreamTrack};
            const sharer = makeRemoteParticipant('user1___p1-session', video);
            const nonSharer = makeRemoteParticipant('user2___p2-session');
            mockRoom.remoteParticipants.set('p1', sharer);
            mockRoom.remoteParticipants.set('p2', nonSharer);

            expect(client.getRemoteScreenTrack()).toBe(video);
        });

        it('getRemoteScreenTrack returns null when no remote participant is sharing', async () => {
            await client.connect({channelID: 'test-channel'});
            mockRoom.remoteParticipants.set('p1', makeRemoteParticipant('user1___p1-session'));
            expect(client.getRemoteScreenTrack()).toBeNull();
        });

        it('unshareScreen calls setScreenShareEnabled(false)', async () => {
            await client.connect({channelID: 'test-channel'});
            await client.unshareScreen();

            expect(mockRoom.localParticipant.setScreenShareEnabled).toHaveBeenCalledWith(false);
        });

        it('unshareScreen returns early when not connected', async () => {
            // No connect() — isRoomConnected stays false.
            await client.unshareScreen();

            expect(mockRoom.localParticipant.setScreenShareEnabled).not.toHaveBeenCalled();
        });

        it('unshareScreen does NOT emit ERROR when setScreenShareEnabled rejects', async () => {
            await client.connect({channelID: 'test-channel'});

            mockRoom.localParticipant.setScreenShareEnabled.mockRejectedValueOnce(new Error('unpublish failed'));
            const errorListener = jest.fn();
            client.on(CALL_EVENT.ERROR, errorListener);

            await client.unshareScreen();

            expect(errorListener).not.toHaveBeenCalled();
        });

        it('shareScreen returns the existing track without publishing when this client is already sharing', async () => {
            await client.connect({channelID: 'test-channel'});

            const video = {mediaStreamTrack: {} as MediaStreamTrack};

            // Simulate that this client already has an active screen share publication.
            setLocalScreenPublications(video);

            const [track] = await client.shareScreen();

            expect(track).toBe(video);
            expect(mockRoom.localParticipant.createScreenTracks).not.toHaveBeenCalled();
        });

        it('shareScreen captures shared audio without voice processing or the call\'s own audio', async () => {
            await client.connect({channelID: 'test-channel'});

            await client.shareScreen('', true);

            expect(mockRoom.localParticipant.createScreenTracks).toHaveBeenCalledWith({
                audio: expect.objectContaining({
                    echoCancellation: false,
                    noiseSuppression: false,
                    autoGainControl: false,
                    voiceIsolation: false,
                    restrictOwnAudio: true,
                }),
                systemAudio: 'include',
            });
        });

        it('shareScreen requests no audio and no systemAudio when withAudio is false', async () => {
            await client.connect({channelID: 'test-channel'});

            await client.shareScreen('', false);

            const [options] = mockRoom.localParticipant.createScreenTracks.mock.calls[0];
            expect(options).toEqual({audio: false});
            expect(options).not.toHaveProperty('systemAudio');
        });

        it('shareScreen returns already-sharing error without capturing when a remote participant is already sharing', async () => {
            await client.connect({channelID: 'test-channel'});

            const otherSharer = makeRemoteParticipant('user1___p1-session', {mediaStreamTrack: {} as MediaStreamTrack});
            mockRoom.remoteParticipants.set('p1', otherSharer);

            const result = await client.shareScreen();

            expect(result).toEqual([null, 'already-sharing']);
            expect(mockRoom.localParticipant.createScreenTracks).not.toHaveBeenCalled();
        });

        it('shareScreen returns capture-error and does NOT emit ERROR for a non-permission failure', async () => {
            await client.connect({channelID: 'test-channel'});

            // A generic failure (name !== NotAllowedError) is not classified as PermissionDenied.
            // The caller shows an inline alert for capture-error, so no call error modal.
            mockRoom.localParticipant.createScreenTracks.mockRejectedValueOnce(new Error('publish failed'));
            const errorListener = jest.fn();
            client.on(CALL_EVENT.ERROR, errorListener);

            const result = await client.shareScreen();

            expect(result).toEqual([null, 'capture-error']);
            expect(errorListener).not.toHaveBeenCalled();
        });

        // Dismissing the screen picker rejects getDisplayMedia with NotAllowedError, which LiveKit
        // re-throws from createScreenTracks. Browsers use the same error for a real block.
        test.each([
            ['the picker was closed', 'Permission denied by user'],
            ['the browser gives no reason', 'Permission denied'],
            ['the system blocked capture', 'Permission denied by system'],
        ])('shareScreen returns permission-denied and does not emit ERROR when %s', async (_, message) => {
            await client.connect({channelID: 'test-channel'});

            const notAllowed = Object.assign(new Error(message), {name: 'NotAllowedError'});
            mockRoom.localParticipant.createScreenTracks.mockRejectedValueOnce(notAllowed);
            const errorListener = jest.fn();
            client.on(CALL_EVENT.ERROR, errorListener);

            const result = await client.shareScreen();

            expect(result).toEqual([null, 'permission-denied']);
            expect(errorListener).not.toHaveBeenCalled();
        });
    });

    describe('shareScreenWithStream', () => {
        beforeEach(() => {
            (LocalVideoTrack as unknown as jest.Mock).mockClear();
            (LocalAudioTrack as unknown as jest.Mock).mockClear();
        });

        it('publishes video track as ScreenShare and returns true', async () => {
            await client.connect({channelID: 'test-channel'});

            const videoTrack = {stop: jest.fn()} as unknown as MediaStreamTrack;
            const stream = {
                getVideoTracks: () => [videoTrack],
                getAudioTracks: () => [],
                getTracks: () => [videoTrack],
                id: 'stream-id',
            } as unknown as MediaStream;

            const ok = await client.shareScreenWithStream(stream);

            expect(ok).toBe(true);
            expect(LocalVideoTrack).toHaveBeenCalledWith(videoTrack, undefined, false);
            const publishedVideo = mockRoom.localParticipant.publishTrack.mock.calls[0][0];
            expect(publishedVideo.source).toBe(Track.Source.ScreenShare);
        });

        it('also publishes audio track as ScreenShareAudio', async () => {
            await client.connect({channelID: 'test-channel'});

            const videoTrack = {stop: jest.fn()} as unknown as MediaStreamTrack;
            const audioTrack = {stop: jest.fn()} as unknown as MediaStreamTrack;
            const stream = {
                getVideoTracks: () => [videoTrack],
                getAudioTracks: () => [audioTrack],
                getTracks: () => [videoTrack, audioTrack],
                id: 'stream-id',
            } as unknown as MediaStream;

            const ok = await client.shareScreenWithStream(stream);

            expect(ok).toBe(true);
            const sources = mockRoom.localParticipant.publishTrack.mock.calls.map((c: any[]) => c[0].source);
            expect(sources).toEqual([Track.Source.ScreenShare, Track.Source.ScreenShareAudio]);

            const options = mockRoom.localParticipant.publishTrack.mock.calls.map((c: any[]) => c[1]);
            expect(options).toEqual([undefined, SCREEN_SHARE_AUDIO_PUBLISH_OPTIONS]);
            expect(audioTrack.contentHint).toBe('music');
            expect(videoTrack.contentHint).toBe('detail');
        });

        it('returns false and stops tracks when a remote participant is already sharing', async () => {
            await client.connect({channelID: 'test-channel'});

            mockRoom.remoteParticipants.set('other', {
                getTrackPublication: (source: Track.Source) => (source === Track.Source.ScreenShare ? {} : null),
            });

            const stopFn = jest.fn();
            const stream = {
                getVideoTracks: () => [],
                getAudioTracks: () => [],
                getTracks: () => [{stop: stopFn}],
            } as unknown as MediaStream;

            const ok = await client.shareScreenWithStream(stream);

            expect(ok).toBe(false);
            expect(stopFn).toHaveBeenCalled();
            expect(mockRoom.localParticipant.publishTrack).not.toHaveBeenCalled();

            mockRoom.remoteParticipants.clear();
        });

        it('returns false, unpublishes any partial tracks, and stops on publishTrack error', async () => {
            await client.connect({channelID: 'test-channel'});

            const videoTrack = {} as MediaStreamTrack;
            const stopFn = jest.fn();
            const stream = {
                getVideoTracks: () => [videoTrack],
                getAudioTracks: () => [],
                getTracks: () => [{stop: stopFn}],
            } as unknown as MediaStream;

            mockRoom.localParticipant.publishTrack.mockRejectedValueOnce(new Error('publish failed'));
            mockRoom.localParticipant.unpublishTrack = jest.fn().mockResolvedValue(undefined);

            const errorListener = jest.fn();
            client.on(CALL_EVENT.ERROR, errorListener);

            const ok = await client.shareScreenWithStream(stream);

            expect(ok).toBe(false);
            expect(stopFn).toHaveBeenCalled();
            expect(errorListener).not.toHaveBeenCalled();
        });
    });

    describe('mute / unmute', () => {
        it('unmute calls pub.unmute() on the existing mic publication', async () => {
            await client.connect({channelID: 'test-channel'});

            const mockPub = {isMuted: true, mute: jest.fn().mockResolvedValue(undefined), unmute: jest.fn().mockResolvedValue(undefined)};
            mockRoom.localParticipant.getTrackPublication.mockReturnValueOnce(mockPub);

            await client.unmute();

            expect(mockPub.unmute).toHaveBeenCalledTimes(1);
        });

        it('mute calls pub.mute() on the existing mic publication', async () => {
            await client.connect({channelID: 'test-channel'});

            const mockPub = {isMuted: false, mute: jest.fn().mockResolvedValue(undefined), unmute: jest.fn().mockResolvedValue(undefined)};
            mockRoom.localParticipant.getTrackPublication.mockReturnValueOnce(mockPub);

            await client.mute();

            expect(mockPub.mute).toHaveBeenCalledTimes(1);
        });

        test.each([
            {action: 'unmute', isMuted: false, event: CALL_EVENT.UNMUTE},
            {action: 'mute', isMuted: true, event: CALL_EVENT.MUTE},
        ] as const)('$action re-emits the local mic state when the track is already in it', async ({action, isMuted, event}) => {
            await client.connect({channelID: 'test-channel'});

            const mockPub = {isMuted, mute: jest.fn(), unmute: jest.fn()};
            mockRoom.localParticipant.getTrackPublication.mockReturnValueOnce(mockPub);
            const listener = jest.fn();
            client.on(event, listener);

            await client[action]();

            expect(mockPub[action]).not.toHaveBeenCalled();
            expect(listener).toHaveBeenCalledWith('me-session', 'me-id');
        });

        it('unmute is a no-op when no mic track is published', async () => {
            await client.connect({channelID: 'test-channel'});

            // getTrackPublication returns undefined by default — no track published yet.
            const errorListener = jest.fn();
            client.on(CALL_EVENT.ERROR, errorListener);

            await expect(client.unmute()).resolves.toBeUndefined();

            expect(errorListener).not.toHaveBeenCalled();
        });

        it('mute/unmute do not emit ERROR when pub throws', async () => {
            await client.connect({channelID: 'test-channel'});

            const mockPub = {
                isMuted: false,
                mute: jest.fn().mockRejectedValue(new Error('device in use')),
                unmute: jest.fn().mockRejectedValue(new Error('device in use')),
            };
            mockRoom.localParticipant.getTrackPublication.mockReturnValue(mockPub);

            const errorListener = jest.fn();
            client.on(CALL_EVENT.ERROR, errorListener);

            await expect(client.mute()).resolves.toBeUndefined();
            mockPub.isMuted = true;
            await expect(client.unmute()).resolves.toBeUndefined();

            expect(mockPub.mute).toHaveBeenCalledTimes(1);
            expect(mockPub.unmute).toHaveBeenCalledTimes(1);
            expect(errorListener).not.toHaveBeenCalled();
        });
    });

    describe('SDK error logging', () => {
        it('logs an error when a remote track subscription fails', () => {
            const storage = getPersistentStorage();
            storage.removeItem(STORAGE_CALLS_CLIENT_LOGS_KEY);

            mockRoom.fire(RoomEvent.TrackSubscriptionFailed, 'TR_abc', {identity: 'user1___sess1'}, undefined);

            flushLogsToAccumulated();
            const logs = storage.getItem(STORAGE_CALLS_CLIENT_LOGS_KEY) || '';
            expect(logs).toContain('track subscription failed for track TR_abc');
            expect(logs).toContain('user1');
        });

        it('logs an error on an encryption error', () => {
            const storage = getPersistentStorage();
            storage.removeItem(STORAGE_CALLS_CLIENT_LOGS_KEY);

            mockRoom.fire(RoomEvent.EncryptionError, new Error('boom'));

            flushLogsToAccumulated();
            expect(storage.getItem(STORAGE_CALLS_CLIENT_LOGS_KEY) || '').toContain('encryption error');
        });
    });

    describe('getStats', () => {
        // makeTrack builds a minimal stand-in for a LiveKit Local/RemoteTrack:
        // the fields trackMetadata() reads plus a getRTCStatsReport() returning
        // the given W3C stats map.
        const makeTrack = (opts: {
            sid: string;
            source: string;
            mstId: string;
            kind: string;
            streamID?: string;
            label?: string;
            enabled?: boolean;
            readyState?: string;
            report?: Map<string, any> | undefined;
            reportErr?: Error;
        }) => ({
            sid: opts.sid,
            source: opts.source,
            kind: opts.kind,
            mediaStream: opts.streamID ? {id: opts.streamID} : undefined,
            mediaStreamTrack: {
                id: opts.mstId,
                kind: opts.kind,
                label: opts.label ?? '',
                enabled: opts.enabled ?? true,
                readyState: opts.readyState ?? 'live',
            },
            getRTCStatsReport: opts.reportErr ? jest.fn().mockRejectedValue(opts.reportErr) : jest.fn().mockResolvedValue(opts.report),
        });

        const setPublications = (local: any[], remote: any[]) => {
            mockRoom.localParticipant.trackPublications = new Map(
                local.map((track, i) => [`local-pub-${i}`, {track}]),
            );
            mockRoom.remoteParticipants = new Map([
                ['remote-1', {
                    trackPublications: new Map(
                        remote.map((track, i) => [`remote-pub-${i}`, {track}]),
                    ),
                }],
            ]);
        };

        it('returns null when there is no room', async () => {
            (client as any).room = null;

            expect(await client.getStats()).toBeNull();
        });

        it('reports track metadata and parsed rtc stats from local and remote tracks', async () => {
            client.initTime = 1234;
            client.channelID = 'channel-abc';

            const localReport = new Map<string, any>([
                ['out-1', {id: 'out-1', type: 'outbound-rtp', ssrc: 111, kind: 'audio', bytesSent: 500}],
                ['cp-1', {id: 'cp-1', type: 'candidate-pair', state: 'succeeded', nominated: true, priority: 10, localCandidateId: 'lc-1', remoteCandidateId: 'rc-1'}],
                ['lc-1', {id: 'lc-1', type: 'local-candidate', candidateType: 'host'}],
                ['rc-1', {id: 'rc-1', type: 'remote-candidate', candidateType: 'srflx'}],
            ]);
            const remoteReport = new Map<string, any>([
                ['in-1', {id: 'in-1', type: 'inbound-rtp', ssrc: 222, kind: 'audio', bytesReceived: 700}],
            ]);

            const micTrack = makeTrack({sid: 'mic-sid', source: 'microphone', kind: 'audio', mstId: 'mic-mst', streamID: 'mic-stream', label: 'Default Mic', report: localReport});
            const remoteTrack = makeTrack({sid: 'rem-sid', source: 'microphone', kind: 'audio', mstId: 'rem-mst', streamID: 'rem-stream', report: remoteReport});
            setPublications([micTrack], [remoteTrack]);

            const stats = await client.getStats();

            expect(stats).not.toBeNull();
            expect(stats!.initTime).toBe(1234);
            expect(stats!.channelID).toBe('channel-abc');

            expect(stats!.tracksInfo).toEqual([
                {streamID: 'mic-stream', id: 'mic-mst', kind: 'audio', label: 'Default Mic', enabled: true, readyState: 'live'},
                {streamID: 'rem-stream', id: 'rem-mst', kind: 'audio', label: '', enabled: true, readyState: 'live'},
            ]);

            // SSRC stats from both reports are merged.
            expect(stats!.rtcStats!.ssrcStats[111].local.out).toMatchObject({bytesSent: 500, kind: 'audio'});
            expect(stats!.rtcStats!.ssrcStats[222].local.in).toMatchObject({bytesReceived: 700, kind: 'audio'});

            // ICE candidate-pair was parsed and its local/remote candidates resolved.
            expect(stats!.rtcStats!.iceStats.succeeded).toHaveLength(1);
            expect(stats!.rtcStats!.iceStats.succeeded[0]).toMatchObject({
                id: 'cp-1',
                nominated: true,
                local: {id: 'lc-1', candidateType: 'host'},
                remote: {id: 'rc-1', candidateType: 'srflx'},
            });
        });

        it('falls back to empty streamID when a track has no mediaStream', async () => {
            const track = makeTrack({sid: 's', source: 'microphone', kind: 'audio', mstId: 'm', report: new Map()});
            setPublications([track], []);

            const stats = await client.getStats();

            expect(stats!.tracksInfo[0].streamID).toBe('');
        });

        it('skips publications without a track', async () => {
            mockRoom.localParticipant.trackPublications = new Map([['pub-0', {track: undefined}]]);
            mockRoom.remoteParticipants = new Map();

            const stats = await client.getStats();

            expect(stats!.tracksInfo).toEqual([]);
            expect(stats!.rtcStats).toBeNull();
        });

        it('continues when a track fails to produce a stats report', async () => {
            const goodReport = new Map<string, any>([
                ['out-1', {id: 'out-1', type: 'outbound-rtp', ssrc: 111, kind: 'audio', bytesSent: 1}],
            ]);
            const good = makeTrack({sid: 'good', source: 'microphone', kind: 'audio', mstId: 'good-mst', report: goodReport});
            const bad = makeTrack({sid: 'bad', source: 'screen_share', kind: 'video', mstId: 'bad-mst', reportErr: new Error('peer gone')});
            setPublications([good, bad], []);

            const stats = await client.getStats();

            // Both tracks are still described; only the good report contributes stats.
            expect(stats!.tracksInfo).toHaveLength(2);
            expect(stats!.rtcStats!.ssrcStats[111].local.out).toMatchObject({bytesSent: 1});
        });

        it('returns null rtcStats when no track yields a report', async () => {
            const track = makeTrack({sid: 's', source: 'microphone', kind: 'audio', mstId: 'm', report: undefined});
            setPublications([track], []);

            const stats = await client.getStats();

            expect(stats!.tracksInfo).toHaveLength(1);
            expect(stats!.rtcStats).toBeNull();
        });
    });

    describe('video stats logging', () => {
        let debugSpy: jest.SpyInstance;

        const videoTrack = (sid: string, stat: Record<string, unknown>) => ({
            sid,
            kind: 'video',
            mediaStreamTrack: {id: `${sid}-mst`, kind: 'video', label: '', enabled: true, readyState: 'live'},
            getRTCStatsReport: jest.fn().mockResolvedValue(new Map([['rtp', stat]])),
        });

        const outbound = (fps: number) => ({type: 'outbound-rtp', ssrc: 1, kind: 'video', rid: 'h', frameWidth: 1920, frameHeight: 1080, framesPerSecond: fps, qualityLimitationReason: 'none'});
        const inbound = {type: 'inbound-rtp', ssrc: 2, kind: 'video', frameWidth: 1280, frameHeight: 720, framesPerSecond: 30, freezeCount: 0, framesDropped: 1};

        const setVideoPublications = (local: {track: any; source: string; muted?: boolean}[], remote: {track: any; source: string; muted?: boolean}[]) => {
            const pub = ({track, source, muted}: {track: any; source: string; muted?: boolean}) => [track.sid, {track, trackSid: track.sid, kind: Track.Kind.Video, source, isMuted: Boolean(muted)}];
            mockRoom.localParticipant.trackPublications = new Map(local.map(pub) as any);
            mockRoom.remoteParticipants = new Map([
                ['remote-1', {identity: 'user-b___session-b', trackPublications: new Map(remote.map(pub) as any)}],
            ]);
        };

        const videoLines = () => debugSpy.mock.calls.filter(([msg]) => String(msg).startsWith('CallClient: video stats changed'));

        beforeEach(() => {
            debugSpy = jest.spyOn(log, 'logDebug').mockImplementation(() => {});
        });

        afterEach(() => {
            debugSpy.mockRestore();
        });

        test('logs local and remote video stats once frames flow', async () => {
            setVideoPublications(
                [{track: videoTrack('TR_local', outbound(15)), source: Track.Source.ScreenShare}],
                [{track: videoTrack('TR_remote', inbound), source: Track.Source.Camera}],
            );

            await (client as any).pollStats();

            expect(videoLines()).toEqual([
                ['CallClient: video stats changed (local screen_share)', {sid: 'TR_local', layers: 'h:1920x1080@15', limit: 'none'}],
                ['CallClient: video stats changed (remote camera for user user-b)', {sid: 'TR_remote', layers: '1280x720@30', freezes: 0, dropped: 1}],
            ]);
        });

        test('does not log again within a minute, then logs a change that held', async () => {
            const track = videoTrack('TR_local', outbound(15));
            setVideoPublications([{track, source: Track.Source.Camera}], []);
            const now = jest.spyOn(Date, 'now').mockReturnValue(0);

            await (client as any).pollStats();
            track.getRTCStatsReport.mockResolvedValue(new Map([['rtp', outbound(5)]]));
            now.mockReturnValue(10_000);
            await (client as any).pollStats();

            expect(videoLines()).toHaveLength(1);

            now.mockReturnValue(60_000);
            await (client as any).pollStats();

            expect(videoLines()).toHaveLength(2);
            expect(videoLines()[1][1]).toMatchObject({layers: 'h:1920x1080@5'});
            now.mockRestore();
        });

        test('skips a muted camera and logs it afresh once unmuted', async () => {
            const track = videoTrack('TR_cam', outbound(30));
            setVideoPublications([{track, source: Track.Source.Camera}], []);
            await (client as any).pollStats();

            setVideoPublications([{track, source: Track.Source.Camera, muted: true}], []);
            await (client as any).pollStats();

            expect(videoLines()).toHaveLength(1);

            setVideoPublications([{track, source: Track.Source.Camera}], []);
            await (client as any).pollStats();

            expect(videoLines()).toHaveLength(2);
        });

        test('logs the configured capture and encoding when a camera is published', () => {
            const track = {
                mediaStreamTrack: {getSettings: () => ({width: 1280, height: 720, frameRate: 29.97})},
                sender: {getParameters: () => ({encodings: [{maxBitrate: 1_700_000, maxFramerate: 30}]})},
            };
            const pub = {trackSid: 'TR_cam', source: Track.Source.Camera, kind: Track.Kind.Video, isMuted: false, simulcasted: false, track};

            mockRoom.fire(RoomEvent.LocalTrackPublished, pub, mockRoom.localParticipant);

            expect(debugSpy).toHaveBeenCalledWith('CallClient: local camera track published', expect.objectContaining({
                sid: 'TR_cam',
                capture: '1280x720@30',
                simulcast: false,
                maxBitrate: 1_700_000,
                maxFps: 30,
            }));
        });

        test('logs the announced size when a remote screen share is subscribed', () => {
            const track = {sid: 'TR_ss', source: Track.Source.ScreenShare, kind: Track.Kind.Video, streamState: 'active', mediaStreamTrack: {}};
            const pub = {kind: Track.Kind.Video, dimensions: {width: 1920, height: 1080}, simulcasted: true};

            mockRoom.fire(RoomEvent.TrackSubscribed, track, pub, {identity: 'user-b___session-b'});

            expect(debugSpy).toHaveBeenCalledWith('CallClient: remote screen share stream subscribed for user user-b', expect.objectContaining({
                sid: 'TR_ss',
                dimensions: '1920x1080',
                simulcast: true,
            }));
        });
    });

    describe('camera', () => {
        const makeCamera = (deviceId: string, label: string) => ({deviceId, label, kind: 'videoinput', groupId: ''}) as MediaDeviceInfo;
        const builtIn = makeCamera('cam-1', 'Built-in Camera');
        const usb = makeCamera('cam-2', 'USB Camera');

        type CameraPub = {source: Track.Source; isMuted: boolean; isSubscribed: boolean; isDesired: boolean; setSubscribed: jest.Mock; videoTrack?: unknown; track?: unknown};

        const makeCameraPub = ({isMuted = false, isSubscribed = false, videoTrack}: Partial<CameraPub> = {}): CameraPub => ({
            source: Track.Source.Camera,
            isMuted,
            isSubscribed,
            isDesired: true,
            setSubscribed: jest.fn(),
            videoTrack,
        });

        const makeVideoTrack = () => ({sid: 'video-sid', source: Track.Source.Camera, kind: Track.Kind.Video});

        const makeRemote = (identity: string, cameraPub?: CameraPub, kind = ParticipantKind.STANDARD) => ({
            sid: `${identity}-sid`,
            identity,
            kind,
            attributes: {},
            getTrackPublication: jest.fn((source: Track.Source) => (source === Track.Source.Camera ? cameraPub : undefined)),
        });

        const setLocalCameraPub = (pub?: CameraPub) => {
            mockRoom.localParticipant.getTrackPublication.mockImplementation((source: Track.Source) => (source === Track.Source.Camera ? pub : undefined));
        };

        const mockCameras = (cameras: MediaDeviceInfo[]) => {
            (navigator.mediaDevices.enumerateDevices as jest.Mock).mockResolvedValue(cameras);
        };

        const saveCamera = (device: MediaDeviceInfo) => {
            window.localStorage.setItem(STORAGE_CALLS_DEFAULT_VIDEO_INPUT_KEY, JSON.stringify({deviceId: device.deviceId, label: device.label}));
        };

        let cameraChanged: jest.Mock;
        let cameraError: jest.Mock;

        // The camera as createTracks captures it; the mic capture at join gets nothing.
        const capturedCamera = {mediaStreamTrack: {id: 'camera-mst', stop: jest.fn(), getSettings: () => ({deviceId: 'cam-1'})}, constraints: {deviceId: {exact: 'cam-1'}}};
        const captureCamera = (capture: () => Promise<unknown[]>) => {
            mockRoom.localParticipant.createTracks.mockImplementation(async (options?: {video?: unknown}) => (options?.video ? capture() : []));
        };
        const failCameraCapture = (err: unknown) => captureCamera(() => Promise.reject(err));

        // The camera opens only when the test calls open(); `started` resolves once the capture is under way.
        const holdCameraCapture = (track: unknown) => {
            let open = () => {};
            const started = new Promise<void>((captureStarted) => {
                captureCamera(() => new Promise((resolve) => {
                    open = () => resolve([track]);
                    captureStarted();
                }));
            });
            return {started, open: () => open()};
        };

        // Each way the call can end while the camera is still opening.
        const callEndings: Array<[string, () => Promise<void> | void]> = [
            ['the user left', async () => {
                const left = client.disconnect();
                mockRoom.fire(RoomEvent.Disconnected);
                await left;
            }],
            ['the user is still leaving', () => {
                client.disconnect();
            }],
            ['LiveKit failed to disconnect', async () => {
                mockRoom.disconnect.mockRejectedValueOnce(new Error('could not close the connection'));
                await client.disconnect();
            }],
            ['the call ended', () => {
                mockRoom.fire(RoomEvent.Disconnected, DisconnectReason.ROOM_DELETED);
            }],
        ];

        // Our own camera track, published and turned off.
        const makeOwnCameraTrack = ({deviceId = 'cam-1', readyState = 'live'} = {}) => ({
            mediaStreamTrack: {readyState, getSettings: () => ({deviceId})},
            restartTrack: jest.fn().mockResolvedValue(undefined),
        });

        beforeEach(() => {
            cameraChanged = jest.fn();
            cameraError = jest.fn();
            client.on(CALL_EVENT.CAMERA_CHANGED, cameraChanged);
            client.on(CALL_EVENT.CAMERA_ERROR, cameraError);
            captureCamera(async () => [capturedCamera]);
        });

        test('builds the Room with 720p camera capture and keeps adaptiveStream and dynacast off', () => {
            expect(Room).toHaveBeenCalledWith(expect.objectContaining({
                videoCaptureDefaults: {resolution: expect.objectContaining({width: 1280, height: 720})},
                adaptiveStream: false,
                dynacast: false,
            }));
        });

        test('publishes the camera as a single 720p stream without simulcast, at low priority', () => {
            expect(CAMERA_PUBLISH_OPTIONS).toEqual({
                simulcast: false,
                videoEncoding: {...VideoPresets.h720.encoding, priority: 'low'},
            });
        });

        test('in a group or channel call, publishes the camera as a single 360p stream at low priority', () => {
            expect(CAMERA_MULTI_PARTY_PUBLISH_OPTIONS).toEqual({
                simulcast: false,
                videoEncoding: {...VideoPresets.h360.encoding, priority: 'low'},
            });
            expect(CAMERA_MULTI_PARTY_RESOLUTION).toEqual(VideoPresets.h360.resolution);
        });

        test.each([
            ['a group or channel call captures at 360p', true, VideoPresets.h360.resolution],
            ['a DM call keeps 720p', false, CAMERA_CAPTURE_DEFAULTS.resolution],
        ])('%s', async (_, isNonDMChannel, resolution) => {
            await client.connect({channelID: 'test-channel', isNonDMChannel});

            expect(mockRoom.options.videoCaptureDefaults).toEqual({...CAMERA_CAPTURE_DEFAULTS, resolution});
        });

        test('publishes the mic with the voice settings: DTX, RED and the speech preset', () => {
            expect(Room).toHaveBeenCalledWith(expect.objectContaining({
                publishDefaults: expect.objectContaining({
                    dtx: true,
                    red: true,
                    audioPreset: AudioPresets.speech,
                }),
            }));
        });

        test('publishes screen share audio as stereo music without DTX, keeping RED from the defaults', () => {
            expect(SCREEN_SHARE_AUDIO_PUBLISH_OPTIONS).toEqual({
                forceStereo: true,
                audioPreset: AudioPresets.musicStereo,
                dtx: false,
            });
        });

        test('publishes screen share at 1080p 15fps with priority over the camera', () => {
            expect(Room).toHaveBeenCalledWith(expect.objectContaining({
                publishDefaults: expect.objectContaining({
                    screenShareEncoding: {...ScreenSharePresets.h1080fps15.encoding, priority: 'high'},
                }),
            }));
        });

        test('captures nothing from the camera on connect, and reports it as off', async () => {
            mockCameras([builtIn]);
            await client.connect({channelID: 'test-channel'});
            mockRoom.fire(RoomEvent.Connected);
            await new Promise((resolve) => setTimeout(resolve, 0));

            expect(mockRoom.localParticipant.setCameraEnabled).not.toHaveBeenCalled();
            for (const [options] of mockRoom.localParticipant.createTracks.mock.calls) {
                expect(options.video).toBeFalsy();
            }
            for (const [constraints] of (navigator.mediaDevices.getUserMedia as jest.Mock).mock.calls) {
                expect(constraints?.video).toBeFalsy();
            }
            expect(Room.getLocalDevices).not.toHaveBeenCalledWith('videoinput', expect.anything());
            expect(cameraChanged).toHaveBeenCalledWith('me-session', 'me-id', CameraState.Off);
        });

        describe('enableCamera', () => {
            test('turns the camera on with the 360p publish options in a group or channel call', async () => {
                mockCameras([builtIn, usb]);
                saveCamera(usb);
                await client.connect({channelID: 'test-channel', isNonDMChannel: true});

                await client.enableCamera();

                expect(mockRoom.localParticipant.setCameraEnabled).toHaveBeenCalledWith(true, {deviceId: {exact: 'cam-2'}}, CAMERA_MULTI_PARTY_PUBLISH_OPTIONS);
            });

            test('turns on the saved camera with an exact deviceId and the camera publish options', async () => {
                mockCameras([builtIn, usb]);
                saveCamera(usb);
                await client.connect({channelID: 'test-channel'});

                await client.enableCamera();

                expect(Room.getLocalDevices).toHaveBeenCalledWith('videoinput', false);
                expect(mockRoom.localParticipant.setCameraEnabled).toHaveBeenCalledWith(true, {deviceId: {exact: 'cam-2'}}, CAMERA_PUBLISH_OPTIONS);
                expect(cameraError).not.toHaveBeenCalled();
            });

            test('matches the saved camera by label when its deviceId changed', async () => {
                mockCameras([builtIn, usb]);
                window.localStorage.setItem(STORAGE_CALLS_DEFAULT_VIDEO_INPUT_KEY, JSON.stringify({deviceId: 'old-id', label: 'USB Camera'}));
                await client.connect({channelID: 'test-channel'});

                await client.enableCamera();

                expect(mockRoom.localParticipant.setCameraEnabled).toHaveBeenCalledWith(true, {deviceId: {exact: 'cam-2'}}, CAMERA_PUBLISH_OPTIONS);
            });

            test.each([
                ['nothing is saved', null],
                ['the saved value is not valid JSON', '{not json'],
                ['the saved value is null', 'null'],
                ['the saved value has no deviceId', JSON.stringify({label: 'USB Camera'})],
            ])('uses the first camera when %s', async (_, stored) => {
                mockCameras([builtIn, usb]);
                if (stored) {
                    window.localStorage.setItem(STORAGE_CALLS_DEFAULT_VIDEO_INPUT_KEY, stored);
                }
                await client.connect({channelID: 'test-channel'});

                await client.enableCamera();

                expect(mockRoom.localParticipant.setCameraEnabled).toHaveBeenCalledWith(true, {deviceId: {exact: 'cam-1'}}, CAMERA_PUBLISH_OPTIONS);
            });

            test('turns on no camera and explains why when the previously selected camera is not connected', async () => {
                mockCameras([builtIn, usb]);
                window.localStorage.setItem(STORAGE_CALLS_DEFAULT_VIDEO_INPUT_KEY, JSON.stringify({deviceId: 'gone', label: 'Gone Camera'}));
                await client.connect({channelID: 'test-channel'});

                await client.enableCamera();

                expect(mockRoom.localParticipant.setCameraEnabled).not.toHaveBeenCalled();
                expect(mockRoom.switchActiveDevice).not.toHaveBeenCalled();
                expect(cameraError).toHaveBeenCalledWith(CameraError.SavedCameraNotConnected);
            });

            describe('when the browser hides device IDs', () => {
                const hidden = makeCamera('', '');

                // Each capture opens the next camera in `opened`, and the first grant unlocks the
                // IDs. Publishing makes the track the camera publication, as LiveKit's does.
                const captureInOrder = (...opened: string[]) => {
                    const tracks = opened.map((deviceId) => ({
                        mediaStreamTrack: {id: `mst-${deviceId}`, readyState: 'live', getSettings: () => ({deviceId})},
                        stop: jest.fn(),
                        source: undefined as Track.Source | undefined,
                    }));
                    let next = 0;
                    captureCamera(async () => {
                        mockCameras([builtIn, usb]);
                        return [tracks[next++]];
                    });
                    mockRoom.localParticipant.publishTrack.mockImplementation(async (track: unknown) => {
                        setLocalCameraPub({...makeCameraPub(), track});
                    });
                    return tracks;
                };

                beforeEach(() => {
                    mockCameras([hidden, hidden]);
                });

                test('sends the confirmed camera with the 360p publish options in a group or channel call', async () => {
                    saveCamera(usb);
                    const [track] = captureInOrder('cam-2');
                    await client.connect({channelID: 'test-channel', isNonDMChannel: true});

                    await client.enableCamera();

                    expect(mockRoom.localParticipant.publishTrack).toHaveBeenCalledWith(track, {...CAMERA_MULTI_PARTY_PUBLISH_OPTIONS, source: Track.Source.Camera});
                });

                test('captures the saved camera by its old ID and sends it once it is confirmed', async () => {
                    saveCamera(usb);
                    const [track] = captureInOrder('cam-2');
                    await client.connect({channelID: 'test-channel'});

                    await client.enableCamera();

                    expect(mockRoom.localParticipant.createTracks).toHaveBeenCalledWith({video: {deviceId: {ideal: 'cam-2'}}});
                    expect(mockRoom.localParticipant.publishTrack).toHaveBeenCalledWith(track, {...CAMERA_PUBLISH_OPTIONS, source: Track.Source.Camera});
                    expect(track.source).toBe(Track.Source.Camera);
                    expect(mockRoom.localParticipant.setCameraEnabled).not.toHaveBeenCalled();
                    expect(cameraError).not.toHaveBeenCalled();
                });

                test('never sends another camera: closes it and opens the saved one, matched by label', async () => {
                    window.localStorage.setItem(STORAGE_CALLS_DEFAULT_VIDEO_INPUT_KEY, JSON.stringify({deviceId: 'old-id', label: 'USB Camera'}));
                    const [wrong, saved] = captureInOrder('cam-1', 'cam-2');
                    await client.connect({channelID: 'test-channel'});

                    await client.enableCamera();

                    expect(mockRoom.localParticipant.createTracks).toHaveBeenCalledWith({video: {deviceId: {ideal: 'old-id'}}});
                    expect(wrong.stop).toHaveBeenCalled();
                    expect(mockRoom.localParticipant.createTracks).toHaveBeenLastCalledWith({video: {deviceId: {exact: 'cam-2'}}});
                    expect(mockRoom.localParticipant.publishTrack).toHaveBeenCalledTimes(1);
                    expect(mockRoom.localParticipant.publishTrack).toHaveBeenCalledWith(saved, expect.anything());
                });

                test('sends whatever camera opens when no camera is saved', async () => {
                    const [track] = captureInOrder('cam-1');
                    await client.connect({channelID: 'test-channel'});

                    await client.enableCamera();

                    expect(mockRoom.localParticipant.createTracks).toHaveBeenCalledWith({video: true});
                    expect(mockRoom.localParticipant.publishTrack).toHaveBeenCalledWith(track, expect.anything());
                });

                test.each(callEndings)('stops a camera that opens after %s, and sends nothing', async (_, endCall) => {
                    const track = {mediaStreamTrack: {readyState: 'live', getSettings: () => ({deviceId: 'cam-1'})}, stop: jest.fn()};
                    const capture = holdCameraCapture(track);
                    await client.connect({channelID: 'test-channel'});
                    mockRoom.state = ConnectionState.Connected;

                    const turningOn = client.enableCamera();
                    await capture.started;
                    await endCall();
                    capture.open();
                    await turningOn;

                    expect(track.stop).toHaveBeenCalled();
                    expect(mockRoom.localParticipant.publishTrack).not.toHaveBeenCalled();
                    expect(cameraError).not.toHaveBeenCalled();
                });

                test('sends nothing and explains why when the previously selected camera is not connected', async () => {
                    window.localStorage.setItem(STORAGE_CALLS_DEFAULT_VIDEO_INPUT_KEY, JSON.stringify({deviceId: 'gone', label: 'Gone Camera'}));
                    const [track] = captureInOrder('cam-1');
                    await client.connect({channelID: 'test-channel'});

                    await client.enableCamera();

                    expect(track.stop).toHaveBeenCalled();
                    expect(mockRoom.localParticipant.publishTrack).not.toHaveBeenCalled();
                    expect(cameraError).toHaveBeenCalledWith(CameraError.SavedCameraNotConnected);
                });

                test('sends nothing when the camera cannot be checked because listing cameras fails', async () => {
                    const warnSpy = jest.spyOn(log, 'logWarn').mockImplementation(() => {});
                    saveCamera(usb);
                    const [track] = captureInOrder('cam-2');
                    captureCamera(async () => {
                        (navigator.mediaDevices.enumerateDevices as jest.Mock).mockRejectedValue(new Error('enumerate failed'));
                        return [track];
                    });
                    await client.connect({channelID: 'test-channel'});

                    await client.enableCamera();

                    expect(track.stop).toHaveBeenCalled();
                    expect(mockRoom.localParticipant.publishTrack).not.toHaveBeenCalled();
                    expect(cameraError).toHaveBeenCalledWith(CameraError.Other);
                    warnSpy.mockRestore();
                });

                test('sends nothing and reports the error when opening the saved camera fails', async () => {
                    window.localStorage.setItem(STORAGE_CALLS_DEFAULT_VIDEO_INPUT_KEY, JSON.stringify({deviceId: 'old-id', label: 'USB Camera'}));
                    const [wrong] = captureInOrder('cam-1');
                    const failFirstThenCapture = mockRoom.localParticipant.createTracks.getMockImplementation()!;
                    let calls = 0;
                    mockRoom.localParticipant.createTracks.mockImplementation(async (options?: {video?: unknown}) => {
                        if (options?.video && ++calls === 2) {
                            throw new DOMException('busy', 'NotReadableError');
                        }
                        return failFirstThenCapture(options);
                    });
                    await client.connect({channelID: 'test-channel'});

                    await client.enableCamera();

                    expect(wrong.stop).toHaveBeenCalled();
                    expect(mockRoom.localParticipant.publishTrack).not.toHaveBeenCalled();
                    expect(cameraError).toHaveBeenCalledWith(CameraError.DeviceInUse);
                });

                test('logs the requested, opened and stored camera after turning on', async () => {
                    const debugSpy = jest.spyOn(log, 'logDebug');
                    saveCamera(usb);
                    captureInOrder('cam-1', 'cam-2');
                    await client.connect({channelID: 'test-channel'});

                    await client.enableCamera();

                    expect(debugSpy).toHaveBeenCalledWith('CallClient: camera state', expect.objectContaining({
                        source: 'enableCamera',
                        requested: undefined,
                        opened: 'cam-2',
                        switched: true,
                        stored: 'cam-2',
                        storedLabel: 'USB Camera',
                    }), 'cameras: cam-1 Built-in Camera, cam-2 USB Camera');
                    debugSpy.mockRestore();
                });

                test('keeps the camera state within the saved log limit with full-length device IDs', async () => {
                    const debugSpy = jest.spyOn(log, 'logDebug');
                    const longBuiltIn = makeCamera('a'.repeat(64), 'Built-in Camera');
                    const longUsb = makeCamera('b'.repeat(64), 'USB Camera');
                    mockCameras([longBuiltIn, longUsb]);
                    saveCamera(longUsb);
                    mockRoom.getActiveDevice.mockReturnValue(longUsb.deviceId);
                    mockRoom.localParticipant.setCameraEnabled.mockImplementation(async () => {
                        setLocalCameraPub({...makeCameraPub(), track: makeOwnCameraTrack({deviceId: longUsb.deviceId})});
                    });
                    await client.connect({channelID: 'test-channel'});

                    await client.enableCamera();

                    const [, state, cameras] = debugSpy.mock.calls.find(([message]) => message === 'CallClient: camera state')!;
                    expect(JSON.stringify(state).length).toBeLessThanOrEqual(256);
                    expect(state).toMatchObject({requested: 'bbbbbbbb', opened: 'bbbbbbbb', chosen: 'bbbbbbbb', active: 'bbbbbbbb', stored: 'bbbbbbbb'});
                    expect(cameras).toBe('cameras: aaaaaaaa Built-in Camera, bbbbbbbb USB Camera');
                    debugSpy.mockRestore();
                });
            });

            test('emits NotFound and captures nothing when there is no camera', async () => {
                mockCameras([]);
                await client.connect({channelID: 'test-channel'});

                await client.enableCamera();

                expect(cameraError).toHaveBeenCalledWith(CameraError.NotFound);
                expect(mockRoom.localParticipant.setCameraEnabled).not.toHaveBeenCalled();
            });

            test('points an existing muted publication at the chosen camera before unmuting it', async () => {
                mockCameras([builtIn, usb]);
                saveCamera(usb);
                setLocalCameraPub(makeCameraPub({isMuted: true}));
                await client.connect({channelID: 'test-channel'});

                await client.enableCamera();

                expect(mockRoom.switchActiveDevice).toHaveBeenCalledWith('videoinput', 'cam-2', true);
                const [switchOrder] = mockRoom.switchActiveDevice.mock.invocationCallOrder;
                const [enableOrder] = mockRoom.localParticipant.setCameraEnabled.mock.invocationCallOrder;
                expect(switchOrder).toBeLessThan(enableOrder);
            });

            // A closed popped-out window leaves its listeners on this client, and they throw
            // once that window's globals are gone. LiveKit emits ActiveDeviceChanged inside
            // switchActiveDevice, so a throw there used to fail every turn-on after a turn-off.
            test('turns the camera back on when a camera device listener throws', async () => {
                mockCameras([builtIn, usb]);
                saveCamera(usb);
                setLocalCameraPub(makeCameraPub({isMuted: true}));
                await client.connect({channelID: 'test-channel'});
                client.on(CALL_EVENT.CAMERA_DEVICE_CHANGED, () => {
                    throw new TypeError("Cannot read properties of null (reading 'getItem')");
                });
                mockRoom.switchActiveDevice.mockImplementation(async (kind: MediaDeviceKind, deviceId: string) => {
                    mockRoom.fire(RoomEvent.ActiveDeviceChanged, kind, deviceId);
                    return true;
                });

                await client.enableCamera();

                expect(mockRoom.localParticipant.setCameraEnabled).toHaveBeenCalledWith(true, {deviceId: {exact: 'cam-2'}}, CAMERA_PUBLISH_OPTIONS);
                expect(cameraError).not.toHaveBeenCalled();
            });

            test('does not switch devices when there is no publication yet', async () => {
                mockCameras([builtIn]);
                await client.connect({channelID: 'test-channel'});

                await client.enableCamera();

                expect(mockRoom.switchActiveDevice).not.toHaveBeenCalledWith('videoinput', expect.anything(), expect.anything());
            });

            test('lets LiveKit capture and stop the camera outside Firefox', async () => {
                mockCameras([builtIn]);
                await client.connect({channelID: 'test-channel'});

                await client.enableCamera();

                expect(LocalVideoTrack).not.toHaveBeenCalled();
                expect(mockRoom.localParticipant.publishTrack).not.toHaveBeenCalled();
                expect(mockRoom.localParticipant.setCameraEnabled).toHaveBeenCalledWith(true, {deviceId: {exact: 'cam-1'}}, CAMERA_PUBLISH_OPTIONS);
            });

            test('does nothing before the room is connected', async () => {
                mockCameras([builtIn]);

                await client.enableCamera();

                expect(mockRoom.localParticipant.setCameraEnabled).not.toHaveBeenCalled();
                expect(cameraError).not.toHaveBeenCalled();
            });

            test('does nothing without permission to publish the camera', async () => {
                mockCameras([builtIn]);
                mockRoom.localParticipant.permissions = {canPublish: true, canPublishSources: [Track.sourceToProto(Track.Source.Microphone)]};
                await client.connect({channelID: 'test-channel'});

                await client.enableCamera();

                expect(mockRoom.localParticipant.setCameraEnabled).not.toHaveBeenCalled();
            });

            test('does nothing when the camera is already on', async () => {
                mockCameras([builtIn]);
                mockRoom.localParticipant.isCameraEnabled = true;
                await client.connect({channelID: 'test-channel'});

                await client.enableCamera();

                expect(mockRoom.localParticipant.setCameraEnabled).not.toHaveBeenCalled();
            });

            test.each([
                ['NotAllowedError', CameraError.PermissionDenied],
                ['PermissionDeniedError', CameraError.PermissionDenied],
                ['NotFoundError', CameraError.NotFound],
                ['NotReadableError', CameraError.DeviceInUse],
                ['OverconstrainedError', CameraError.Other],
            ])('maps a %s failure to %s', async (errorName, expected) => {
                mockCameras([builtIn]);
                mockRoom.localParticipant.setCameraEnabled.mockRejectedValueOnce(new DOMException('failed', errorName));
                await client.connect({channelID: 'test-channel'});

                await client.enableCamera();

                expect(cameraError).toHaveBeenCalledTimes(1);
                expect(cameraError).toHaveBeenCalledWith(expected);
            });

            test('maps a failure LiveKit cannot classify to Other', async () => {
                mockCameras([builtIn]);
                mockRoom.localParticipant.setCameraEnabled.mockRejectedValueOnce({});
                await client.connect({channelID: 'test-channel'});

                await client.enableCamera();

                expect(cameraError).toHaveBeenCalledWith(CameraError.Other);
            });

            test('maps a failure type newer than this client to Other and warns about it', async () => {
                const getFailure = jest.spyOn(MediaDeviceFailure, 'getFailure').mockReturnValue('FutureFailure' as MediaDeviceFailure);
                const warnSpy = jest.spyOn(log, 'logWarn').mockImplementation(() => {});
                mockCameras([builtIn]);
                mockRoom.localParticipant.setCameraEnabled.mockRejectedValueOnce(new DOMException('failed', 'FutureError'));
                await client.connect({channelID: 'test-channel'});

                await client.enableCamera();

                expect(cameraError).toHaveBeenCalledWith(CameraError.Other);
                expect(warnSpy).toHaveBeenCalledWith('CallClient: unknown media device failure', 'FutureFailure');
                getFailure.mockRestore();
                warnSpy.mockRestore();
            });

            test('does not report a later camera mute as a disconnect after a failed start', async () => {
                mockCameras([builtIn]);
                mockRoom.localParticipant.setCameraEnabled.mockRejectedValueOnce(new DOMException('failed', 'NotReadableError'));
                await client.connect({channelID: 'test-channel'});
                await client.enableCamera();
                cameraError.mockClear();

                mockRoom.fire(RoomEvent.TrackMuted, makeCameraPub({isMuted: true}), mockRoom.localParticipant);

                expect(cameraError).not.toHaveBeenCalled();
            });

            test('joins a turn-on in progress rather than starting another', async () => {
                mockCameras([builtIn]);
                await client.connect({channelID: 'test-channel'});

                const first = client.enableCamera();
                const second = client.enableCamera();
                await Promise.all([first, second]);

                expect(second).toBe(first);
                expect(mockRoom.localParticipant.setCameraEnabled).toHaveBeenCalledTimes(1);
            });

            test('starts a new turn-on once the previous one has finished', async () => {
                mockCameras([builtIn]);
                mockRoom.localParticipant.setCameraEnabled.mockRejectedValueOnce(new DOMException('failed', 'NotReadableError'));
                await client.connect({channelID: 'test-channel'});
                await client.enableCamera();

                await client.enableCamera();

                expect(mockRoom.localParticipant.setCameraEnabled).toHaveBeenCalledTimes(2);
            });
        });

        describe('camera in use', () => {
            test('reports the active camera only while the camera is on', async () => {
                mockRoom.getActiveDevice.mockReturnValue('cam-1');
                await client.connect({channelID: 'test-channel'});

                expect(client.getActiveVideoInputDeviceId()).toBeUndefined();
                mockRoom.localParticipant.isCameraEnabled = true;
                expect(client.getActiveVideoInputDeviceId()).toBe('cam-1');
                expect(mockRoom.getActiveDevice).toHaveBeenCalledWith('videoinput');
            });

            test('emits CAMERA_DEVICE_CHANGED when the active camera changes', async () => {
                const cameraDeviceChanged = jest.fn();
                client.on(CALL_EVENT.CAMERA_DEVICE_CHANGED, cameraDeviceChanged);
                await client.connect({channelID: 'test-channel'});

                mockRoom.fire(RoomEvent.ActiveDeviceChanged, 'videoinput', 'cam-1');
                expect(cameraDeviceChanged).toHaveBeenCalledTimes(1);

                mockRoom.fire(RoomEvent.ActiveDeviceChanged, 'audioinput', 'mic-1');
                expect(cameraDeviceChanged).toHaveBeenCalledTimes(1);
            });
        });

        describe('camera moved by LiveKit', () => {
            const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

            // The saved camera, captured exactly, so the chosen camera is the USB one.
            const turnOnSavedCamera = async () => {
                mockCameras([builtIn, usb]);
                saveCamera(usb);
                await client.connect({channelID: 'test-channel'});
                await client.enableCamera();
                mockRoom.localParticipant.isCameraEnabled = true;
                mockRoom.switchActiveDevice.mockClear();
                mockRoom.localParticipant.setCameraEnabled.mockClear();
            };

            const expectNotTurnedOff = () => {
                expect(mockRoom.localParticipant.setCameraEnabled).not.toHaveBeenCalledWith(false);
                expect(cameraError).not.toHaveBeenCalled();
            };

            test('turns the camera off and explains why when LiveKit moves it to the new OS default', async () => {
                await turnOnSavedCamera();

                mockRoom.fire(RoomEvent.ActiveDeviceChanged, 'videoinput', 'cam-1');
                await settle();

                expect(mockRoom.localParticipant.setCameraEnabled).toHaveBeenCalledWith(false);
                expect(cameraError).toHaveBeenCalledWith(CameraError.SwitchedBySystem);
                expect(mockRoom.switchActiveDevice).not.toHaveBeenCalled();
            });

            test('turns the camera off before it lists cameras, so the other camera shows as briefly as possible', async () => {
                await turnOnSavedCamera();
                let releaseList: (cameras: MediaDeviceInfo[]) => void = () => {};
                (navigator.mediaDevices.enumerateDevices as jest.Mock).mockReturnValue(new Promise((resolve) => {
                    releaseList = resolve;
                }));

                mockRoom.fire(RoomEvent.ActiveDeviceChanged, 'videoinput', 'cam-1');

                expect(mockRoom.localParticipant.setCameraEnabled).toHaveBeenCalledWith(false);
                releaseList([builtIn, usb]);
                await settle();
                expect(cameraError).toHaveBeenCalledWith(CameraError.SwitchedBySystem);
            });

            test('reports Disconnected when LiveKit moved off an unplugged chosen camera', async () => {
                await turnOnSavedCamera();
                mockCameras([builtIn]);

                mockRoom.fire(RoomEvent.ActiveDeviceChanged, 'videoinput', 'cam-1');
                await settle();

                expect(mockRoom.localParticipant.setCameraEnabled).toHaveBeenCalledWith(false);
                expect(cameraError).toHaveBeenCalledWith(CameraError.Disconnected);
                expect(mockRoom.switchActiveDevice).not.toHaveBeenCalled();
            });

            test('still explains the switch when listing cameras fails', async () => {
                const warnSpy = jest.spyOn(log, 'logWarn').mockImplementation(() => {});
                await turnOnSavedCamera();
                (navigator.mediaDevices.enumerateDevices as jest.Mock).mockRejectedValue(new Error('enumerate failed'));

                mockRoom.fire(RoomEvent.ActiveDeviceChanged, 'videoinput', 'cam-1');
                await settle();

                expect(mockRoom.localParticipant.setCameraEnabled).toHaveBeenCalledWith(false);
                expect(cameraError).toHaveBeenCalledWith(CameraError.SwitchedBySystem);
                warnSpy.mockRestore();
            });

            test('turns the camera off once when LiveKit moves the camera twice in a row', async () => {
                await turnOnSavedCamera();

                mockRoom.fire(RoomEvent.ActiveDeviceChanged, 'videoinput', 'cam-1');
                mockRoom.fire(RoomEvent.ActiveDeviceChanged, 'videoinput', 'cam-1');
                await settle();

                expect(cameraError).toHaveBeenCalledTimes(1);
                expect(mockRoom.localParticipant.setCameraEnabled).toHaveBeenCalledTimes(1);
            });

            test('does not turn off a camera the user picked', async () => {
                await turnOnSavedCamera();
                setLocalCameraPub(makeCameraPub());
                mockRoom.switchActiveDevice.mockImplementation(async (_kind: MediaDeviceKind, deviceId: string) => {
                    mockRoom.fire(RoomEvent.ActiveDeviceChanged, 'videoinput', deviceId);
                    return true;
                });

                await client.setVideoInputDevice(builtIn);
                await settle();

                expect(mockRoom.switchActiveDevice).toHaveBeenCalledTimes(1);
                expectNotTurnedOff();
            });

            test('does nothing while the camera is off', async () => {
                await turnOnSavedCamera();
                mockRoom.localParticipant.isCameraEnabled = false;

                mockRoom.fire(RoomEvent.ActiveDeviceChanged, 'videoinput', 'cam-1');
                await settle();

                expectNotTurnedOff();
            });

            test('does nothing while a turn-on is still running', async () => {
                mockCameras([builtIn, usb]);
                saveCamera(usb);
                mockRoom.localParticipant.setCameraEnabled.mockImplementation(async (enabled: boolean) => {
                    if (enabled) {
                        mockRoom.localParticipant.isCameraEnabled = true;
                        mockRoom.fire(RoomEvent.ActiveDeviceChanged, 'videoinput', 'cam-1');
                    }
                });
                await client.connect({channelID: 'test-channel'});

                await client.enableCamera();
                await settle();

                expectNotTurnedOff();
            });

            test('logs the camera list on devicechange while the camera is on', async () => {
                await turnOnSavedCamera();
                const debugSpy = jest.spyOn(log, 'logDebug');

                mockRoom.fire(RoomEvent.MediaDevicesChanged);
                await settle();

                expect(debugSpy).toHaveBeenCalledWith('CallClient: camera state', expect.objectContaining({source: 'devicechange'}), 'cameras: cam-1 Built-in Camera, cam-2 USB Camera');
                debugSpy.mockRestore();
            });

            test('does not log the camera list on devicechange while the camera is off', async () => {
                mockCameras([builtIn, usb]);
                await client.connect({channelID: 'test-channel'});
                const debugSpy = jest.spyOn(log, 'logDebug');

                mockRoom.fire(RoomEvent.MediaDevicesChanged);
                await settle();

                expect(debugSpy).not.toHaveBeenCalledWith('CallClient: camera state', expect.objectContaining({source: 'devicechange'}), expect.anything());
                debugSpy.mockRestore();
            });
        });

        describe('enableCamera on Firefox', () => {
            beforeEach(() => {
                jest.mocked(isFirefox).mockReturnValue(true);
            });

            afterEach(() => {
                jest.mocked(isFirefox).mockReturnValue(false);
            });

            const publishedCamera = () => mockRoom.localParticipant.publishTrack.mock.calls[0]?.[0];

            test('captures the saved camera once and publishes it as our own track with the camera publish options', async () => {
                mockCameras([builtIn, usb]);
                saveCamera(usb);
                await client.connect({channelID: 'test-channel'});

                await client.enableCamera();

                expect(Room.getLocalDevices).toHaveBeenCalledWith('videoinput', false);
                expect(mockRoom.localParticipant.createTracks).toHaveBeenCalledWith({video: {deviceId: {exact: 'cam-2'}}});
                expect(LocalVideoTrack).toHaveBeenCalledWith(capturedCamera.mediaStreamTrack, capturedCamera.constraints, true);
                expect(publishedCamera()).toMatchObject({mediaStreamTrack: capturedCamera.mediaStreamTrack, source: Track.Source.Camera});
                expect(mockRoom.localParticipant.publishTrack).toHaveBeenCalledWith(publishedCamera(), {...CAMERA_PUBLISH_OPTIONS, source: Track.Source.Camera});
                expect(mockRoom.localParticipant.setCameraEnabled).not.toHaveBeenCalled();
                expect(cameraError).not.toHaveBeenCalled();
            });

            test('matches the saved camera by label when its deviceId changed', async () => {
                mockCameras([builtIn, usb]);
                window.localStorage.setItem(STORAGE_CALLS_DEFAULT_VIDEO_INPUT_KEY, JSON.stringify({deviceId: 'old-id', label: 'USB Camera'}));
                await client.connect({channelID: 'test-channel'});

                await client.enableCamera();

                expect(mockRoom.localParticipant.createTracks).toHaveBeenCalledWith({video: {deviceId: {exact: 'cam-2'}}});
            });

            test.each([
                ['nothing is saved', null],
                ['the saved value is not valid JSON', '{not json'],
                ['the saved value is null', 'null'],
                ['the saved value has no deviceId', JSON.stringify({label: 'USB Camera'})],
            ])('uses the first camera when %s', async (_, stored) => {
                mockCameras([builtIn, usb]);
                if (stored) {
                    window.localStorage.setItem(STORAGE_CALLS_DEFAULT_VIDEO_INPUT_KEY, stored);
                }
                await client.connect({channelID: 'test-channel'});

                await client.enableCamera();

                expect(mockRoom.localParticipant.createTracks).toHaveBeenCalledWith({video: {deviceId: {exact: 'cam-1'}}});
            });

            test('turns on no camera and explains why when the previously selected camera is not connected', async () => {
                mockCameras([builtIn, usb]);
                window.localStorage.setItem(STORAGE_CALLS_DEFAULT_VIDEO_INPUT_KEY, JSON.stringify({deviceId: 'gone', label: 'Gone Camera'}));
                await client.connect({channelID: 'test-channel'});

                await client.enableCamera();

                expect(mockRoom.localParticipant.createTracks).not.toHaveBeenCalledWith(expect.objectContaining({video: expect.anything()}));
                expect(cameraError).toHaveBeenCalledWith(CameraError.SavedCameraNotConnected);
            });

            test('captures without a deviceId when the browser hides device IDs', async () => {
                mockCameras([makeCamera('', '')]);
                await client.connect({channelID: 'test-channel'});

                await client.enableCamera();

                expect(mockRoom.localParticipant.createTracks).toHaveBeenCalledWith({video: true});
            });

            test.each(callEndings)('stops a camera that opens after %s, and sends nothing', async (_, endCall) => {
                mockCameras([builtIn, usb]);
                const captured = {...capturedCamera, stop: jest.fn()};
                const capture = holdCameraCapture(captured);
                await client.connect({channelID: 'test-channel'});
                mockRoom.state = ConnectionState.Connected;

                const turningOn = client.enableCamera();
                await capture.started;
                await endCall();
                capture.open();
                await turningOn;

                expect(captured.stop).toHaveBeenCalled();
                expect(mockRoom.localParticipant.publishTrack).not.toHaveBeenCalled();
                expect(cameraError).not.toHaveBeenCalled();
            });

            describe('when the browser hides device IDs and a camera is saved', () => {
                const storedCamera = () => JSON.parse(window.localStorage.getItem(STORAGE_CALLS_DEFAULT_VIDEO_INPUT_KEY)!);
                const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

                // The prompt's camera picker hands back `opened`, and the grant unlocks the IDs.
                const pickInPrompt = (opened: string) => {
                    captureCamera(async () => {
                        mockCameras([builtIn, usb]);
                        return [{...capturedCamera, mediaStreamTrack: {...capturedCamera.mediaStreamTrack, getSettings: () => ({deviceId: opened})}}];
                    });
                    mockRoom.localParticipant.publishTrack.mockImplementation(async (track: unknown) => {
                        setLocalCameraPub({...makeCameraPub(), track});
                    });
                };

                beforeEach(() => {
                    mockCameras([makeCamera('', ''), makeCamera('', '')]);
                    saveCamera(usb);
                });

                test('asks for the saved camera by its old ID', async () => {
                    pickInPrompt('cam-2');
                    await client.connect({channelID: 'test-channel'});

                    await client.enableCamera();

                    expect(mockRoom.localParticipant.createTracks).toHaveBeenCalledWith({video: {deviceId: {ideal: 'cam-2'}}});
                });

                test('saves the camera picked in the permission prompt as the new choice', async () => {
                    pickInPrompt('cam-1');
                    await client.connect({channelID: 'test-channel'});

                    await client.enableCamera();
                    await settle();

                    expect(storedCamera()).toEqual({deviceId: 'cam-1', label: 'Built-in Camera'});
                    expect(mockRoom.switchActiveDevice).not.toHaveBeenCalled();
                    expect(cameraError).not.toHaveBeenCalled();
                });

                test('turns on without waiting for the camera list, which Firefox holds until the window has focus', async () => {
                    pickInPrompt('cam-1');
                    let releaseList: (cameras: MediaDeviceInfo[]) => void = () => {};
                    captureCamera(async () => {
                        (navigator.mediaDevices.enumerateDevices as jest.Mock).mockReturnValue(new Promise((resolve) => {
                            releaseList = resolve;
                        }));
                        return [{...capturedCamera, mediaStreamTrack: {...capturedCamera.mediaStreamTrack, getSettings: () => ({deviceId: 'cam-1'})}}];
                    });
                    await client.connect({channelID: 'test-channel'});

                    await client.enableCamera();
                    expect(storedCamera()).toEqual({deviceId: 'cam-2', label: 'USB Camera'});

                    releaseList([builtIn, usb]);
                    await settle();
                    expect(storedCamera()).toEqual({deviceId: 'cam-1', label: 'Built-in Camera'});
                });

                test('keeps the saved camera when the opened camera is not in the list', async () => {
                    pickInPrompt('unknown');
                    await client.connect({channelID: 'test-channel'});

                    await client.enableCamera();
                    await settle();

                    expect(storedCamera()).toEqual({deviceId: 'cam-2', label: 'USB Camera'});
                });

                test('keeps the camera on and only warns when listing cameras fails after capture', async () => {
                    const warnSpy = jest.spyOn(log, 'logWarn').mockImplementation(() => {});
                    pickInPrompt('cam-1');
                    captureCamera(async () => {
                        (navigator.mediaDevices.enumerateDevices as jest.Mock).mockRejectedValue(new Error('enumerate failed'));
                        return [capturedCamera];
                    });
                    await client.connect({channelID: 'test-channel'});

                    await client.enableCamera();
                    await settle();

                    expect(cameraError).not.toHaveBeenCalled();
                    expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining('camera'), expect.anything());
                    expect(storedCamera()).toEqual({deviceId: 'cam-2', label: 'USB Camera'});
                    warnSpy.mockRestore();
                });
            });

            test('emits NotFound and captures nothing when there is no camera', async () => {
                mockCameras([]);
                await client.connect({channelID: 'test-channel'});

                await client.enableCamera();

                expect(cameraError).toHaveBeenCalledWith(CameraError.NotFound);
                expect(mockRoom.localParticipant.createTracks).not.toHaveBeenCalledWith(expect.objectContaining({video: expect.anything()}));
                expect(mockRoom.localParticipant.setCameraEnabled).not.toHaveBeenCalled();
            });

            test('releases the capture when publishing it fails', async () => {
                mockCameras([builtIn]);
                mockRoom.localParticipant.publishTrack.mockRejectedValueOnce(new Error('publish failed'));
                await client.connect({channelID: 'test-channel'});

                await client.enableCamera();

                expect(capturedCamera.mediaStreamTrack.stop).toHaveBeenCalled();
                expect(cameraError).toHaveBeenCalledWith(CameraError.Other);
            });

            test('turns our camera track back on without capturing it again', async () => {
                mockCameras([builtIn]);
                const cameraTrack = makeOwnCameraTrack();
                setLocalCameraPub({...makeCameraPub({isMuted: true}), track: cameraTrack});
                await client.connect({channelID: 'test-channel'});

                await client.enableCamera();

                expect(mockRoom.localParticipant.setCameraEnabled).toHaveBeenCalledWith(true);
                expect(Room.getLocalDevices).not.toHaveBeenCalled();
                expect(cameraTrack.restartTrack).not.toHaveBeenCalled();
                expect(mockRoom.localParticipant.createTracks).not.toHaveBeenCalledWith(expect.objectContaining({video: expect.anything()}));
                expect(mockRoom.localParticipant.publishTrack).not.toHaveBeenCalled();
            });

            // Firefox holds enumerateDevices while the popout has focus, as it does getUserMedia.
            test('turns our camera track back on without listing devices while it is on the saved camera', async () => {
                mockCameras([builtIn, usb]);
                saveCamera(usb);
                const cameraTrack = makeOwnCameraTrack({deviceId: 'cam-2'});
                setLocalCameraPub({...makeCameraPub({isMuted: true}), track: cameraTrack});
                await client.connect({channelID: 'test-channel'});
                jest.mocked(Room.getLocalDevices).mockClear();

                await client.enableCamera();

                expect(Room.getLocalDevices).not.toHaveBeenCalled();
                expect(cameraTrack.restartTrack).not.toHaveBeenCalled();
                expect(mockRoom.localParticipant.setCameraEnabled).toHaveBeenCalledWith(true);
            });

            test('keeps our camera track when the saved camera got a new ID but is the same camera', async () => {
                mockCameras([builtIn, usb]);
                window.localStorage.setItem(STORAGE_CALLS_DEFAULT_VIDEO_INPUT_KEY, JSON.stringify({deviceId: 'old-id', label: 'USB Camera'}));
                const cameraTrack = makeOwnCameraTrack({deviceId: 'cam-2'});
                setLocalCameraPub({...makeCameraPub({isMuted: true}), track: cameraTrack});
                await client.connect({channelID: 'test-channel'});

                await client.enableCamera();

                expect(Room.getLocalDevices).toHaveBeenCalledWith('videoinput', false);
                expect(cameraTrack.restartTrack).not.toHaveBeenCalled();
                expect(mockRoom.localParticipant.setCameraEnabled).toHaveBeenCalledWith(true);
            });

            test('in a group or channel call, publishes our own track and recaptures it at 360p', async () => {
                mockCameras([builtIn, usb]);
                saveCamera(usb);
                await client.connect({channelID: 'test-channel', isNonDMChannel: true});

                await client.enableCamera();
                expect(mockRoom.localParticipant.publishTrack).toHaveBeenCalledWith(expect.anything(), {...CAMERA_MULTI_PARTY_PUBLISH_OPTIONS, source: Track.Source.Camera});

                mockCameras([makeCamera('', '')]);
                const cameraTrack = makeOwnCameraTrack({deviceId: '', readyState: 'ended'});
                setLocalCameraPub({...makeCameraPub({isMuted: true}), track: cameraTrack});

                await client.enableCamera();
                expect(cameraTrack.restartTrack).toHaveBeenCalledWith({resolution: CAMERA_MULTI_PARTY_RESOLUTION});
            });

            test('captures our unplugged camera again without a device when the browser hides device IDs', async () => {
                mockCameras([makeCamera('', '')]);
                const cameraTrack = makeOwnCameraTrack({deviceId: '', readyState: 'ended'});
                setLocalCameraPub({...makeCameraPub({isMuted: true}), track: cameraTrack});
                await client.connect({channelID: 'test-channel'});

                await client.enableCamera();

                expect(cameraTrack.restartTrack).toHaveBeenCalledWith({resolution: CAMERA_CAPTURE_DEFAULTS.resolution});
                expect(mockRoom.localParticipant.setCameraEnabled).toHaveBeenCalledWith(true);
            });

            test.each([
                ['another camera was picked while it was off', {deviceId: 'cam-1'}, 'cam-2'],
                ['the camera was unplugged, which ended its capture', {deviceId: 'cam-2', readyState: 'ended'}, 'cam-2'],
            ])('captures our camera track again before turning it on when %s', async (_, trackState, expectedDeviceId) => {
                mockCameras([builtIn, usb]);
                saveCamera(usb);
                const cameraTrack = makeOwnCameraTrack(trackState);
                setLocalCameraPub({...makeCameraPub({isMuted: true}), track: cameraTrack});
                await client.connect({channelID: 'test-channel'});

                await client.enableCamera();

                expect(cameraTrack.restartTrack).toHaveBeenCalledWith({resolution: CAMERA_CAPTURE_DEFAULTS.resolution, deviceId: {exact: expectedDeviceId}});
                const [restartOrder] = cameraTrack.restartTrack.mock.invocationCallOrder;
                const [enableOrder] = mockRoom.localParticipant.setCameraEnabled.mock.invocationCallOrder;
                expect(restartOrder).toBeLessThan(enableOrder);
            });

            test('does nothing before the room is connected', async () => {
                mockCameras([builtIn]);

                await client.enableCamera();

                expect(mockRoom.localParticipant.setCameraEnabled).not.toHaveBeenCalled();
                expect(cameraError).not.toHaveBeenCalled();
            });

            test('does nothing without permission to publish the camera', async () => {
                mockCameras([builtIn]);
                mockRoom.localParticipant.permissions = {canPublish: true, canPublishSources: [Track.sourceToProto(Track.Source.Microphone)]};
                await client.connect({channelID: 'test-channel'});

                await client.enableCamera();

                expect(mockRoom.localParticipant.setCameraEnabled).not.toHaveBeenCalled();
            });

            test('does nothing when the camera is already on', async () => {
                mockCameras([builtIn]);
                mockRoom.localParticipant.isCameraEnabled = true;
                await client.connect({channelID: 'test-channel'});

                await client.enableCamera();

                expect(mockRoom.localParticipant.setCameraEnabled).not.toHaveBeenCalled();
            });

            test.each([
                ['NotAllowedError', CameraError.PermissionDenied],
                ['PermissionDeniedError', CameraError.PermissionDenied],
                ['NotFoundError', CameraError.NotFound],
                ['NotReadableError', CameraError.DeviceInUse],
                ['OverconstrainedError', CameraError.Other],
            ])('maps a %s failure to %s', async (errorName, expected) => {
                mockCameras([builtIn]);
                failCameraCapture(new DOMException('failed', errorName));
                await client.connect({channelID: 'test-channel'});

                await client.enableCamera();

                expect(cameraError).toHaveBeenCalledTimes(1);
                expect(cameraError).toHaveBeenCalledWith(expected);
            });

            test('maps a failure LiveKit cannot classify to Other', async () => {
                mockCameras([builtIn]);
                failCameraCapture({});
                await client.connect({channelID: 'test-channel'});

                await client.enableCamera();

                expect(cameraError).toHaveBeenCalledWith(CameraError.Other);
            });

            test('maps a failure type newer than this client to Other and warns about it', async () => {
                const getFailure = jest.spyOn(MediaDeviceFailure, 'getFailure').mockReturnValue('FutureFailure' as MediaDeviceFailure);
                const warnSpy = jest.spyOn(log, 'logWarn').mockImplementation(() => {});
                mockCameras([builtIn]);
                failCameraCapture(new DOMException('failed', 'FutureError'));
                await client.connect({channelID: 'test-channel'});

                await client.enableCamera();

                expect(cameraError).toHaveBeenCalledWith(CameraError.Other);
                expect(warnSpy).toHaveBeenCalledWith('CallClient: unknown media device failure', 'FutureFailure');
                getFailure.mockRestore();
                warnSpy.mockRestore();
            });

            test('does not report a later camera mute as a disconnect after a failed start', async () => {
                mockCameras([builtIn]);
                failCameraCapture(new DOMException('failed', 'NotReadableError'));
                await client.connect({channelID: 'test-channel'});
                await client.enableCamera();
                cameraError.mockClear();

                mockRoom.fire(RoomEvent.TrackMuted, makeCameraPub({isMuted: true}), mockRoom.localParticipant);

                expect(cameraError).not.toHaveBeenCalled();
            });

            // The widget and the popout share one client, so both can turn the camera on at once.
            test('captures and publishes the camera once when it is turned on twice at the same time', async () => {
                mockCameras([builtIn]);
                await client.connect({channelID: 'test-channel'});

                await Promise.all([client.enableCamera(), client.enableCamera()]);

                expect(LocalVideoTrack).toHaveBeenCalledTimes(1);
                expect(mockRoom.localParticipant.publishTrack).toHaveBeenCalledTimes(1);
            });

            test('turns the camera off only after a turn-on in progress publishes it, without reporting a disconnect', async () => {
                mockCameras([builtIn]);
                await client.connect({channelID: 'test-channel'});

                await Promise.all([client.enableCamera(), client.disableCamera()]);
                mockRoom.fire(RoomEvent.TrackMuted, makeCameraPub({isMuted: true}), mockRoom.localParticipant);

                expect(mockRoom.localParticipant.setCameraEnabled).toHaveBeenCalledWith(false);
                const [publishOrder] = mockRoom.localParticipant.publishTrack.mock.invocationCallOrder;
                const [disableOrder] = mockRoom.localParticipant.setCameraEnabled.mock.invocationCallOrder;
                expect(publishOrder).toBeLessThan(disableOrder);
                expect(cameraError).not.toHaveBeenCalled();
            });
        });

        test('disableCamera mutes the camera through LiveKit', async () => {
            await client.connect({channelID: 'test-channel'});

            await client.disableCamera();

            expect(mockRoom.localParticipant.setCameraEnabled).toHaveBeenCalledWith(false);
        });

        test('disableCamera does nothing after the call ended', async () => {
            await client.connect({channelID: 'test-channel'});
            mockRoom.fire(RoomEvent.Disconnected);

            await client.disableCamera();

            expect(mockRoom.localParticipant.setCameraEnabled).not.toHaveBeenCalled();
        });

        test('disableCamera logs a failure to turn the camera off', async () => {
            const logErrSpy = jest.spyOn(log, 'logErr').mockImplementation(() => {});
            const err = new Error('mute failed');
            mockRoom.localParticipant.setCameraEnabled.mockRejectedValueOnce(err);
            await client.connect({channelID: 'test-channel'});

            await expect(client.disableCamera()).resolves.toBeUndefined();

            expect(logErrSpy).toHaveBeenCalledWith('CallClient: disabling camera failed', err);
            expect(cameraError).not.toHaveBeenCalled();
            logErrSpy.mockRestore();
        });

        test('isCameraEnabled reads the local participant', async () => {
            await client.connect({channelID: 'test-channel'});
            expect(client.isCameraEnabled()).toBe(false);

            mockRoom.localParticipant.isCameraEnabled = true;
            expect(client.isCameraEnabled()).toBe(true);
        });

        test('isCameraEnabled is false after the call ended', async () => {
            mockRoom.localParticipant.isCameraEnabled = true;
            await client.connect({channelID: 'test-channel'});
            mockRoom.fire(RoomEvent.Disconnected);

            expect(client.isCameraEnabled()).toBe(false);
        });

        describe('local camera lost mid-call', () => {
            const turnOnLocalCamera = async () => {
                mockCameras([builtIn]);
                const pub = makeCameraPub({isSubscribed: true, videoTrack: makeVideoTrack()});
                setLocalCameraPub(pub);
                await client.connect({channelID: 'test-channel'});
                await client.enableCamera();
                mockRoom.fire(RoomEvent.LocalTrackPublished, pub, mockRoom.localParticipant);
                expect(cameraChanged).toHaveBeenLastCalledWith('me-session', 'me-id', CameraState.Ready);
                return pub;
            };

            test('reports a mute we did not ask for as off and Disconnected', async () => {
                const pub = await turnOnLocalCamera();

                pub.isMuted = true;
                mockRoom.fire(RoomEvent.TrackMuted, pub, mockRoom.localParticipant);

                expect(cameraChanged).toHaveBeenLastCalledWith('me-session', 'me-id', CameraState.Off);
                expect(cameraError).toHaveBeenCalledTimes(1);
                expect(cameraError).toHaveBeenCalledWith(CameraError.Disconnected);
            });

            test('does not report Disconnected when we turned the camera off', async () => {
                const pub = await turnOnLocalCamera();

                await client.disableCamera();
                pub.isMuted = true;
                mockRoom.fire(RoomEvent.TrackMuted, pub, mockRoom.localParticipant);

                expect(cameraChanged).toHaveBeenLastCalledWith('me-session', 'me-id', CameraState.Off);
                expect(cameraError).not.toHaveBeenCalled();
            });

            test('reports Disconnected only once', async () => {
                const pub = await turnOnLocalCamera();

                pub.isMuted = true;
                mockRoom.fire(RoomEvent.TrackMuted, pub, mockRoom.localParticipant);
                mockRoom.fire(RoomEvent.TrackMuted, pub, mockRoom.localParticipant);

                expect(cameraError).toHaveBeenCalledTimes(1);
            });

            test('does not report Disconnected for a remote camera mute', async () => {
                await turnOnLocalCamera();

                const remotePub = makeCameraPub({isMuted: true});
                mockRoom.fire(RoomEvent.TrackMuted, remotePub, makeRemote('user1___p1-session', remotePub));

                expect(cameraError).not.toHaveBeenCalled();
            });

            test('reports off when the local camera is unpublished', async () => {
                await turnOnLocalCamera();

                mockRoom.fire(RoomEvent.LocalTrackUnpublished, makeCameraPub(), mockRoom.localParticipant);

                expect(cameraChanged).toHaveBeenLastCalledWith('me-session', 'me-id', CameraState.Off);
            });
        });

        describe('setVideoInputDevice', () => {
            test('switches the published camera with an exact deviceId and saves the choice', async () => {
                setLocalCameraPub(makeCameraPub({isSubscribed: true, videoTrack: makeVideoTrack()}));
                mockRoom.switchActiveDevice.mockResolvedValueOnce(true);
                await client.connect({channelID: 'test-channel'});

                await client.setVideoInputDevice(usb);

                expect(mockRoom.switchActiveDevice).toHaveBeenCalledWith('videoinput', 'cam-2', true);
                expect(JSON.parse(window.localStorage.getItem(STORAGE_CALLS_DEFAULT_VIDEO_INPUT_KEY) ?? '')).toEqual({deviceId: 'cam-2', label: 'USB Camera'});
            });

            test('only saves the choice when the camera has never been published', async () => {
                await client.connect({channelID: 'test-channel'});

                await client.setVideoInputDevice(usb);

                expect(mockRoom.switchActiveDevice).not.toHaveBeenCalled();
                expect(JSON.parse(window.localStorage.getItem(STORAGE_CALLS_DEFAULT_VIDEO_INPUT_KEY) ?? '')).toEqual({deviceId: 'cam-2', label: 'USB Camera'});
            });

            test('keeps the previous choice when the switch does not take effect', async () => {
                saveCamera(builtIn);
                setLocalCameraPub(makeCameraPub({isSubscribed: true, videoTrack: makeVideoTrack()}));
                mockRoom.switchActiveDevice.mockResolvedValueOnce(false);
                await client.connect({channelID: 'test-channel'});

                await client.setVideoInputDevice(usb);

                expect(JSON.parse(window.localStorage.getItem(STORAGE_CALLS_DEFAULT_VIDEO_INPUT_KEY) ?? '')).toEqual({deviceId: 'cam-1', label: 'Built-in Camera'});
            });

            test('emits the mapped CAMERA_ERROR and keeps the previous choice when the switch fails', async () => {
                saveCamera(builtIn);
                setLocalCameraPub(makeCameraPub({isSubscribed: true, videoTrack: makeVideoTrack()}));
                mockRoom.switchActiveDevice.mockRejectedValueOnce(new DOMException('busy', 'NotReadableError'));
                await client.connect({channelID: 'test-channel'});

                await client.setVideoInputDevice(usb);

                expect(cameraError).toHaveBeenCalledWith(CameraError.DeviceInUse);
                expect(JSON.parse(window.localStorage.getItem(STORAGE_CALLS_DEFAULT_VIDEO_INPUT_KEY) ?? '')).toEqual({deviceId: 'cam-1', label: 'Built-in Camera'});
            });
        });

        describe('remote camera state', () => {
            test('goes Loading on publish, Ready on subscribe, Off on mute, Ready on unmute and Off on unpublish', async () => {
                await client.connect({channelID: 'test-channel'});
                const pub = makeCameraPub();
                const remote = makeRemote('user1___p1-session', pub);

                mockRoom.fire(RoomEvent.TrackPublished, pub, remote);
                expect(cameraChanged).toHaveBeenLastCalledWith('p1-session', 'user1', CameraState.Loading);

                const track = makeVideoTrack();
                pub.isSubscribed = true;
                pub.videoTrack = track;
                mockRoom.fire(RoomEvent.TrackSubscribed, track, pub, remote);
                expect(cameraChanged).toHaveBeenLastCalledWith('p1-session', 'user1', CameraState.Ready);

                pub.isMuted = true;
                mockRoom.fire(RoomEvent.TrackMuted, pub, remote);
                expect(cameraChanged).toHaveBeenLastCalledWith('p1-session', 'user1', CameraState.Off);

                pub.isMuted = false;
                mockRoom.fire(RoomEvent.TrackUnmuted, pub, remote);
                expect(cameraChanged).toHaveBeenLastCalledWith('p1-session', 'user1', CameraState.Ready);

                mockRoom.fire(RoomEvent.TrackUnpublished, pub, remote);
                expect(cameraChanged).toHaveBeenLastCalledWith('p1-session', 'user1', CameraState.Off);

                expect(cameraChanged).toHaveBeenCalledTimes(5);
            });

            test('reports Off when a camera is published muted', async () => {
                await client.connect({channelID: 'test-channel'});
                const pub = makeCameraPub({isMuted: true});

                mockRoom.fire(RoomEvent.TrackPublished, pub, makeRemote('user1___p1-session', pub));

                expect(cameraChanged).toHaveBeenCalledWith('p1-session', 'user1', CameraState.Off);
            });

            test.each([
                [false, CameraState.Loading],
                [true, CameraState.Off],
            ])('on unsubscribe with the publication muted=%s, reports %s', async (isMuted, expected) => {
                await client.connect({channelID: 'test-channel'});
                const track = makeVideoTrack();
                const pub = makeCameraPub({isSubscribed: true, videoTrack: track});
                const remote = makeRemote('user1___p1-session', pub);
                mockRoom.fire(RoomEvent.TrackSubscribed, track, pub, remote);

                pub.isMuted = isMuted;
                mockRoom.fire(RoomEvent.TrackUnsubscribed, track, pub, remote);

                expect(cameraChanged).toHaveBeenLastCalledWith('p1-session', 'user1', expected);
            });

            test('does not repeat a state that has not changed', async () => {
                await client.connect({channelID: 'test-channel'});
                const pub = makeCameraPub();
                const remote = makeRemote('user1___p1-session', pub);

                mockRoom.fire(RoomEvent.TrackPublished, pub, remote);
                mockRoom.fire(RoomEvent.TrackUnmuted, pub, remote);

                expect(cameraChanged).toHaveBeenCalledTimes(1);
            });

            test('reports Off before USER_LEFT when a participant with the camera on leaves', async () => {
                await client.connect({channelID: 'test-channel'});
                const userLeft = jest.fn();
                client.on(CALL_EVENT.USER_LEFT, userLeft);
                const track = makeVideoTrack();
                const pub = makeCameraPub({isSubscribed: true, videoTrack: track});
                const remote = makeRemote('user1___p1-session', pub);
                mockRoom.fire(RoomEvent.TrackSubscribed, track, pub, remote);

                mockRoom.fire(RoomEvent.ParticipantDisconnected, remote);

                expect(cameraChanged).toHaveBeenLastCalledWith('p1-session', 'user1', CameraState.Off);
                expect(cameraChanged.mock.invocationCallOrder.at(-1)).toBeLessThan(userLeft.mock.invocationCallOrder[0]);
            });

            test('ignores camera events from a phone participant', async () => {
                await client.connect({channelID: 'test-channel'});
                const pub = makeCameraPub();

                mockRoom.fire(RoomEvent.TrackPublished, pub, makeRemote('sip:+15550100', pub, ParticipantKind.SIP));

                expect(cameraChanged).not.toHaveBeenCalled();
            });

            test('ignores camera events from the bot', async () => {
                (RestClient.fetch as jest.Mock).mockResolvedValue({...sessionResponse, bot_user_id: 'bot-id'});
                await client.connect({channelID: 'test-channel'});
                const pub = makeCameraPub();

                mockRoom.fire(RoomEvent.TrackPublished, pub, makeRemote('bot-id___bot-session', pub));

                expect(cameraChanged).not.toHaveBeenCalled();
            });

            test('seeds the camera state of participants already in the room on connect', async () => {
                const track = makeVideoTrack();
                mockRoom.remoteParticipants.set('r1', makeRemote('remote-1___r1-session', makeCameraPub({isSubscribed: true, videoTrack: track})));
                mockRoom.remoteParticipants.set('r2', makeRemote('remote-2___r2-session'));

                await client.connect({channelID: 'test-channel'});
                mockRoom.fire(RoomEvent.Connected);

                expect(cameraChanged).toHaveBeenCalledWith('r1-session', 'remote-1', CameraState.Ready);
                expect(cameraChanged).toHaveBeenCalledWith('r2-session', 'remote-2', CameraState.Off);
            });
        });

        describe('getCameraTrack', () => {
            test('is Off for an unknown session', async () => {
                await client.connect({channelID: 'test-channel'});

                expect(client.getCameraTrack('nobody')).toEqual({state: CameraState.Off, track: null});
            });

            test.each([
                ['no publication', undefined, CameraState.Off, false],
                ['a muted publication', makeCameraPub({isMuted: true, isSubscribed: true, videoTrack: makeVideoTrack()}), CameraState.Off, false],
                ['an unsubscribed publication', makeCameraPub(), CameraState.Loading, false],
                ['a subscribed publication without a track yet', makeCameraPub({isSubscribed: true}), CameraState.Loading, false],
                ['a subscribed publication with a track', makeCameraPub({isSubscribed: true, videoTrack: makeVideoTrack()}), CameraState.Ready, true],
            ])('with %s, is %s', async (_, pub, state, hasTrack) => {
                mockRoom.remoteParticipants.set('r1', makeRemote('remote-1___r1-session', pub));
                await client.connect({channelID: 'test-channel'});

                const cameraTrack = client.getCameraTrack('r1-session');

                expect(cameraTrack.state).toBe(state);
                expect(cameraTrack.track).toBe(hasTrack ? pub?.videoTrack : null);
            });

            test('reads the local camera for our own session', async () => {
                const track = makeVideoTrack();
                setLocalCameraPub(makeCameraPub({isSubscribed: true, videoTrack: track}));
                await client.connect({channelID: 'test-channel'});

                expect(client.getCameraTrack('me-session')).toEqual({state: CameraState.Ready, track});
            });
        });

        test('reSyncMuteAndHandState re-emits every camera state, even when unchanged', async () => {
            const track = makeVideoTrack();
            mockRoom.remoteParticipants.set('r1', makeRemote('remote-1___r1-session', makeCameraPub({isSubscribed: true, videoTrack: track})));
            await client.connect({channelID: 'test-channel'});

            client.reSyncMuteAndHandState();
            client.reSyncMuteAndHandState();

            expect(cameraChanged).toHaveBeenCalledTimes(4);
            expect(cameraChanged).toHaveBeenNthCalledWith(1, 'me-session', 'me-id', CameraState.Off);
            expect(cameraChanged).toHaveBeenNthCalledWith(2, 'r1-session', 'remote-1', CameraState.Ready);
        });

        test('forgets the last camera states on disconnect', async () => {
            await client.connect({channelID: 'test-channel'});
            const pub = makeCameraPub();
            mockRoom.fire(RoomEvent.TrackPublished, pub, makeRemote('user1___p1-session', pub));
            mockRoom.fire(RoomEvent.Disconnected);

            expect((client as unknown as {cameraStates: Map<string, CameraState>}).cameraStates.size).toBe(0);
        });

        describe('canPublishCamera', () => {
            test.each([
                ['every source is allowed', {canPublish: true, canPublishSources: []}, true],
                ['the camera is listed', {canPublish: true, canPublishSources: [Track.sourceToProto(Track.Source.Microphone), Track.sourceToProto(Track.Source.Camera)]}, true],
                ['the camera is not listed', {canPublish: true, canPublishSources: [Track.sourceToProto(Track.Source.Microphone)]}, false],
                ['publishing is not allowed', {canPublish: false, canPublishSources: []}, false],
                ['permissions are not known yet', undefined, false],
            ])('is %p when %s', (_, permissions, expected) => {
                mockRoom.localParticipant.permissions = permissions;

                expect(client.canPublishCamera()).toBe(expected);
            });
        });

        describe('connection quality', () => {
            test('emits REMOTE_QUALITY_CHANGED, and not QUALITY_CHANGED, for another participant', async () => {
                await client.connect({channelID: 'test-channel'});
                const local = jest.fn();
                const remote = jest.fn();
                client.on(CALL_EVENT.QUALITY_CHANGED, local);
                client.on(CALL_EVENT.REMOTE_QUALITY_CHANGED, remote);

                mockRoom.fire(RoomEvent.ConnectionQualityChanged, ConnectionQuality.Poor, makeRemote('r1___r1-session'));

                expect(remote).toHaveBeenCalledWith('r1-session', 'r1', ConnectionQuality.Poor);
                expect(local).not.toHaveBeenCalled();
            });

            test('emits only QUALITY_CHANGED for ourselves', async () => {
                await client.connect({channelID: 'test-channel'});
                const local = jest.fn();
                const remote = jest.fn();
                client.on(CALL_EVENT.QUALITY_CHANGED, local);
                client.on(CALL_EVENT.REMOTE_QUALITY_CHANGED, remote);

                mockRoom.fire(RoomEvent.ConnectionQualityChanged, ConnectionQuality.Good, mockRoom.localParticipant);

                expect(local).toHaveBeenCalledWith(ConnectionQuality.Good);
                expect(remote).not.toHaveBeenCalled();
            });

            test('ignores the phone participant', async () => {
                await client.connect({channelID: 'test-channel'});
                const remote = jest.fn();
                client.on(CALL_EVENT.REMOTE_QUALITY_CHANGED, remote);

                mockRoom.fire(RoomEvent.ConnectionQualityChanged, ConnectionQuality.Poor, makeRemote('sip:+15550100', undefined, ParticipantKind.SIP));

                expect(remote).not.toHaveBeenCalled();
            });

            test('ignores updates that arrive after the call ended', async () => {
                await client.connect({channelID: 'test-channel'});
                mockRoom.fire(RoomEvent.Disconnected);
                const local = jest.fn();
                const remote = jest.fn();
                client.on(CALL_EVENT.QUALITY_CHANGED, local);
                client.on(CALL_EVENT.REMOTE_QUALITY_CHANGED, remote);

                mockRoom.fire(RoomEvent.ConnectionQualityChanged, ConnectionQuality.Poor, makeRemote('r1___r1-session'));

                expect(local).not.toHaveBeenCalled();
                expect(remote).not.toHaveBeenCalled();
            });
        });

        describe('MediaDevicesError', () => {
            test('leaves camera failures to CAMERA_ERROR', async () => {
                await client.connect({channelID: 'test-channel'});
                const errorListener = jest.fn();
                client.on(CALL_EVENT.ERROR, errorListener);

                mockRoom.fire(RoomEvent.MediaDevicesError, new DOMException('busy', 'NotReadableError'), 'videoinput');

                expect(errorListener).not.toHaveBeenCalled();
            });

            test('still reports microphone failures', async () => {
                await client.connect({channelID: 'test-channel'});
                const errorListener = jest.fn();
                client.on(CALL_EVENT.ERROR, errorListener);

                const err = new DOMException('busy', 'NotReadableError');
                mockRoom.fire(RoomEvent.MediaDevicesError, err, 'audioinput');

                expect(errorListener).toHaveBeenCalledWith(err);
            });
        });

        describe('getLocalVideoDevices', () => {
            test('lists cameras without asking for camera permission', async () => {
                mockCameras([builtIn, usb]);

                await expect(CallClient.getLocalVideoDevices()).resolves.toEqual([builtIn, usb]);

                expect(Room.getLocalDevices).toHaveBeenCalledWith('videoinput', false);
                expect(navigator.mediaDevices.getUserMedia).not.toHaveBeenCalled();
            });

            test('asks for permission only when told to', async () => {
                await CallClient.getLocalVideoDevices(true);

                expect(Room.getLocalDevices).toHaveBeenCalledWith('videoinput', true);
            });
        });

        describe('getSelectedVideoInputDeviceId', () => {
            test.each([
                ['the saved ID', {deviceId: 'cam-2', label: 'USB Camera'}, 'cam-2'],
                ['the saved label when the ID changed', {deviceId: 'old-id', label: 'USB Camera'}, 'cam-2'],
                ['no camera when the saved camera is not connected', {deviceId: 'old-id', label: 'Gone'}, undefined],
                ['the first camera when nothing is saved', null, 'cam-1'],
            ])('picks %s', (_, stored, expected) => {
                if (stored) {
                    window.localStorage.setItem(STORAGE_CALLS_DEFAULT_VIDEO_INPUT_KEY, JSON.stringify(stored));
                }

                expect(CallClient.getSelectedVideoInputDeviceId([builtIn, usb])).toBe(expected);
            });

            test('skips cameras without an ID', () => {
                expect(CallClient.getSelectedVideoInputDeviceId([makeCamera('', ''), usb])).toBe('cam-2');
                expect(CallClient.getSelectedVideoInputDeviceId([makeCamera('', '')])).toBeUndefined();
            });
        });
    });
});
