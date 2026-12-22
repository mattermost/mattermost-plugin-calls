// Copyright (c) 2020-present Mattermost, Inc. All Rights Reserved.
// See LICENSE.txt for license information.

import {fireEvent, render, screen} from '@testing-library/react';
import React from 'react';
import {IntlProvider} from 'react-intl';
import {Provider} from 'react-redux';
import {installFakeCallClient} from 'src/test_utils/fake_call_client';
import {mockStore} from 'src/testUtils';

import TileHostMenu from './tile_host_menu';

// The dot menu pulls in @floating-ui, whose UMD build doesn't load under jest.
jest.mock('src/components/dot_menu/dot_menu', () => ({
    __esModule: true,
    default: ({icon, children}: {icon: React.ReactNode; children: React.ReactNode}) => (
        <div>
            {icon}
            {children}
        </div>
    ),
    DotMenuButton: 'div',
    DropdownMenu: 'div',
    DropdownMenuItem: ({children, onClick}: {children: React.ReactNode; onClick: () => void}) => (
        <button
            role='menuitem'
            onClick={onClick}
        >{children}</button>
    ),
    DropdownMenuSeparator: () => null,
}));

const storeFor = (currentUserID: string, iAmAdmin = false) => mockStore({
    'plugins-com.mattermost.calls': {
        callsConfig: {HostControlsAllowed: true},
        sessions: {'channel-id': {
            'host-session': {session_id: 'host-session', user_id: 'host-user', unmuted: true, raised_hand: 0},
            'guest-session': {session_id: 'guest-session', user_id: 'guest-user', unmuted: true, raised_hand: 0},
        }},
    },
    entities: {users: {
        currentUserId: currentUserID,
        profiles: {[currentUserID]: {id: currentUserID, roles: iAmAdmin ? 'system_user system_admin' : 'system_user'}},
    }},
});

describe('TileHostMenu', () => {
    beforeEach(() => {
        installFakeCallClient();
    });

    afterEach(() => {
        window.callsClient = undefined;
    });

    const renderMenu = (currentUserID: string, sessionID: string, isSelf: boolean, onRemove = jest.fn()) => {
        render(
            <Provider store={storeFor(currentUserID)}>
                <IntlProvider locale='en'>
                    <TileHostMenu
                        callID='channel-id'
                        callHostID='host-user'
                        sessionID={sessionID}
                        isSelf={isSelf}
                        onRemove={onRemove}
                    >
                        <div data-testid='tile'/>
                    </TileHostMenu>
                </IntlProvider>
            </Provider>,
        );
        return onRemove;
    };

    const hover = () => fireEvent.mouseEnter(screen.getByTestId('tile').parentElement!);

    test('offers the host Mute, Make host and Remove from call on hover', () => {
        const onRemove = renderMenu('host-user', 'guest-session', false);
        expect(screen.queryByTestId('three-dots-button')).not.toBeInTheDocument();

        hover();

        expect(screen.getByTestId('three-dots-button')).toBeInTheDocument();
        expect(screen.getByRole('menuitem', {name: /Mute participant/})).toBeInTheDocument();
        expect(screen.getByRole('menuitem', {name: /Make host/})).toBeInTheDocument();

        fireEvent.click(screen.getByRole('menuitem', {name: /Remove from call/}));
        expect(onRemove).toHaveBeenCalledWith('guest-session', 'guest-user');
    });

    test('offers nothing to someone who is not the host', () => {
        renderMenu('guest-user', 'host-session', false);

        hover();

        expect(screen.queryByTestId('three-dots-button')).not.toBeInTheDocument();
    });

    test('offers the host nothing on their own tile', () => {
        renderMenu('host-user', 'host-session', true);

        hover();

        expect(screen.queryByTestId('three-dots-button')).not.toBeInTheDocument();
    });
});
