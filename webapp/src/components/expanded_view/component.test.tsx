// Copyright (c) 2020-present Mattermost, Inc. All Rights Reserved.
// See LICENSE.txt for license information.

import HandRightIcon from '@mattermost/compass-icons/components/hand-right';
import HandRightOutlineIcon from '@mattermost/compass-icons/components/hand-right-outline';
import {AnimatePresence} from 'motion/react';
import React from 'react';
import {createIntl} from 'react-intl';
import {CallStoreSyncOptions, syncCallClientToStore} from 'src/call_store_sync';
import {CALL_EVENT} from 'src/clients/call/constants';
import {CameraError, CameraState, type DeviceStatus} from 'src/clients/call/types';
import {AudioInputPermissionsErr} from 'src/components/error_modal/error_messages';
import ScreenSharePlayer from 'src/components/screen_share_player';
import {CallAlertConfigs} from 'src/constants';
import {userCameraChanged} from 'src/state/camera_on_ids/actions';
import {CONNECTION_NOTICE_REARM_WAIT} from 'src/state/connection_quality/own_connection_notice';
import {FakeCallClient, installFakeCallClient} from 'src/test_utils/fake_call_client';
import {CallAlertStatesDefault, CallAlertType} from 'src/types/types';
import {getScreenStream} from 'src/utils';

import CallHeader from './call_header';
import {CallSettingsButton} from './call_settings';
import {chatDrawerCloseMotion} from './chat_drawer_motion';
import DMVideoStage from './dm_video_stage';
import GroupVideoStage from './group_video_stage';
import CallNoticeStack from './notice_stack/call_notice_stack';
import {ParticipantsGrid} from './participants_grid';
import {ReactionButton} from './reaction_button';
import ReactionRiseMotion from './reaction_rise_motion';

// media-chrome ships ESM that jest doesn't transform; the helper under test doesn't use it.
jest.mock('src/utils', () => ({
    ...jest.requireActual('src/utils'),
    getScreenStream: jest.fn(),
}));

jest.mock('./chat_drawer_motion', () => ({
    ...jest.requireActual('./chat_drawer_motion'),
    chatDrawerCloseMotion: jest.fn(),
}));

jest.mock('media-chrome/dist/react', () => ({
    MediaControlBar: 'div',
    MediaController: 'div',
    MediaFullscreenButton: 'div',
}));

// The component reads window.ProductApi at module scope for its contextType, so the global has
// to exist before it is required.
window.ProductApi = {
    WebSocketProvider: React.createContext(null),
} as unknown as typeof window.ProductApi;

// eslint-disable-next-line @typescript-eslint/no-var-requires
const {default: ExpandedView, isActiveElementInteractable} = require('./component');

