// Copyright (c) 2020-present Mattermost, Inc. All Rights Reserved.
// See LICENSE.txt for license information.

import {AnyAction, applyMiddleware, combineReducers, createStore, Middleware} from 'redux';
import {thunk} from 'redux-thunk';
import {CALL_HOST, CALL_RECORDING_STATE, CALL_STATE, LIVE_CAPTION, USER_JOINED_TIMEOUT} from 'src/action_types';
import {CALL_EVENT, CONNECTION_QUALITY} from 'src/clients/call/constants';
import {CameraState} from 'src/clients/call/types';
import reducer from 'src/reducers';
import {FEATURED_SPEAKER_SWITCH_DELAY_MS} from 'src/speaking/track_featured_speaker';
import {SPEAKING_STOP_HOLD_MS} from 'src/speaking/track_speaking';
import {USER_CAMERA_OFF, USER_CAMERA_ON} from 'src/state/camera_on_ids/action_types';
import {LOCAL_SESSION_RECONNECTED, LOCAL_SESSION_RECONNECTING, SESSION_CONNECTION_QUALITY_CHANGED} from 'src/state/connection_quality/action_types';
import {FEATURED_SPEAKER_CHANGED} from 'src/state/featured_speaker/action_types';
import {PHONE_LEG_STATUS_CHANGED} from 'src/state/phone_legs/action_types';
import {SCREEN_SHARING_CLEARED, USER_SCREEN_ON} from 'src/state/screen_sharing_ids/action_types';
import {
    USER_HAND_LOWERED,
    USER_HAND_RAISED,
    USER_JOINED,
    USER_LEFT,
    USER_MUTED,
    USER_REACTED,
    USER_REACTED_TIMEOUT,
    USER_UNMUTED,
} from 'src/state/session/action_types';
import {SESSION_STARTED_SPEAKING, SESSION_STOPPED_SPEAKING} from 'src/state/speaking_ids/action_types';
import {FakeCallClient, installFakeCallClient} from 'src/test_utils/fake_call_client';

import {CallStoreSyncOptions, syncCallClientToStore} from './call_store_sync';

const sharer = {session_id: 'sharer-session', user_id: 'sharer', unmuted: false, raised_hand: 0};
const talker = {session_id: 'talker-session', user_id: 'talker', unmuted: true, raised_hand: 0};
const other = {session_id: 'other-session', user_id: 'other', unmuted: true, raised_hand: 0};

const makeStore = ({withSharer = true} = {}) => {
    const actions: AnyAction[] = [];
    const record: Middleware = () => (next) => (action) => {
        actions.push(action as AnyAction);
        return next(action);
    };
    const store = createStore(
        combineReducers({
            'plugins-com.mattermost.calls': reducer,
            entities: (state = {users: {currentUserId: 'me', profiles: {'user-1': {id: 'user-1'}}}, channels: {channels: {}}}) => state,
        }),
        {
            'plugins-com.mattermost.calls': {
                sessions: {'channel-id': {[sharer.session_id]: sharer, [talker.session_id]: talker, [other.session_id]: other}},
                screenSharingIDs: withSharer ? {'channel-id': sharer.session_id} : {},
            },
        } as never,
        applyMiddleware(thunk, record),
    );
    const types = () => actions.flatMap((action) => (action.meta?.batch ? action.payload : [action])).map((action: AnyAction) => action.type);
    return {store, actions, types};
};

