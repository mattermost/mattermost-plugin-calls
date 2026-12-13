// Copyright (c) 2020-present Mattermost, Inc. All Rights Reserved.
// See LICENSE.txt for license information.

import {Channel, ChannelType} from '@mattermost/types/channels';
import {GlobalState} from '@mattermost/types/store';

import {pluginId} from './manifest';
import {hasPermissionsToEnableCalls, isCallFullInChannel, isRecordingInCurrentCall} from './selectors';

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

describe('isCallFullInChannel', () => {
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

    it('is true when the call in that channel is at the limit, whatever channel is open', () => {
        expect(isCallFullInChannel(stateWithCall(2), CHANNEL_ID)).toBe(true);
    });

    it('is false below the limit', () => {
        expect(isCallFullInChannel(stateWithCall(3), CHANNEL_ID)).toBe(false);
    });

    it('is false for a channel without a call', () => {
        expect(isCallFullInChannel(stateWithCall(2), 'quiet-channel')).toBe(false);
    });

    it('is false when there is no limit', () => {
        expect(isCallFullInChannel(stateWithCall(0), CHANNEL_ID)).toBe(false);
    });
});