describe('ExpandedView call client events', () => {
    // Mounting the full view needs most of the app; componentDidMount alone wires the call client.
    const mountView = (callStateFetch: Promise<unknown> = Promise.resolve()) => {
        const callsClient = installFakeCallClient();
        const dispatch = jest.fn();
        const props = {
            theme: {type: 'Denim', sidebarBg: '#1e325c'},
            history: {},
            fetchCallState: jest.fn().mockReturnValue(callStateFetch),
            syncCallClientToStore: (client: Parameters<typeof syncCallClientToStore>[0], options: CallStoreSyncOptions) => syncCallClientToStore(client, {dispatch, getState: () => ({}) as never}, options),
        };
        const view = new ExpandedView(props);
        view.setState = jest.fn();
        view.componentDidMount();
        return {view, dispatch, callsClient};
    };

    afterEach(() => {
        window.callsClient = undefined;
    });

    test.each([CameraState.Off, CameraState.Loading, CameraState.Ready])('forwards the %s camera state for the call channel', (cameraState) => {
        const {view, dispatch, callsClient} = mountView();

        callsClient.emit(CALL_EVENT.CAMERA_CHANGED, 'session-id', 'user-id', cameraState);

        expect(dispatch).toHaveBeenCalledWith(userCameraChanged('channel-id', 'session-id', 'user-id', cameraState));
        view.componentWillUnmount();
    });

    test('stops forwarding camera changes once unmounted', () => {
        const {view, dispatch, callsClient} = mountView();

        view.componentWillUnmount();
        callsClient.emit(CALL_EVENT.CAMERA_CHANGED, 'session-id', 'user-id', CameraState.Ready);

        expect(dispatch).not.toHaveBeenCalled();
    });

    // Closing a popped-out window runs no unmount, and the client lives on in the opener.
    test('lets go of every call client listener when its window closes', () => {
        const {view, callsClient} = mountView();
        expect(callsClient.listenerCount(CALL_EVENT.SCREEN_SHARING_CHANGED)).toBeGreaterThan(0);

        window.dispatchEvent(new Event('pagehide'));

        expect(callsClient.eventNames().filter((event) => callsClient.listenerCount(event) > 0)).toEqual([]);
        view.componentWillUnmount();
    });

    test('follows the client\'s mic status', () => {
        const {view, callsClient} = mountView();

        callsClient.setMicStatus('blocked');

        expect(view.setState).toHaveBeenCalledWith({micStatus: 'blocked'});
        view.componentWillUnmount();
    });

    test.each([
        [CameraError.PermissionDenied, 'cameraPermissionDenied'],
        [CameraError.NotFound, 'cameraNotFound'],
        [CameraError.DeviceInUse, 'cameraInUse'],
        [CameraError.Disconnected, 'cameraDisconnected'],
        [CameraError.SwitchedBySystem, 'cameraSwitchedBySystem'],
        [CameraError.SavedCameraNotConnected, 'cameraSavedNotConnected'],
        [CameraError.Other, 'cameraFailed'],
    ])('shows only the %s camera alert for a camera error', (error, alertID) => {
        const {view, callsClient} = mountView();
        (view.setState as jest.Mock).mockClear();

        callsClient.emit(CALL_EVENT.CAMERA_ERROR, error);

        const update = (view.setState as jest.Mock).mock.calls[0][0];
        const {alerts} = update({alerts: {...CallAlertStatesDefault, cameraFailed: {active: true, show: true}}});
        const shown = Object.entries(alerts as Record<string, {show: boolean}>).filter(([, state]) => state.show).map(([id]) => id);
        expect(shown).toEqual([alertID]);
        view.componentWillUnmount();
    });

    // React 18 batches updates from call client events: this.state keeps its old value until the queue is flushed.
    const batchStateUpdates = (view: InstanceType<typeof ExpandedView>) => {
        const queue: unknown[] = [];
        view.setState = jest.fn((update: unknown) => {
            queue.push(update);
        });
        return () => {
            view.state = queue.splice(0).reduce((state: typeof view.state, update) => ({
                ...state,
                ...(typeof update === 'function' ? update(state, view.props) : update),
            }), view.state);
        };
    };

    const shownAlerts = (view: InstanceType<typeof ExpandedView>) => Object.entries(view.state.alerts as Record<string, {show: boolean}>)
        .filter(([, state]) => state.show)
        .map(([id]) => id);

    test('keeps the fallback alerts when the device list arrives in the same update', () => {
        const {view, callsClient} = mountView();
        const flush = batchStateUpdates(view);

        callsClient.emit(CALL_EVENT.DEVICE_FALLBACK, {kind: 'audioinput', label: 'Laptop mic'});
        callsClient.emit(CALL_EVENT.DEVICE_FALLBACK, {kind: 'audiooutput', label: 'Laptop speakers'});
        callsClient.setAudioDevices({
            inputs: [{deviceId: 'mic', kind: 'audioinput', label: 'Laptop mic'} as MediaDeviceInfo],
            outputs: [{deviceId: 'speakers', kind: 'audiooutput', label: 'Laptop speakers'} as MediaDeviceInfo],
        });
        flush();

        expect(shownAlerts(view)).toEqual(['audioInputDeviceFallback', 'audioOutputDeviceFallback']);
        view.componentWillUnmount();
    });

    test.each([
        ['audioinput', 'audioInputDeviceFallback', 'The audio input device has changed to '],
        ['audiooutput', 'audioOutputDeviceFallback', 'The audio output device has changed to '],
    ] as const)('a %s fallback names the new device in italics', (kind, alertID, prefix) => {
        const {view, callsClient} = mountView();
        const flush = batchStateUpdates(view);

        callsClient.emit(CALL_EVENT.DEVICE_FALLBACK, {kind, label: 'Laptop device'});
        flush();

        const message = createIntl({locale: 'en', messages: {}}).formatMessage(CallAlertConfigs[alertID].bannerText, view.state.alerts[alertID].args);
        expect(message).toEqual([prefix, expect.objectContaining({type: 'i', props: {children: ['Laptop device']}}), '.']);
        view.componentWillUnmount();
    });

    test('a denied microphone shows its alert until audio starts', () => {
        const {view, callsClient} = mountView();
        const flush = batchStateUpdates(view);

        callsClient.emit(CALL_EVENT.ERROR, new Error(AudioInputPermissionsErr.message));
        flush();
        expect(shownAlerts(view)).toContain('missingAudioInputPermissions');

        callsClient.emit(CALL_EVENT.INIT_AUDIO);
        flush();
        expect(shownAlerts(view)).not.toContain('missingAudioInputPermissions');
        view.componentWillUnmount();
    });

    test('an unrelated client error shows no microphone alert', () => {
        const {view, callsClient} = mountView();
        const flush = batchStateUpdates(view);

        callsClient.emit(CALL_EVENT.ERROR, new Error('something else'));
        flush();

        expect(shownAlerts(view)).not.toContain('missingAudioInputPermissions');
        view.componentWillUnmount();
    });

    test('opening the window without a microphone shows the missing microphone alert', () => {
        installFakeCallClient();
        const view = new ExpandedView({
            theme: {type: 'Denim', sidebarBg: '#1e325c'},
            history: {},
            fetchCallState: jest.fn().mockReturnValue(Promise.resolve()),
            syncCallClientToStore: jest.fn(() => () => {}),
        });
        const flush = batchStateUpdates(view);

        view.componentDidMount();
        flush();

        expect(shownAlerts(view)).toContain('missingAudioInput');
        view.componentWillUnmount();
    });

    test.each([
        ['a denied or cancelled capture', 'permission-denied'],
        ['a failed capture', 'capture-error'],
    ] as const)('sharing from the window: %s shows the warning', async (_, err) => {
        const callsClient = installFakeCallClient();
        callsClient.shareScreen.mockResolvedValueOnce([null, err]);
        const view = new ExpandedView({theme: {type: 'Denim', sidebarBg: '#1e325c'}, history: {}});
        view.setMissingScreenPermissions = jest.fn();

        await view.doShareScreen();

        expect(view.setMissingScreenPermissions).toHaveBeenCalledWith(true, true);
    });

    test('dismissing the screen sharing warning clears the share button\'s badge in both windows', () => {
        const view = new ExpandedView({theme: {type: 'Denim', sidebarBg: '#1e325c'}, history: {}});
        view.setMissingScreenPermissions = jest.fn();

        view.dismissAlert('missingScreenPermissions');

        expect(view.setMissingScreenPermissions).toHaveBeenCalledWith(false, true);
    });

    test('sharing from the window without a call client shows the warning', async () => {
        const view = new ExpandedView({theme: {type: 'Denim', sidebarBg: '#1e325c'}, history: {}});
        view.setMissingScreenPermissions = jest.fn();

        await view.doShareScreen();

        expect(view.setMissingScreenPermissions).toHaveBeenCalledWith(true, true);
    });

    describe('sharing from the popped-out window', () => {
        const stream = {getVideoTracks: () => [{id: 'screen-track'}]} as unknown as MediaStream;

        const shareFromPopout = async (capture: MediaStream | null, published = true) => {
            const callsClient = installFakeCallClient() as FakeCallClient & {shareScreenWithStream: jest.Mock};
            callsClient.shareScreenWithStream = jest.fn().mockResolvedValue(published);
            jest.mocked(getScreenStream).mockResolvedValueOnce(capture);
            const view = new ExpandedView({theme: {type: 'Denim', sidebarBg: '#1e325c'}, history: {}});
            view.setMissingScreenPermissions = jest.fn();
            window.opener = {} as Window;
            try {
                await view.doShareScreen();
            } finally {
                window.opener = null;
            }
            return {view, callsClient};
        };

        afterEach(() => {
            window.screenSharingTrackId = '';
        });

        test('a capture with no stream, including a closed picker, shows the warning', async () => {
            const {view, callsClient} = await shareFromPopout(null);

            expect(view.setMissingScreenPermissions).toHaveBeenCalledWith(true, true);
            expect(callsClient.shareScreenWithStream).not.toHaveBeenCalled();
        });

        test('publishes what it captured and clears the warning', async () => {
            const {view, callsClient} = await shareFromPopout(stream);

            expect(callsClient.shareScreenWithStream).toHaveBeenCalledWith(stream);
            expect(window.screenSharingTrackId).toBe('screen-track');
            expect(view.setMissingScreenPermissions).toHaveBeenCalledWith(false, true);
        });

        test('shows the warning when the capture cannot be published', async () => {
            const {view} = await shareFromPopout(stream, false);

            expect(view.setMissingScreenPermissions).toHaveBeenCalledWith(true, true);
        });
    });

    test('re-syncs LiveKit mute and hand state only after the HTTP call state has loaded', async () => {
        let resolveFetch = () => {};
        const callStateFetch = new Promise<void>((resolve) => {
            resolveFetch = resolve;
        });
        const {view, callsClient} = mountView(callStateFetch);

        expect(callsClient.reSyncMuteAndHandState).not.toHaveBeenCalled();

        resolveFetch();
        await callStateFetch;

        expect(callsClient.reSyncMuteAndHandState).toHaveBeenCalledTimes(1);
        view.componentWillUnmount();
    });
});

