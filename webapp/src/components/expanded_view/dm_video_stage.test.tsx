// Copyright (c) 2020-present Mattermost, Inc. All Rights Reserved.
// See LICENSE.txt for license information.

import {act, render, screen, within} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type {VideoTrack} from 'livekit-client';
import React from 'react';
import {IntlProvider} from 'react-intl';
import {Provider} from 'react-redux';
import type {ScreenSharingSession} from 'src/clients/call/types';
import {useDMCallingState} from 'src/components/use_dm_calling_state';
import {FakeCallClient, installFakeCallClient} from 'src/test_utils/fake_call_client';
import {mockStore} from 'src/testUtils';

import DMVideoStage from './dm_video_stage';

jest.mock('src/components/video_tile', () => ({
    __esModule: true,
    default: ({sessionID, size, isSelf, isSharingScreen, isPinned, hideMuteState, hideName, hideOverlays}: {
        sessionID: string;
        size: string;
        isSelf?: boolean;
        isSharingScreen?: boolean;
        isPinned?: boolean;
        hideMuteState?: boolean;
        hideName?: boolean;
        hideOverlays?: boolean;
    }) => (
        <div
            data-testid='video-tile'
            data-session-id={sessionID}
            data-size={size}
            data-is-self={String(Boolean(isSelf))}
            data-is-sharing-screen={String(Boolean(isSharingScreen))}
            data-is-pinned={String(Boolean(isPinned))}
            data-hide-mute-state={String(Boolean(hideMuteState))}
            data-hide-name={String(Boolean(hideName))}
            data-hide-overlays={String(Boolean(hideOverlays))}
        />
    ),
}));

jest.mock('./self_view/self_view', () => ({
    __esModule: true,
    default: ({sessionID}: {sessionID: string}) => (
        <div
            data-testid='self-view'
            data-session-id={sessionID}
        />
    ),
}));

jest.mock('./participant_tile_loading', () => ({
    ParticipantTileLoading: ({userID}: {userID?: string}) => (
        <li
            data-testid='ringing-tile'
            data-user-id={userID}
        />
    ),
}));

jest.mock('src/components/use_dm_calling_state', () => ({
    useDMCallingState: jest.fn(),
}));

const mockedDMCallingState = useDMCallingState as jest.MockedFunction<typeof useDMCallingState>;

const makeTrack = () => ({attach: jest.fn(), detach: jest.fn()}) as unknown as VideoTrack;

const remoteShare = (): ScreenSharingSession => ({sessionID: 'other-session', userID: 'other-user', isLocal: false, track: makeTrack()});

// The fake client's own session is 'session-id'.
const ownShare = (): ScreenSharingSession => ({sessionID: 'session-id', userID: 'self-user', isLocal: true, track: makeTrack()});

