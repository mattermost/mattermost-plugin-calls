// Copyright (c) 2020-present Mattermost, Inc. All Rights Reserved.
// See LICENSE.txt for license information.

import {HostControlRemoved, UserRemovedData} from '@mattermost/calls-common/lib/types';
import {BaseWebSocketMessage} from '@mattermost/client';
import {getCurrentUserId} from 'mattermost-redux/selectors/entities/users';
import {callEnd, displayCallErrorModal, getCallsConfig, joinUser, leaveUser} from 'src/actions';
import {HostRemovedYouFromCallErr, userLeftChannelErr, userRemovedFromChannelErr} from 'src/components/error_modal/error_messages';
import {handlePhoneCallEnd, leaveCallEndedByServer} from 'src/phone_call';
import {CallEndData, CallPostStatus} from 'src/types/types';

import {channelIDForCurrentCall} from './selectors';
import {getCallsClient, hasLiveCallClient} from './utils';
import {handleCallEnd, handleCallStart, handleConfigChanged, handleHostRemoved, handleUserJoined, handleUserLeft, handleUserRemovedFromChannel, setParticipantRemovedChannelID} from './websocket_handlers';

type WebSocketMessage<T> = BaseWebSocketMessage<string, T>;

jest.mock('src/actions', () => ({
    callEnd: jest.fn((channelID) => ({type: 'mock/callEnd', channelID})),
    displayCallErrorModal: jest.fn((err, channelID) => ({type: 'mock/displayCallErrorModal', err, channelID})),
    getCallsConfig: jest.fn(() => ({type: 'mock/getCallsConfig'})),
    joinUser: jest.fn((channelID, userID, sessionID, isFromInitialSync) => ({type: 'mock/joinUser', channelID, userID, sessionID, isFromInitialSync})),
    leaveUser: jest.fn((channelID, userID, sessionID) => ({type: 'mock/leaveUser', channelID, userID, sessionID})),
}));
jest.mock('src/phone_call', () => ({
    handlePhoneCallEnd: jest.fn(),
    leaveCallEndedByServer: jest.fn(),
}));
jest.mock('./selectors', () => ({
    channelIDForCurrentCall: jest.fn(),
    ringingEnabled: jest.fn(() => false),
}));
jest.mock('src/state/session/selectors', () => ({
    profilesInCurrentCallMap: jest.fn(() => ({})),
}));
jest.mock('./utils', () => ({
    getCallsClient: jest.fn(),
    getUserDisplayName: jest.fn(() => 'Test User'),
    hasLiveCallClient: jest.fn(),
}));
jest.mock('mattermost-redux/selectors/entities/users', () => ({
    ...jest.requireActual('mattermost-redux/selectors/entities/users'),
    getCurrentUserId: jest.fn(),
    getUser: jest.fn(() => null),
}));

const mockedGetCurrentUserId = getCurrentUserId as jest.Mock;
const mockedChannelIDForCurrentCall = channelIDForCurrentCall as jest.Mock;
const mockedGetCallsClient = getCallsClient as jest.Mock;
const mockedDisplayCallErrorModal = displayCallErrorModal as unknown as jest.Mock;
const mockedJoinUser = joinUser as unknown as jest.Mock;
const mockedLeaveUser = leaveUser as unknown as jest.Mock;
const mockedHasLiveCallClient = hasLiveCallClient as jest.Mock;
const mockedCallEnd = callEnd as unknown as jest.Mock;
const mockedHandlePhoneCallEnd = handlePhoneCallEnd as jest.Mock;
const mockedLeaveCallEndedByServer = leaveCallEndedByServer as jest.Mock;

