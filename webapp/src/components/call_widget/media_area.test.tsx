// Copyright (c) 2020-present Mattermost, Inc. All Rights Reserved.
// See LICENSE.txt for license information.

import {act, render, screen, waitFor} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type {VideoTrack} from 'livekit-client';
import {motion, MotionGlobalConfig} from 'motion/react';
import React from 'react';
import {IntlProvider} from 'react-intl';
import {Provider} from 'react-redux';
import {CALL_EVENT} from 'src/clients/call/constants';
import type {ScreenSharingSession} from 'src/clients/call/types';
import {FEATURED_SWITCH_DELAY_MS} from 'src/components/expanded_view/group_stage_order';
import VideoTile from 'src/components/video_tile';
import {FakeCallClient, installFakeCallClient} from 'src/test_utils/fake_call_client';
import {mockStore} from 'src/testUtils';

import MediaArea, {getExpandTransition} from './media_area';

jest.mock('src/components/video_tile', () => ({
    __esModule: true,
    default: jest.fn(({sessionID, size, isSelf, hideMuteState, hideName, hideOverlays, className}: {
        sessionID: string;
        size: string;
        isSelf?: boolean;
        hideMuteState?: boolean;
        hideName?: boolean;
        hideOverlays?: boolean;
        className?: string;
    }) => (
        <div
            data-testid='video-tile'
            className={className}
            data-session-id={sessionID}
            data-size={size}
            data-is-self={String(Boolean(isSelf))}
            data-hide-mute-state={String(Boolean(hideMuteState))}
            data-hide-name={String(Boolean(hideName))}
            data-hide-overlays={String(Boolean(hideOverlays))}
        />
    )),
}));

const tiles = () => screen.queryAllByTestId('video-tile').map((tile) => ({
    sessionID: tile.dataset.sessionId,
    size: tile.dataset.size,
    isSelf: tile.dataset.isSelf,
    hideMuteState: tile.dataset.hideMuteState,
    hideName: tile.dataset.hideName,
    hideOverlays: tile.dataset.hideOverlays,
}));

const makeTrack = (displaySurface?: string) => ({
    attach: jest.fn(),
    detach: jest.fn(),
    mediaStreamTrack: {getSettings: () => ({displaySurface})},
}) as unknown as VideoTrack;
const remoteShare = (): ScreenSharingSession => ({sessionID: 'other-session', userID: 'other-user', isLocal: false, track: makeTrack()});
const ownShare = (displaySurface?: string): ScreenSharingSession => ({sessionID: 'self-session', userID: 'self-user', isLocal: true, track: makeTrack(displaySurface)});

type Props = React.ComponentProps<typeof MediaArea>;

