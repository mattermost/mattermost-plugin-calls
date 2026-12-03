// Copyright (c) 2020-present Mattermost, Inc. All Rights Reserved.
// See LICENSE.txt for license information.

import {fireEvent, render, screen} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import React, {useRef} from 'react';
import {IntlProvider} from 'react-intl';
import {Provider} from 'react-redux';
import {hostMute} from 'src/actions';
import {installFakeCallClient} from 'src/test_utils/fake_call_client';
import {mockStore} from 'src/testUtils';

import {useTileMenu} from './tile_menu';

jest.mock('src/actions', () => ({
    hostMute: jest.fn(),
}));

type HarnessProps = {
    canPin: boolean;
    canMuteOthers: boolean;
    isPinned: boolean;
    isSelf?: boolean;
    onPin?: (sessionID: string, name: string) => void;
    onUnpin?: (name: string) => void;
};

function Harness({canPin, canMuteOthers, isPinned, isSelf = false, onPin = jest.fn(), onUnpin = jest.fn()}: HarnessProps) {
    const frameRef = useRef<HTMLDivElement>(null);
    const menu = useTileMenu({
        sessionID: isSelf ? 'self-session' : 'other-session',
        isSelf,
        canPin,
        canMuteOthers,
        callID: 'call-id',
        isPinned,
        onPin,
        onUnpin,
        contextFocusRef: frameRef,
    });

    return (
        <div
            ref={frameRef}
            tabIndex={-1}
            data-testid='tile-frame'
            onContextMenu={menu.onContextMenu}
        >
            {menu.menu}
        </div>
    );
}

const store = (unmuted: boolean) => mockStore({
    entities: {users: {profiles: {
        'other-user': {id: 'other-user', first_name: 'Marco', last_name: 'Rinaldi'},
        'self-user': {id: 'self-user', first_name: 'Kenneth', last_name: 'Moreno'},
    }}},
    'plugins-com.mattermost.calls': {
        sessions: {'channel-id': {
            'other-session': {session_id: 'other-session', user_id: 'other-user', unmuted, raised_hand: 0},
            'self-session': {session_id: 'self-session', user_id: 'self-user', unmuted: true, raised_hand: 0},
        }},
    },
});

const renderMenu = (props: HarnessProps, unmuted = true) => render(
    <Provider store={store(unmuted)}>
        <IntlProvider locale='en'>
            <Harness {...props}/>
        </IntlProvider>
    </Provider>,
);