const intl = createIntl({locale: 'en', messages: {}});
const session = {session_id: 'session-id', user_id: 'user-id', unmuted: false, raised_hand: 0};

describe('ExpandedView mute button', () => {
    type ElementProps = {id?: string; children?: React.ReactNode};

    const findByID = (node: React.ReactNode, id: string): React.ReactElement<Record<string, unknown>> | null => {
        if (!React.isValidElement<ElementProps>(node)) {
            return null;
        }
        if (node.props.id === id) {
            return node as React.ReactElement<Record<string, unknown>>;
        }
        for (const child of React.Children.toArray(node.props.children)) {
            const found = findByID(child, id);
            if (found) {
                return found;
            }
        }
        return null;
    };

    // Rendering the full tree needs most of the app, so this reads the control the view describes.
    const micControl = (micStatus: DeviceStatus, unmuted = false) => {
        installFakeCallClient();
        const view = new ExpandedView({
            intl,
            show: true,
            theme: {type: 'Denim', sidebarBg: '#1e325c'},
            history: {},
            sessions: [],
            profiles: {},
            currentSession: {...session, unmuted},
            currentUserID: session.user_id,
        });
        view.state = {...view.state, micStatus};
        const control = findByID(view.render(), 'calls-popout-mic');
        if (!control) {
            throw new Error('no mic control');
        }
        return control.props;
    };

    afterEach(() => {
        window.callsClient = undefined;
    });

    test.each([
        ['a ready muted mic', 'ready', false, 'calls-popout-muted'],
        ['a ready unmuted mic', 'ready', true, 'calls-popout-unmuted'],
        ['a starting mic', 'starting', false, 'calls-popout-muted'],
        ['a missing mic', 'missing', false, 'calls-popout-muted'],
        ['a blocked mic', 'blocked', false, 'calls-popout-muted'],
    ] as const)('%s configures the mic DeviceControl', (_, micStatus, unmuted, toggleTestId) => {
        const props = micControl(micStatus, unmuted);

        expect(props.toggleId).toBe('calls-popout-mute-button');
        expect(props.toggleTestId).toBe(toggleTestId);
        expect(props.status).toBe(micStatus);
        expect(props.active).toBe(unmuted);
        expect(typeof props.onToggle).toBe('function');
    });
});

describe('ExpandedView mic shortcuts', () => {
    const muteShortcut = () => new KeyboardEvent('keydown', {key: ' ', code: 'Space', ctrlKey: true, shiftKey: true});
    const pushToTalk = () => new KeyboardEvent('keydown', {key: ' ', code: 'Space'});

    const createView = (micStatus: DeviceStatus, unmuted: boolean) => {
        const callsClient = installFakeCallClient();
        const view = new ExpandedView({
            intl,
            show: true,
            theme: {type: 'Denim', sidebarBg: '#1e325c'},
            history: {},
            currentSession: {...session, unmuted},
        });
        view.state = {...view.state, micStatus};
        view.forceUpdate = jest.fn();
        return {view, callsClient};
    };

    afterEach(() => {
        window.callsClient = undefined;
    });

    test.each(['starting', 'missing'] as const)('a %s mic ignores unmuting from the shortcut and push to talk', (micStatus) => {
        const {view, callsClient} = createView(micStatus, false);

        view.handleKBShortcuts(muteShortcut());
        view.handleKBShortcuts(pushToTalk());

        expect(callsClient.unmute).not.toHaveBeenCalled();
    });

    test.each(['starting', 'missing'] as const)('a %s mic still mutes from the shortcut', (micStatus) => {
        const {view, callsClient} = createView(micStatus, true);

        view.handleKBShortcuts(muteShortcut());

        expect(callsClient.mute).toHaveBeenCalledTimes(1);
    });

    test('a ready mic unmutes from the shortcut and push to talk', () => {
        const {view, callsClient} = createView('ready', false);

        view.handleKBShortcuts(muteShortcut());
        expect(callsClient.unmute).toHaveBeenCalledTimes(1);

        view.handleKBShortcuts(pushToTalk());
        expect(callsClient.unmute).toHaveBeenCalledTimes(2);
    });
});

