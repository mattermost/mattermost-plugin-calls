// Copyright (c) 2020-present Mattermost, Inc. All Rights Reserved.
// See LICENSE.txt for license information.

import {act, render, screen} from '@testing-library/react';
import type {ScreenShareTrack} from 'plugin/clients/call/types';
import {ParticipantsGrid} from 'plugin/components/expanded_view/participants_grid';
import ScreenSharePlayer from 'plugin/components/screen_share_player';
import ConnectedVideoTile from 'plugin/components/video_tile';
import {pluginId} from 'plugin/manifest';
import {initialRootState} from 'plugin/reducers';
import {FakeCallClient, installFakeCallClient} from 'plugin/test_utils/fake_call_client';
import React from 'react';
import {createIntl, RawIntlProvider} from 'react-intl';
import {Provider} from 'react-redux';
import {AnyAction, createStore} from 'redux';
import {storeKey} from 'src/recording/action_types';

import RecordingView from './index';

jest.mock('plugin/components/video_tile', () => ({
    __esModule: true,
    default: jest.fn(() => null),
}));

jest.mock('plugin/components/expanded_view/participants_grid', () => ({
    ParticipantsGrid: jest.fn(() => null),
}));

jest.mock('plugin/components/screen_share_player', () => ({
    __esModule: true,
    default: jest.fn(() => null),
}));

jest.mock('src/components/reaction_stream/reaction_stream', () => ({
    ReactionStream: () => null,
}));

jest.mock('src/components/timestamp', () => ({
    __esModule: true,
    default: () => null,
}));

const mockedVideoTile = ConnectedVideoTile as jest.MockedFunction<typeof ConnectedVideoTile>;
const mockedGrid = ParticipantsGrid as jest.MockedFunction<typeof ParticipantsGrid>;
const mockedSharePlayer = ScreenSharePlayer as jest.MockedFunction<typeof ScreenSharePlayer>;

const CHANNEL_ID = 'channel-id';

type StateOptions = {
    cameraOn?: string[];
    sharing?: string;
    unmuted?: string[];
    speaking?: string[];
    featured?: string;
    profileImages?: Record<string, string>;
};

const buildState = ({cameraOn = [], sharing, unmuted = ['s1'], speaking = [], featured, profileImages = {u1: 'blob:u1', u2: 'blob:u2'}}: StateOptions = {}) => ({
    [`plugins-${pluginId}`]: {
        ...initialRootState,
        sessions: {
            [CHANNEL_ID]: {
                s1: {session_id: 's1', user_id: 'u1', unmuted: unmuted.includes('s1'), raised_hand: 0},
                s2: {session_id: 's2', user_id: 'u2', unmuted: unmuted.includes('s2'), raised_hand: 0},
            },
        },
        cameraOnIDs: {[CHANNEL_ID]: Object.fromEntries(cameraOn.map((id) => [id, true]))},
        screenSharingIDs: sharing ? {[CHANNEL_ID]: sharing} : {},
        speakingIDs: {[CHANNEL_ID]: Object.fromEntries(speaking.map((id) => [id, true]))},
        featuredSpeaker: featured ? {[CHANNEL_ID]: featured} : {},
    },
    [storeKey]: {
        callProfileImages: {
            [CHANNEL_ID]: profileImages,
        },
    },
    entities: {
        users: {
            profiles: {
                u1: {id: 'u1', username: 'alice'},
                u2: {id: 'u2', username: 'bob'},
            },
        },
    },
});

const intl = createIntl({locale: 'en', defaultLocale: 'en', onError: () => undefined});

type TestState = ReturnType<typeof buildState>;

const REPLACE_STATE = 'test/replace_state';

const renderView = (options?: StateOptions) => {
    const store = createStore((s: TestState = buildState(options), action: AnyAction) => (action.type === REPLACE_STATE ? action.state : s));
    const result = render(
        <Provider store={store}>
            <RawIntlProvider value={intl}>
                <RecordingView/>
            </RawIntlProvider>
        </Provider>,
    );
    const replaceState = (next: StateOptions) => act(() => {
        store.dispatch({type: REPLACE_STATE, state: buildState(next)});
    });
    return {...result, replaceState};
};

const layoutOf = (container: HTMLElement) => container.querySelector('#calls-recording-view')?.getAttribute('data-layout');

const tileProps = () => mockedVideoTile.mock.calls.map(([props]) => props);