describe('MediaArea', () => {
    let client: FakeCallClient;

    const area = (props: Partial<Props> = {}) => (
        <Provider store={mockStore({'plugins-com.mattermost.calls': {sessions: {}, speakingIDs: {}}})}>
            <IntlProvider locale='en'>
                <MediaArea
                    shareAllowed={true}
                    onStopSharing={jest.fn()}
                    cameras={null}
                    {...props}
                />
            </IntlProvider>
        </Provider>
    );

    const mediaArea = () => screen.queryByTestId('calls-widget-media-area');
    const expander = () => document.querySelector<HTMLElement>('.CallWidgetMediaArea__expander');
    const bothCameras = {otherSessionID: 'other-session', selfSessionID: 'self-session'};

    beforeEach(() => {
        client = installFakeCallClient();
    });

    afterEach(() => {
        window.callsClient = undefined;
        jest.useRealTimers();
    });

    test('renders nothing without a share or cameras', () => {
        render(area());

        expect(mediaArea()).not.toBeInTheDocument();
    });

    test('renders the other person large without a name and the self-view small without overlays', () => {
        render(area({cameras: {otherSessionID: 'other-session', selfSessionID: 'self-session'}}));

        expect(tiles()).toEqual([
            {sessionID: 'other-session', size: 'large', isSelf: 'false', hideMuteState: 'false', hideName: 'true', hideOverlays: 'false'},
            {sessionID: 'self-session', size: 'small', isSelf: 'true', hideMuteState: 'false', hideName: 'false', hideOverlays: 'true'},
        ]);
    });

    test('renders the self-view large without overlays when nobody else is in the call yet', () => {
        render(area({cameras: {selfSessionID: 'self-session'}}));

        expect(tiles()).toEqual([{sessionID: 'self-session', size: 'large', isSelf: 'true', hideMuteState: 'false', hideName: 'false', hideOverlays: 'true'}]);
    });

    test('keeps the same self-view element when the other person joins, so it can animate to the corner', () => {
        const {rerender} = render(area({cameras: {selfSessionID: 'self-session'}}));
        const selfView = screen.getByTestId('video-tile');
        expect(selfView).toHaveClass('CallWidgetMediaArea__selfView', 'CallWidgetMediaArea__selfView--alone');

        rerender(area({cameras: {otherSessionID: 'other-session', selfSessionID: 'self-session'}}));

        const [remote, self] = screen.getAllByTestId('video-tile');
        expect(self).toBe(selfView);
        expect(self).not.toHaveClass('CallWidgetMediaArea__selfView--alone');
        expect(remote).toHaveClass('CallWidgetMediaArea__remote');
    });

    test('a share wins over cameras inside the same expander', () => {
        render(area({cameras: bothCameras}));
        const cameraExpander = expander();

        act(() => client.setScreenShare(remoteShare()));

        expect(tiles()).toEqual([]);
        expect(document.querySelector('#screen-player')).toBeInTheDocument();
        expect(expander()).toBe(cameraExpander);
    });

    test('ignores a share when sharing is not allowed', () => {
        client.screenSharingSessionID = 'other-session';
        render(area({shareAllowed: false, cameras: {selfSessionID: 'self-session'}}));

        expect(document.querySelector('#screen-player')).not.toBeInTheDocument();
        expect(tiles()).toHaveLength(1);
    });

    test('labels someone else\'s share with the presenting bar, without Stop', () => {
        render(area({presenterName: 'Sharer'}));
        act(() => client.setScreenShare(remoteShare()));

        const bar = screen.getByText('Sharer is presenting').closest('.CallWidgetMediaArea__presenting');
        expect(bar).toBeInTheDocument();
        expect(bar?.querySelector('.CallWidgetMediaArea__liveDot')).not.toBeInTheDocument();
        expect(screen.getByRole('group', {name: 'Sharer is presenting'})).toContainElement(document.querySelector('#screen-player') as HTMLElement);
        expect(screen.queryByText('You are presenting')).not.toBeInTheDocument();
        expect(screen.queryByRole('button', {name: 'Stop'})).not.toBeInTheDocument();
    });

    test('shows no bar or label until the presenter\'s name is known', () => {
        render(area({presenterName: undefined}));
        act(() => client.setScreenShare(remoteShare()));

        expect(document.querySelector('#screen-player')).toBeInTheDocument();
        expect(document.querySelector('.CallWidgetMediaArea__presenting')).not.toBeInTheDocument();
        expect(screen.getByRole('group')).not.toHaveAttribute('aria-labelledby');
    });

    test('shows your own share with a presenting bar whose Stop button stops sharing', async () => {
        const onStopSharing = jest.fn();
        render(area({onStopSharing, presenterName: 'Me'}));
        act(() => client.setScreenShare(ownShare()));

        expect(screen.getByRole('group', {name: 'You are presenting'})).toBeInTheDocument();
        const bar = screen.getByText('You are presenting').closest('.CallWidgetMediaArea__presenting');
        expect(bar).toContainElement(screen.getByTestId('calls-widget-stop-screenshare'));
        expect(bar?.querySelector('.CallWidgetMediaArea__liveDot')).toBeInTheDocument();
        expect(screen.queryByText(/is presenting/)).not.toBeInTheDocument();

        await userEvent.click(screen.getByRole('button', {name: 'Stop'}));

        expect(onStopSharing).toHaveBeenCalledTimes(1);
    });

    test.each([
        ['monitor', 'You are presenting your entire screen'],
        ['window', 'You are presenting a window'],
        ['browser', 'You are presenting a tab'],
        [undefined, 'You are presenting'],
        ['application', 'You are presenting'],
    ])('says what you are presenting for the %s surface, in the bar and the area label', (displaySurface, text) => {
        render(area());
        act(() => client.setScreenShare(ownShare(displaySurface)));

        expect(screen.getByText(text)).toHaveClass('CallWidgetMediaArea__overlayText');
        expect(screen.getByRole('group', {name: text})).toBeInTheDocument();
    });

    test('refuses a full motion component, which would undo the lazy-loaded bundle saving', () => {
        const tile = jest.mocked(VideoTile);
        const renderTile = tile.getMockImplementation()!;

        // Not once: React retries a failed render, and the retry must fail too.
        tile.mockImplementation(() => <motion.div/>);
        const consoleError = jest.spyOn(console, 'error').mockImplementation(() => {});

        try {
            expect(() => render(area({cameras: {selfSessionID: 'self-session'}}))).toThrow(/within a `LazyMotion` component/);
        } finally {
            tile.mockImplementation(renderTile);
            consoleError.mockRestore();
        }
    });

    describe('opening and closing', () => {
        let skipAnimations: boolean | undefined;

        // These tests watch the real collapse, so animations must run even if skipped elsewhere.
        beforeEach(() => {
            skipAnimations = MotionGlobalConfig.skipAnimations;
            MotionGlobalConfig.skipAnimations = false;
        });

        afterEach(() => {
            MotionGlobalConfig.skipAnimations = skipAnimations;
        });

        test('opens visible to assistive technology', () => {
            render(area({cameras: bothCameras}));

            expect(expander()).not.toHaveClass('CallWidgetMediaArea__expander--closing');
            expect(expander()).toHaveAttribute('aria-hidden', 'false');
        });

        test('keeps the last cameras while it collapses, and unmounts when the collapse ends', async () => {
            const {rerender} = render(area({cameras: bothCameras}));
            const [remote, self] = screen.getAllByTestId('video-tile');

            rerender(area({cameras: null}));

            expect(expander()).toHaveClass('CallWidgetMediaArea__expander--closing');
            expect(expander()).toHaveAttribute('aria-hidden', 'true');
            expect(screen.getAllByTestId('video-tile')).toEqual([remote, self]);

            await waitFor(() => expect(mediaArea()).not.toBeInTheDocument());
        });

        test('keeps the last share and its presenting bar while it collapses', () => {
            const {rerender} = render(area({presenterName: 'Sharer'}));
            act(() => client.setScreenShare(remoteShare()));
            const player = document.querySelector('#screen-player');

            act(() => client.setScreenShare(null));
            rerender(area({presenterName: undefined}));

            expect(expander()).toHaveClass('CallWidgetMediaArea__expander--closing');
            expect(document.querySelector('#screen-player')).toBe(player);
            expect(screen.getByText('Sharer is presenting')).toBeInTheDocument();
        });

        test('reopening mid-collapse grows back with the same elements and stays mounted', async () => {
            const {rerender} = render(area({cameras: bothCameras}));
            const openArea = mediaArea();
            const [remote, self] = screen.getAllByTestId('video-tile');

            rerender(area({cameras: null}));
            rerender(area({cameras: bothCameras}));

            expect(expander()).not.toHaveClass('CallWidgetMediaArea__expander--closing');
            await act(() => new Promise((resolve) => setTimeout(resolve, 500)));

            expect(mediaArea()).toBe(openArea);
            expect(screen.getAllByTestId('video-tile')).toEqual([remote, self]);
        });

        test('reopening mid-collapse with a share swaps the content inside the same area', () => {
            const {rerender} = render(area({cameras: bothCameras}));
            const openArea = mediaArea();

            rerender(area({cameras: null}));
            act(() => client.setScreenShare(remoteShare()));

            expect(mediaArea()).toBe(openArea);
            expect(expander()).not.toHaveClass('CallWidgetMediaArea__expander--closing');
            expect(document.querySelector('#screen-player')).toBeInTheDocument();
        });

        test.each([
            [false, {duration: 0.3, ease: 'easeInOut'}],
            [true, {duration: 0}],
        ])('with reduced motion %s, collapses with %o', (reduced, expected) => {
            const matchMedia = window.matchMedia;
            window.matchMedia = jest.fn((query: string) => ({matches: reduced && query === '(prefers-reduced-motion: reduce)'})) as unknown as typeof window.matchMedia;
            try {
                expect(getExpandTransition()).toEqual(expected);
            } finally {
                window.matchMedia = matchMedia;
            }
        });
    });

    describe('in a group or channel call', () => {
        const everyone = ['self-session', 'p1', 'p2', 'p3'];

        const groupArea = (sessionIDs: string[] = everyone, speaking: string[] = []) => (
            <Provider
                store={mockStore({'plugins-com.mattermost.calls': {speakingIDs: {'channel-id': Object.fromEntries(speaking.map((id) => [id, true]))}, sessions: {'channel-id': Object.fromEntries(sessionIDs.map((id) => [id, {
                    session_id: id,
                    user_id: `user-${id}`,
                    unmuted: speaking.includes(id),
                    raised_hand: 0,
                }]))}}})}
            >
                <IntlProvider locale='en'>
                    <MediaArea
                        shareAllowed={true}
                        onStopSharing={jest.fn()}
                        cameras={{sessionIDs, selfSessionID: 'self-session'}}
                    />
                </IntlProvider>
            </Provider>
        );

        const hiddenCount = () => screen.queryByTestId('calls-widget-hidden-count');
        const speak = (...loudestFirst: string[]) => act(() => {
            client.emit(CALL_EVENT.USERS_VOICE_ACTIVITY_CHANGED, loudestFirst, loudestFirst.map((id) => `user-${id}`));
        });
        const waitForSwitch = () => act(() => {
            jest.advanceTimersByTime(FEATURED_SWITCH_DELAY_MS);
        });

        test('shows the person speaking large with their name, and you in the corner', () => {
            render(groupArea(everyone, ['p2']));

            expect(tiles()).toEqual([
                {sessionID: 'p2', size: 'large', isSelf: 'false', hideMuteState: 'false', hideName: 'false', hideOverlays: 'false'},
                {sessionID: 'self-session', size: 'small', isSelf: 'true', hideMuteState: 'false', hideName: 'false', hideOverlays: 'true'},
            ]);
        });

        test('counts the people who are not on screen', () => {
            render(groupArea());

            expect(hiddenCount()).toHaveTextContent('+2');
            expect(hiddenCount()).toHaveAccessibleName('2 more people in the call');
        });

        test('shows no count when everyone is on screen', () => {
            render(groupArea(['self-session', 'p1']));

            expect(tiles().map((tile) => tile.sessionID)).toEqual(['p1', 'self-session']);
            expect(hiddenCount()).not.toBeInTheDocument();
        });

        test('shows only you, large, when you are alone', () => {
            render(groupArea(['self-session']));

            expect(tiles()).toEqual([{sessionID: 'self-session', size: 'large', isSelf: 'true', hideMuteState: 'false', hideName: 'false', hideOverlays: 'true'}]);
            expect(hiddenCount()).not.toBeInTheDocument();
        });

        test('moves the large tile to a new loudest speaker as a new tile, so it fades in', () => {
            jest.useFakeTimers();
            render(groupArea());
            const [first] = screen.getAllByTestId('video-tile');
            expect(first.dataset.sessionId).toBe('p1');

            speak('p3');
            waitForSwitch();

            const [remote] = screen.getAllByTestId('video-tile');
            expect(remote.dataset.sessionId).toBe('p3');
            expect(remote).not.toBe(first);
            expect(remote).toHaveClass('CallWidgetMediaArea__remote');
        });

        test('keeps the large tile on the last speaker while you speak', () => {
            jest.useFakeTimers();
            render(groupArea());

            speak('p2');
            waitForSwitch();
            speak('self-session');
            waitForSwitch();

            expect(tiles().map((tile) => tile.sessionID)).toEqual(['p2', 'self-session']);
        });
    });
});
