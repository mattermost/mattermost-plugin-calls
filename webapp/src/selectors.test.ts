// Copyright (c) 2020-present Mattermost, Inc. All Rights Reserved.
// See LICENSE.txt for license information.

import {Channel, ChannelType} from '@mattermost/types/channels';
import {GlobalState} from '@mattermost/types/store';

import CallClient from './clients/call/call_client';
import {pluginId} from './manifest';
import {clientConnecting, connectingPhase, hasPermissionsToEnableCalls, isCallsAvailable, isInCall, isLimitRestricted, isParticipantLimitReached, isRecordingInCurrentCall} from './selectors';
import {CallConnectingPhase, ChannelType as IncomingChannelType, ConnectingCall, IncomingCallNotification} from './types/types';

const CHANNEL_ID = 'channel-id';
const TEAM_ID = 'team-id';
const USER_ID = 'user-id';

const makeChannel = (type: ChannelType) => ({
    id: CHANNEL_ID,
    team_id: type === 'D' || type === 'G' ? '' : TEAM_ID,
    type,
} as Channel);

const makeState = ({
    channel = makeChannel('O'),
    teamRoles,
}: {
    channel?: Channel;
    teamRoles?: string;
} = {}) => ({
    entities: {
        users: {
            currentUserId: USER_ID,
            profiles: {[USER_ID]: {id: USER_ID, roles: 'system_user'}},
        },
        channels: {
            channels: {[channel.id]: channel},
            myMembers: {[channel.id]: {channel_id: channel.id, user_id: USER_ID, roles: 'channel_user', scheme_admin: false}},
            roles: {[channel.id]: new Set(['channel_user'])},
        },
        teams: {
            myMembers: teamRoles ? {[TEAM_ID]: {team_id: TEAM_ID, user_id: USER_ID, roles: teamRoles}} : {},
        },
    },
    [`plugins-${pluginId}`]: {
        callsConfig: {DefaultEnabled: true},
    },
} as unknown as GlobalState);

describe('hasPermissionsToEnableCalls', () => {
    it('returns false without throwing when team roles are not loaded', () => {
        expect(hasPermissionsToEnableCalls(makeState(), CHANNEL_ID)).toBe(false);
    });

    it('returns true for a team admin', () => {
        expect(hasPermissionsToEnableCalls(makeState({teamRoles: 'team_user team_admin'}), CHANNEL_ID)).toBe(true);
    });

    it('returns true in a DM', () => {
        const channel = makeChannel('D');
        expect(hasPermissionsToEnableCalls(makeState({channel}), CHANNEL_ID)).toBe(true);
    });
});

describe('isRecordingInCurrentCall', () => {
    const stateWithRecording = (recording?: Record<string, unknown>) => ({
        [`plugins-${pluginId}`]: {
            clientStateReducer: {channelID: CHANNEL_ID},
            recordings: recording ? {[CHANNEL_ID]: {type: 'recording', ...recording}} : {},
        },
    } as unknown as GlobalState);

    test.each([
        ['there is no recording', undefined, false],
        ['the recording is starting', {init_at: 1, start_at: 0, end_at: 0, err: ''}, true],
        ['the recording is running', {init_at: 1, start_at: 2, end_at: 0, err: ''}, true],
        ['the recording has stopped', {init_at: 1, start_at: 2, end_at: 3, err: ''}, false],
        ['the recording failed to start', {init_at: 1, start_at: 0, end_at: 3, err: 'boom'}, false],
        ['the recording failed before its end arrived', {init_at: 1, start_at: 0, end_at: 0, err: 'boom'}, false],
    ])('when %s, returns %s', (_, recording, expected) => {
        expect(isRecordingInCurrentCall(stateWithRecording(recording))).toBe(expected);
    });
});

