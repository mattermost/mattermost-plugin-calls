// Copyright (c) 2020-present Mattermost, Inc. All Rights Reserved.
// See LICENSE.txt for license information.

import {Channel, ChannelType} from '@mattermost/types/channels';
import {GlobalState} from '@mattermost/types/store';

import CallClient from './clients/call/call_client';
import {pluginId} from './manifest';
import {hasPermissionsToEnableCalls, isCallsAvailable, isConnecting, isInCall, isLimitRestricted, isParticipantLimitReached, isRecordingInCurrentCall} from './selectors';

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
        clientConnecting?: boolean;
        clientConnectingChannelID?: string;
        clientConnectingPhase?: '' | 'starting' | 'joining';
        channels?: Record<string, {enabled?: boolean}>;
        callsConfig?: {GroupCallsAllowed: boolean};
        clientStateReducer?: {channelID: string, sessionID: string} | null;
        sessions?: Record<string, Record<string, {session_id: string, user_id: string}>>;
    };

    const makeCallState = (plugin: PluginState = {}, entities: Record<string, unknown> = {}) => ({
        entities: {
            users: {currentUserId: USER_ID},
            general: {config: {SiteURL: 'https://chat.example.com'}},
            teams: {
                currentTeamId: 'team-a',
                teams: {
                    'team-a': {id: 'team-a', name: 'alpha'},
                    'team-b': {id: 'team-b', name: 'beta'},
                },
            },
            ...entities,
        },
        [`plugins-${pluginId}`]: {
            clientConnecting: false,
            clientConnectingChannelID: '',
            clientConnectingPhase: '',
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
            expect(isInCall(makeCallState({clientConnecting: true, clientConnectingChannelID: CHANNEL_ID}), CHANNEL_ID)).toBe(true);
        });

        test('is false while connecting to a call in another channel', () => {
            expect(isInCall(makeCallState({clientConnecting: true, clientConnectingChannelID: OTHER_CHANNEL_ID}), CHANNEL_ID)).toBe(false);
        });

        test('is false for another channel', () => {
            setCallsClientChannel(OTHER_CHANNEL_ID);
            expect(isInCall(makeCallState(), CHANNEL_ID)).toBe(false);
        });

        test('is false when the user is only in the call from another device', () => {
            const sessions = {[CHANNEL_ID]: {s1: {session_id: 's1', user_id: USER_ID}}};
            expect(isInCall(makeCallState({sessions}), CHANNEL_ID)).toBe(false);
        });
    });

    describe('isConnecting', () => {
        test('is the phase while this client is connecting to a call in the channel', () => {
            expect(isConnecting(makeCallState({clientConnecting: true, clientConnectingChannelID: CHANNEL_ID, clientConnectingPhase: 'joining'}), CHANNEL_ID)).toBe('joining');
            expect(isConnecting(makeCallState({clientConnecting: true, clientConnectingChannelID: CHANNEL_ID, clientConnectingPhase: 'starting'}), CHANNEL_ID)).toBe('starting');
        });

        test('counts connecting with no phase recorded as starting', () => {
            expect(isConnecting(makeCallState({clientConnecting: true, clientConnectingChannelID: CHANNEL_ID}), CHANNEL_ID)).toBe('starting');
        });

        test('is false while connecting to a call in another channel', () => {
            expect(isConnecting(makeCallState({clientConnecting: true, clientConnectingChannelID: OTHER_CHANNEL_ID}), CHANNEL_ID)).toBe(false);
        });

        test('is false once connected', () => {
            setCallsClientChannel(CHANNEL_ID);
            expect(isConnecting(makeCallState({clientConnecting: false, clientConnectingChannelID: ''}), CHANNEL_ID)).toBe(false);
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
