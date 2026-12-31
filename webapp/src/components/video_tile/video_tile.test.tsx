// Copyright (c) 2020-present Mattermost, Inc. All Rights Reserved.
// See LICENSE.txt for license information.

import {Reaction, UserSessionState} from '@mattermost/calls-common/lib/types';
import {UserProfile} from '@mattermost/types/users';
import {act, fireEvent, render, screen, waitFor} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type {VideoTrack} from 'livekit-client';
import {MotionGlobalConfig} from 'motion/react';
import React from 'react';
import {createIntl, RawIntlProvider} from 'react-intl';
import {CameraState} from 'src/clients/call/types';
import type {ConnectionState} from 'src/state/connection_quality/reducer';

import {TILE_REACTION_MS} from './tile_reaction';
import VideoTile, {Props, VideoTileState} from './video_tile';

const intl = createIntl({locale: 'en', messages: {}});

const makeTrack = () => ({attach: jest.fn(), detach: jest.fn()}) as unknown as VideoTrack;

const session: UserSessionState = {
    session_id: 'session-1',
    user_id: 'user-1',
    unmuted: false,
    raised_hand: 0,
};

const profile = {
    id: 'user-1',
    username: 'marco',
    first_name: 'Marco',
    last_name: 'Rinaldi',
    last_picture_update: 0,
} as UserProfile;

const reaction: Reaction = {
    user_id: 'user-1',
    session_id: 'session-1',
    timestamp: 1,
    displayName: 'Marco Rinaldi',
    emoji: {name: 'smile', unified: '1F604'},
};

const renderTile = (props: Partial<Props> = {}) => {
    const allProps: Props = {
        session,
        profile,
        track: null,
        cameraState: CameraState.Off,
        connectionState: 'good',
        size: 'large',
        ...props,
    };
    const result = render(
        <RawIntlProvider value={intl}>
            <VideoTile {...allProps}/>
        </RawIntlProvider>,
    );
    return {...result, allProps};
};

const startPlaying = (container: HTMLElement) => {
    const video = container.querySelector('video');
    if (video) {
        fireEvent.playing(video);
    }
};

