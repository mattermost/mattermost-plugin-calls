// Copyright (c) 2020-present Mattermost, Inc. All Rights Reserved.
// See LICENSE.txt for license information.

import {act, fireEvent, render, screen} from '@testing-library/react';
import type {VideoTrack} from 'livekit-client';
import {MotionGlobalConfig} from 'motion/react';
import React from 'react';
import {IntlProvider} from 'react-intl';
import {Provider} from 'react-redux';
import {CALL_EVENT} from 'src/clients/call/constants';
import {FakeCallClient, installFakeCallClient} from 'src/test_utils/fake_call_client';
import {mockStore} from 'src/testUtils';

import {FEATURED_SWITCH_DELAY_MS} from './group_stage_order';
import GroupVideoStage from './group_video_stage';
import type {CallView} from './stage_layout';

jest.mock('src/components/video_tile', () => ({
    __esModule: true,
    default: ({sessionID, size, isSelf, isHost}: {sessionID: string; size: string; isSelf?: boolean; isHost?: boolean}) => (
        <div
            data-testid='video-tile'
            data-session-id={sessionID}
            data-size={size}
            data-is-self={String(Boolean(isSelf))}
            data-is-host={String(Boolean(isHost))}
        />
    ),
}));

jest.mock('./tile_host_menu', () => ({
    __esModule: true,
    default: ({children}: {children: React.ReactNode}) => <>{children}</>,
}));

const sessionIDs = (count: number) => Array.from({length: count}, (_, i) => (i === 0 ? 'me' : `p${i}`));

const storeWith = (ids: string[], speaking: string[] = []) => mockStore({
    entities: {users: {currentUserId: 'user-me', profiles: {}}},
    'plugins-com.mattermost.calls': {
        callsConfig: {HostControlsAllowed: true},
        speakingIDs: {'channel-id': Object.fromEntries(speaking.map((id) => [id, true]))},
        sessions: {'channel-id': Object.fromEntries(ids.map((id) => [id, {
            session_id: id,
            user_id: `user-${id}`,
            unmuted: speaking.includes(id),
            raised_hand: 0,
        }]))},
    },
});