describe('tile menu', () => {
    beforeEach(() => {
        installFakeCallClient();
        jest.mocked(hostMute).mockClear();
    });

    afterEach(() => {
        window.callsClient = undefined;
    });

    test('offers Pin and Mute on someone else, and never Make host or Remove', async () => {
        renderMenu({canPin: true, canMuteOthers: true, isPinned: false});

        await userEvent.click(screen.getByRole('button', {name: 'More options for Marco Rinaldi'}));

        expect(screen.getByRole('menuitem', {name: 'Pin'})).toBeInTheDocument();
        expect(screen.getByRole('menuitem', {name: 'Mute participant'})).toBeInTheDocument();
        expect(screen.queryByRole('menuitem', {name: 'Make host'})).not.toBeInTheDocument();
        expect(screen.queryByRole('menuitem', {name: 'Remove from call'})).not.toBeInTheDocument();
    });

    test('hides Mute when the person is already muted or the tile is your own', async () => {
        const {unmount} = renderMenu({canPin: true, canMuteOthers: true, isPinned: false}, false);
        await userEvent.click(screen.getByRole('button', {name: 'More options for Marco Rinaldi'}));
        expect(screen.queryByRole('menuitem', {name: 'Mute participant'})).not.toBeInTheDocument();
        unmount();

        renderMenu({canPin: true, canMuteOthers: true, isPinned: false, isSelf: true});
        await userEvent.click(screen.getByRole('button', {name: 'More options for Kenneth Moreno (you)'}));
        expect(screen.queryByRole('menuitem', {name: 'Mute participant'})).not.toBeInTheDocument();
        expect(screen.getByRole('menuitem', {name: 'Pin'})).toBeInTheDocument();
    });

    test('has no button and no right-click menu when there is nothing to offer', () => {
        renderMenu({canPin: false, canMuteOthers: false, isPinned: false});

        expect(screen.queryByRole('button', {name: /More options/})).not.toBeInTheDocument();
        fireEvent.contextMenu(screen.getByTestId('tile-frame'));
        expect(screen.queryByRole('menu')).not.toBeInTheDocument();
    });

    test('mutes from the menu', async () => {
        renderMenu({canPin: false, canMuteOthers: true, isPinned: false});

        await userEvent.click(screen.getByRole('button', {name: 'More options for Marco Rinaldi'}));
        await userEvent.click(screen.getByRole('menuitem', {name: 'Mute participant'}));

        expect(hostMute).toHaveBeenCalledWith('call-id', 'other-session');
        expect(screen.queryByRole('menuitem', {name: 'Pin'})).not.toBeInTheDocument();
    });

    test('returns focus to the button, or to the tile after a right-click', async () => {
        renderMenu({canPin: true, canMuteOthers: false, isPinned: true});
        const button = screen.getByRole('button', {name: 'More options for Marco Rinaldi'});

        await userEvent.click(button);
        expect(screen.getByRole('menuitem', {name: 'Unpin'})).toBeInTheDocument();
        await userEvent.keyboard('{Escape}');
        expect(button).toHaveFocus();

        fireEvent.contextMenu(screen.getByTestId('tile-frame'));
        expect(screen.getByRole('menuitem', {name: 'Unpin'})).toBeInTheDocument();
        await userEvent.keyboard('{Escape}');
        expect(screen.getByTestId('tile-frame')).toHaveFocus();
    });

    test.each([
        ['pins', false, 'Pin', 'onPin', ['other-session', 'Marco Rinaldi']],
        ['unpins', true, 'Unpin', 'onUnpin', ['Marco Rinaldi']],
    ] as const)('%s from the menu and returns focus to the button', async (_, isPinned, item, handler, args) => {
        const handlers = {onPin: jest.fn(), onUnpin: jest.fn()};
        renderMenu({canPin: true, canMuteOthers: false, isPinned, ...handlers});
        const button = screen.getByRole('button', {name: 'More options for Marco Rinaldi'});

        await userEvent.click(button);
        await userEvent.click(screen.getByRole('menuitem', {name: item}));

        expect(handlers[handler]).toHaveBeenCalledWith(...args);
        expect(screen.queryByRole('menu')).not.toBeInTheDocument();
        expect(button).toHaveFocus();
    });

    test('moves between items with the arrow keys, Home and End, wrapping at the ends', async () => {
        renderMenu({canPin: true, canMuteOthers: true, isPinned: false});
        await userEvent.click(screen.getByRole('button', {name: 'More options for Marco Rinaldi'}));
        const pin = screen.getByRole('menuitem', {name: 'Pin'});
        const mute = screen.getByRole('menuitem', {name: 'Mute participant'});
        expect(pin).toHaveFocus();

        await userEvent.keyboard('{ArrowDown}');
        expect(mute).toHaveFocus();
        await userEvent.keyboard('{ArrowDown}');
        expect(pin).toHaveFocus();
        await userEvent.keyboard('{ArrowUp}');
        expect(mute).toHaveFocus();
        await userEvent.keyboard('{Home}');
        expect(pin).toHaveFocus();
        await userEvent.keyboard('{End}');
        expect(mute).toHaveFocus();
    });

    test('Tab closes the menu without pulling focus back', async () => {
        renderMenu({canPin: true, canMuteOthers: false, isPinned: false});
        const button = screen.getByRole('button', {name: 'More options for Marco Rinaldi'});
        await userEvent.click(button);

        await userEvent.keyboard('{Tab}');

        expect(screen.queryByRole('menu')).not.toBeInTheDocument();
        expect(button).not.toHaveFocus();
    });

    test('leaves the menu open and focus in place on keys it does not handle', async () => {
        renderMenu({canPin: true, canMuteOthers: true, isPinned: false});
        await userEvent.click(screen.getByRole('button', {name: 'More options for Marco Rinaldi'}));

        await userEvent.keyboard('a');

        expect(screen.getByRole('menu')).toBeInTheDocument();
        expect(screen.getByRole('menuitem', {name: 'Pin'})).toHaveFocus();
    });

    test('closes on a click outside, but not on one inside', async () => {
        renderMenu({canPin: true, canMuteOthers: false, isPinned: false});
        const button = screen.getByRole('button', {name: 'More options for Marco Rinaldi'});
        await userEvent.click(button);

        fireEvent.mouseDown(screen.getByRole('menuitem', {name: 'Pin'}));
        expect(screen.getByRole('menu')).toBeInTheDocument();

        fireEvent.mouseDown(document.body);
        expect(screen.queryByRole('menu')).not.toBeInTheDocument();
    });

    test('toggles closed from its own button and leaves right-clicks on it to the browser', async () => {
        renderMenu({canPin: true, canMuteOthers: false, isPinned: false});
        const button = screen.getByRole('button', {name: 'More options for Marco Rinaldi'});

        expect(fireEvent.contextMenu(button)).toBe(true);
        expect(screen.queryByRole('menu')).not.toBeInTheDocument();

        await userEvent.click(button);
        expect(screen.getByRole('menu')).toBeInTheDocument();
        await userEvent.click(button);
        expect(screen.queryByRole('menu')).not.toBeInTheDocument();
    });
});