describe('ExpandedView in a direct message video call', () => {
    type ElementProps = {id?: string; children?: React.ReactNode};

    const findElement = (node: React.ReactNode, match: (el: React.ReactElement<Record<string, unknown>>) => boolean): React.ReactElement<Record<string, unknown>> | null => {
        if (!React.isValidElement<ElementProps>(node)) {
            return null;
        }
        const el = node as React.ReactElement<Record<string, unknown>>;
        if (match(el)) {
            return el;
        }
        for (const child of React.Children.toArray(node.props.children)) {
            const found = findElement(child, match);
            if (found) {
                return found;
            }
        }
        return null;
    };

    const byID = (id: string) => (el: React.ReactElement<Record<string, unknown>>) => el.props.id === id;

    const makeView = (props: Record<string, unknown> = {}) => {
        installFakeCallClient();
        const view = new ExpandedView({
            intl,
            show: true,
            theme: {type: 'Denim', sidebarBg: '#1e325c'},
            history: {},
            sessions: [session],
            otherSessions: [],
            profiles: {},
            currentSession: session,
            currentUserID: session.user_id,
            callHostID: session.user_id,
            channel: {id: 'channel-id', type: 'D', name: 'user-id__other-id'},
            dmVideoEnabled: true,
            isPhoneCall: false,
            clientConnecting: false,
            isCameraOn: false,
            isOtherCameraOn: false,
            ownConnectionState: 'good',
            recordingsEnabled: true,
            isRecording: false,
            isDMCalling: false,
            ...props,
        });
        view.state = {...view.state, micStatus: 'ready'};
        return view;
    };

    afterEach(() => {
        window.callsClient = undefined;
    });

    const otherShare = {session_id: 'other-session', user_id: 'other-id'};

    test.each([
        ['ringing with both cameras off', {isDMCalling: true}, false],
        ['ringing with our camera on', {isDMCalling: true, isCameraOn: true}, true],
        ['ringing with only the other camera on', {isDMCalling: true, isOtherCameraOn: true}, false],
        ['answered with both cameras off', {}, false],
        ['answered with our camera on', {isCameraOn: true}, true],
        ['answered with the other camera on', {isOtherCameraOn: true}, true],
        ['sharing a screen with both cameras off', {screenSharingSession: otherShare}, true],
    ])('%s, shows the video stage: %s, keeping the video mode controls', (_, props, showsStage) => {
        const tree = makeView(props).render();

        expect(findElement(tree, (el) => el.type === DMVideoStage)?.props ?? null).toEqual(showsStage ? {
            selfSessionID: 'session-id',
            otherSessionID: undefined,
            view: 'speaker',
        } : null);
        expect(Boolean(findElement(tree, (el) => el.type === ParticipantsGrid))).toBe(!showsStage);
        expect(findElement(tree, byID('calls-popout-mic'))?.props.toggleId).toBe('calls-popout-mute-button');
        expect(findElement(tree, byID('calls-popout-camera'))).not.toBeNull();
        expect(findElement(tree, byID('calls-popout-raise-hand-button'))).toBeNull();
        expect(findElement(tree, (el) => el.type === ReactionButton)).not.toBeNull();
        expect(findElement(tree, (el) => el.type === CallHeader)?.props.viewDisabled).toBe(!showsStage);
        expect(findElement(tree, (el) => el.type === CallNoticeStack)).not.toBeNull();
        if (!showsStage) {
            expect(findElement(tree, (el) => el.type === ParticipantsGrid)?.props.morphAvatars).toBe(true);
        }
    });

    test('a channel call in video mode with a camera on shows the group stage, not the DM stage', () => {
        const other = {session_id: 'other-session', user_id: 'other-id', unmuted: false, raised_hand: 0};
        const tree = makeView({
            channel: {id: 'channel-id', type: 'O', name: 'town-square'},
            dmVideoEnabled: false,
            multiPartyVideoEnabled: true,
            sessions: [session, other],
            otherSessions: [other],
            isOtherCameraOn: true,
        }).render();

        expect(findElement(tree, (el) => el.type === DMVideoStage)).toBeNull();
        expect(findElement(tree, byID('calls-popout-camera'))).not.toBeNull();
        expect(findElement(tree, (el) => el.type === GroupVideoStage)?.props).toMatchObject({
            selfSessionID: 'session-id',
            sessionIDs: ['session-id', 'other-session'],
            view: 'grid',
            callID: 'channel-id',
        });
        expect(findElement(tree, (el) => el.type === ParticipantsGrid)).toBeNull();
    });

    test('a channel call in video mode with every camera off shows the participants grid without the avatar slide', () => {
        const other = {session_id: 'other-session', user_id: 'other-id', unmuted: false, raised_hand: 0};
        const tree = makeView({
            channel: {id: 'channel-id', type: 'O', name: 'town-square'},
            dmVideoEnabled: false,
            multiPartyVideoEnabled: true,
            sessions: [session, other],
            otherSessions: [other],
        }).render();

        expect(findElement(tree, (el) => el.type === GroupVideoStage)).toBeNull();
        expect(findElement(tree, (el) => el.type === ParticipantsGrid)?.props.morphAvatars).toBe(false);
    });

    test('overlaps the avatar grid and the video stage while they swap, so the avatars can travel between them', () => {
        const presence = findElement(makeView().render(), (el) => el.type === AnimatePresence);

        expect(presence?.props).toMatchObject({mode: 'popLayout', initial: false});
    });

    test('fades the media out after the avatars leave, or straight away under reduced motion', () => {
        const mediaExitTransition = () => findElement(makeView().render(), (el) => el.props.className === 'ExpandedView__media')?.props.exit as {transition: Record<string, unknown>};
        expect(mediaExitTransition().transition).toMatchObject({delay: 0, duration: expect.any(Number)});

        const matchMedia = window.matchMedia;
        window.matchMedia = jest.fn((query: string) => ({matches: query === '(prefers-reduced-motion: reduce)'})) as unknown as typeof window.matchMedia;
        try {
            expect(mediaExitTransition().transition).toEqual({duration: 0});
        } finally {
            window.matchMedia = matchMedia;
        }
    });

    test.each([
        ['the other person', {connectedDMUser: {id: 'other-id', username: 'alice'}}, 'Call · alice'],
        ['the channel when the other person is unknown', {channelDisplayName: 'alice, bob'}, 'Call · alice, bob'],
    ])('titles the header after %s', (_, props, title) => {
        expect(findElement(makeView(props).render(), (el) => el.type === CallHeader)?.props.title).toBe(title);
    });

    test('shows the screen share player with its caption when video calls are off', () => {
        const tree = makeView({dmVideoEnabled: false, screenSharingSession: {session_id: 'session-id', user_id: 'user-id'}}).render();

        expect(findElement(tree, (el) => el.type === ScreenSharePlayer)).not.toBeNull();
        expect(findElement(tree, (el) => React.Children.toArray(el.props.children as React.ReactNode).includes('You\'re sharing your screen'))).not.toBeNull();
        expect(findElement(tree, (el) => el.type === DMVideoStage)).toBeNull();
    });

    test('shows a banner without a close button for an alert that cannot be dismissed', () => {
        const view = makeView({dmVideoEnabled: false});
        view.state = {...view.state, alerts: {...CallAlertStatesDefault, remoteAudioPlaybackBlocked: {active: true, show: true}}};

        const banner = view.renderAlertBanner();

        expect(banner.props.bannerText).toBe(CallAlertConfigs.remoteAudioPlaybackBlocked.bannerText);
        expect(banner.props.onClose).toBeUndefined();
    });

    test('leaves the participant count out of the header in a direct message', () => {
        const header = findElement(makeView().render(), (el) => el.type === CallHeader);

        expect(header).not.toBeNull();
        expect(header?.props.participantCount).toBeUndefined();
    });

    test.each([
        ['video calls', {}],
        ['audio-only calls', {dmVideoEnabled: false}],
        ['group calls', {channel: {id: 'channel-id', type: 'O', name: 'town-square'}}],
    ])('offers recording only from the More menu in %s', (_, props) => {
        const tree = makeView(props).render();

        expect(findElement(tree, byID('calls-popout-record-button'))).toBeNull();
        expect(findElement(tree, (el) => el.type === CallSettingsButton)?.props.recordItem).toMatchObject({isRecording: false, disabled: false});
    });

    test.each([
        ['both cameras off', {}],
        ['a camera on', {isCameraOn: true}],
        ['video calls off', {dmVideoEnabled: false}],
        ['a channel call', {channel: {id: 'channel-id', type: 'O', name: 'town-square'}}],
    ])('floats our own reactions from the reactions button with %s', (_, props) => {
        const tree = makeView(props).render();

        expect(findElement(tree, (el) => el.type === ReactionRiseMotion)?.props).toEqual({sessionIDs: ['session-id']});
    });

    test('has no reaction rise motion before our session is known', () => {
        const tree = makeView({currentSession: undefined}).render();

        expect(findElement(tree, (el) => el.type === ReactionRiseMotion)).toBeNull();
    });

    test('keeps the audio layout when video calls are off', () => {
        const tree = makeView({dmVideoEnabled: false}).render();

        expect(findElement(tree, byID('calls-popout-camera'))).toBeNull();
        expect(findElement(tree, byID('calls-popout-mic'))?.props).toMatchObject({
            toggleId: 'calls-popout-mute-button',
            toggleTestId: 'calls-popout-muted',
        });
        expect(findElement(tree, (el) => el.type === ParticipantsGrid)?.props.morphAvatars).toBe(false);
    });

    test('shows a raise hand button in non-DM calls and hides it in DM calls', () => {
        const dmView = makeView();
        expect(findElement(dmView.render(), byID('calls-popout-raise-hand-button'))).toBeNull();
        dmView.handleKBShortcuts(new KeyboardEvent('keydown', {key: 'y', code: 'KeyY', ctrlKey: true, shiftKey: true}));
        expect(fakeClient().raiseHand).not.toHaveBeenCalled();

        const channelView = makeView({channel: {id: 'channel-id', type: 'O', name: 'town-square'}});
        expect(findElement(channelView.render(), byID('calls-popout-raise-hand-button'))).not.toBeNull();
        channelView.handleKBShortcuts(new KeyboardEvent('keydown', {key: 'y', code: 'KeyY', ctrlKey: true, shiftKey: true}));
        expect(fakeClient().raiseHand).toHaveBeenCalledTimes(1);
    });

    test('places the raise hand button right before the reactions button', () => {
        const tree = makeView({channel: {id: 'channel-id', type: 'O', name: 'town-square'}}).render();
        const controls = findElement(tree, (el) => React.Children.toArray(el.props.children as React.ReactNode).some((child) => React.isValidElement(child) && child.type === ReactionButton));
        const children = React.Children.toArray(controls?.props.children as React.ReactNode) as Array<React.ReactElement<Record<string, unknown>>>;
        const reactionIndex = children.findIndex((child) => child.type === ReactionButton);

        expect(children[reactionIndex - 1]?.props.id).toBe('calls-popout-raise-hand-button');
    });

    test.each([
        [false, 'raise-hand-button', 'Raise hand', '', HandRightOutlineIcon, 'raiseHand'],
        [true, 'lower-hand-button', 'Lower hand', 'white', HandRightIcon, 'unraiseHand'],
    ] as const)('with the hand raised: %s, the button is %s with tooltip %s and toggles the hand', (raised, testID, label, bgColor, icon, method) => {
        const view = makeView({
            channel: {id: 'channel-id', type: 'O', name: 'town-square'},
            currentSession: {...session, raised_hand: raised ? 1 : 0},
        });
        const button = findElement(view.render(), byID('calls-popout-raise-hand-button'));

        expect(button?.props).toMatchObject({
            dataTestId: testID,
            tooltipText: label,
            ariaLabel: label,
            ariaPressed: raised,
            bgColor,
        });
        expect((button?.props.icon as React.ReactElement).type).toBe(icon);

        (button?.props.onToggle as () => void)();
        expect(fakeClient()[method]).toHaveBeenCalledTimes(1);
    });

    test('keeps the audio layout when the call can\'t publish a camera', () => {
        const view = makeView();
        (window.callsClient as unknown as {canPublishCamera: jest.Mock}).canPublishCamera.mockReturnValue(false);

        expect(findElement(view.render(), byID('calls-popout-camera'))).toBeNull();
    });

    test.each([
        ['poor', 'Your connection is poor. Video may pause.'],
        ['reconnecting', 'Reconnecting to the call…'],
    ])('shows one warning while the connection is %s', (ownConnectionState, message) => {
        const warnings = makeView({ownConnectionState}).getHeaderWarnings();

        expect(warnings.map((w: {id: string}) => w.id)).toEqual(['ownConnection']);
        expect(warnings[0].message).toBe(message);
    });

    describe('a dismissed connection warning', () => {
        beforeEach(() => {
            jest.useFakeTimers();
        });

        afterEach(() => {
            jest.useRealTimers();
        });

        const dismissedWhilePoor = () => {
            const view = applyStateUpdates(makeView({ownConnectionState: 'poor'}));
            view.getHeaderWarnings()[0].onDismiss();
            expect(view.getHeaderWarnings()).toEqual([]);
            return view;
        };

        test('stays away while the connection flaps between poor and good', () => {
            const view = dismissedWhilePoor();

            updateProps(view, {ownConnectionState: 'good'});
            jest.advanceTimersByTime(CONNECTION_NOTICE_REARM_WAIT - 1);
            updateProps(view, {ownConnectionState: 'poor'});
            jest.advanceTimersByTime(CONNECTION_NOTICE_REARM_WAIT);

            expect(view.getHeaderWarnings()).toEqual([]);
        });

        test('comes back once the connection has stayed good for a while', () => {
            const view = dismissedWhilePoor();

            updateProps(view, {ownConnectionState: 'good'});
            jest.advanceTimersByTime(CONNECTION_NOTICE_REARM_WAIT);
            updateProps(view, {ownConnectionState: 'poor'});

            expect(view.getHeaderWarnings().map((w: {id: string}) => w.id)).toEqual(['ownConnection']);
        });

        test('does not hide the reconnecting warning', () => {
            const view = dismissedWhilePoor();

            updateProps(view, {ownConnectionState: 'reconnecting'});

            expect(view.getHeaderWarnings()[0].message).toBe('Reconnecting to the call…');
        });

        test('once dismissed while reconnecting, keeps the poor warning away while the connection flaps', () => {
            const view = dismissedWhilePoor();
            updateProps(view, {ownConnectionState: 'reconnecting'});
            view.getHeaderWarnings()[0].onDismiss();

            updateProps(view, {ownConnectionState: 'good'});
            jest.advanceTimersByTime(CONNECTION_NOTICE_REARM_WAIT - 1);
            updateProps(view, {ownConnectionState: 'poor'});

            expect(view.getHeaderWarnings()).toEqual([]);
        });

        test('stops waiting once the call window closes', () => {
            const view = dismissedWhilePoor();
            updateProps(view, {ownConnectionState: 'good'});

            view.componentWillUnmount();

            expect(jest.getTimerCount()).toBe(0);
        });
    });

    test.each([
        ['poor', 'Call quality may be degraded due to unstable network conditions.'],
        ['reconnecting', 'Reconnecting to the call…'],
    ])('outside video mode, shows a banner while the connection is %s', (ownConnectionState, message) => {
        const view = makeView({dmVideoEnabled: false, ownConnectionState});

        expect(view.renderAlertBanner().props.body).toBe(message);
        expect(view.shouldRenderAlertBanner()).toBe(true);
    });

    test('outside video mode, the connection banner comes before other alerts and is dismissed by its own state', () => {
        const view = applyStateUpdates(makeView({dmVideoEnabled: false, ownConnectionState: 'reconnecting'}));
        view.state = {...view.state, alerts: {...CallAlertStatesDefault, remoteAudioPlaybackBlocked: {active: true, show: true}}};

        view.renderAlertBanner().props.onClose();

        expect(view.state.dismissedConnectionState).toBe('reconnecting');
        expect(view.renderAlertBanner().props.bannerText).toBe(CallAlertConfigs.remoteAudioPlaybackBlocked.bannerText);
    });

    test.each([
        'missingAudioInput',
        'missingAudioInputPermissions',
        'missingScreenPermissions',
        'screenShareBlockedByRemote',
        'screenShareCaptureError',
    ])('outside video mode, the %s banner comes before the connection banner', (alertID) => {
        const view = applyStateUpdates(makeView({dmVideoEnabled: false, ownConnectionState: 'poor'}));
        view.state = {...view.state, alerts: {...CallAlertStatesDefault, [alertID]: {active: true, show: true}}};

        expect(view.renderAlertBanner().props.bannerText).toBe(CallAlertConfigs[alertID].bannerText);

        view.renderAlertBanner().props.onClose();

        expect(view.renderAlertBanner().props.body).toBe('Call quality may be degraded due to unstable network conditions.');
    });

    test('outside video mode, a microphone alert comes before the connection banner whatever the order of the alerts', () => {
        const view = applyStateUpdates(makeView({dmVideoEnabled: false, ownConnectionState: 'poor'}));
        view.state = {
            ...view.state,
            alerts: {
                remoteAudioPlaybackBlocked: {active: true, show: true},
                missingAudioInput: {active: true, show: true},
            },
        };

        expect(view.renderAlertBanner().props.bannerText).toBe(CallAlertConfigs.missingAudioInput.bannerText);
    });

    test('lists microphone alerts, then the connection warning, then other alerts in the header', () => {
        const view = applyStateUpdates(makeView({ownConnectionState: 'poor'}));
        view.state = {
            ...view.state,
            alerts: {
                remoteAudioPlaybackBlocked: {active: true, show: true},
                missingAudioInput: {active: true, show: true},
            },
        };

        expect(view.getHeaderWarnings().map((w: {id: string}) => w.id)).toEqual(['missingAudioInput', 'ownConnection', 'remoteAudioPlaybackBlocked']);
    });

    test('outside video mode, a good connection shows no banner', () => {
        const view = makeView({dmVideoEnabled: false, ownConnectionState: 'good'});

        expect(view.renderAlertBanner()).toBeNull();
        expect(view.shouldRenderAlertBanner()).toBe(false);
    });

    type View = ReturnType<typeof makeView>;
    type Element = React.ReactElement<Record<string, unknown>>;

    // The view isn't mounted, so state updates are applied by hand.
    const applyStateUpdates = (view: View) => {
        view.setState = jest.fn((update) => {
            const patch = typeof update === 'function' ? update(view.state, view.props) : update;
            view.state = {...view.state, ...patch};
        });
        return view;
    };

    const callProp = (el: Element | null, name: string, ...args: unknown[]) => (el?.props[name] as (...a: unknown[]) => unknown)(...args);

    const updateProps = (view: View, props: Record<string, unknown>) => {
        const prevProps = view.props;
        view.props = {...prevProps, ...props};
        view.componentDidUpdate(prevProps);
    };

    const fakeClient = () => window.callsClient as unknown as FakeCallClient;

    test('switches the stage to the layout picked from the View menu', () => {
        const view = applyStateUpdates(makeView({isCameraOn: true}));
        const stageView = () => findElement(view.render(), (el) => el.type === DMVideoStage)?.props.view;
        expect(stageView()).toBe('speaker');

        callProp(findElement(view.render(), (el) => el.type === CallHeader), 'onViewChange', 'grid');

        expect(stageView()).toBe('grid');
        expect(findElement(view.render(), (el) => el.type === CallHeader)?.props.view).toBe('grid');
    });

    test('keeps at most one device menu open', () => {
        const view = applyStateUpdates(makeView());
        const menusOpen = () => {
            const tree = view.render();
            return [findElement(tree, byID('calls-popout-mic'))?.props.menuOpen, findElement(tree, byID('calls-popout-camera'))?.props.menuOpen];
        };
        expect(menusOpen()).toEqual([false, false]);

        callProp(findElement(view.render(), byID('calls-popout-mic')), 'onMenuOpenChange', true);
        expect(menusOpen()).toEqual([true, false]);

        callProp(findElement(view.render(), byID('calls-popout-camera')), 'onMenuOpenChange', true);
        expect(menusOpen()).toEqual([false, true]);

        callProp(findElement(view.render(), byID('calls-popout-camera')), 'onMenuOpenChange', false);
        expect(menusOpen()).toEqual([false, false]);
    });

    test('switches the mic only when a different one is picked', () => {
        const builtInMic = {deviceId: 'mic-1', label: 'Built-in Mic', kind: 'audioinput', groupId: ''} as MediaDeviceInfo;
        const usbMic = {deviceId: 'mic-2', label: 'USB Mic', kind: 'audioinput', groupId: ''} as MediaDeviceInfo;
        const view = applyStateUpdates(makeView());
        view.state = {...view.state, audioInputs: [builtInMic, usbMic], currentAudioInputDevice: builtInMic};
        const mic = () => findElement(view.render(), byID('calls-popout-mic'));
        expect(mic()?.props.selectedDeviceId).toBe('mic-1');

        callProp(mic(), 'onSelectDevice', usbMic);

        expect(fakeClient().setAudioInputDevice).toHaveBeenCalledWith(usbMic);
        expect(mic()?.props.selectedDeviceId).toBe('mic-1');

        fakeClient().currentAudioInputDevice = usbMic;
        view.setAudioDevices({inputs: [builtInMic, usbMic], outputs: []});
        expect(mic()?.props.selectedDeviceId).toBe('mic-2');

        callProp(mic(), 'onSelectDevice', usbMic);

        expect(fakeClient().setAudioInputDevice).toHaveBeenCalledTimes(1);
    });

    test('keeps the current mic selected when switching to another one fails', () => {
        const builtInMic = {deviceId: 'mic-1', label: 'Built-in Mic', kind: 'audioinput', groupId: ''} as MediaDeviceInfo;
        const usbMic = {deviceId: 'mic-2', label: 'USB Mic', kind: 'audioinput', groupId: ''} as MediaDeviceInfo;
        const view = applyStateUpdates(makeView());
        view.state = {...view.state, audioInputs: [builtInMic, usbMic], currentAudioInputDevice: builtInMic};
        fakeClient().currentAudioInputDevice = builtInMic;
        const mic = () => findElement(view.render(), byID('calls-popout-mic'));

        callProp(mic(), 'onSelectDevice', usbMic);
        view.setAudioDevices({inputs: [builtInMic, usbMic], outputs: []});

        expect(mic()?.props.selectedDeviceId).toBe('mic-1');
    });

    test.each([
        ['nobody is sharing and our session is unknown', {currentSession: undefined}, false],
        ['someone else is sharing', {screenSharingSession: otherShare}, false],
        ['we are sharing', {screenSharingSession: {session_id: 'session-id', user_id: 'user-id'}}, true],
    ])('marks the header as sharing only when we share: %s', (_, props, sharing) => {
        expect(findElement(makeView(props).render(), (el) => el.type === CallHeader)?.props.isSharing).toBe(sharing);
    });

    test('offers the speakers in the mic menu and switches only to a different one', () => {
        const defaultSpeaker = {deviceId: 'default', label: 'Built-in Speakers', kind: 'audiooutput', groupId: ''} as MediaDeviceInfo;
        const headphones = {deviceId: 'out-2', label: 'Headphones', kind: 'audiooutput', groupId: ''} as MediaDeviceInfo;
        const view = applyStateUpdates(makeView());
        view.state = {...view.state, audioOutputs: [defaultSpeaker, headphones]};
        const mic = () => findElement(view.render(), byID('calls-popout-mic'));
        expect(mic()?.props.outputDevices).toEqual([defaultSpeaker, headphones]);
        expect(mic()?.props.selectedOutputDeviceId).toBe('default');

        callProp(mic(), 'onSelectOutputDevice', headphones);

        expect(fakeClient().setAudioOutputDevice).toHaveBeenCalledWith(headphones);
        expect(mic()?.props.selectedOutputDeviceId).toBe('out-2');

        callProp(mic(), 'onSelectOutputDevice', headphones);

        expect(fakeClient().setAudioOutputDevice).toHaveBeenCalledTimes(1);
    });

    test('clears camera alerts once the camera turns on', () => {
        const view = applyStateUpdates(makeView());
        view.state = {...view.state, alerts: {...CallAlertStatesDefault, cameraFailed: {active: true, show: true}}};
        const warningIDs = () => view.getHeaderWarnings().map((w: {id: string}) => w.id);

        updateProps(view, {ownConnectionState: 'good'});
        expect(warningIDs()).toEqual(['cameraFailed']);

        updateProps(view, {isCameraOn: true});
        expect(warningIDs()).toEqual([]);
    });

    test('lists alerts as header warnings, dismissable only where configured', () => {
        const view = applyStateUpdates(makeView());
        view.state = {
            ...view.state,
            alerts: {
                ...CallAlertStatesDefault,
                missingAudioInput: {active: true, show: true},
                remoteAudioPlaybackBlocked: {active: true, show: true},
            },
        };

        const warnings = view.getHeaderWarnings();

        expect(warnings).toEqual([
            {
                id: 'missingAudioInput',
                tone: CallAlertType.Error,
                icon: 'microphone-off',
                message: 'Unable to find a valid audio input device. Try plugging in an audio input device.',
                onDismiss: expect.any(Function),
            },
            {
                id: 'remoteAudioPlaybackBlocked',
                tone: CallAlertType.Warning,
                icon: 'speaker',
                message: 'Your browser blocked call audio.',
                onDismiss: undefined,
            },
        ]);

        warnings[0].onDismiss();

        expect(view.getHeaderWarnings().map((w: {id: string}) => w.id)).toEqual(['remoteAudioPlaybackBlocked']);
        expect(view.state.alerts.missingAudioInput).toEqual({active: true, show: false});
    });

    test('dismissing the connection warning hides it for that state', () => {
        const view = applyStateUpdates(makeView({ownConnectionState: 'poor'}));

        view.getHeaderWarnings()[0].onDismiss();

        expect(view.state.dismissedConnectionState).toBe('poor');
        expect(view.getHeaderWarnings()).toEqual([]);
    });

    describe('recording from the More menu', () => {
        const recordItem = (view: View) => findElement(view.render(), (el) => el.type === CallSettingsButton)?.props.recordItem as {disabled: boolean; onToggle: () => Promise<void>} | undefined;

        test('starts a recording', async () => {
            const view = makeView({startCallRecording: jest.fn(), openModal: jest.fn()});

            await recordItem(view)?.onToggle();

            expect(view.props.startCallRecording).toHaveBeenCalledWith('channel-id');
            expect(view.props.openModal).not.toHaveBeenCalled();
        });

        test('asks to confirm stopping a recording', async () => {
            const view = makeView({isRecording: true, startCallRecording: jest.fn(), openModal: jest.fn()});

            await recordItem(view)?.onToggle();

            expect(view.props.openModal).toHaveBeenCalledWith(expect.objectContaining({dialogProps: {channelID: 'channel-id'}}));
            expect(view.props.startCallRecording).not.toHaveBeenCalled();
        });

        test('is disabled while the call is ringing', () => {
            expect(recordItem(makeView({isDMCalling: true}))?.disabled).toBe(true);
        });

        test.each([
            ['the user is not the host', {callHostID: 'other-id'}],
            ['recordings are off', {recordingsEnabled: false}],
        ])('is missing when %s', (_, props) => {
            expect(recordItem(makeView(props))).toBeUndefined();
        });
    });

    describe('chat focus', () => {
        const chatProps = {
            threadID: 'thread-id',
            isRhsOpen: false,
            rhsSelectedThreadID: undefined,
            selectRhsPost: jest.fn(),
            currentTeamID: 'team-id',
            channelTeam: {id: 'team-id', name: 'team'},
        };
        const openChat = (view: View) => updateProps(view, {isRhsOpen: true, rhsSelectedThreadID: 'thread-id'});
        const closeChat = (view: View) => updateProps(view, {isRhsOpen: false});
        const addChatPanel = () => {
            document.body.innerHTML = '<div id="sidebar-right"><textarea></textarea></div><button id="calls-popout-chat-button"></button><button id="other-button"></button>';
            return document.querySelector('#sidebar-right textarea') as HTMLTextAreaElement;
        };

        beforeEach(() => {
            jest.useFakeTimers();
        });

        afterEach(() => {
            jest.useRealTimers();
            document.body.innerHTML = '';
        });

        test('focuses the reply box once it appears after opening chat from the button', async () => {
            const view = makeView(chatProps);

            await view.toggleChat();
            expect(chatProps.selectRhsPost).toHaveBeenCalledWith('thread-id');
            openChat(view);
            jest.advanceTimersByTime(100);

            const input = addChatPanel();
            expect(input).not.toHaveFocus();
            jest.advanceTimersByTime(50);

            expect(input).toHaveFocus();
            expect(jest.getTimerCount()).toBe(0);
        });

        describe('closing from the button', () => {
            const openChatProps = {...chatProps, isRhsOpen: true, rhsSelectedThreadID: 'thread-id'};
            let finishSlide: () => void;

            beforeEach(() => {
                (chatDrawerCloseMotion as jest.Mock).mockReset().mockReturnValue(new Promise<void>((resolve) => {
                    finishSlide = resolve;
                }));
            });

            test('closes the chat only after the drawer has slid out', async () => {
                const closeRhs = jest.fn();
                const view = makeView({...openChatProps, closeRhs});

                const closing = view.toggleChat();
                await Promise.resolve();
                expect(closeRhs).not.toHaveBeenCalled();

                finishSlide();
                await closing;

                expect(closeRhs).toHaveBeenCalledTimes(1);
            });

            test('ignores another click while the drawer is sliding out', async () => {
                const closeRhs = jest.fn();
                const view = makeView({...openChatProps, closeRhs});

                const closing = view.toggleChat();
                await view.toggleChat();
                finishSlide();
                await closing;

                expect(chatDrawerCloseMotion).toHaveBeenCalledTimes(1);
                expect(closeRhs).toHaveBeenCalledTimes(1);
            });

            describe('core close controls', () => {
                const ctrlPeriod = () => new KeyboardEvent('keydown', {key: '.', ctrlKey: true, cancelable: true});

                test('slides out first, then closes, for Ctrl+.', async () => {
                    const closeRhs = jest.fn();
                    const view = makeView({...openChatProps, closeRhs});
                    const ev = ctrlPeriod();

                    view.interceptChatClose(ev);
                    await Promise.resolve();

                    expect(ev.defaultPrevented).toBe(true);
                    expect(chatDrawerCloseMotion).toHaveBeenCalledTimes(1);
                    expect(closeRhs).not.toHaveBeenCalled();

                    finishSlide();
                    await Promise.resolve();
                    await Promise.resolve();

                    expect(closeRhs).toHaveBeenCalledTimes(1);
                });

                test('leaves the shortcut to core when chat is not open', () => {
                    const view = makeView({...chatProps, closeRhs: jest.fn()});
                    const ev = ctrlPeriod();

                    view.interceptChatClose(ev);

                    expect(ev.defaultPrevented).toBe(false);
                    expect(chatDrawerCloseMotion).not.toHaveBeenCalled();
                });

                test('leaves the shortcut to core when there is no way to close', () => {
                    const view = makeView(openChatProps);
                    const ev = ctrlPeriod();

                    view.interceptChatClose(ev);

                    expect(ev.defaultPrevented).toBe(false);
                });
            });

            test('does not close again when chat was closed some other way during the slide', async () => {
                const closeRhs = jest.fn();
                const view = makeView({...openChatProps, closeRhs});

                const closing = view.toggleChat();
                closeChat(view);
                finishSlide();
                await closing;

                expect(closeRhs).not.toHaveBeenCalled();
            });
        });

        test('stops looking for the reply box after a second', async () => {
            const view = makeView(chatProps);
            await view.toggleChat();
            openChat(view);

            jest.advanceTimersByTime(1050);
            expect(jest.getTimerCount()).toBe(0);

            const input = addChatPanel();
            jest.advanceTimersByTime(1000);
            expect(input).not.toHaveFocus();
        });

        test('leaves focus alone when chat is opened some other way', () => {
            const input = addChatPanel();
            const view = makeView(chatProps);

            openChat(view);
            jest.runOnlyPendingTimers();

            expect(input).not.toHaveFocus();
        });

        test('stops looking for the reply box once unmounted', async () => {
            const view = makeView(chatProps);
            await view.toggleChat();
            openChat(view);
            expect(jest.getTimerCount()).toBe(1);

            view.componentWillUnmount();

            expect(jest.getTimerCount()).toBe(0);
        });

        test('stops looking for the reply box once chat closes', async () => {
            const view = makeView(chatProps);
            await view.toggleChat();
            openChat(view);
            expect(jest.getTimerCount()).toBe(1);

            closeChat(view);

            expect(jest.getTimerCount()).toBe(0);
        });

        test('leaves the reply box alone when chat is closed', () => {
            const input = addChatPanel();
            const view = makeView(chatProps);

            view.focusChatInput();

            expect(input).not.toHaveFocus();
            expect(jest.getTimerCount()).toBe(0);
        });

        test.each([
            ['in the chat panel', () => (document.querySelector('#sidebar-right textarea') as HTMLElement).focus(), true],
            ['lost with the panel', () => (document.activeElement as HTMLElement | null)?.blur(), true],
            ['elsewhere in the window', () => document.getElementById('other-button')?.focus(), false],
        ])('when chat closes with focus %s, focus returns to the chat button: %s', (_, placeFocus, returned) => {
            addChatPanel();
            const view = makeView({...chatProps, isRhsOpen: true, rhsSelectedThreadID: 'thread-id'});
            placeFocus();

            closeChat(view);

            expect(document.getElementById('calls-popout-chat-button') === document.activeElement).toBe(returned);
        });
    });
});

