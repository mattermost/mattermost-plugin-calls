// Copyright (c) 2020-present Mattermost, Inc. All Rights Reserved.
// See LICENSE.txt for license information.

import type {Post} from '@mattermost/types/posts';
import type {UserProfile} from '@mattermost/types/users';
import {render, screen} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import React from 'react';
import {createIntl, RawIntlProvider} from 'react-intl';
import {Provider} from 'react-redux';
import {mockStore} from 'src/testUtils';

import {PostTypeEvent} from './post_type_event';

jest.mock('src/actions', () => ({
    loadProfilesByIdsIfMissing: jest.fn(() => ({type: 'mock/loadProfilesByIdsIfMissing'})),
}));

const intl = createIntl({locale: 'en', messages: {}});

const CURRENT_USER_ID = 'current-user';
const OTHER_USER_ID = 'other-user';
const CHANNEL_ID = 'channel-id';
const START_AT = 1_700_000_000_000;

const callPost = {
    id: 'post-id',
    user_id: OTHER_USER_ID,
    channel_id: CHANNEL_ID,
    type: 'custom_calls',
    props: {
        title: '',
        start_at: START_AT,
        end_at: 0,
        participants: [],
        recordings: {},
        transcriptions: {},
    },
} as unknown as Post;

// One person in the call on two devices: one profile, two sessions.
const buildState = (maxCallParticipants: number) => ({
    'plugins-com.mattermost.calls': {
        calls: {
            [CHANNEL_ID]: {ID: 'call-id', channelID: CHANNEL_ID, startAt: START_AT, ownerID: OTHER_USER_ID},
        },
        sessions: {
            [CHANNEL_ID]: {
                'session-1': {session_id: 'session-1', user_id: OTHER_USER_ID, unmuted: false, raised_hand: 0},
                'session-2': {session_id: 'session-2', user_id: OTHER_USER_ID, unmuted: false, raised_hand: 0},
            },
        },
        clientStateReducer: null,
        hosts: {},
        callsConfig: {MaxCallParticipants: maxCallParticipants},
    },
    entities: {
        general: {config: {}, license: {}},
        cloud: {subscription: undefined},
        channels: {channels: {[CHANNEL_ID]: {id: CHANNEL_ID, type: 'O', name: 'town-square'}}},
        preferences: {myPreferences: {}},
        users: {
            currentUserId: CURRENT_USER_ID,
            profiles: {
                [CURRENT_USER_ID]: {id: CURRENT_USER_ID, username: 'me'} as UserProfile,
                [OTHER_USER_ID]: {id: OTHER_USER_ID, username: 'leonard'} as UserProfile,
            },
        },
    },
});

const renderPost = (maxCallParticipants: number) => render(
    <Provider store={mockStore(buildState(maxCallParticipants))}>
        <RawIntlProvider value={intl}>
            <PostTypeEvent
                post={callPost}
                isRHS={false}
            />
        </RawIntlProvider>
    </Provider>,
);

describe('PostTypeEvent channel call', () => {
    test('explains the limit when sessions reach it, as the server counts a user on two devices twice', async () => {
        renderPost(2);

        await userEvent.hover(screen.getByText('Join call'));

        expect(await screen.findByText('Sorry, participants per call are currently limited to 2.')).toBeDefined();
    });

    test('offers to join without the limit explanation while sessions are below it', async () => {
        renderPost(3);

        await userEvent.hover(screen.getByText('Join call'));

        expect(screen.queryByText(/participants per call are currently limited/)).toBeNull();
    });
});