describe('DMVideoStage', () => {
    let client: FakeCallClient;

    const renderStage = (otherSessionID?: string, props: Partial<React.ComponentProps<typeof DMVideoStage>> = {}) => render(
        <Provider
            store={mockStore({
                entities: {users: {profiles: {
                    'other-user': {id: 'other-user', username: 'alice'},
                    'self-user': {id: 'self-user', username: 'kenneth', first_name: 'Kenneth', last_name: 'Moreno'},
                }}},
                'plugins-com.mattermost.calls': {
                    sessions: {'channel-id': {
                        'other-session': {session_id: 'other-session', user_id: 'other-user', unmuted: true, raised_hand: 0},
                        'self-session': {session_id: 'self-session', user_id: 'self-user', unmuted: true, raised_hand: 0},
                    }},
                },
            })}
        >
            <IntlProvider locale='en'>
                <DMVideoStage
                    selfSessionID='self-session'
                    otherSessionID={otherSessionID}
                    {...props}
                />
            </IntlProvider>
        </Provider>,
    );

    const tiles = () => screen.queryAllByTestId('video-tile').map((tile) => ({
        sessionID: tile.dataset.sessionId,
        size: tile.dataset.size,
        isSelf: tile.dataset.isSelf,
        isSharingScreen: tile.dataset.isSharingScreen,
        isPinned: tile.dataset.isPinned,
        hideMuteState: tile.dataset.hideMuteState,
        hideName: tile.dataset.hideName,
        hideOverlays: tile.dataset.hideOverlays,
    }));

    beforeEach(() => {
        client = installFakeCallClient();
        mockedDMCallingState.mockReturnValue({isDM: true, isDMCalling: false});
    });

    afterEach(() => {
        window.callsClient = undefined;
    });

    test('fills the stage with the other person and puts us in the self view', () => {
        renderStage('other-session');

        expect(screen.getByRole('region', {name: 'Call stage'})).toBeInTheDocument();
        expect(tiles()).toEqual([{
            sessionID: 'other-session',
            size: 'stage',
            isSelf: 'false',
            isSharingScreen: 'false',
            isPinned: 'false',
            hideMuteState: 'false',
            hideName: 'false',
            hideOverlays: 'false',
        }]);
        expect(screen.getByTestId('self-view')).toHaveAttribute('data-session-id', 'self-session');
    });

    test('shows the pulsing placeholder for the callee and our self view while ringing', () => {
        mockedDMCallingState.mockReturnValue({isDM: true, isDMCalling: true, dmCalleeID: 'other-user'});

        renderStage();

        expect(screen.getAllByTestId('ringing-tile').map((tile) => tile.dataset.userId)).toEqual(['other-user']);
        expect(tiles()).toEqual([]);
        expect(screen.getByTestId('self-view')).toHaveAttribute('data-session-id', 'self-session');
    });

    test('shows a remote share with a filmstrip of both people', () => {
        client.setScreenShare(remoteShare());

        renderStage('other-session');

        expect(screen.getByRole('region', {name: 'alice is presenting'})).toBeInTheDocument();
        const filmstrip = screen.getByRole('list', {name: 'People in the call'});
        expect(within(filmstrip).getAllByTestId('video-tile').map((tile) => tile.dataset.sessionId)).toEqual(['other-session', 'self-session']);
        expect(tiles()).toEqual([
            {sessionID: 'other-session', size: 'small', isSelf: 'false', isSharingScreen: 'true', isPinned: 'false', hideMuteState: 'false', hideName: 'false', hideOverlays: 'false'},
            {sessionID: 'self-session', size: 'small', isSelf: 'true', isSharingScreen: 'false', isPinned: 'false', hideMuteState: 'false', hideName: 'false', hideOverlays: 'false'},
        ]);
        expect(screen.queryByTestId('self-view')).not.toBeInTheDocument();
    });

    test('labels our own share', () => {
        client.setScreenShare(ownShare());

        renderStage('other-session');

        expect(screen.getByTestId('calls-dm-video-stage-presenting')).toHaveTextContent('You are presenting');
        expect(tiles()).toEqual([
            {sessionID: 'other-session', size: 'small', isSelf: 'false', isSharingScreen: 'false', isPinned: 'false', hideMuteState: 'false', hideName: 'false', hideOverlays: 'false'},
            {sessionID: 'self-session', size: 'small', isSelf: 'true', isSharingScreen: 'true', isPinned: 'false', hideMuteState: 'false', hideName: 'false', hideOverlays: 'false'},
        ]);
    });

    test('goes back to cameras when the share ends', () => {
        client.setScreenShare(remoteShare());
        renderStage('other-session');

        act(() => {
            client.setScreenShare(null);
        });

        expect(screen.queryByRole('list', {name: 'People in the call'})).not.toBeInTheDocument();
        expect(tiles()).toEqual([{
            sessionID: 'other-session',
            size: 'stage',
            isSelf: 'false',
            isSharingScreen: 'false',
            isPinned: 'false',
            hideMuteState: 'false',
            hideName: 'false',
            hideOverlays: 'false',
        }]);
    });

    test('puts you in the side column when that view is selected', () => {
        renderStage('other-session', {view: 'speaker-side'});

        expect(screen.getByTestId('calls-dm-video-stage')).toHaveAttribute('data-arrangement', 'side');
        expect(screen.queryByTestId('self-view')).not.toBeInTheDocument();
        expect(tiles()).toEqual([
            {sessionID: 'other-session', size: 'stage', isSelf: 'false', isSharingScreen: 'false', isPinned: 'false', hideMuteState: 'false', hideName: 'false', hideOverlays: 'false'},
            {sessionID: 'self-session', size: 'large', isSelf: 'true', isSharingScreen: 'false', isPinned: 'false', hideMuteState: 'false', hideName: 'false', hideOverlays: 'false'},
        ]);
    });

    test('shows two equal tiles in grid and hides the pin', () => {
        renderStage('other-session', {view: 'grid', pinnedSessionID: 'self-session'});

        expect(screen.getByTestId('calls-dm-video-stage')).toHaveAttribute('data-arrangement', 'grid');
        expect(screen.queryByTestId('self-view')).not.toBeInTheDocument();
        expect(screen.queryByRole('button', {name: /More options/})).not.toBeInTheDocument();
        expect(tiles().map((tile) => tile.isPinned)).toEqual(['false', 'false']);
        expect(tiles().map((tile) => tile.size)).toEqual(['large', 'large']);
    });

    test('pinning yourself makes you large and moves the other person to the column', () => {
        renderStage('other-session', {view: 'speaker', pinnedSessionID: 'self-session'});

        expect(screen.queryByTestId('self-view')).not.toBeInTheDocument();
        expect(tiles()).toEqual([
            {sessionID: 'self-session', size: 'stage', isSelf: 'true', isSharingScreen: 'false', isPinned: 'true', hideMuteState: 'false', hideName: 'false', hideOverlays: 'false'},
            {sessionID: 'other-session', size: 'large', isSelf: 'false', isSharingScreen: 'false', isPinned: 'false', hideMuteState: 'false', hideName: 'false', hideOverlays: 'false'},
        ]);
    });

    test('announces pinning the other person without moving them', async () => {
        const onPin = jest.fn();
        renderStage('other-session', {onPin});

        await userEvent.click(screen.getByRole('button', {name: 'More options for alice'}));
        await userEvent.click(screen.getByRole('menuitem', {name: 'Pin'}));

        expect(onPin).toHaveBeenCalledWith('other-session');
        expect(screen.getByTestId('calls-stage-announcement')).toHaveTextContent('Pinned alice');
        expect(screen.getByTestId('self-view')).toBeInTheDocument();
        expect(screen.queryByRole('menuitem', {name: 'Make host'})).not.toBeInTheDocument();
        expect(screen.queryByRole('menuitem', {name: 'Remove from call'})).not.toBeInTheDocument();
    });

    test('keeps the ringing placeholder beside you in the side column', () => {
        mockedDMCallingState.mockReturnValue({isDM: true, isDMCalling: true, dmCalleeID: 'other-user'});

        renderStage(undefined, {view: 'speaker-side'});

        expect(screen.getAllByTestId('ringing-tile')).toHaveLength(1);
        expect(tiles()).toEqual([
            {sessionID: 'self-session', size: 'large', isSelf: 'true', isSharingScreen: 'false', isPinned: 'false', hideMuteState: 'false', hideName: 'false', hideOverlays: 'false'},
        ]);
        expect(screen.queryByTestId('self-view')).not.toBeInTheDocument();
    });
});
