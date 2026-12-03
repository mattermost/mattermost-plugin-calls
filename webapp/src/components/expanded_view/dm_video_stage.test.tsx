// Copyright (c) 2020-present Mattermost, Inc. All Rights Reserved.
// See LICENSE.txt for license information.

import type {Reaction} from '@mattermost/calls-common/lib/types';
import {act, fireEvent, render, screen, waitFor} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type {VideoTrack} from 'livekit-client';
import {MotionGlobalConfig} from 'motion/react';
import React from 'react';
import {IntlProvider} from 'react-intl';
import {Provider} from 'react-redux';
import type {ScreenSharingSession} from 'src/clients/call/types';
import {useDMCallingState} from 'src/components/use_dm_calling_state';
import {FakeCallClient, installFakeCallClient} from 'src/test_utils/fake_call_client';
import {mockStore} from 'src/testUtils';
import {CurrentCallDataDefault} from 'src/types/types';

import DMVideoStage from './dm_video_stage';

jest.mock('src/components/video_tile', () => ({
    __esModule: true,
    default: ({sessionID, size, isSelf, isSharingScreen, hideMuteState, hideName, hideOverlays}: {
        sessionID: string;
        size: string;
        isSelf?: boolean;
        isSharingScreen?: boolean;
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
            data-hide-mute-state={String(Boolean(hideMuteState))}
            data-hide-name={String(Boolean(hideName))}
            data-hide-overlays={String(Boolean(hideOverlays))}
        />
    ),
}));

jest.mock('src/components/video_tile/video_tile', () => ({
    __esModule: true,
    ...jest.requireActual('src/components/video_tile/video_tile'),
    default: ({session, size, cameraState, hideMuteState, className}: {
        session: {user_id: string};
        size: string;
        cameraState: string;
        hideMuteState?: boolean;
        className?: string;
    }) => (
        <div
            data-testid='ringing-tile'
            data-user-id={session.user_id}
            data-size={size}
            data-camera-state={cameraState}
            data-hide-mute-state={String(Boolean(hideMuteState))}
            className={className}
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

    const makeStageElement = (otherSessionID?: string, props: Partial<React.ComponentProps<typeof DMVideoStage>> = {}, reactions: {other?: Reaction, self?: Reaction} = {}) => (
        <Provider
            store={mockStore({
                entities: {users: {profiles: {
                    'other-user': {id: 'other-user', username: 'alice'},
                    'self-user': {id: 'self-user', username: 'kenneth', first_name: 'Kenneth', last_name: 'Moreno'},
                }}},
                'plugins-com.mattermost.calls': {
                    sessions: {'channel-id': {
                        'other-session': {session_id: 'other-session', user_id: 'other-user', unmuted: true, raised_hand: 0, reaction: reactions.other},
                        'self-session': {session_id: 'self-session', user_id: 'self-user', unmuted: true, raised_hand: 0, reaction: reactions.self},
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
        </Provider>
    );

    const renderStage = (otherSessionID?: string, props: Partial<React.ComponentProps<typeof DMVideoStage>> = {}) =>
        render(makeStageElement(otherSessionID, props));

    const tiles = () => screen.queryAllByTestId('video-tile').map((tile) => ({
        sessionID: tile.dataset.sessionId,
        size: tile.dataset.size,
        isSelf: tile.dataset.isSelf,
        isSharingScreen: tile.dataset.isSharingScreen,
        hideMuteState: tile.dataset.hideMuteState,
        hideName: tile.dataset.hideName,
        hideOverlays: tile.dataset.hideOverlays,
    }));

    beforeAll(() => {
        MotionGlobalConfig.skipAnimations = true;
    });

    afterAll(() => {
        MotionGlobalConfig.skipAnimations = false;
    });

    beforeEach(() => {
        client = installFakeCallClient();
        window.currentCallData = {...CurrentCallDataDefault};
        mockedDMCallingState.mockReturnValue({isDM: true, isDMCalling: false});
    });

    afterEach(() => {
        window.callsClient = undefined;
    });

    test('fills the stage with the other person and puts us in the floating self view', () => {
        renderStage('other-session');

        expect(screen.getByRole('region', {name: 'Call stage'})).toBeInTheDocument();
        expect(screen.getByTestId('calls-self-view-tile')).toBeInTheDocument();
        expect(tiles()).toEqual([
            {sessionID: 'other-session', size: 'stage', isSelf: 'false', isSharingScreen: 'false', hideMuteState: 'false', hideName: 'false', hideOverlays: 'false'},
            {sessionID: 'self-session', size: 'small', isSelf: 'true', isSharingScreen: 'false', hideMuteState: 'false', hideName: 'false', hideOverlays: 'false'},
        ]);
    });

    test('floats the reaction burst for our own reactions only, never for the other person', () => {
        const reaction = (sessionID: string, timestamp: number): Reaction => ({
            user_id: `${sessionID}-user`,
            session_id: sessionID,
            timestamp,
            displayName: sessionID,
            emoji: {name: 'smile', unified: '1F604'},
        });
        const {rerender} = renderStage('other-session');

        rerender(makeStageElement('other-session', {}, {other: reaction('other-session', 1)}));
        expect(screen.queryByTestId('calls-reaction-burst')).not.toBeInTheDocument();

        rerender(makeStageElement('other-session', {}, {other: reaction('other-session', 1), self: reaction('self-session', 2)}));
        expect(screen.getByTestId('calls-reaction-burst')).toBeInTheDocument();
    });

    test('shows the person being called as a camera-off tile filling the stage, with our self view, while ringing', () => {
        mockedDMCallingState.mockReturnValue({isDM: true, isDMCalling: true, dmCalleeID: 'other-user'});

        renderStage();

        const [callee] = screen.getAllByTestId('ringing-tile');
        expect(callee.dataset).toMatchObject({userId: 'other-user', size: 'stage', cameraState: 'off', hideMuteState: 'true'});
        expect(callee).toHaveClass('DMVideoStage__callee');
        expect(screen.getByTestId('calls-dm-video-stage-ringing')).toHaveClass('StageTile', 'StageTile--fill');
        expect(screen.getByTestId('calls-self-view-tile')).toBeInTheDocument();
        expect(tiles()).toEqual([
            {sessionID: 'self-session', size: 'small', isSelf: 'true', isSharingScreen: 'false', hideMuteState: 'false', hideName: 'false', hideOverlays: 'false'},
        ]);
    });

    test('shows a remote share with a top filmstrip in Speaker view', () => {
        client.setScreenShare(remoteShare());

        renderStage('other-session');

        expect(screen.getByRole('region', {name: 'alice is presenting'})).toBeInTheDocument();
        expect(screen.getByTestId('calls-dm-video-stage')).toHaveAttribute('data-arrangement', 'share');
        expect(screen.getByTestId('calls-dm-video-stage')).toHaveAttribute('data-share-filmstrip', 'top');
        expect(screen.getByTestId('calls-dm-video-stage')).toHaveAttribute('data-share-tiles', 'small');
        expect(screen.queryByTestId('calls-self-view-tile')).not.toBeInTheDocument();
        expect(tiles()).toEqual([
            {sessionID: 'other-session', size: 'small', isSelf: 'false', isSharingScreen: 'true', hideMuteState: 'false', hideName: 'false', hideOverlays: 'false'},
            {sessionID: 'self-session', size: 'small', isSelf: 'true', isSharingScreen: 'false', hideMuteState: 'false', hideName: 'false', hideOverlays: 'false'},
        ]);
    });

    test('adapts the screen share filmstrip to Speaker with side strip and Grid views', () => {
        client.setScreenShare(ownShare());

        const {rerender} = renderStage('other-session', {view: 'speaker-side'});

        expect(screen.getByTestId('calls-dm-video-stage-presenting')).toHaveTextContent('You are presenting');
        expect(screen.getByTestId('calls-dm-video-stage')).toHaveAttribute('data-share-filmstrip', 'side');
        expect(screen.getByTestId('calls-dm-video-stage')).toHaveAttribute('data-share-tiles', 'small');
        expect(tiles()).toEqual([
            {sessionID: 'other-session', size: 'small', isSelf: 'false', isSharingScreen: 'false', hideMuteState: 'false', hideName: 'false', hideOverlays: 'false'},
            {sessionID: 'self-session', size: 'small', isSelf: 'true', isSharingScreen: 'true', hideMuteState: 'false', hideName: 'false', hideOverlays: 'false'},
        ]);

        rerender(makeStageElement('other-session', {view: 'grid'}));

        expect(screen.getByTestId('calls-dm-video-stage')).toHaveAttribute('data-share-filmstrip', 'side');
        expect(screen.getByTestId('calls-dm-video-stage')).toHaveAttribute('data-share-tiles', 'large');
        expect(tiles().map((tile) => tile.size)).toEqual(['large', 'large']);
    });

    test('goes back to cameras when the share ends', () => {
        client.setScreenShare(remoteShare());
        renderStage('other-session');

        act(() => {
            client.setScreenShare(null);
        });

        expect(screen.queryByTestId('calls-dm-video-stage-share')).not.toBeInTheDocument();
        expect(screen.getByTestId('calls-self-view-tile')).toBeInTheDocument();
        expect(tiles()).toEqual([
            {sessionID: 'other-session', size: 'stage', isSelf: 'false', isSharingScreen: 'false', hideMuteState: 'false', hideName: 'false', hideOverlays: 'false'},
            {sessionID: 'self-session', size: 'small', isSelf: 'true', isSharingScreen: 'false', hideMuteState: 'false', hideName: 'false', hideOverlays: 'false'},
        ]);
    });

    test('puts you in the side column when that view is selected', () => {
        renderStage('other-session', {view: 'speaker-side'});

        expect(screen.getByTestId('calls-dm-video-stage')).toHaveAttribute('data-arrangement', 'side');
        expect(screen.queryByTestId('calls-self-view-tile')).not.toBeInTheDocument();
        expect(screen.getByTestId('calls-stage-self-tile')).toBeInTheDocument();
        expect(screen.queryByRole('button', {name: 'Self view options'})).not.toBeInTheDocument();
        expect(tiles()).toEqual([
            {sessionID: 'other-session', size: 'stage', isSelf: 'false', isSharingScreen: 'false', hideMuteState: 'false', hideName: 'false', hideOverlays: 'false'},
            {sessionID: 'self-session', size: 'large', isSelf: 'true', isSharingScreen: 'false', hideMuteState: 'false', hideName: 'false', hideOverlays: 'false'},
        ]);
    });

    test('shows two equal tiles in grid', () => {
        renderStage('other-session', {view: 'grid'});

        expect(screen.getByTestId('calls-dm-video-stage')).toHaveAttribute('data-arrangement', 'grid');
        expect(screen.queryByTestId('calls-self-view-tile')).not.toBeInTheDocument();
        expect(tiles().map((tile) => tile.size)).toEqual(['large', 'large']);
    });

    test('keeps the same tile elements mounted in fixed DOM order across camera layouts and screen share', () => {
        const {rerender} = renderStage('other-session', {view: 'speaker'});
        const [otherTile, selfTile] = screen.getAllByTestId('video-tile');

        const assertSameTiles = () => {
            const current = screen.getAllByTestId('video-tile');
            expect(current[0]).toBe(otherTile);
            expect(current[1]).toBe(selfTile);
        };

        const transitions: Array<Partial<React.ComponentProps<typeof DMVideoStage>>> = [
            {view: 'speaker-side'},
            {view: 'grid'},
            {view: 'speaker'},
        ];

        for (const next of transitions) {
            rerender(makeStageElement('other-session', next));
            assertSameTiles();
        }

        act(() => {
            client.setScreenShare(remoteShare());
        });
        assertSameTiles();

        rerender(makeStageElement('other-session', {view: 'speaker-side'}));
        assertSameTiles();

        rerender(makeStageElement('other-session', {view: 'grid'}));
        assertSameTiles();

        act(() => {
            client.setScreenShare(null);
        });
        assertSameTiles();
    });

    test('positions tiles and shared content on a measured stage across camera and share views', async () => {
        jest.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(1200);
        jest.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(700);
        try {
            const {rerender} = renderStage('other-session', {view: 'speaker'});
            const otherSlot = screen.getByTestId('calls-stage-other-slot');

            await waitFor(() => {
                expect(otherSlot.style.width).toBe('1200px');
                expect(otherSlot.style.height).toBe('700px');
            });

            rerender(makeStageElement('other-session', {view: 'speaker-side'}));

            const selfSlot = screen.getByTestId('calls-stage-self-tile');
            expect(screen.getByTestId('calls-self-view')).not.toHaveClass('DMVideoStage__column');
            await waitFor(() => {
                expect(otherSlot.style.width).toBe('880px');
                expect(otherSlot.style.height).toBe('684px');
                expect(selfSlot.style.width).toBe('296px');
                expect(selfSlot.style.height).toBe('167px');
                expect(selfSlot.style.transform).toContain('translateY(267px)');
            });

            rerender(makeStageElement('other-session', {view: 'grid'}));

            await waitFor(() => {
                expect(otherSlot.style.width).toBe('580px');
                expect(selfSlot.style.width).toBe('580px');
            });

            act(() => {
                client.setScreenShare(remoteShare());
            });
            rerender(makeStageElement('other-session', {view: 'speaker'}));

            const shareSlot = screen.getByTestId('calls-dm-video-stage-share');
            await waitFor(() => {
                expect(otherSlot.style.width).toBe('200px');
                expect(selfSlot.style.width).toBe('200px');
                expect(shareSlot.style.width).toBe('1184px');
                expect(shareSlot.style.height).toBe('563px');
            });

            rerender(makeStageElement('other-session', {view: 'speaker-side'}));

            await waitFor(() => {
                expect(shareSlot.style.width).toBe('976px');
                expect(shareSlot.style.height).toBe('684px');
                expect(otherSlot.style.width).toBe('200px');
                expect(selfSlot.style.width).toBe('200px');
            });

            rerender(makeStageElement('other-session', {view: 'grid'}));

            await waitFor(() => {
                expect(shareSlot.style.width).toBe('816px');
                expect(shareSlot.style.height).toBe('684px');
                expect(otherSlot.style.width).toBe('360px');
                expect(selfSlot.style.width).toBe('360px');
            });
        } finally {
            jest.restoreAllMocks();
        }
    });

    test('pages the filmstrip on a narrow stage instead of shrinking the tiles, keeping both tiles mounted', async () => {
        jest.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(300);
        jest.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(700);
        client.setScreenShare(remoteShare());
        try {
            renderStage('other-session', {view: 'speaker'});
            const [otherTile, selfTile] = screen.getAllByTestId('video-tile');
            const otherSlot = screen.getByTestId('calls-stage-other-slot');
            const selfSlot = screen.getByTestId('calls-stage-self-tile');

            const previous = await screen.findByRole('button', {name: 'Previous participants'});
            const next = screen.getByRole('button', {name: 'Next participants'});
            expect(previous).toBeDisabled();
            expect(next).toBeEnabled();
            expect(otherSlot).toHaveClass('DMVideoStage__tile--offPage');
            expect(otherSlot).toHaveAttribute('aria-hidden', 'true');
            expect(selfSlot).not.toHaveClass('StageTile--offPage');
            await waitFor(() => expect(selfSlot.style.width).toBe('200px'));

            await userEvent.click(next);

            expect(selfSlot).toHaveClass('StageTile--offPage');
            expect(otherSlot).not.toHaveClass('DMVideoStage__tile--offPage');
            expect(next).toBeDisabled();
            expect(previous).toHaveFocus();
            expect(screen.getAllByTestId('video-tile')).toEqual([otherTile, selfTile]);

            act(() => {
                client.setScreenShare(null);
            });

            expect(screen.queryByRole('button', {name: 'Next participants'})).not.toBeInTheDocument();
            expect(otherSlot).not.toHaveClass('DMVideoStage__tile--offPage');
            expect(screen.getAllByTestId('video-tile')).toEqual([otherTile, selfTile]);
        } finally {
            jest.restoreAllMocks();
        }
    });

    test('re-measures the stage when it is resized, and stops watching when it goes away', async () => {
        const size = {width: 1200, height: 700};
        jest.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockImplementation(() => size.width);
        jest.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockImplementation(() => size.height);
        const originalResizeObserver = window.ResizeObserver;
        const callbacks: Array<() => void> = [];
        const resize = () => act(() => callbacks.forEach((callback) => callback()));
        const disconnect = jest.fn();
        window.ResizeObserver = class {
            constructor(callback: () => void) {
                callbacks.push(callback);
            }
            observe = jest.fn();
            disconnect = disconnect;
        } as unknown as typeof ResizeObserver;
        try {
            const {unmount} = renderStage('other-session', {view: 'speaker'});
            const otherSlot = screen.getByTestId('calls-stage-other-slot');
            await waitFor(() => expect(otherSlot.style.width).toBe('1200px'));

            resize();
            expect(otherSlot.style.width).toBe('1200px');

            size.width = 900;
            resize();
            await waitFor(() => expect(otherSlot.style.width).toBe('900px'));

            unmount();
            expect(disconnect).toHaveBeenCalled();
        } finally {
            window.ResizeObserver = originalResizeObserver;
            jest.restoreAllMocks();
        }
    });

    test('keeps the shared screen filling the stage when the stage is resized', async () => {
        const size = {width: 1200, height: 700};
        jest.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockImplementation(() => size.width);
        jest.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockImplementation(() => size.height);
        const originalResizeObserver = window.ResizeObserver;
        const callbacks: Array<() => void> = [];
        window.ResizeObserver = class {
            constructor(callback: () => void) {
                callbacks.push(callback);
            }
            observe = jest.fn();
            disconnect = jest.fn();
        } as unknown as typeof ResizeObserver;
        client.setScreenShare(remoteShare());
        try {
            renderStage('other-session', {view: 'speaker'});
            const shareSlot = screen.getByTestId('calls-dm-video-stage-share');
            await waitFor(() => expect(shareSlot.style.width).toBe('1184px'));

            size.width = 1000;
            act(() => callbacks.forEach((callback) => callback()));

            await waitFor(() => expect(shareSlot.style.width).toBe('984px'));
            expect(screen.getByTestId('calls-dm-video-stage')).toHaveAttribute('data-arrangement', 'share');
        } finally {
            window.ResizeObserver = originalResizeObserver;
            jest.restoreAllMocks();
        }
    });

    test('hides both tiles while the avatars fly in from the grid, then shows them', async () => {
        jest.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(1200);
        jest.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(700);
        HTMLElement.prototype.animate = jest.fn(() => ({cancel: jest.fn()}) as unknown as Animation);
        const gridAvatars = ['other-user', 'self-user'].map((userID) => {
            const avatar = document.createElement('div');
            avatar.setAttribute('data-calls-morph-avatar', userID);
            document.body.appendChild(avatar);
            return avatar;
        });
        try {
            renderStage('other-session', {view: 'speaker'});
            const otherTile = screen.getByTestId('calls-stage-other-slot').firstElementChild as HTMLElement;
            const selfTile = screen.getByTestId('calls-self-view-tile');

            expect(otherTile.style.opacity).toBe('0');
            expect(selfTile.style.opacity).toBe('0');

            await waitFor(() => expect(screen.getAllByTestId('calls-avatar-morph').map((el) => el.dataset.userId)).toEqual(['other-user', 'self-user']));
            expect(otherTile.style.opacity).not.toBe('0');
            expect(selfTile.style.opacity).not.toBe('0');
        } finally {
            gridAvatars.forEach((avatar) => avatar.remove());
            Reflect.deleteProperty(HTMLElement.prototype, 'animate');
            jest.restoreAllMocks();
        }
    });

    test('drops the callee placeholder while you share your screen during ringing', () => {
        mockedDMCallingState.mockReturnValue({isDM: true, isDMCalling: true, dmCalleeID: 'other-user'});
        client.setScreenShare(ownShare());

        renderStage();

        expect(screen.queryByTestId('ringing-tile')).not.toBeInTheDocument();
        expect(screen.getByTestId('calls-dm-video-stage')).toHaveAttribute('data-arrangement', 'share');
    });

    test('draws no callee tile until the person being called is known', () => {
        mockedDMCallingState.mockReturnValue({isDM: true, isDMCalling: true});

        renderStage();

        expect(screen.queryByTestId('calls-dm-video-stage-ringing')).not.toBeInTheDocument();
        expect(tiles().map((tile) => tile.sessionID)).toEqual(['self-session']);
    });

    test('glides both tiles smoothly between views when animations are enabled', async () => {
        jest.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(1200);
        jest.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(700);
        MotionGlobalConfig.skipAnimations = false;
        try {
            const {rerender} = renderStage('other-session', {view: 'speaker'});
            const otherSlot = screen.getByTestId('calls-stage-other-slot');
            const selfSlot = screen.getByTestId('calls-self-view-tile');

            await waitFor(() => {
                expect(otherSlot.style.width).toBe('1200px');
                expect(selfSlot.style.width).toBe('264px');
            });

            rerender(makeStageElement('other-session', {view: 'speaker-side'}));

            const seenOtherWidths: number[] = [];
            const seenSelfWidths: number[] = [];
            await waitFor(() => {
                const otherW = Number.parseFloat(otherSlot.style.width);
                const selfW = Number.parseFloat(selfSlot.style.width);
                if (!Number.isNaN(otherW)) {
                    seenOtherWidths.push(otherW);
                }
                if (!Number.isNaN(selfW)) {
                    seenSelfWidths.push(selfW);
                }
                expect(otherSlot.style.width).toBe('880px');
                expect(selfSlot.style.width).toBe('296px');
            }, {timeout: 2000});

            expect(seenOtherWidths.some((width) => width < 1200 && width > 880)).toBe(true);
            expect(seenSelfWidths.some((width) => width > 264 && width < 296)).toBe(true);
        } finally {
            MotionGlobalConfig.skipAnimations = true;
            jest.restoreAllMocks();
        }
    });

    test('offers no pin or host controls, so only the floating self view has a menu', async () => {
        const {rerender} = renderStage('other-session');

        expect(screen.queryByRole('button', {name: /More options/})).not.toBeInTheDocument();
        expect(fireEvent.contextMenu(screen.getByTestId('calls-stage-other-slot').firstElementChild as HTMLElement)).toBe(true);

        await userEvent.click(screen.getByRole('button', {name: 'Self view options'}));

        expect(screen.getAllByRole('menuitem').map((item) => item.textContent)).toEqual(['Hide self view', 'Move self view']);

        for (const view of ['speaker-side', 'grid'] as const) {
            rerender(makeStageElement('other-session', {view}));
            expect(screen.queryByRole('button', {name: /More options/})).not.toBeInTheDocument();
            expect(fireEvent.contextMenu(screen.getByTestId('calls-stage-self-tile'))).toBe(true);
            expect(screen.queryByRole('menu')).not.toBeInTheDocument();
        }
    });

    test('keeps the person being called beside you in the side column and grid while ringing', () => {
        mockedDMCallingState.mockReturnValue({isDM: true, isDMCalling: true, dmCalleeID: 'other-user'});

        const {rerender} = renderStage(undefined, {view: 'grid'});
        expect(screen.getByTestId('ringing-tile')).toHaveAttribute('data-size', 'large');

        rerender(makeStageElement(undefined, {view: 'speaker-side'}));

        expect(screen.getByTestId('ringing-tile')).toHaveAttribute('data-size', 'stage');
        expect(tiles()).toEqual([
            {sessionID: 'self-session', size: 'large', isSelf: 'true', isSharingScreen: 'false', hideMuteState: 'false', hideName: 'false', hideOverlays: 'false'},
        ]);
        expect(screen.queryByTestId('calls-self-view-tile')).not.toBeInTheDocument();
    });
});
