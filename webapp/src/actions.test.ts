// Copyright (c) 2020-present Mattermost, Inc. All Rights Reserved.
// See LICENSE.txt for license information.

import {CallChannelState} from '@mattermost/calls-common/lib/types';
import {setThreadFollow} from 'mattermost-redux/actions/threads';
import {createIntl} from 'react-intl';
import {applyMiddleware, combineReducers, createStore} from 'redux';
import {enableBatching} from 'redux-batched-actions';
import {thunk} from 'redux-thunk';
import RestClient from 'src/clients/rest';
import {logDebug, logErr} from 'src/log';
import reducer from 'src/reducers';
import {Store} from 'src/types/mattermost-webapp';
import {CallsConfigDefault, PhoneCallState} from 'src/types/types';

import {CALL_HOST, CLIENT_CONNECTING} from './action_types';
import {displayParticipantLimitReachedModal, followThread, loadCallState, setClientConnecting, syncChannelsCallState} from './actions';
import {pluginId} from './manifest';
import {modals} from './webapp_globals';

jest.mock('mattermost-redux/actions/threads', () => ({
    ...jest.requireActual('mattermost-redux/actions/threads'),
    setThreadFollow: jest.fn((userID, teamID, threadID, follow) => ({type: 'mock/setThreadFollow', userID, teamID, threadID, follow})),
}));
jest.mock('./webapp_globals', () => ({
    ...jest.requireActual('./webapp_globals'),
    modals: {openModal: jest.fn((modal) => ({type: 'mock/openModal', modal}))},
}));
jest.mock('src/log', () => ({
    ...jest.requireActual('src/log'),
    logDebug: jest.fn(),
    logErr: jest.fn(),
}));

describe('followThread', () => {
    const makeStore = (threadID?: string) => ({
        dispatch: jest.fn(),
        getState: () => ({
            entities: {users: {currentUserId: 'userID'}},
            'plugins-com.mattermost.calls': {
                calls: {channelID: {threadID}},
            },
        }),
    } as unknown as Store);

    test('follows the thread of the call', async () => {
        const store = makeStore('threadID');

        await followThread(store, 'channelID', 'teamID');

        expect(setThreadFollow).toHaveBeenCalledWith('userID', 'teamID', 'threadID', true);
        expect(store.dispatch).toHaveBeenCalledWith({
            type: 'mock/setThreadFollow',
            userID: 'userID',
            teamID: 'teamID',
            threadID: 'threadID',
            follow: true,
        });
    });

    test('does nothing without a team', async () => {
        const store = makeStore('threadID');

        await followThread(store, 'channelID');

        expect(logDebug).toHaveBeenCalledWith('followThread: no team for channel');
        expect(store.dispatch).not.toHaveBeenCalled();
    });

    test('logs an error when the call has no thread in the store', async () => {
        const store = makeStore();

        await followThread(store, 'channelID', 'teamID');

        expect(logErr).toHaveBeenCalledWith('Unable to follow call\'s thread, not registered in store');
        expect(store.dispatch).not.toHaveBeenCalled();
    });
});

const pluginKey = 'plugins-com.mattermost.calls';

const makeCall = (id: string, channelID: string, userIDs: string[], extra: Partial<PhoneCallState> = {}) => ({
    id,
    channel_id: channelID,
    start_at: 100,
    owner_id: userIDs[0],
    host_id: userIDs[0],
    thread_id: `thread-${id}`,
    screen_sharing_session_id: '',
    sessions: userIDs.map((userID) => ({session_id: `session-${userID}`, user_id: userID, unmuted: false, raised_hand: 0})),
    ...extra,
} as unknown as PhoneCallState);

const channelState = (channelID: string, call?: PhoneCallState, enabled = true) => ({
    channel_id: channelID,
    enabled,
    call,
} as unknown as CallChannelState);

const makeCallsStore = ({ringing = false} = {}) => {
    const entities = {
        users: {
            currentUserId: 'me',
            profiles: {me: {id: 'me'}, 'user-1': {id: 'user-1'}, 'user-2': {id: 'user-2'}},
        },
        channels: {
            channels: {dm: {id: 'dm', type: 'D', name: 'me__user-1'}},
        },
    };
    return createStore(
        enableBatching(combineReducers({
            [pluginKey]: reducer,
            entities: (state = entities) => state,
        })),
        {
            [pluginKey]: {callsConfig: {...CallsConfigDefault, EnableRinging: ringing}},
        } as never,
        applyMiddleware(thunk),
    );
};