describe('isParticipantLimitReached', () => {
    const OTHER_USER_ID = 'other-user-id';
    const stateWithCall = (maxCallParticipants: number) => ({
        entities: {
            users: {
                currentUserId: USER_ID,
                profiles: {
                    [USER_ID]: {id: USER_ID},
                    [OTHER_USER_ID]: {id: OTHER_USER_ID},
                },
            },
            channels: {currentChannelId: 'some-other-channel'},
        },
        [`plugins-${pluginId}`]: {
            callsConfig: {MaxCallParticipants: maxCallParticipants},
            sessions: {
                [CHANNEL_ID]: {
                    s1: {session_id: 's1', user_id: USER_ID},
                    s2: {session_id: 's2', user_id: OTHER_USER_ID},
                },
            },
        },
    } as unknown as GlobalState);

    test('is true when the call in that channel is at the limit, whatever channel is open', () => {
        expect(isParticipantLimitReached(stateWithCall(2), CHANNEL_ID)).toBe(true);
    });

    test('is false below the limit', () => {
        expect(isParticipantLimitReached(stateWithCall(3), CHANNEL_ID)).toBe(false);
    });

    test('is false for a channel without a call', () => {
        expect(isParticipantLimitReached(stateWithCall(2), 'quiet-channel')).toBe(false);
    });

    test('is false when there is no limit', () => {
        expect(isParticipantLimitReached(stateWithCall(0), CHANNEL_ID)).toBe(false);
    });

    test('counts sessions, as the server does, so a user on two devices counts twice', () => {
        const state = stateWithCall(2) as unknown as {[key: string]: {sessions: Record<string, unknown>}};
        state[`plugins-${pluginId}`].sessions = {
            [CHANNEL_ID]: {
                s1: {session_id: 's1', user_id: USER_ID},
                s2: {session_id: 's2', user_id: USER_ID},
            },
        };
        expect(isParticipantLimitReached(state as unknown as GlobalState, CHANNEL_ID)).toBe(true);
    });

    test('isLimitRestricted checks the call in the open channel', () => {
        const state = stateWithCall(2) as unknown as {entities: {channels: {currentChannelId: string}}};
        expect(isLimitRestricted(state as unknown as GlobalState)).toBe(false);
        state.entities.channels.currentChannelId = CHANNEL_ID;
        expect(isLimitRestricted(state as unknown as GlobalState)).toBe(true);
    });

    test('counts sessions whose profiles have not been fetched', () => {
        const state = stateWithCall(2) as unknown as {entities: {users: {profiles: Record<string, unknown>}}};
        state.entities.users.profiles = {};
        expect(isParticipantLimitReached(state as unknown as GlobalState, CHANNEL_ID)).toBe(true);
    });
});