describe('RecordingView', () => {
    let client: FakeCallClient;
    const originalCallsClient = window.callsClient;

    beforeEach(() => {
        client = installFakeCallClient();
        client.channelID = CHANNEL_ID;
        mockedVideoTile.mockClear();
        mockedGrid.mockClear();
        mockedSharePlayer.mockClear();
    });

    afterEach(() => {
        window.callsClient = originalCallsClient;
    });

    // The banner sits in the header, which only shows during a screen share.
    // The banner sits in the header, which only shows during a screen share.
    describe('the speaking banner', () => {
        const banner = () => document.querySelector('.RecordingView__speaking');

        test('names the featured speaker while they are speaking, even when someone who joined earlier speaks too', () => {
            renderView({sharing: 's1', unmuted: ['s1', 's2'], speaking: ['s1', 's2'], featured: 's2'});

            expect(banner()?.textContent).toBe('bob is talking…');
        });

        test('shows nothing while nobody is speaking', () => {
            renderView({sharing: 's1', unmuted: ['s1', 's2'], featured: 's2'});

            expect(banner()).toBeNull();
        });

        test('goes once the featured speaker stops speaking', () => {
            const {replaceState} = renderView({sharing: 's1', unmuted: ['s1', 's2'], speaking: ['s2'], featured: 's2'});

            replaceState({sharing: 's1', unmuted: ['s1', 's2'], featured: 's2'});

            expect(banner()).toBeNull();
        });
    });

    test('renders nothing without a call client', () => {
        delete window.callsClient;

        const {container} = renderView();

        expect(container.innerHTML).toBe('');
    });

    test('keeps the avatar grid when no camera is on', () => {
        const {container} = renderView();

        expect(layoutOf(container)).toBe('avatars');
        expect(mockedGrid).toHaveBeenCalled();
        expect(mockedGrid.mock.calls[0][0].profileImages).toEqual({u1: 'blob:u1', u2: 'blob:u2'});
        expect(mockedVideoTile).not.toHaveBeenCalled();
        expect(mockedSharePlayer).not.toHaveBeenCalled();
    });

    test('keeps the full-screen share when no camera is on', () => {
        const track = {} as ScreenShareTrack;
        client.setScreenShare({sessionID: 's2', userID: 'u2', isLocal: false, track});

        const {container} = renderView({sharing: 's2'});

        expect(layoutOf(container)).toBe('share');
        expect(mockedSharePlayer.mock.calls[0][0].track).toBe(track);
        expect(screen.getByText('You\'re viewing bob\'s screen')).toBeTruthy();
        expect(mockedGrid).not.toHaveBeenCalled();
        expect(mockedVideoTile).not.toHaveBeenCalled();
    });

    test('shows a tile for everyone, cameras on or off, once one camera is on', () => {
        const {container} = renderView({cameraOn: ['s1']});

        expect(layoutOf(container)).toBe('cameras');
        expect(container.querySelector('.RecordingView__cameraGrid')).not.toBeNull();
        expect(tileProps()).toEqual([
            {sessionID: 's1', size: 'large', avatarURL: 'blob:u1'},
            {sessionID: 's2', size: 'large', avatarURL: 'blob:u2'},
        ]);
        expect(mockedGrid).not.toHaveBeenCalled();
        expect(mockedSharePlayer).not.toHaveBeenCalled();
    });

    test('puts the people beside the share when a camera is on', () => {
        client.setScreenShare({sessionID: 's2', userID: 'u2', isLocal: false, track: {} as ScreenShareTrack});

        const {container} = renderView({cameraOn: ['s1'], sharing: 's2'});

        expect(layoutOf(container)).toBe('share-cameras');
        expect(mockedSharePlayer).toHaveBeenCalled();
        expect(container.querySelector('.RecordingView__cameraStrip')).not.toBeNull();

        // The presenter sorts first.
        expect(tileProps()).toEqual([
            {sessionID: 's2', size: 'small', avatarURL: 'blob:u2'},
            {sessionID: 's1', size: 'small', avatarURL: 'blob:u1'},
        ]);
    });

    test('returns to the previous layout when the share stops', () => {
        const track = {} as ScreenShareTrack;
        client.setScreenShare({sessionID: 's2', userID: 'u2', isLocal: false, track});
        const {container, replaceState} = renderView({sharing: 's2'});
        expect(layoutOf(container)).toBe('share');

        act(() => client.setScreenShare(null));
        replaceState({});

        expect(layoutOf(container)).toBe('avatars');
        expect(mockedGrid).toHaveBeenCalled();
    });

    test('switches to camera tiles when a camera turns on mid-call', () => {
        const {container, replaceState} = renderView();
        expect(layoutOf(container)).toBe('avatars');

        replaceState({cameraOn: ['s2']});

        expect(layoutOf(container)).toBe('cameras');
        expect(tileProps().map((props) => props.sessionID)).toEqual(['s1', 's2']);
    });

    test('keeps camera tiles in place when people mute and unmute', () => {
        const {replaceState} = renderView({cameraOn: ['s1'], unmuted: ['s1']});
        expect(tileProps().map((props) => props.sessionID)).toEqual(['s1', 's2']);

        mockedVideoTile.mockClear();
        replaceState({cameraOn: ['s1'], unmuted: ['s2']});

        expect(tileProps().map((props) => props.sessionID)).toEqual(['s1', 's2']);
    });

    test('passes an empty avatar URL until the recorder has loaded the picture', () => {
        renderView({cameraOn: ['s1'], profileImages: {u1: 'blob:u1'}});

        expect(tileProps()).toEqual([
            {sessionID: 's1', size: 'large', avatarURL: 'blob:u1'},
            {sessionID: 's2', size: 'large', avatarURL: ''},
        ]);
    });
});