describe('syncCallClientToStore', () => {
    let client: FakeCallClient;
    let store: ReturnType<typeof makeStore>;

    const sync = (options?: CallStoreSyncOptions) => syncCallClientToStore(client.asCallClient(), store.store as never, options);

    beforeEach(() => {
        client = installFakeCallClient();
        store = makeStore();
    });

    afterEach(() => {
        window.callsClient = undefined;
    });

    test('syncs mute, unmute and camera changes for the client\'s channel', () => {
        sync();

        client.emit(CALL_EVENT.MUTE, 'session-1', 'user-1');
        client.emit(CALL_EVENT.UNMUTE, 'session-1', 'user-1');
        client.setCamera('session-1', {state: CameraState.Ready, track: null});

        expect(store.actions).toEqual([
            expect.objectContaining({type: USER_MUTED, data: expect.objectContaining({channelID: 'channel-id', session_id: 'session-1'})}),
            expect.objectContaining({type: USER_UNMUTED, data: expect.objectContaining({channelID: 'channel-id', session_id: 'session-1'})}),
            expect.objectContaining({type: USER_CAMERA_ON, data: expect.objectContaining({channelID: 'channel-id', session_id: 'session-1'})}),
        ]);
    });

    test('syncs a camera turning off', () => {
        sync();

        client.setCamera('session-1', {state: CameraState.Off, track: null});

        expect(store.actions).toEqual([{type: USER_CAMERA_OFF, data: {channelID: 'channel-id', session_id: 'session-1', userID: 'user-session-1'}}]);
    });

    test('reads the channel from getClient when each event arrives', () => {
        let current: FakeCallClient | undefined = client;
        sync({getClient: () => current?.asCallClient()});

        current = undefined;
        client.emit(CALL_EVENT.MUTE, 'session-1', 'user-1');

        expect(store.actions[0].data.channelID).toBe('');
    });

    test('syncs only mute and camera changes without the room state', () => {
        sync({roomState: false, captions: false, callState: false});

        client.emit(CALL_EVENT.LOWER_HAND, 'session-1', 'user-1');
        client.emit(CALL_EVENT.SCREEN_SHARING_CHANGED, null);
        client.emit(CALL_EVENT.CAPTION, 'session-1', 'user-1', 'hello');
        client.emit(CALL_EVENT.MUTE, 'session-1', 'user-1');

        expect(store.types()).toEqual([USER_MUTED]);
    });

    test('syncs the room state, captions and call state by default', () => {
        sync();

        client.emit(CALL_EVENT.LOWER_HAND, 'session-1', 'user-1');
        client.emit(CALL_EVENT.CAPTION, sharer.session_id, sharer.user_id, 'hello');
        client.emit(CALL_EVENT.CALL_STATE, {id: 'call-id', start_at: 1, owner_id: 'me', sessions: [], thread_id: ''});
        client.emit(CALL_EVENT.JOB_STATE, {type: 'recording', start_at: 1});
        client.emit(CALL_EVENT.SIP_STATUS_CHANGED, 'ringing');

        expect(store.types()).toEqual(expect.arrayContaining([USER_HAND_LOWERED, LIVE_CAPTION, CALL_STATE, CALL_RECORDING_STATE, PHONE_LEG_STATUS_CHANGED]));
    });

    test.each([
        ['captions', {captions: false}, CALL_EVENT.CAPTION, [sharer.session_id, sharer.user_id, 'hello'], LIVE_CAPTION],
        ['call state', {callState: false}, CALL_EVENT.JOB_STATE, [{type: 'recording', start_at: 1}], CALL_RECORDING_STATE],
        ['the phone leg', {callState: false}, CALL_EVENT.SIP_STATUS_CHANGED, ['ringing'], PHONE_LEG_STATUS_CHANGED],
    ])('can leave out %s', (_, options: CallStoreSyncOptions, event, args, type) => {
        sync(options);

        client.emit(event, ...args);

        expect(store.types()).not.toContain(type);
    });

    test.each([
        ['a sharer the store knows', true],
        ['no sharer in the store', false],
    ])('clears screen sharing with %s when nobody shares', (_, withSharer) => {
        store = makeStore({withSharer});
        sync();

        client.setScreenShare(null);

        expect(store.actions).toEqual([{type: SCREEN_SHARING_CLEARED, data: {channelID: 'channel-id'}}]);
        expect(store.store.getState()['plugins-com.mattermost.calls'].screenSharingIDs).toEqual({});
    });

    test.each([
        ['a remote', false],
        ['a local', true],
    ])('starts screen sharing for %s session that shares', (_, isLocal) => {
        sync();

        client.setScreenShare({sessionID: 'session-1', userID: 'user-1', isLocal, track: null});

        expect(store.actions).toContainEqual({type: USER_SCREEN_ON, data: {channelID: 'channel-id', session_id: 'session-1', userID: 'user-1'}});
    });

    test.each([
        ['a raised hand', CALL_EVENT.RAISE_HAND, ['session-1', 'user-1', 42], {type: USER_HAND_RAISED, data: {channelID: 'channel-id', session_id: 'session-1', userID: 'user-1', raised_hand: 42}}],
        ['a user leaving', CALL_EVENT.USER_LEFT, ['session-1', 'user-1'], {type: USER_LEFT, data: expect.objectContaining({channelID: 'channel-id', session_id: 'session-1', userID: 'user-1'})}],
        ['a host change', CALL_EVENT.HOST_CHANGED, ['user-1'], {type: CALL_HOST, data: expect.objectContaining({channelID: 'channel-id', hostID: 'user-1'})}],
        ['the local connection quality', CALL_EVENT.QUALITY_CHANGED, [CONNECTION_QUALITY.Poor], {type: SESSION_CONNECTION_QUALITY_CHANGED, data: {channelID: 'channel-id', session_id: 'session-id', quality: CONNECTION_QUALITY.Poor}}],
        ['lost local connection quality as poor', CALL_EVENT.QUALITY_CHANGED, [CONNECTION_QUALITY.Lost], {type: SESSION_CONNECTION_QUALITY_CHANGED, data: {channelID: 'channel-id', session_id: 'session-id', quality: CONNECTION_QUALITY.Poor}}],
        ['a remote connection quality', CALL_EVENT.REMOTE_QUALITY_CHANGED, ['session-1', 'user-1', CONNECTION_QUALITY.Lost], {type: SESSION_CONNECTION_QUALITY_CHANGED, data: {channelID: 'channel-id', session_id: 'session-1', quality: CONNECTION_QUALITY.Lost}}],
        ['reconnecting', CALL_EVENT.RECONNECTING, [], {type: LOCAL_SESSION_RECONNECTING, data: {channelID: 'channel-id', session_id: 'session-id'}}],
        ['reconnected', CALL_EVENT.RECONNECTED, [], {type: LOCAL_SESSION_RECONNECTED, data: {channelID: 'channel-id', session_id: 'session-id'}}],
    ])('syncs %s', (_, event, args, action) => {
        sync();

        client.emit(event, ...args);

        expect(store.actions).toContainEqual(action);
    });

    test('holds the local connection quality while reconnecting', () => {
        sync();
        const qualityChanges = () => store.types().filter((type) => type === SESSION_CONNECTION_QUALITY_CHANGED);

        client.emit(CALL_EVENT.RECONNECTING);
        client.emit(CALL_EVENT.QUALITY_CHANGED, CONNECTION_QUALITY.Good);
        expect(qualityChanges()).toHaveLength(0);

        client.emit(CALL_EVENT.RECONNECTED);
        client.emit(CALL_EVENT.QUALITY_CHANGED, CONNECTION_QUALITY.Poor);
        expect(qualityChanges()).toHaveLength(1);
    });

    test('syncs a user joining', () => {
        sync();

        client.emit(CALL_EVENT.USER_JOINED, 'session-1', 'user-1', true);

        expect(store.types()).toEqual(expect.arrayContaining([USER_JOINED, USER_JOINED_TIMEOUT]));
    });

    test('syncs a reaction in the current call', () => {
        jest.useFakeTimers();
        sync();

        client.emit(CALL_EVENT.REACTION, 'session-1', 'user-1', {name: 'smile', unified: '1f604'}, 7);
        jest.runAllTimers();
        jest.useRealTimers();

        expect(store.types()).toEqual(expect.arrayContaining([USER_REACTED, USER_REACTED_TIMEOUT]));
        expect(store.actions).toContainEqual(expect.objectContaining({
            type: USER_REACTED,
            data: expect.objectContaining({session_id: 'session-1', reaction: expect.objectContaining({timestamp: 7, emoji: {name: 'smile', unified: '1f604'}})}),
        }));
    });

    describe('speaking', () => {
        const speaking = () => store.store.getState()['plugins-com.mattermost.calls'].speakingIDs['channel-id'] ?? {};
        const hear = (...sessionIDs: string[]) => client.emit(CALL_EVENT.USERS_VOICE_ACTIVITY_CHANGED, sessionIDs);

        beforeEach(() => {
            jest.useFakeTimers();
        });

        afterEach(() => {
            jest.useRealTimers();
        });

        test('marks a session speaking as soon as LiveKit hears it', () => {
            sync();

            hear(talker.session_id);

            expect(store.actions).toContainEqual({type: SESSION_STARTED_SPEAKING, data: {channelID: 'channel-id', session_id: talker.session_id}});
            expect(speaking()).toEqual({[talker.session_id]: true});
        });

        test('keeps a session speaking through a pause, and stops it once quiet for the hold', () => {
            sync();
            hear(talker.session_id);

            hear();
            jest.advanceTimersByTime(SPEAKING_STOP_HOLD_MS - 1);
            expect(speaking()).toEqual({[talker.session_id]: true});

            jest.advanceTimersByTime(1);
            expect(store.actions).toContainEqual({type: SESSION_STOPPED_SPEAKING, data: {channelID: 'channel-id', session_id: talker.session_id}});
            expect(speaking()).toEqual({});
        });

        test('never marks a muted session speaking', () => {
            sync();

            hear(sharer.session_id);

            expect(store.types()).not.toContain(SESSION_STARTED_SPEAKING);
            expect(speaking()).toEqual({});
        });

        test('marks a session speaking once it unmutes, when LiveKit heard it before the store knew', () => {
            sync();
            hear(sharer.session_id);

            client.emit(CALL_EVENT.UNMUTE, sharer.session_id, sharer.user_id);

            expect(speaking()).toEqual({[sharer.session_id]: true});
        });

        test('stops a session speaking at once when it mutes, though LiveKit still hears it for a moment', () => {
            sync();
            hear(talker.session_id);

            client.emit(CALL_EVENT.MUTE, talker.session_id, talker.user_id);
            expect(speaking()).toEqual({});

            hear(talker.session_id);
            jest.advanceTimersByTime(SPEAKING_STOP_HOLD_MS);
            expect(speaking()).toEqual({});
            expect(store.types()).not.toContain(SESSION_STOPPED_SPEAKING);
        });

        test('stops a session speaking at once when it leaves, with nothing left to stop after the hold', () => {
            sync();
            hear(talker.session_id);

            client.emit(CALL_EVENT.USER_LEFT, talker.session_id, talker.user_id);
            jest.advanceTimersByTime(SPEAKING_STOP_HOLD_MS);

            expect(speaking()).toEqual({});
            expect(store.types()).not.toContain(SESSION_STOPPED_SPEAKING);
        });

        test('leaves speaking to the window that syncs the room state', () => {
            sync({roomState: false});

            hear(talker.session_id);

            expect(speaking()).toEqual({});
        });

        test('stops the hold once unsubscribed', () => {
            const unsubscribe = sync();
            hear(talker.session_id);
            hear();

            unsubscribe();
            jest.advanceTimersByTime(SPEAKING_STOP_HOLD_MS);

            expect(store.types()).not.toContain(SESSION_STOPPED_SPEAKING);
        });

        test('stops the hold once the call disconnects', () => {
            sync();
            hear(talker.session_id);
            hear();

            client.emit(CALL_EVENT.DISCONNECTED);
            jest.advanceTimersByTime(SPEAKING_STOP_HOLD_MS);

            expect(store.types()).not.toContain(SESSION_STOPPED_SPEAKING);
        });
    });

    describe('featured speaker', () => {
        const featured = () => store.store.getState()['plugins-com.mattermost.calls'].featuredSpeaker['channel-id'] ?? null;
        const hear = (...sessionIDs: string[]) => client.emit(CALL_EVENT.USERS_VOICE_ACTIVITY_CHANGED, sessionIDs);

        beforeEach(() => {
            jest.useFakeTimers();
        });

        afterEach(() => {
            jest.useRealTimers();
        });

        test('features the first person to speak at once', () => {
            sync();

            hear(talker.session_id);

            expect(store.actions).toContainEqual({type: FEATURED_SPEAKER_CHANGED, data: {channelID: 'channel-id', session_id: talker.session_id}});
            expect(featured()).toBe(talker.session_id);
        });

        test('hands over to someone still speaking the moment the featured speaker stops', () => {
            sync();
            hear(talker.session_id);
            hear(other.session_id, talker.session_id);

            hear(other.session_id);
            jest.advanceTimersByTime(SPEAKING_STOP_HOLD_MS - 1);
            expect(featured()).toBe(talker.session_id);

            jest.advanceTimersByTime(1);
            expect(featured()).toBe(other.session_id);
        });

        test('hands over at once when the featured speaker mutes', () => {
            sync();
            hear(talker.session_id);
            hear(talker.session_id, other.session_id);

            client.emit(CALL_EVENT.MUTE, talker.session_id, talker.user_id);

            expect(featured()).toBe(other.session_id);
        });

        test('stays with the featured speaker through silence', () => {
            sync();
            hear(talker.session_id);

            hear();
            jest.advanceTimersByTime(SPEAKING_STOP_HOLD_MS * 5);

            expect(featured()).toBe(talker.session_id);
        });

        test('features nobody once the featured speaker leaves and nobody else is speaking', () => {
            sync();
            hear(talker.session_id);

            client.emit(CALL_EVENT.USER_LEFT, talker.session_id, talker.user_id);

            expect(featured()).toBeNull();
        });

        test('never features a muted session', () => {
            sync();

            hear(sharer.session_id);

            expect(featured()).toBeNull();
        });

        test('features a session once it unmutes, when LiveKit heard it before the store knew', () => {
            sync();
            hear(sharer.session_id);

            client.emit(CALL_EVENT.UNMUTE, sharer.session_id, sharer.user_id);

            expect(featured()).toBe(sharer.session_id);
        });

        test('leaves the featured speaker to the window that syncs the room state', () => {
            sync({roomState: false});

            hear(talker.session_id);

            expect(featured()).toBeNull();
        });

        test('drops a pending handover once unsubscribed', () => {
            const unsubscribe = sync();
            hear(talker.session_id);
            hear(other.session_id, talker.session_id);

            unsubscribe();
            jest.advanceTimersByTime(FEATURED_SPEAKER_SWITCH_DELAY_MS);

            expect(featured()).toBe(talker.session_id);
        });

        test('drops a pending handover once the call disconnects', () => {
            sync();
            hear(talker.session_id);
            hear(other.session_id, talker.session_id);

            client.emit(CALL_EVENT.DISCONNECTED);
            jest.advanceTimersByTime(FEATURED_SPEAKER_SWITCH_DELAY_MS);

            expect(featured()).toBe(talker.session_id);
        });
    });

    test('stops syncing every event once unsubscribed', () => {
        const unsubscribe = sync();

        unsubscribe();

        expect(client.eventNames().filter((event) => client.listenerCount(event) > 0)).toEqual([]);
    });
});
