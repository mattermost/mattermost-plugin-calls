// Copyright (c) 2020-present Mattermost, Inc. All Rights Reserved.
// See LICENSE.txt for license information.

import {act, render, screen} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import React from 'react';
import {IntlProvider} from 'react-intl';
import {Provider} from 'react-redux';
import {ringingEnabled, sortedIncomingCalls} from 'src/selectors';
import {mockStore} from 'src/testUtils';
import {ChannelType, IncomingCallNotification} from 'src/types/types';

import {ExpandedIncomingCallContainer} from './expanded_incoming_call_container';
import {useDismissJoin, useGetCallerNameAndOthers, useOnChannelLinkClick} from './hooks';

jest.mock('./hooks', () => ({
    useDismissJoin: jest.fn(),
    useGetCallerNameAndOthers: jest.fn(),
    useOnChannelLinkClick: jest.fn(),
    useRingingAndNotification: jest.fn(),
}));

jest.mock('src/selectors', () => ({
    ringingEnabled: jest.fn(),
    sortedIncomingCalls: jest.fn(),
}));

jest.mock('src/clients/rest', () => ({
    __esModule: true,
    default: {getProfilePictureUrl: (id: string) => `/api/v4/users/${id}/image`},
}));

const call = (overrides: Partial<IncomingCallNotification> = {}): IncomingCallNotification => ({
    callID: 'call-1',
    channelID: 'dm-channel',
    callerID: 'caller',
    startAt: 1,
    type: ChannelType.DM,
    ...overrides,
});

describe('ExpandedIncomingCallContainer', () => {
    const onDismiss = jest.fn((ev: React.MouseEvent) => ev.stopPropagation());
    const onJoin = jest.fn((ev: React.MouseEvent) => ev.stopPropagation());
    const openConversation = jest.fn();

    let store: ReturnType<typeof mockStore>;

    const renderNotices = (calls: IncomingCallNotification[], enabled = true) => {
        store = mockStore({entities: {users: {profiles: {caller: {id: 'caller', username: 'alice', last_picture_update: 0}}}}});
        (ringingEnabled as unknown as jest.Mock).mockReturnValue(enabled);
        (sortedIncomingCalls as unknown as jest.Mock).mockReturnValue(calls);
        return render(
            <Provider store={store}>
                <IntlProvider locale='en'>
                    <ExpandedIncomingCallContainer/>
                </IntlProvider>
            </Provider>,
        );
    };

    // The mocked selector ignores the state, so swap the store's state to make the container read it again.
    const receiveCalls = (calls: IncomingCallNotification[]) => {
        (sortedIncomingCalls as unknown as jest.Mock).mockReturnValue(calls);
        const state = store.getState();
        act(() => {
            store.replaceReducer(() => ({...state}));
        });
    };

    beforeEach(() => {
        (useDismissJoin as jest.Mock).mockReturnValue([onDismiss, onJoin]);
        (useGetCallerNameAndOthers as jest.Mock).mockReturnValue(['alice', 'bob and carol']);
        (useOnChannelLinkClick as jest.Mock).mockReturnValue(openConversation);
    });

    test('renders no notices without incoming calls or with ringing off', () => {
        renderNotices([]);
        expect(screen.queryByRole('region')).not.toBeInTheDocument();

        renderNotices([call()], false);
        expect(screen.queryByRole('region')).not.toBeInTheDocument();
    });

    test('keeps an empty live region mounted without incoming calls or with ringing off', () => {
        const {unmount} = renderNotices([]);
        expect(screen.getByRole('status')).toHaveAttribute('aria-live', 'polite');
        expect(screen.getByRole('status')).toBeEmptyDOMElement();
        unmount();

        renderNotices([call()], false);
        expect(screen.getByRole('status')).toBeEmptyDOMElement();
    });

    test('announces a call that arrives after the view opens', () => {
        renderNotices([]);
        const liveRegion = screen.getByRole('status');

        receiveCalls([call()]);

        expect(screen.getByRole('status')).toBe(liveRegion);
        expect(liveRegion).toHaveTextContent('Call from alice');
        expect(screen.getByRole('group', {name: 'Call from alice'})).toBeInTheDocument();
    });

    test('announces each new call, naming the others in a group message call', () => {
        renderNotices([call()]);

        receiveCalls([call(), call({callID: 'call-2', channelID: 'gm-channel', type: ChannelType.GM})]);

        const announcements = screen.getByRole('status').querySelectorAll('p');
        expect(announcements).toHaveLength(2);
        expect(announcements[0]).toHaveTextContent('Call from alice');
        expect(announcements[1]).toHaveTextContent('Call from alice with bob and carol');
    });

    test('is a labelled region with a labelled notice per call', () => {
        renderNotices([call()]);

        expect(screen.getByRole('region', {name: 'Incoming calls'})).toBeInTheDocument();
        expect(screen.getByRole('group', {name: 'Call from alice'})).toHaveTextContent('Call from alice');
    });

    test('shows the caller\'s picture', () => {
        renderNotices([call()]);

        expect(screen.getByRole('group', {name: 'Call from alice'}).querySelector('img')).toHaveAttribute('src', '/api/v4/users/caller/image');
    });

    test('shows no picture while the caller\'s profile is not loaded', () => {
        renderNotices([call({callerID: 'stranger'})]);

        expect(screen.getByRole('group', {name: 'Call from alice'}).querySelector('img')).toBeNull();
    });

    test('names the others in a group message call', () => {
        renderNotices([call({type: ChannelType.GM})]);

        expect(screen.getByRole('group', {name: 'Call from alice with bob and carol'})).toBeInTheDocument();
    });

    test('joins from the Join button without opening the conversation', async () => {
        renderNotices([call()]);

        await userEvent.click(screen.getByRole('button', {name: 'Join'}));

        expect(onJoin).toHaveBeenCalledTimes(1);
        expect(openConversation).not.toHaveBeenCalled();
    });

    test('dismisses from the dismiss button', async () => {
        renderNotices([call()]);

        await userEvent.click(screen.getByRole('button', {name: 'Dismiss call from alice'}));

        expect(onDismiss).toHaveBeenCalledTimes(1);
        expect(openConversation).not.toHaveBeenCalled();
    });

    test('opens the conversation from the notice, also by keyboard', async () => {
        const user = userEvent.setup();
        renderNotices([call()]);

        await user.click(screen.getByRole('group', {name: 'Call from alice'}));
        expect(openConversation).toHaveBeenCalledTimes(1);

        screen.getByRole('button', {name: 'Open conversation: Call from alice'}).focus();
        await user.keyboard('{Enter}');
        expect(openConversation).toHaveBeenCalledTimes(2);
    });
});