describe('websocket_handlers', () => {
    const makeStore = () => ({
        dispatch: jest.fn(),
        getState: jest.fn(() => ({})),
    });

    beforeEach(() => {
        jest.clearAllMocks();
    });

    describe('handleCallEnd', () => {
        it('ends the call in the store and hands the outcome to the phone call', () => {
            const store = makeStore();

            handleCallEnd(store as never, {
                data: {channelID: 'bot-dm', call_id: 'call-id', reason: CallPostStatus.Declined},
                broadcast: {channel_id: ''},
            } as unknown as WebSocketMessage<CallEndData>);

            expect(mockedCallEnd).toHaveBeenCalledWith('bot-dm');
            expect(store.dispatch).toHaveBeenCalledWith(mockedCallEnd.mock.results[0].value);
            expect(mockedHandlePhoneCallEnd).toHaveBeenCalledWith(store, 'call-id', CallPostStatus.Declined);
        });

        it('leaves the ended call before the store drops its call ID', () => {
            const store = makeStore();

            handleCallEnd(store as never, {
                data: {channelID: '', call_id: 'call-id'},
                broadcast: {channel_id: 'bot-dm'},
            } as unknown as WebSocketMessage<CallEndData>);

            expect(mockedLeaveCallEndedByServer).toHaveBeenCalledWith(store, 'bot-dm', 'call-id');
            expect(mockedLeaveCallEndedByServer.mock.invocationCallOrder[0]).toBeLessThan(store.dispatch.mock.invocationCallOrder[0]);
        });
    });

    describe('handleUserRemovedFromChannel', () => {
        const buildEvent = (data: Partial<UserRemovedData>) => ({
            data,
            broadcast: {channel_id: '', user_id: ''},
        }) as unknown as WebSocketMessage<UserRemovedData>;

        it('removed self from the current call: shows the "removed" error and disconnects once', () => {
            mockedGetCurrentUserId.mockReturnValue('me');
            mockedChannelIDForCurrentCall.mockReturnValue('call-channel');
            const disconnect = jest.fn();
            mockedGetCallsClient.mockReturnValue({disconnect});
            const store = makeStore();

            handleUserRemovedFromChannel(store as never, buildEvent({
                channel_id: 'call-channel',
                user_id: 'me',
                remover_id: 'admin',
            }));

            expect(mockedDisplayCallErrorModal).toHaveBeenCalledWith(userRemovedFromChannelErr, 'call-channel');
            expect(store.dispatch).toHaveBeenCalledWith(mockedDisplayCallErrorModal.mock.results[0].value);
            expect(disconnect).toHaveBeenCalledTimes(1);
        });

        it('left the current call channel yourself: shows the "left" error', () => {
            mockedGetCurrentUserId.mockReturnValue('me');
            mockedChannelIDForCurrentCall.mockReturnValue('call-channel');
            mockedGetCallsClient.mockReturnValue({disconnect: jest.fn()});
            const store = makeStore();

            handleUserRemovedFromChannel(store as never, buildEvent({
                channel_id: 'call-channel',
                user_id: 'me',
                remover_id: 'me',
            }));

            expect(mockedDisplayCallErrorModal).toHaveBeenCalledWith(userLeftChannelErr, 'call-channel');
        });

        it('another user removed: no modal, no disconnect', () => {
            mockedGetCurrentUserId.mockReturnValue('me');
            mockedChannelIDForCurrentCall.mockReturnValue('call-channel');
            const disconnect = jest.fn();
            mockedGetCallsClient.mockReturnValue({disconnect});
            const store = makeStore();

            handleUserRemovedFromChannel(store as never, buildEvent({
                channel_id: 'call-channel',
                user_id: 'someone-else',
                remover_id: 'admin',
            }));

            expect(mockedDisplayCallErrorModal).not.toHaveBeenCalled();
            expect(store.dispatch).not.toHaveBeenCalled();
            expect(disconnect).not.toHaveBeenCalled();
        });

        it('removed from a channel that is not the current call: no modal, no disconnect', () => {
            mockedGetCurrentUserId.mockReturnValue('me');
            mockedChannelIDForCurrentCall.mockReturnValue('call-channel');
            const disconnect = jest.fn();
            mockedGetCallsClient.mockReturnValue({disconnect});
            const store = makeStore();

            handleUserRemovedFromChannel(store as never, buildEvent({
                channel_id: 'other-channel',
                user_id: 'me',
                remover_id: 'admin',
            }));

            expect(mockedDisplayCallErrorModal).not.toHaveBeenCalled();
            expect(store.dispatch).not.toHaveBeenCalled();
            expect(disconnect).not.toHaveBeenCalled();
        });

        it('callsClient already torn down (PARTICIPANT_REMOVED race): shows modal via module variable', () => {
            mockedGetCurrentUserId.mockReturnValue('me');
            mockedChannelIDForCurrentCall.mockReturnValue('');
            const disconnect = jest.fn();
            mockedGetCallsClient.mockReturnValue({disconnect});
            const store = makeStore();

            setParticipantRemovedChannelID('call-channel');

            handleUserRemovedFromChannel(store as never, buildEvent({
                channel_id: 'call-channel',
                user_id: 'me',
                remover_id: 'admin',
            }));

            expect(mockedDisplayCallErrorModal).toHaveBeenCalledWith(userRemovedFromChannelErr, 'call-channel');
            expect(disconnect).toHaveBeenCalledTimes(1);

            // Module variable is cleared after the modal so a subsequent channel leave
            // for a different channel does not spuriously show the in-call error.
            mockedChannelIDForCurrentCall.mockReturnValue('');
            handleUserRemovedFromChannel(store as never, buildEvent({
                channel_id: 'call-channel',
                user_id: 'me',
                remover_id: 'admin',
            }));
            expect(mockedDisplayCallErrorModal).toHaveBeenCalledTimes(1);
        });

        it('eviction with no user_removed after it: a later removal does not show the error modal', () => {
            jest.useFakeTimers();
            try {
                mockedGetCurrentUserId.mockReturnValue('me');
                mockedChannelIDForCurrentCall.mockReturnValue('');
                const disconnect = jest.fn();
                mockedGetCallsClient.mockReturnValue({disconnect});
                const store = makeStore();

                setParticipantRemovedChannelID('call-channel');
                jest.advanceTimersByTime(60_000);

                handleUserRemovedFromChannel(store as never, buildEvent({
                    channel_id: 'call-channel',
                    user_id: 'me',
                    remover_id: 'admin',
                }));

                expect(mockedDisplayCallErrorModal).not.toHaveBeenCalled();
                expect(disconnect).not.toHaveBeenCalled();
            } finally {
                jest.useRealTimers();
            }
        });
    });

    // Regression coverage for MM-69189: the channel-wide join/leave broadcasts must keep
    // updating the call-post participant list in renderers that have no live LiveKit client
    // (e.g. Desktop's center channel). Only renderers fed by LiveKit — where hasLiveCallClient
    // is true — skip the broadcast. (hasLiveCallClient's own topology cases are covered in
    // utils.test.ts.)
    describe('handleUserJoined', () => {
        const buildEvent = (channelID: string) => ({
            data: {channelID, user_id: 'user-1', session_id: 'session-1'},
            broadcast: {channel_id: ''},
        }) as unknown as WebSocketMessage<never>;

        it('renderer owns the live LiveKit client: ignores the broadcast', () => {
            mockedHasLiveCallClient.mockReturnValue(true);
            const store = makeStore();

            handleUserJoined(store as never, buildEvent('call-channel'));

            expect(mockedJoinUser).not.toHaveBeenCalled();
            expect(store.dispatch).not.toHaveBeenCalled();
        });

        it('no live LiveKit client (e.g. Desktop center channel / observer): processes the broadcast', () => {
            mockedHasLiveCallClient.mockReturnValue(false);
            const store = makeStore();

            handleUserJoined(store as never, buildEvent('call-channel'));

            expect(mockedJoinUser).toHaveBeenCalledWith('call-channel', 'user-1', 'session-1', false);
            expect(store.dispatch).toHaveBeenCalledWith(mockedJoinUser.mock.results[0].value);
        });

        it('ignores the phone leg of a phone call', () => {
            mockedHasLiveCallClient.mockReturnValue(false);
            const store = makeStore();

            handleUserJoined(store as never, {
                data: {channelID: 'call-channel', user_id: 'sip_123', session_id: 'sip-session', is_sip_participant: true},
                broadcast: {channel_id: ''},
            } as unknown as WebSocketMessage<never>);

            expect(mockedJoinUser).not.toHaveBeenCalled();
            expect(store.dispatch).not.toHaveBeenCalled();
        });
    });

    describe('handleCallStart', () => {
        const buildEvent = (data: Record<string, unknown>) => ({
            data: {id: 'call-1', channelID: 'call-channel', start_at: 100, owner_id: 'user-1', host_id: 'user-1', thread_id: 'thread-1', ...data},
            broadcast: {channel_id: ''},
        }) as unknown as WebSocketMessage<never>;

        const callStateAction = (store: ReturnType<typeof makeStore>) =>
            store.dispatch.mock.calls.map(([action]) => action).find((action) => action.type.endsWith('_call_state'));

        it('stores no phone props for a regular call', () => {
            const store = makeStore();

            handleCallStart(store as never, buildEvent({}));

            expect(callStateAction(store).data.phone).toBeUndefined();
        });

        it('stores the phone props for a phone call', () => {
            const store = makeStore();

            handleCallStart(store as never, buildEvent({
                type: 'phone',
                phone_number: '+15551234567',
                display_number: '(555) 123-4567',
                display_label: 'Mobile',
                target_user_id: 'user-2',
            }));

            expect(callStateAction(store).data.phone).toEqual({
                number: '+15551234567',
                displayNumber: '(555) 123-4567',
                label: 'Mobile',
                targetUserID: 'user-2',
            });
        });
    });

    describe('handleUserLeft', () => {
        const buildEvent = (channelID: string) => ({
            data: {channelID, user_id: 'user-1', session_id: 'session-1'},
            broadcast: {channel_id: ''},
        }) as unknown as WebSocketMessage<never>;

        it('renderer owns the live LiveKit client: ignores the broadcast', () => {
            mockedHasLiveCallClient.mockReturnValue(true);
            const store = makeStore();

            handleUserLeft(store as never, buildEvent('call-channel'));

            expect(mockedLeaveUser).not.toHaveBeenCalled();
            expect(store.dispatch).not.toHaveBeenCalled();
        });

        it('no live LiveKit client (e.g. Desktop center channel / observer): processes the broadcast', () => {
            mockedHasLiveCallClient.mockReturnValue(false);
            const store = makeStore();

            handleUserLeft(store as never, buildEvent('call-channel'));

            expect(mockedLeaveUser).toHaveBeenCalledWith('call-channel', 'user-1', 'session-1');
            expect(store.dispatch).toHaveBeenCalledWith(mockedLeaveUser.mock.results[0].value);
        });
    });

    describe('handleHostRemoved', () => {
        const buildEvent = (data: Partial<HostControlRemoved>) => ({
            data,
            broadcast: {channel_id: ''},
        }) as unknown as WebSocketMessage<HostControlRemoved>;

        it('host removed your session: shows the error and disconnects once', () => {
            const disconnect = jest.fn();
            mockedGetCallsClient.mockReturnValue({
                channelID: 'call-channel',
                getSessionID: () => 'my-session',
                disconnect,
            });
            const store = makeStore();

            handleHostRemoved(store as never, buildEvent({
                channel_id: 'call-channel',
                session_id: 'my-session',
                call_id: 'call-1',
                user_id: 'me',
            }));

            expect(mockedDisplayCallErrorModal).toHaveBeenCalledWith(HostRemovedYouFromCallErr, 'call-channel');
            expect(store.dispatch).toHaveBeenCalledWith(mockedDisplayCallErrorModal.mock.results[0].value);
            expect(disconnect).toHaveBeenCalledTimes(1);
        });

        it('event for a different channel than our client: no modal, no disconnect', () => {
            const disconnect = jest.fn();
            mockedGetCallsClient.mockReturnValue({
                channelID: 'call-channel',
                getSessionID: () => 'my-session',
                disconnect,
            });
            const store = makeStore();

            handleHostRemoved(store as never, buildEvent({
                channel_id: 'other-channel',
                session_id: 'my-session',
                call_id: 'call-1',
                user_id: 'me',
            }));

            expect(mockedDisplayCallErrorModal).not.toHaveBeenCalled();
            expect(store.dispatch).not.toHaveBeenCalled();
            expect(disconnect).not.toHaveBeenCalled();
        });

        it('no active calls client: no modal, no disconnect', () => {
            mockedGetCallsClient.mockReturnValue(null);
            const store = makeStore();

            handleHostRemoved(store as never, buildEvent({
                channel_id: 'call-channel',
                session_id: 'my-session',
                call_id: 'call-1',
                user_id: 'me',
            }));

            expect(mockedDisplayCallErrorModal).not.toHaveBeenCalled();
            expect(store.dispatch).not.toHaveBeenCalled();
        });
    });

    describe('handleConfigChanged', () => {
        beforeEach(() => {
            jest.useFakeTimers();
        });

        afterEach(() => {
            jest.useRealTimers();
        });

        it('refetches the Calls config once, after a delay, for a burst of changes', () => {
            const store = makeStore();

            handleConfigChanged(store as never);
            handleConfigChanged(store as never);

            jest.advanceTimersByTime(999);
            expect(store.dispatch).not.toHaveBeenCalled();

            jest.advanceTimersByTime(4001);
            expect(store.dispatch).toHaveBeenCalledTimes(1);
            expect(getCallsConfig).toHaveBeenCalledTimes(1);
            expect(store.dispatch).toHaveBeenCalledWith({type: 'mock/getCallsConfig'});
        });

        test('runs the callback once the refetched config has loaded', async () => {
            let finishFetch = () => {};
            const store = makeStore();
            store.dispatch.mockReturnValue(new Promise<void>((resolve) => {
                finishFetch = resolve;
            }));
            const onConfigLoaded = jest.fn();

            handleConfigChanged(store as never, onConfigLoaded);
            handleConfigChanged(store as never, onConfigLoaded);
            await jest.advanceTimersByTimeAsync(5000);
            expect(onConfigLoaded).not.toHaveBeenCalled();

            finishFetch();
            await jest.advanceTimersByTimeAsync(0);
            expect(onConfigLoaded).toHaveBeenCalledTimes(1);
        });
    });
});
