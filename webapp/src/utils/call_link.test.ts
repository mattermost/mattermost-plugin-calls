// Copyright (c) 2020-present Mattermost, Inc. All Rights Reserved.
// See LICENSE.txt for license information.

import {Channel} from '@mattermost/types/channels';
import {GlobalState} from '@mattermost/types/store';

import {getCallLink} from './call_link';

const makeLinkState = (entities: Record<string, unknown> = {}) => ({
    entities: {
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
} as unknown as GlobalState);

describe('getCallLink', () => {
    const channel = (fields: Partial<Channel>) => ({id: 'channel-id', name: 'town-square', type: 'O', team_id: 'team-b', ...fields} as Channel);

    test('links to the channel in its own team', () => {
        expect(getCallLink(makeLinkState(), channel({}))).toBe('https://chat.example.com/beta/channels/channel-id?join_call=true');
    });

    test('links a DM through the current team, by channel ID', () => {
        expect(getCallLink(makeLinkState(), channel({type: 'D', team_id: '', name: 'u1__u2'}))).toBe('https://chat.example.com/alpha/channels/channel-id?join_call=true');
    });

    test('throws for a DM when there is no current team', () => {
        const state = makeLinkState({teams: {currentTeamId: '', teams: {}}});
        expect(() => getCallLink(state, channel({type: 'D', team_id: '', name: 'u1__u2'}))).toThrow();
    });

    test('drops a trailing slash from the site URL', () => {
        const state = makeLinkState({general: {config: {SiteURL: 'https://chat.example.com/sub/'}}});
        expect(getCallLink(state, channel({}))).toBe('https://chat.example.com/sub/beta/channels/channel-id?join_call=true');
    });

    test('falls back to this page\'s origin when the site URL is not set', () => {
        const state = makeLinkState({general: {config: {SiteURL: ''}}});
        expect(getCallLink(state, channel({}))).toBe(`${window.location.origin}/beta/channels/channel-id?join_call=true`);
    });
});