describe('VideoTile', () => {
    let pause: jest.SpyInstance;
    let play: jest.SpyInstance;

    beforeAll(() => {
        MotionGlobalConfig.skipAnimations = true;
    });

    afterAll(() => {
        MotionGlobalConfig.skipAnimations = false;
    });

    beforeEach(() => {
        pause = jest.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => undefined);
        play = jest.spyOn(HTMLMediaElement.prototype, 'play').mockImplementation(() => Promise.resolve());
    });

    afterEach(() => {
        pause.mockRestore();
        play.mockRestore();
    });

    type StateCase = {
        cameraState: CameraState;
        connectionState: ConnectionState;
        hasTrack: boolean;
        expected: VideoTileState;
        videoVisible: boolean;
        avatar: boolean;
        statusText: string | null;
        poorBadge: boolean;
        paused: boolean;
    };

    test.each<[string, StateCase]>([
        ['video on', {cameraState: CameraState.Ready, connectionState: 'good', hasTrack: true, expected: 'video', videoVisible: true, avatar: false, statusText: null, poorBadge: false, paused: false}],
        ['video off', {cameraState: CameraState.Off, connectionState: 'good', hasTrack: false, expected: 'off', videoVisible: false, avatar: true, statusText: null, poorBadge: false, paused: false}],
        ['loading', {cameraState: CameraState.Loading, connectionState: 'good', hasTrack: false, expected: 'loading', videoVisible: false, avatar: true, statusText: 'Connecting…', poorBadge: false, paused: false}],
        ['poor connection', {cameraState: CameraState.Ready, connectionState: 'poor', hasTrack: true, expected: 'poor', videoVisible: true, avatar: false, statusText: null, poorBadge: true, paused: false}],
        ['reconnecting', {cameraState: CameraState.Ready, connectionState: 'reconnecting', hasTrack: true, expected: 'reconnecting', videoVisible: true, avatar: false, statusText: 'Reconnecting…', poorBadge: false, paused: true}],
    ])('renders the %s state', (_, c) => {
        const {container} = renderTile({
            cameraState: c.cameraState,
            connectionState: c.connectionState,
            track: c.hasTrack ? makeTrack() : null,
        });
        startPlaying(container);

        const tile = screen.getByTestId('video-tile');
        expect(tile).toHaveAttribute('data-state', c.expected);
        expect(Boolean(container.querySelector('.VideoTile__video--visible'))).toBe(c.videoVisible);
        expect(Boolean(container.querySelector('.VideoTile__avatar'))).toBe(c.avatar);
        expect(Boolean(container.querySelector('.VideoTile__spinner'))).toBe(c.statusText !== null);
        if (c.statusText) {
            expect(screen.getByText(c.statusText)).toBeInTheDocument();
        }
        expect(Boolean(screen.queryByTestId('video-tile-poor-connection'))).toBe(c.poorBadge);
        expect(pause).toHaveBeenCalledTimes(c.paused ? 1 : 0);
    });

    test('stays loading with the avatar until the video is actually playing', () => {
        const {container} = renderTile({cameraState: CameraState.Ready, track: makeTrack()});

        expect(screen.getByTestId('video-tile')).toHaveAttribute('data-state', 'loading');
        expect(container.querySelector('.VideoTile__avatar')).toBeInTheDocument();
        expect(container.querySelector('video')).toBeInTheDocument();

        startPlaying(container);

        expect(screen.getByTestId('video-tile')).toHaveAttribute('data-state', 'video');
        expect(container.querySelector('.VideoTile__avatar')).not.toBeInTheDocument();
    });

    test('shows the poor connection badge on a tile with the camera off', () => {
        renderTile({connectionState: 'poor'});

        expect(screen.getByTestId('video-tile')).toHaveAttribute('data-state', 'off');
        expect(screen.getByTestId('video-tile-poor-connection')).toBeInTheDocument();
    });

    test('shows a "Poor connection" tooltip on the warning badge', async () => {
        renderTile({connectionState: 'poor'});

        await userEvent.hover(screen.getByTestId('video-tile-poor-connection'));

        expect(await screen.findByText('Poor connection')).toBeInTheDocument();

        await userEvent.unhover(screen.getByTestId('video-tile-poor-connection'));

        await waitFor(() => expect(screen.queryByText('Poor connection')).not.toBeInTheDocument());
    });

    test('names a user without a loaded profile "Unknown user"', () => {
        renderTile({profile: undefined});

        expect(screen.getByRole('img', {name: 'Unknown user: camera off, muted'})).toBeInTheDocument();
        expect(screen.getByAltText('user profile image')).toHaveAttribute('src', '/api/v4/users/user-1/image');
    });

    test('uses the given avatar URL instead of the server picture', () => {
        renderTile({avatarURL: 'blob:avatar'});
        expect(screen.getByAltText('marco profile image')).toHaveAttribute('src', 'blob:avatar');
    });

    test('draws no avatar while an empty avatar URL says the picture is not available yet', () => {
        renderTile({avatarURL: ''});
        expect(screen.queryByAltText('marco profile image')).not.toBeInTheDocument();
        expect(screen.getByRole('img', {name: 'Marco Rinaldi: camera off, muted'})).toBeInTheDocument();
    });

    test('resumes the paused video once the connection recovers', () => {
        const track = makeTrack();
        const {container, rerender, allProps} = renderTile({cameraState: CameraState.Ready, track, connectionState: 'reconnecting'});
        startPlaying(container);
        expect(pause).toHaveBeenCalledTimes(1);

        rerender(
            <RawIntlProvider value={intl}>
                <VideoTile
                    {...allProps}
                    connectionState='good'
                />
            </RawIntlProvider>,
        );

        expect(play).toHaveBeenCalledTimes(1);
        expect(screen.getByTestId('video-tile')).toHaveAttribute('data-state', 'video');
    });

    test.each<ConnectionState>(['poor', 'reconnecting'])('never pauses the self view, even when %s', (connectionState) => {
        const {container} = renderTile({cameraState: CameraState.Ready, track: makeTrack(), connectionState, isSelf: true});
        startPlaying(container);

        expect(screen.getByTestId('video-tile')).toHaveAttribute('data-state', connectionState);
        expect(pause).not.toHaveBeenCalled();
    });

    test.each<[ConnectionState | 'loading', string]>([
        ['loading', 'loading'],
        ['reconnecting', 'reconnecting'],
    ])('a small %s tile shows only the spinner', (state, expected) => {
        const {container} = renderTile({
            size: 'small',
            cameraState: state === 'loading' ? CameraState.Loading : CameraState.Off,
            connectionState: state === 'loading' ? 'good' : state,
        });

        expect(screen.getByTestId('video-tile')).toHaveAttribute('data-state', expected);
        expect(container.querySelector('.VideoTile__spinner')).toBeInTheDocument();
        expect(container.querySelector('.VideoTile__statusText')).not.toBeInTheDocument();
    });

    test.each<[string, Partial<Props>, string]>([
        ['camera off and muted', {}, 'Marco Rinaldi: camera off, muted'],
        ['camera on and unmuted', {cameraState: CameraState.Ready, track: makeTrack(), session: {...session, unmuted: true}}, 'Marco Rinaldi: camera on, unmuted'],
        ['camera connecting', {cameraState: CameraState.Loading}, 'Marco Rinaldi: camera connecting, muted'],
        ['poor connection with a raised hand', {connectionState: 'poor', session: {...session, raised_hand: 1000}}, 'Marco Rinaldi: camera off, poor connection, muted, hand raised'],
        ['reconnecting', {connectionState: 'reconnecting'}, 'Marco Rinaldi: camera off, reconnecting, muted'],
        ['the self-view, which hides the mute state', {isSelf: true, hideMuteState: true}, 'Marco Rinaldi (you): camera off'],
    ])('labels a tile with %s', (_, props, expected) => {
        const {container} = renderTile(props);
        startPlaying(container);

        expect(screen.getByRole('img', {name: expected})).toBeInTheDocument();
    });

    test('shows the name with the mute state', () => {
        renderTile();

        expect(screen.getByText('Marco Rinaldi')).toBeInTheDocument();
        expect(screen.getByTestId('video-tile-muted')).toBeInTheDocument();
    });

    test('hides the mute state for the self-view', () => {
        renderTile({isSelf: true, hideMuteState: true});

        expect(screen.getByText('Marco Rinaldi (you)')).toBeInTheDocument();
        expect(screen.queryByTestId('video-tile-muted')).not.toBeInTheDocument();
        expect(screen.queryByTestId('video-tile-unmuted')).not.toBeInTheDocument();
    });

    test('hides only the name while keeping indicators when hideName is true', () => {
        const {container} = renderTile({
            hideName: true,
            connectionState: 'poor',
            isSpeaking: true,
            session: {...session, unmuted: true, reaction},
        });

        expect(screen.queryByText('Marco Rinaldi')).not.toBeInTheDocument();
        expect(screen.getByTestId('video-tile-unmuted')).toBeInTheDocument();
        expect(screen.getByTestId('video-tile')).toHaveClass('VideoTile--speaking');
        expect(screen.getByText('smile')).toBeInTheDocument();
        expect(screen.getByTestId('video-tile-poor-connection')).toBeInTheDocument();
        expect(container.querySelector('.VideoTile__label')).toBeInTheDocument();
        expect(screen.getByRole('img', {name: 'Marco Rinaldi: camera off, poor connection, unmuted'})).toBeInTheDocument();
    });

    test('shows a screen sharing indicator and includes it in the accessible label', () => {
        renderTile({isSharingScreen: true});

        expect(screen.getByTestId('video-tile-sharing-screen')).toBeInTheDocument();
        expect(screen.getByRole('img', {name: 'Marco Rinaldi: camera off, muted, sharing screen'})).toBeInTheDocument();
    });

    test('hides every label and badge when hideOverlays is true, but keeps the speaking ring', () => {
        const {container} = renderTile({
            isSelf: true,
            isSharingScreen: true,
            hideOverlays: true,
            connectionState: 'poor',
            isSpeaking: true,
            session: {...session, unmuted: true, raised_hand: 1000, reaction},
        });

        expect(container.querySelector('.VideoTile__label')).not.toBeInTheDocument();
        expect(screen.queryByText(/Marco Rinaldi/)).not.toBeInTheDocument();
        expect(screen.queryByTestId('video-tile-muted')).not.toBeInTheDocument();
        expect(screen.queryByTestId('video-tile-unmuted')).not.toBeInTheDocument();
        expect(screen.queryByTestId('video-tile-sharing-screen')).not.toBeInTheDocument();
        expect(screen.getByTestId('video-tile')).toHaveClass('VideoTile--speaking');
        expect(screen.queryByTestId('video-tile-reaction')).not.toBeInTheDocument();
        expect(container.querySelector('.VideoTile__badge')).not.toBeInTheDocument();
        expect(screen.queryByTestId('video-tile-poor-connection')).not.toBeInTheDocument();
        expect(screen.getByRole('img', {name: 'Marco Rinaldi (you): camera off, poor connection'})).toBeInTheDocument();
    });

    test.each([
        ['on', CameraState.Ready],
        ['off', CameraState.Off],
    ])('shows the speaking border with the camera %s', (_, cameraState) => {
        renderTile({cameraState, track: cameraState === CameraState.Ready ? makeTrack() : null, isSpeaking: true, session: {...session, unmuted: true}});

        expect(screen.getByTestId('video-tile')).toHaveClass('VideoTile--speaking');
    });

    test('hides the speaking border while muted', () => {
        renderTile();

        expect(screen.getByTestId('video-tile')).not.toHaveClass('VideoTile--speaking');
    });

    test('orders the label as mic, name, then the screen share icon', () => {
        const {container} = renderTile({isSharingScreen: true, session: {...session, unmuted: true}});

        const parts = Array.from(container.querySelector('.VideoTile__label')?.children ?? []).map((el) => el.getAttribute('data-testid') ?? el.className);
        expect(parts).toEqual(['video-tile-unmuted', 'VideoTile__name', 'video-tile-sharing-screen']);
    });

    test('shows no speaking border while unmuted and quiet', () => {
        renderTile({isSpeaking: false, session: {...session, unmuted: true}});

        expect(screen.getByTestId('video-tile')).not.toHaveClass('VideoTile--speaking');
    });

    test('shows a raised hand in the top-right corner, after the connection badge, beside a reaction', () => {
        const {container} = renderTile({connectionState: 'poor', session: {...session, raised_hand: 1000, reaction}});

        const corner = container.querySelector('.VideoTile__corner');
        expect(Array.from(corner?.children ?? []).map((el) => el.getAttribute('data-testid'))).toEqual(['video-tile-poor-connection', 'video-tile-hand-raised']);
        expect(screen.getByTestId('video-tile-hand-raised')).toHaveAttribute('title', 'Hand raised');
        expect(screen.getByTestId('video-tile-hand-raised').querySelector('svg')).toBeInTheDocument();
        expect(screen.getByTestId('video-tile-reaction')).toHaveTextContent('smile');
    });

    test('keeps the corner empty when nothing needs a badge', () => {
        const {container} = renderTile({session: {...session, reaction}});

        expect(container.querySelector('.VideoTile__corner')).not.toBeInTheDocument();
        expect(screen.getByText('smile')).toBeInTheDocument();
    });

    test('pops a reaction in the middle of the tile, hidden from screen readers', () => {
        renderTile({session: {...session, reaction}});

        const popup = screen.getByTestId('video-tile-reaction');
        expect(popup).toHaveTextContent('smile');
        expect(popup).toHaveAttribute('aria-hidden', 'true');
    });

    test.each([
        ['on the self tile', {isSelf: true}],
        ['when overlays are hidden', {hideOverlays: true}],
    ])('does not pop a reaction %s', (_, props) => {
        renderTile({...props, session: {...session, reaction}});

        expect(screen.queryByTestId('video-tile-reaction')).not.toBeInTheDocument();
    });

    test('replays the pop for a new reaction that arrives while one is showing', () => {
        const {rerender, allProps} = renderTile({session: {...session, reaction}});
        const first = screen.getByTestId('video-tile-reaction');

        rerender(
            <RawIntlProvider value={intl}>
                <VideoTile
                    {...allProps}
                    session={{...session, reaction: {...reaction, timestamp: 2}}}
                />
            </RawIntlProvider>,
        );

        expect(screen.getByTestId('video-tile-reaction')).not.toBe(first);
    });

    describe('turning the camera off and on again', () => {
        const withCamera = (allProps: Props, cameraState: CameraState, track: VideoTrack | null) => (
            <RawIntlProvider value={intl}>
                <VideoTile
                    {...allProps}
                    cameraState={cameraState}
                    track={track}
                />
            </RawIntlProvider>
        );

        test('swaps the video for the avatar when the camera turns off', () => {
            const track = makeTrack();
            const {container, rerender, allProps} = renderTile({cameraState: CameraState.Ready, track});
            startPlaying(container);

            rerender(withCamera(allProps, CameraState.Off, null));

            expect(container.querySelector('.VideoTile__video')).not.toBeInTheDocument();
            expect(container.querySelector('.VideoTile__avatar')).toBeInTheDocument();
        });

        test('fades the same track in again once it plays, rather than showing it at once', () => {
            const track = makeTrack();
            const {container, rerender, allProps} = renderTile({cameraState: CameraState.Ready, track});
            startPlaying(container);
            rerender(withCamera(allProps, CameraState.Off, null));

            rerender(withCamera(allProps, CameraState.Ready, track));

            expect(container.querySelector('.VideoTile__video')).not.toHaveClass('VideoTile__video--visible');
            expect(container.querySelector('.VideoTile__avatar')).toBeInTheDocument();

            startPlaying(container);

            expect(container.querySelector('.VideoTile__video')).toHaveClass('VideoTile__video--visible');
            expect(container.querySelector('.VideoTile__avatar')).not.toBeInTheDocument();
        });
    });

    test('pops the reaction on the tile for 5 seconds, and again for a new reaction', () => {
        expect(TILE_REACTION_MS).toBe(5000);
        jest.useFakeTimers();
        try {
            const {rerender, allProps} = renderTile({session: {...session, reaction}});

            act(() => {
                jest.advanceTimersByTime(TILE_REACTION_MS - 1);
            });
            expect(screen.getByText('smile')).toBeInTheDocument();

            act(() => {
                jest.advanceTimersByTime(1);
            });
            expect(screen.queryByText('smile')).not.toBeInTheDocument();

            rerender(
                <RawIntlProvider value={intl}>
                    <VideoTile
                        {...allProps}
                        session={{...session, reaction: {...reaction, timestamp: 2}}}
                    />
                </RawIntlProvider>,
            );
            expect(screen.getByText('smile')).toBeInTheDocument();
        } finally {
            jest.useRealTimers();
        }
    });

    test.each([true, false])('mirrors the video when isMirrored is %s', (isMirrored) => {
        const {container} = renderTile({cameraState: CameraState.Ready, track: makeTrack(), isMirrored});

        expect(Boolean(container.querySelector('.VideoTile__video--mirrored'))).toBe(isMirrored);
    });

    test('attaches the camera track to the video element', () => {
        const track = makeTrack();
        const {container} = renderTile({cameraState: CameraState.Ready, track});

        expect(track.attach).toHaveBeenCalledWith(container.querySelector('video'));
    });

    describe('fitting the video to the tile', () => {
        const originalResizeObserver = window.ResizeObserver;
        let tileSize = {width: 0, height: 0};
        let resizeCallbacks: Array<() => void> = [];

        const resizeTile = (width: number, height: number) => {
            tileSize = {width, height};
            act(() => resizeCallbacks.forEach((callback) => callback()));
        };

        const sendFrames = (container: HTMLElement, width: number, height: number) => {
            const video = container.querySelector('video') as HTMLVideoElement;
            Object.defineProperty(video, 'videoWidth', {value: width, configurable: true});
            Object.defineProperty(video, 'videoHeight', {value: height, configurable: true});
            fireEvent(video, new Event('resize'));
        };

        const isContained = (container: HTMLElement) => container.querySelector('.VideoTile')?.classList.contains('VideoTile--fitContain');

        beforeEach(() => {
            tileSize = {width: 1280, height: 720};
            resizeCallbacks = [];
            jest.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockImplementation(() => tileSize.width);
            jest.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockImplementation(() => tileSize.height);
            window.ResizeObserver = class {
                constructor(callback: () => void) {
                    resizeCallbacks.push(callback);
                }
                observe = jest.fn();
                disconnect = jest.fn();
            } as unknown as typeof ResizeObserver;
        });

        afterEach(() => {
            window.ResizeObserver = originalResizeObserver;
        });

        test('fills a stage tile with a landscape camera', () => {
            const {container} = renderTile({size: 'stage', cameraState: CameraState.Ready, track: makeTrack()});

            sendFrames(container, 1280, 720);

            expect(isContained(container)).toBe(false);
        });

        test('shows the whole frame of a portrait camera on a stage tile', () => {
            const {container} = renderTile({size: 'stage', cameraState: CameraState.Ready, track: makeTrack()});

            sendFrames(container, 720, 1280);

            expect(isContained(container)).toBe(true);
        });

        test('switches to the whole frame when the tile becomes too narrow for the camera', () => {
            const {container} = renderTile({size: 'stage', cameraState: CameraState.Ready, track: makeTrack()});
            sendFrames(container, 1280, 720);
            expect(isContained(container)).toBe(false);

            resizeTile(400, 720);

            expect(isContained(container)).toBe(true);
        });

        test('shows the whole frame until the stage tile has a size', () => {
            tileSize = {width: 0, height: 0};
            const {container} = renderTile({size: 'stage', cameraState: CameraState.Ready, track: makeTrack()});
            sendFrames(container, 1280, 720);
            expect(isContained(container)).toBe(true);

            resizeTile(1280, 720);

            expect(isContained(container)).toBe(false);
        });

        test('follows the tile as it is measured again, at the same or a new size', () => {
            const {container} = renderTile({size: 'stage', cameraState: CameraState.Ready, track: makeTrack()});
            sendFrames(container, 1280, 720);

            resizeTile(1280, 720);
            expect(isContained(container)).toBe(false);

            resizeTile(1280, 2000);
            expect(isContained(container)).toBe(true);
        });

        test('measures the stage tile once in a browser without ResizeObserver', () => {
            window.ResizeObserver = undefined as unknown as typeof ResizeObserver;
            const {container} = renderTile({size: 'stage', cameraState: CameraState.Ready, track: makeTrack()});

            sendFrames(container, 1280, 720);

            expect(isContained(container)).toBe(false);
        });

        test('follows the camera as its frame size changes', () => {
            const {container} = renderTile({size: 'stage', cameraState: CameraState.Ready, track: makeTrack()});

            sendFrames(container, 1280, 720);
            sendFrames(container, 1280, 720);
            sendFrames(container, 1280, 960);
            expect(isContained(container)).toBe(false);

            sendFrames(container, 720, 1280);
            expect(isContained(container)).toBe(true);
        });

        test.each<Props['size']>(['large', 'small'])('always fills a %s tile, even with a portrait camera', (size) => {
            const {container} = renderTile({size, cameraState: CameraState.Ready, track: makeTrack()});

            sendFrames(container, 720, 1280);

            expect(isContained(container)).toBe(false);
        });
    });

    test('shows the host badge for the host', () => {
        const {unmount} = renderTile({isHost: true});
        expect(screen.getByTestId('host-badge')).toBeInTheDocument();
        unmount();

        renderTile();
        expect(screen.queryByTestId('host-badge')).not.toBeInTheDocument();
    });
});