type CallsStore = ReturnType<typeof makeCallsStore>;

const pluginState = (store: CallsStore) => store.getState()[pluginKey];

const sync = (store: CallsStore, channels: CallChannelState[], skipChannelID?: string) => {
    const calls = pluginState(store).calls;
    const knownCallIDs = Object.fromEntries(Object.keys(calls).map((channelID) => [channelID, calls[channelID].ID]));
    store.dispatch(syncChannelsCallState(channels, {skipChannelID, knownCallIDs}) as never);
};

const flushPromises = () => new Promise((resolve) => setTimeout(resolve, 0));

const sipOnlyCall = (id: string, channelID: string) => makeCall(id, channelID, ['sip-user'], {
    sessions: [{session_id: 'session-sip', user_id: 'sip-user', unmuted: false, raised_hand: 0, is_sip_participant: true}],
} as unknown as Partial<PhoneCallState>);

test.each([
    ['syncChannelsCallState', (store: CallsStore) => sync(store, [channelState('channel-1', sipOnlyCall('call-1', 'channel-1'))])],
    ['loadCallState', (store: CallsStore) => store.dispatch(loadCallState('channel-1', sipOnlyCall('call-1', 'channel-1')) as never)],
])('%s does not load profiles for a call with only SIP sessions', async (_, load) => {
    const getProfilesByIds = jest.spyOn(RestClient, 'getProfilesByIds');
    const store = makeCallsStore();

    load(store);
    await flushPromises();

    expect(getProfilesByIds).not.toHaveBeenCalled();
    expect(pluginState(store).hosts['channel-1'].hostID).toBe('sip-user');
    getProfilesByIds.mockRestore();
});

describe('syncChannelsCallState', () => {
    test('loads calls the store does not know', () => {
        const store = makeCallsStore();

        sync(store, [
            channelState('channel-1', makeCall('call-1', 'channel-1', ['user-1'])),
            channelState('channel-2', undefined, false),
        ]);

        const state = pluginState(store);
        expect(state.calls['channel-1'].ID).toBe('call-1');
        expect(state.hosts['channel-1'].hostID).toBe('user-1');
        expect(Object.keys(state.sessions['channel-1'])).toEqual(['session-user-1']);
        expect(state.channels['channel-1'].enabled).toBe(true);
        expect(state.channels['channel-2'].enabled).toBe(false);
    });

    test('ends calls the server no longer has', async () => {
        const store = makeCallsStore({ringing: true});
        sync(store, [channelState('dm', makeCall('call-1', 'dm', ['user-1']))]);
        await flushPromises();
        expect(pluginState(store).incomingCalls).toHaveLength(1);

        sync(store, [channelState('dm')]);

        const state = pluginState(store);
        expect(state.calls.dm).toBeUndefined();
        expect(state.hosts.dm).toBeUndefined();
        expect(state.sessions.dm).toBeUndefined();
        expect(state.incomingCalls).toHaveLength(0);
    });

    test('refreshes participants and host of a known call', () => {
        const store = makeCallsStore();
        sync(store, [channelState('channel-1', makeCall('call-1', 'channel-1', ['user-1']))]);

        sync(store, [channelState('channel-1', makeCall('call-1', 'channel-1', ['user-1', 'user-2'], {host_id: 'user-2'}))]);

        const state = pluginState(store);
        expect(Object.keys(state.sessions['channel-1']).sort()).toEqual(['session-user-1', 'session-user-2']);
        expect(state.hosts['channel-1'].hostID).toBe('user-2');
    });

    test('clears a screen share that stopped while the websocket was down', () => {
        const store = makeCallsStore();
        sync(store, [channelState('channel-1', makeCall('call-1', 'channel-1', ['user-1'], {screen_sharing_session_id: 'session-user-1'}))]);
        expect(pluginState(store).screenSharingIDs['channel-1']).toBe('session-user-1');

        sync(store, [channelState('channel-1', makeCall('call-1', 'channel-1', ['user-1']))]);

        expect(pluginState(store).screenSharingIDs['channel-1']).toBeUndefined();
    });

    test('replaces a call that was swapped for a new one', () => {
        const store = makeCallsStore();
        sync(store, [channelState('channel-1', makeCall('call-1', 'channel-1', ['user-1']))]);

        sync(store, [channelState('channel-1', makeCall('call-2', 'channel-1', ['user-2'], {start_at: 200}))]);

        const state = pluginState(store);
        expect(state.calls['channel-1'].ID).toBe('call-2');
        expect(state.calls['channel-1'].startAt).toBe(200);
        expect(Object.keys(state.sessions['channel-1'])).toEqual(['session-user-2']);
    });

    test('leaves the skipped channel untouched', () => {
        const store = makeCallsStore();
        sync(store, [channelState('channel-1', makeCall('call-1', 'channel-1', ['user-1']))]);

        sync(store, [channelState('channel-1', makeCall('call-1', 'channel-1', ['user-1', 'user-2']))], 'channel-1');
        expect(Object.keys(pluginState(store).sessions['channel-1'])).toEqual(['session-user-1']);

        sync(store, [], 'channel-1');
        expect(pluginState(store).calls['channel-1'].ID).toBe('call-1');
    });

    test('keeps calls that started after the request was sent', () => {
        const store = makeCallsStore();
        sync(store, [channelState('channel-1', makeCall('call-1', 'channel-1', ['user-1']))]);

        store.dispatch(syncChannelsCallState([], {knownCallIDs: {}}) as never);

        expect(pluginState(store).calls['channel-1'].ID).toBe('call-1');
    });

    test('rings for new direct message calls', async () => {
        const store = makeCallsStore({ringing: true});

        sync(store, [channelState('dm', makeCall('call-1', 'dm', ['user-1']))]);
        await flushPromises();

        expect(pluginState(store).incomingCalls).toEqual([expect.objectContaining({callID: 'call-1', channelID: 'dm'})]);
    });

    test('does not ring for calls the user dismissed', async () => {
        const store = makeCallsStore({ringing: true});

        sync(store, [channelState('dm', makeCall('call-1', 'dm', ['user-1'], {dismissed_notification: {me: true}}))]);
        await flushPromises();

        const state = pluginState(store);
        expect(state.incomingCalls).toHaveLength(0);
        expect(state.dismissedCalls['call-1']).toBe(true);
    });
});

