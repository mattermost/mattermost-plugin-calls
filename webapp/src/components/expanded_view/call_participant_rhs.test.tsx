// Copyright (c) 2020-present Mattermost, Inc. All Rights Reserved.
// See LICENSE.txt for license information.

import {UserSessionState} from '@mattermost/calls-common/lib/types';
import {UserProfile} from '@mattermost/types/users';
import {render, screen} from '@testing-library/react';
import React from 'react';
import {IntlProvider} from 'react-intl';
import {Provider} from 'react-redux';
import {mockStore} from 'src/testUtils';

import CallParticipantRHS from './call_participant_rhs';

// The dot menu's @floating-ui UMD build doesn't load under jest.
jest.mock('src/components/dot_menu/dot_menu', () => ({
    __esModule: true,
    default: 'div',
    DotMenuButton: 'div',
    DropdownMenu: 'div',
    DropdownMenuItem: 'div',
}));

const profile = {id: 'user-id', username: 'kathryn', last_picture_update: 0} as UserProfile;
const session = {session_id: 'session-id', user_id: 'user-id', unmuted: true, raised_hand: 0} as UserSessionState;
const GLOW = 'box-shadow: 0px 0px 0px 2px rgba(61, 184, 135, 0.56)';

const renderParticipant = (speakingIDs: Record<string, true>) => render(
    <Provider
        store={mockStore({
            'plugins-com.mattermost.calls': {callsConfig: {}, clientStateReducer: {channelID: 'call-id'}, speakingIDs: {'call-id': speakingIDs}},
            entities: {users: {currentUserId: 'me', profiles: {}}},
        })}
    >
        <IntlProvider locale='en'>
            <CallParticipantRHS
                session={session}
                profile={profile}
                isYou={false}
                isHost={false}
                iAmHost={false}
                isSharingScreen={false}
                onRemove={jest.fn()}
            />
        </IntlProvider>
    </Provider>,
);

describe('CallParticipantRHS', () => {
    test('glows while the session is speaking', () => {
        renderParticipant({'session-id': true});

        expect(screen.getByAltText('user profile image')).toHaveStyle(GLOW);
    });

    test('does not glow while the session is not speaking', () => {
        renderParticipant({'other-session': true});

        expect(screen.getByAltText('user profile image')).not.toHaveStyle(GLOW);
    });
});