describe('isActiveElementInteractable', () => {
    afterEach(() => {
        document.body.innerHTML = '';
        (document.activeElement as HTMLElement | null)?.blur();
    });

    test('returns false when nothing is focused', () => {
        jest.spyOn(document, 'activeElement', 'get').mockReturnValueOnce(null);

        expect(isActiveElementInteractable()).toBe(false);
    });

    test.each(['input', 'select', 'button', 'textarea'])('returns true for a focused %s', (tag) => {
        const el = document.createElement(tag);
        document.body.appendChild(el);
        el.focus();

        expect(isActiveElementInteractable()).toBe(true);
    });

    // jsdom doesn't implement isContentEditable, so it's defined explicitly.
    test('returns true for a focused contenteditable element', () => {
        const el = document.createElement('div');
        el.tabIndex = 0;
        Object.defineProperty(el, 'isContentEditable', {value: true});
        document.body.appendChild(el);
        el.focus();

        expect(isActiveElementInteractable()).toBe(true);
    });

    test('returns false for a focused non-editable element', () => {
        const el = document.createElement('div');
        el.tabIndex = 0;
        Object.defineProperty(el, 'isContentEditable', {value: false});
        document.body.appendChild(el);
        el.focus();

        expect(isActiveElementInteractable()).toBe(false);
    });
});