describe('loadCallState', () => {
    test('keeps the host change time of the channel being loaded', () => {
        const store = makeCallsStore();
        store.dispatch({type: CALL_HOST, data: {channelID: 'channel-1', hostID: 'user-1', hostChangeAt: 500}});
        store.dispatch({type: CALL_HOST, data: {channelID: 'channel-2', hostID: 'user-2', hostChangeAt: 900}});

        store.dispatch(loadCallState('channel-1', makeCall('call-1', 'channel-1', ['user-1'])) as never);

        expect(pluginState(store).hosts['channel-1'].hostChangeAt).toBe(500);
    });
});

describe('displayParticipantLimitReachedModal', () => {
    test('explains that the call is at its maximum capacity', async () => {
        const getState = () => ({[`plugins-${pluginId}`]: {callsConfig: {MaxCallParticipants: 8}}});
        const dispatch: jest.Mock = jest.fn((action) => (typeof action === 'function' ? action(dispatch, getState) : action));

        await displayParticipantLimitReachedModal()(dispatch, getState as never, undefined);

        expect(modals.openModal).toHaveBeenCalledTimes(1);
        const {dialogProps} = (modals.openModal as jest.Mock).mock.calls[0][0];
        const intl = createIntl({locale: 'en'});
        expect(intl.formatMessage(dialogProps.message, dialogProps.messageValues)).toBe('This call is at its maximum capacity of 8 participants.');
    });
});

describe('setClientConnecting', () => {
    const getState = (calls: Record<string, unknown> = {}) => () => ({[`plugins-${pluginId}`]: {calls}} as never);

    test('records the channel being connected to, starting a call there when none is going', () => {
        const dispatch = jest.fn();
        setClientConnecting(true, 'channel-1')(dispatch, getState());
        expect(dispatch).toHaveBeenCalledWith({type: CLIENT_CONNECTING, data: true, channelID: 'channel-1', phase: 'starting'});
    });

    test('joins when a call is already going in the channel', () => {
        const dispatch = jest.fn();
        setClientConnecting(true, 'channel-1')(dispatch, getState({'channel-1': {ID: 'call-id'}}));
        expect(dispatch).toHaveBeenCalledWith(expect.objectContaining({phase: 'joining'}));
    });

    test('starts a call whose channel is not known yet, as a phone call is', () => {
        const dispatch = jest.fn();
        setClientConnecting(true)(dispatch, getState({'channel-1': {ID: 'call-id'}}));
        expect(dispatch).toHaveBeenCalledWith(expect.objectContaining({phase: 'starting'}));
    });
});
