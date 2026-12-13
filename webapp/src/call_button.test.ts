// Copyright (c) 2020-present Mattermost, Inc. All Rights Reserved.
// See LICENSE.txt for license information.

import {Channel} from '@mattermost/types/channels';
import {GlobalState} from '@mattermost/types/store';

import {getCallLink, isConnecting, isInCall} from './call_button';
import CallClient from './clients/call/call_client';
import {pluginId} from './manifest';

const CHANNEL_ID = 'channel-id';
const OTHER_CHANNEL_ID = 'other-channel-id';
const USER_ID = 'user-id';

type PluginState = {
    clientConnecting?: boolean;
    clientConnectingChannelID?: string;
    clientStateReducer?: {channelID: string, sessionID: string} | null;
    sessions?: Record<string, Record<string, {session_id: string, user_id: string}>>;
};

const makeState = (plugin: PluginState = {}, entities: Record<string, unknown> = {}) => ({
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
    it('is true while this client is in a call in the channel', () => {
        setCallsClientChannel(CHANNEL_ID);
        expect(isInCall(makeState(), CHANNEL_ID)).toBe(true);
    });

    it('is true while the desktop app is in a call in the channel', () => {
        expect(isInCall(makeState({clientStateReducer: {channelID: CHANNEL_ID, sessionID: 's'}}), CHANNEL_ID)).toBe(true);
    });

    it('is false for another channel', () => {
        setCallsClientChannel(OTHER_CHANNEL_ID);
        expect(isInCall(makeState(), CHANNEL_ID)).toBe(false);
    });

    it('is false when the user is only in the call from another device', () => {
        const sessions = {[CHANNEL_ID]: {s1: {session_id: 's1', user_id: USER_ID}}};
        expect(isInCall(makeState({sessions}), CHANNEL_ID)).toBe(false);
    });
});

describe('isConnecting', () => {
    it('is true while this client is connecting to a call in the channel', () => {
        expect(isConnecting(makeState({clientConnecting: true, clientConnectingChannelID: CHANNEL_ID}), CHANNEL_ID)).toBe(true);
    });

    it('is false while connecting to a call in another channel', () => {
        expect(isConnecting(makeState({clientConnecting: true, clientConnectingChannelID: OTHER_CHANNEL_ID}), CHANNEL_ID)).toBe(false);
    });

    it('is false once connected', () => {
        setCallsClientChannel(CHANNEL_ID);
        expect(isConnecting(makeState({clientConnecting: false, clientConnectingChannelID: ''}), CHANNEL_ID)).toBe(false);
    });
});

describe('getCallLink', () => {
    const channel = (fields: Partial<Channel>) => ({id: CHANNEL_ID, name: 'town-square', type: 'O', team_id: 'team-b', ...fields} as Channel);

    it('links to the channel in its own team', () => {
        expect(getCallLink(makeState(), channel({}))).toBe('https://chat.example.com/beta/channels/channel-id?join_call=true');
    });

    it('links a DM through the current team, by channel ID', () => {
        expect(getCallLink(makeState(), channel({type: 'D', team_id: '', name: 'u1__u2'}))).toBe('https://chat.example.com/alpha/channels/channel-id?join_call=true');
    });

    it('drops a trailing slash from the site URL', () => {
        const state = makeState({}, {general: {config: {SiteURL: 'https://chat.example.com/sub/'}}});
        expect(getCallLink(state, channel({}))).toBe('https://chat.example.com/sub/beta/channels/channel-id?join_call=true');
    });

    it('falls back to this page\'s origin when the site URL is not set', () => {
        const state = makeState({}, {general: {config: {SiteURL: ''}}});
        expect(getCallLink(state, channel({}))).toBe(`${window.location.origin}/beta/channels/channel-id?join_call=true`);
    });
});