describe('call state for the Start call menu', () => {
    const OTHER_CHANNEL_ID = 'other-channel-id';

    type PluginState = {
        connectingCall?: ConnectingCall | null;
        channels?: Record<string, {enabled?: boolean}>;
        callsConfig?: {GroupCallsAllowed: boolean};
        clientStateReducer?: {channelID: string, sessionID: string} | null;
        sessions?: Record<string, Record<string, {session_id: string, user_id: string}>>;
        incomingCalls?: IncomingCallNotification[];
    };

    const makeCallState = (plugin: PluginState = {}) => ({
        entities: {
            users: {currentUserId: USER_ID},
        },
        [`plugins-${pluginId}`]: {
            connectingCall: null,
            channels: {},
            callsConfig: {GroupCallsAllowed: true},
            clientStateReducer: null,
            sessions: {},
            ...plugin,
        },
    } as unknown as GlobalState);

    const setCallsClientChannel = (channelID: string) => {
        window.callsClient = {channelID} as unknown as CallClient;
    };

    const connectingTo = (channelID: string, phase: CallConnectingPhase = 'starting'): PluginState => ({
        connectingCall: {channelID, phase},
    });

    afterEach(() => {
        delete window.callsClient;
    });

    describe('isInCall', () => {
        test('is true while this client is in a call in the channel', () => {
            setCallsClientChannel(CHANNEL_ID);
            expect(isInCall(makeCallState(), CHANNEL_ID)).toBe(true);
        });

        test('is true while the desktop app is in a call in the channel', () => {
            expect(isInCall(makeCallState({clientStateReducer: {channelID: CHANNEL_ID, sessionID: 's'}}), CHANNEL_ID)).toBe(true);
        });

        test('is true while connecting to a call in the channel', () => {
            expect(isInCall(makeCallState(connectingTo(CHANNEL_ID)), CHANNEL_ID)).toBe(true);
        });

        test('is false while connecting to a call in another channel', () => {
            expect(isInCall(makeCallState(connectingTo(OTHER_CHANNEL_ID)), CHANNEL_ID)).toBe(false);
        });

        test('is false for another channel', () => {
            setCallsClientChannel(OTHER_CHANNEL_ID);
            expect(isInCall(makeCallState(), CHANNEL_ID)).toBe(false);
        });

        test('is false when the user is only in the call from another device', () => {
            const sessions = {[CHANNEL_ID]: {s1: {session_id: 's1', user_id: USER_ID}}};
            expect(isInCall(makeCallState({sessions}), CHANNEL_ID)).toBe(false);
        });

        test('is false for a channel with no id while not in a call, as core passes for a DM that doesn\'t exist yet', () => {
            expect(isInCall(makeCallState(), '')).toBe(false);
        });

        test('is false for a callee whose call is still ringing', () => {
            const incomingCalls: IncomingCallNotification[] = [{callID: 'call-id', channelID: CHANNEL_ID, callerID: 'caller-id', startAt: 1, type: IncomingChannelType.DM}];
            const sessions = {[CHANNEL_ID]: {s1: {session_id: 's1', user_id: 'caller-id'}}};
            expect(isInCall(makeCallState({incomingCalls, sessions}), CHANNEL_ID)).toBe(false);
        });
    });

    describe('connectingPhase', () => {
        test('is the phase while this client is connecting to a call in the channel', () => {
            expect(connectingPhase(makeCallState(connectingTo(CHANNEL_ID, 'joining')), CHANNEL_ID)).toBe('joining');
            expect(connectingPhase(makeCallState(connectingTo(CHANNEL_ID, 'starting')), CHANNEL_ID)).toBe('starting');
        });

        test('is false while connecting to a call in another channel', () => {
            expect(connectingPhase(makeCallState(connectingTo(OTHER_CHANNEL_ID)), CHANNEL_ID)).toBe(false);
        });

        test('is false once connected', () => {
            setCallsClientChannel(CHANNEL_ID);
            expect(connectingPhase(makeCallState(), CHANNEL_ID)).toBe(false);
        });

        test('is false for a channel with no id while not connecting', () => {
            expect(connectingPhase(makeCallState(), '')).toBe(false);
        });

        test('is false for a channel with no id while placing a phone call, whose channel isn\'t known yet', () => {
            expect(connectingPhase(makeCallState({connectingCall: {channelID: null, phase: 'starting'}}), '')).toBe(false);
        });
    });

    describe('clientConnecting', () => {
        test('is true while connecting to a call in any channel', () => {
            expect(clientConnecting(makeCallState(connectingTo(OTHER_CHANNEL_ID)))).toBe(true);
        });

        test('is true while placing a phone call, before its channel is known', () => {
            expect(clientConnecting(makeCallState(connectingTo('')))).toBe(true);
        });

        test('is false while not connecting', () => {
            expect(clientConnecting(makeCallState())).toBe(false);
        });
    });

    describe('isCallsAvailable', () => {
        const dm = {id: CHANNEL_ID, type: 'D' as ChannelType};
        const channel = {id: CHANNEL_ID, type: 'O' as ChannelType};

        test('is true in any channel where calls are on and group calls are allowed', () => {
            expect(isCallsAvailable(makeCallState(), dm)).toBe(true);
            expect(isCallsAvailable(makeCallState(), channel)).toBe(true);
        });

        test('is false where calls are turned off in the channel', () => {
            expect(isCallsAvailable(makeCallState({channels: {[CHANNEL_ID]: {enabled: false}}}), dm)).toBe(false);
        });

        test('allows only DMs when the license does not allow group calls', () => {
            const state = makeCallState({callsConfig: {GroupCallsAllowed: false}});
            expect(isCallsAvailable(state, dm)).toBe(true);
            expect(isCallsAvailable(state, channel)).toBe(false);
        });

        test('allows a DM that does not exist yet', () => {
            expect(isCallsAvailable(makeCallState({callsConfig: {GroupCallsAllowed: false}}), {id: '', type: 'D'})).toBe(true);
        });
    });
});
