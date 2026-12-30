// Copyright (c) 2020-present Mattermost, Inc. All Rights Reserved.
// See LICENSE.txt for license information.

import {UserSessionState} from '@mattermost/calls-common/lib/types';
import {UserProfile} from '@mattermost/types/users';
import {render, screen} from '@testing-library/react';
import React from 'react';
import {IntlProvider} from 'react-intl';
import {Provider} from 'react-redux';
import {mockStore} from 'src/testUtils';

import {TileSize} from './participant_cell';
import {ParticipantTile} from './participant_tile';

// participant_cell pulls in the dot menu, whose @floating-ui UMD build doesn't load under jest.
jest.mock('src/components/dot_menu/dot_menu', () => ({
    __esModule: true,
    default: 'div',
    DotMenuButton: 'div',
    DropdownMenu: 'div',
    DropdownMenuItem: 'div',
}));

const profile = {id: 'user-id', username: 'kathryn', first_name: 'Kathryn', last_name: 'Wheeler', last_picture_update: 0} as UserProfile;
const session = {session_id: 'session-id', user_id: 'user-id', unmuted: true, raised_hand: 0} as UserSessionState;

const renderTile = (props: Partial<React.ComponentProps<typeof ParticipantTile>> = {}, speakingIDs: Record<string, true> = {}) => render(
    <Provider
        store={mockStore({
            'plugins-com.mattermost.calls': {callsConfig: {}, clientStateReducer: {channelID: 'call-id'}, speakingIDs: {'call-id': speakingIDs}},
            entities: {users: {currentUserId: 'me', profiles: {}}},
        })}
    >
        <IntlProvider locale='en'>
            <ul>
                <ParticipantTile
                    session={session}
                    profiles={{[profile.id]: profile}}
                    tileSize={TileSize.Medium}
                    callHostID='host-id'
                    callID='call-id'
                    {...props}
                />
            </ul>
        </IntlProvider>
    </Provider>,
);

describe('ParticipantTile', () => {
    test('names you as "(you)" on your own tile', () => {
        renderTile({currentSessionID: 'session-id'});

        expect(screen.getByText('Kathryn Wheeler (you)')).toBeInTheDocument();
    });

    test.each([
        ['speaking', {'session-id': true} as Record<string, true>, true],
        ['not speaking', {'other-session': true} as Record<string, true>, false],
    ])('shows the talking ring only while the session is %s', (_, speakingIDs, expected) => {
        renderTile({}, speakingIDs);

        expect(Boolean(screen.queryByTestId('talking-ring'))).toBe(expected);
    });

    test('shows nothing until the profile is known', () => {
        renderTile({profiles: {}});

        expect(screen.queryByRole('listitem')).not.toBeInTheDocument();
    });

    test.each([
        [true, 'user-id'],
        [false, null],
    ])('passes on whether the avatar can slide to the video stage (morphAvatar: %s)', (morphAvatar, marker) => {
        const {container} = renderTile({morphAvatar});

        expect(container.querySelector('[data-calls-morph-avatar]')?.getAttribute('data-calls-morph-avatar') ?? null).toBe(marker);
    });
});