describe('GroupVideoStage', () => {
    let client: FakeCallClient;

    const stage = (ids: string[], view: CallView, speaking: string[] = []) => (
        <Provider store={storeWith(ids, speaking)}>
            <IntlProvider locale='en'>
                <GroupVideoStage
                    selfSessionID='me'
                    sessionIDs={ids}
                    view={view}
                    callID='channel-id'
                    callHostID='user-p1'
                    onParticipantRemove={jest.fn()}
                />
            </IntlProvider>
        </Provider>
    );

    const tiles = () => screen.queryAllByTestId('calls-group-stage-tile');
    const featured = () => tiles().filter((tile) => tile.dataset.featured === 'true').map((tile) => tile.dataset.sessionId);

    beforeAll(() => {
        MotionGlobalConfig.skipAnimations = true;
    });

    afterAll(() => {
        MotionGlobalConfig.skipAnimations = false;
    });

    beforeEach(() => {
        client = installFakeCallClient();
        jest.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(1280);
        jest.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(720);
    });

    afterEach(() => {
        jest.restoreAllMocks();
        window.callsClient = undefined;
    });

    test('shows everyone in the grid, me first, marking me and the host', () => {
        render(stage(sessionIDs(4), 'grid'));

        expect(screen.getByTestId('calls-group-video-stage')).toBeInTheDocument();
        expect(tiles().map((tile) => tile.dataset.sessionId)).toEqual(['me', 'p1', 'p2', 'p3']);
        expect(featured()).toEqual([]);

        const videoTiles = screen.getAllByTestId('video-tile');
        expect(videoTiles.map((tile) => [tile.dataset.sessionId, tile.dataset.isSelf, tile.dataset.isHost, tile.dataset.size])).toEqual([
            ['me', 'true', 'false', 'large'],
            ['p1', 'false', 'true', 'large'],
            ['p2', 'false', 'false', 'large'],
            ['p3', 'false', 'false', 'large'],
        ]);
    });

    test('features whoever speaks in Speaker view and keeps them through silence', () => {
        const ids = sessionIDs(4);
        const {rerender} = render(stage(ids, 'speaker', ['p2']));

        expect(featured()).toEqual(['p2']);
        expect(screen.getAllByTestId('video-tile').filter((tile) => tile.dataset.size === 'stage').map((tile) => tile.dataset.sessionId)).toEqual(['p2']);

        rerender(stage(ids, 'speaker'));

        expect(featured()).toEqual(['p2']);
    });

    test('pages a grid of 10, 9 at a time', () => {
        render(stage(sessionIDs(10), 'grid'));

        expect(tiles()).toHaveLength(9);
        fireEvent.click(screen.getByRole('button', {name: 'Next participants'}));

        expect(tiles().map((tile) => tile.dataset.sessionId)).toEqual(['p9']);
    });

    test('a screen share takes the main area and nobody is featured', () => {
        render(stage(sessionIDs(4), 'speaker', ['p2']));

        act(() => client.setScreenShare({sessionID: 'p1', userID: 'user-p1', isLocal: false, track: {attach: jest.fn(), detach: jest.fn()} as unknown as VideoTrack}));

        expect(screen.getByTestId('calls-dm-video-stage-share')).toBeInTheDocument();
        expect(featured()).toEqual([]);
    });

    test('goes back to the first page when the view changes, so I can see myself', () => {
        const ids = sessionIDs(10);
        const {rerender} = render(stage(ids, 'grid'));
        fireEvent.click(screen.getByRole('button', {name: 'Next participants'}));
        expect(tiles().map((tile) => tile.dataset.sessionId)).toEqual(['p9']);

        rerender(stage(ids, 'speaker'));

        expect(tiles().map((tile) => tile.dataset.sessionId)).toContain('me');
    });

    describe('following the loudest speaker', () => {
        beforeEach(() => {
            jest.useFakeTimers();
        });

        afterEach(() => {
            jest.useRealTimers();
        });

        // LiveKit lists speakers loudest first.
        const speakers = (...loudestFirst: string[]) => act(() => {
            client.emit(CALL_EVENT.USERS_VOICE_ACTIVITY_CHANGED, loudestFirst, loudestFirst.map((id) => `user-${id}`));
        });
        const wait = (ms: number) => act(() => {
            jest.advanceTimersByTime(ms);
        });

        test('moves the big tile to the loudest speaker once they have been loudest for a moment', () => {
            render(stage(sessionIDs(4), 'speaker'));
            expect(featured()).toEqual(['p1']);

            // Everyone hears the same voice when they share a room, but one of them is loudest.
            speakers('p3', 'p1', 'p2');
            wait(FEATURED_SWITCH_DELAY_MS - 1);
            expect(featured()).toEqual(['p1']);

            wait(1);
            expect(featured()).toEqual(['p3']);
        });

        test('skips me when I am the loudest', () => {
            render(stage(sessionIDs(4), 'speaker-side'));

            speakers('me', 'p2');
            wait(FEATURED_SWITCH_DELAY_MS);

            expect(featured()).toEqual(['p2']);
        });

        test('does not flicker to someone who was loudest only briefly', () => {
            render(stage(sessionIDs(4), 'speaker'));

            speakers('p3');
            wait(FEATURED_SWITCH_DELAY_MS / 2);
            speakers('p2');
            wait(FEATURED_SWITCH_DELAY_MS / 2);
            expect(featured()).toEqual(['p1']);

            wait(FEATURED_SWITCH_DELAY_MS / 2);
            expect(featured()).toEqual(['p2']);
        });

        test('keeps the last speaker through silence', () => {
            render(stage(sessionIDs(4), 'speaker'));
            speakers('p3');
            wait(FEATURED_SWITCH_DELAY_MS);

            speakers();
            wait(FEATURED_SWITCH_DELAY_MS * 3);

            expect(featured()).toEqual(['p3']);
        });
    });
});

