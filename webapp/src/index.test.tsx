// Copyright (c) 2020-present Mattermost, Inc. All Rights Reserved.
// See LICENSE.txt for license information.

import {GlobalState} from '@mattermost/types/store';
import {render, screen, waitFor} from '@testing-library/react';
import initialState from 'mattermost-redux/store/initial_state';
import React from 'react';
import {createRoot} from 'react-dom/client';
import {IntlProvider} from 'react-intl';
import {AnyAction} from 'redux';
import {RECEIVED_CHANNEL_STATE} from 'src/action_types';
import CallClient, {CALL_EVENT, CameraState} from 'src/clients/call';
import RestClient from 'src/clients/rest';
import ChannelHeaderButton from 'src/components/channel_header_button';
import ChannelHeaderDropdownButton from 'src/components/channel_header_dropdown_button';
import AudioDevicesSettingsSection from 'src/components/user_settings/audio_devices_settings_section';
import RaiseHandSettingsSection from 'src/components/user_settings/raise_hand_settings_section';
import ScreenSharingSettingsSection from 'src/components/user_settings/screen_sharing_settings_section';
import VideoDevicesSettingsSection from 'src/components/user_settings/video_devices_settings_section';
import {LEGACY_DESKTOP_JOIN_TIMEOUT_MS} from 'src/constants';
import {dialFromUI} from 'src/phone_call';
import reducer from 'src/reducers';
import {isMac} from 'src/shortcuts';
import {userCameraOff, userCameraOn} from 'src/state/camera_on_ids/actions';
import {unInitialized} from 'src/state/session/actions';
import {PluginRegistry, Store} from 'src/types/mattermost-webapp';
import * as utils from 'src/utils';

import Plugin from './index';

// The expanded view reads webapp globals on import and is never rendered here.
jest.mock('src/components/expanded_view', () => () => null);

jest.mock('react-dom/client', () => ({
    createRoot: jest.fn(() => ({render: jest.fn(), unmount: jest.fn()})),
}));

jest.mock('src/clients/call', () => ({
    ...jest.requireActual('src/clients/call'),
    __esModule: true,
    default: jest.fn(),
}));

jest.mock('src/actions', () => ({
    ...jest.requireActual('src/actions'),
    displayCallErrorModal: jest.fn((err: Error, channelID?: string) => ({type: 'mock/displayCallErrorModal', err, channelID})),
    displayFreeTrial: jest.fn(() => ({type: 'mock/displayFreeTrial'})),
    displayParticipantLimitReachedModal: jest.fn(() => ({type: 'mock/displayParticipantLimitReachedModal'})),
    setClientConnecting: jest.fn((value: boolean, channelID?: string) => ({type: 'mock/setClientConnecting', value, channelID})),
}));

jest.mock('src/clients/rest', () => ({
    __esModule: true,
    default: {fetch: jest.fn(), setUrl: jest.fn()},
}));

const CHANNEL_ID = 'dm-channel-id';
const USER_ID = 'user-id';

const pluginDefaults = reducer(undefined, {type: 'init'} as AnyAction);

const makeState = (enableDMVideo: boolean) => ({
    ...initialState,
    entities: {
        ...initialState.entities,
        users: {
            ...initialState.entities.users,
            currentUserId: USER_ID,
            profiles: {[USER_ID]: {id: USER_ID, roles: 'system_user'}},
        },
        channels: {
            ...initialState.entities.channels,
            channels: {[CHANNEL_ID]: {id: CHANNEL_ID, type: 'D', name: `${USER_ID}__other-id`}},
        },
    },
    'plugins-com.mattermost.calls': {
        ...pluginDefaults,
        callsConfig: {...pluginDefaults.callsConfig, EnableDMVideo: enableDMVideo},
    },
}) as unknown as GlobalState;

const makeStore = (startState: GlobalState) => {
    let state = startState;
    const listeners: Array<() => void> = [];
    return {
        getState: () => state,
        setState: (next: GlobalState) => {
            state = next;
        },
        dispatch: jest.fn(() => ({})),
        subscribe: jest.fn((listener: () => void) => {
            listeners.push(listener);
            return () => {};
        }),
        notify: () => listeners.forEach((listener) => listener()),
    };
};

type FakeRegistry = Record<string, jest.Mock>;

const makeRegistry = () => new Proxy({} as FakeRegistry, {
    get: (target, prop: string) => {
        target[prop] ??= jest.fn(() => `${prop}-id`);
        return target[prop];
    },
});

type Handler = (...args: unknown[]) => void;

const makeCallClient = () => {
    const handlers = new Map<string, Handler[]>();
    const client = {
        channelID: '',
        on: jest.fn((event: string, handler: Handler) => {
            handlers.set(event, [...(handlers.get(event) ?? []), handler]);
        }),
        connect: jest.fn(({channelID}: {channelID: string}) => {
            client.channelID = channelID;
            return Promise.resolve();
        }),
        disconnect: jest.fn(),
        getSessionID: jest.fn(() => 'session-id'),
        emit: (event: string, ...args: unknown[]) => handlers.get(event)?.forEach((handler) => handler(...args)),
    };
    return client;
};

// initialize is private, but it is what the webapp calls when loading the plugin.
type InitializablePlugin = {initialize: (registry: PluginRegistry, store: Store) => void};

const initializePlugin = (plugin: Plugin, registry: FakeRegistry, store: ReturnType<typeof makeStore>) => {
    (plugin as unknown as InitializablePlugin).initialize(registry as unknown as PluginRegistry, store as unknown as Store);
};

describe('Plugin', () => {
    let plugin: Plugin;

    beforeEach(() => {
        plugin = new Plugin();
        (RestClient.fetch as jest.Mock).mockResolvedValue([]);
    });

    const originalWebappUtils = window.WebappUtils;

    afterEach(() => {
        plugin.uninitialize();
        delete window.callsClient;
        delete window.currentCallData;
        window.WebappUtils = originalWebappUtils;
    });

    describe('camera events', () => {
        const joinCall = async (store: ReturnType<typeof makeStore>) => {
            const client = makeCallClient();
            (CallClient as unknown as jest.Mock).mockImplementation(() => client);
            initializePlugin(plugin, makeRegistry(), store);

            window.dispatchEvent(new MessageEvent('message', {
                origin: window.origin,
                data: {type: 'connectCall', channelID: CHANNEL_ID},
            }));
            await waitFor(() => expect(client.connect).toHaveBeenCalled());
            return client;
        };

        test('stores camera changes for the call channel', async () => {
            const store = makeStore(makeState(true));
            const client = await joinCall(store);

            client.emit(CALL_EVENT.CAMERA_CHANGED, 'other-session-id', 'other-id', CameraState.Ready);
            expect(store.dispatch).toHaveBeenCalledWith(userCameraOn(CHANNEL_ID, 'other-session-id', 'other-id'));

            client.emit(CALL_EVENT.CAMERA_CHANGED, 'other-session-id', 'other-id', CameraState.Off);
            expect(store.dispatch).toHaveBeenCalledWith(userCameraOff(CHANNEL_ID, 'other-session-id', 'other-id'));
        });

        test('uses an empty channel ID once the client is gone', async () => {
            const store = makeStore(makeState(true));
            const client = await joinCall(store);
            delete window.callsClient;

            client.emit(CALL_EVENT.CAMERA_CHANGED, 'other-session-id', 'other-id', CameraState.Loading);

            expect(store.dispatch).toHaveBeenCalledWith(userCameraOn('', 'other-session-id', 'other-id'));
        });
    });

    test('re-syncs LiveKit mute state after loading the current call', async () => {
        const reSyncMuteAndHandState = jest.fn();
        window.callsClient = {channelID: CHANNEL_ID, reSyncMuteAndHandState, disconnect: jest.fn()} as unknown as CallClient;
        const store = makeStore(makeState(false));
        initializePlugin(plugin, makeRegistry(), store);

        store.notify();

        await waitFor(() => expect(reSyncMuteAndHandState).toHaveBeenCalledTimes(1));
    });

    test('still loads the current call when the channels request fails', async () => {
        (RestClient.fetch as jest.Mock).mockRejectedValue(new Error('request failed'));
        const reSyncMuteAndHandState = jest.fn();
        window.callsClient = {channelID: CHANNEL_ID, reSyncMuteAndHandState, disconnect: jest.fn()} as unknown as CallClient;
        const store = makeStore(makeState(false));
        initializePlugin(plugin, makeRegistry(), store);

        store.notify();

        await waitFor(() => expect(reSyncMuteAndHandState).toHaveBeenCalledTimes(1));
    });

    describe('reconnect', () => {
        // The reconnect handler is registered from a global component's effect. A legacy root
        // is needed because react-dom/client is mocked above.
        const reconnect = (registry: FakeRegistry) => {
            const ReconnectHandlerRegistrar = registry.registerGlobalComponent.mock.lastCall[0];
            render(<ReconnectHandlerRegistrar/>, {legacyRoot: true});
            registry.registerReconnectHandler.mock.lastCall[0]();
        };

        afterEach(() => {
            window.opener = null;
        });

        test('reads channels from the writer database only on reconnect', async () => {
            const registry = makeRegistry();
            const store = makeStore(makeState(false));
            initializePlugin(plugin, registry, store);
            const channelsRequests = () => (RestClient.fetch as jest.Mock).mock.calls
                .map(([url]) => url)
                .filter((url) => url.includes('/channels?'));

            store.notify();
            await waitFor(() => expect(channelsRequests()).toEqual(['/plugins/com.mattermost.calls/channels?']));

            reconnect(registry);

            await waitFor(() => expect(channelsRequests()).toEqual([
                '/plugins/com.mattermost.calls/channels?',
                '/plugins/com.mattermost.calls/channels?fresh=true',
            ]));
        });

        const freshChannelsFetched = () => expect(RestClient.fetch).toHaveBeenCalledWith(expect.stringContaining('fresh=true'), expect.anything());

        test('resets call state when no call is going or being joined', async () => {
            const registry = makeRegistry();
            const store = makeStore(makeState(false));
            initializePlugin(plugin, registry, store);

            reconnect(registry);

            expect(store.dispatch).toHaveBeenCalledWith(unInitialized());
            await waitFor(freshChannelsFetched);
        });

        test('keeps the connecting state of a join still in flight', async () => {
            const state = makeState(false);
            (state as unknown as {'plugins-com.mattermost.calls': {clientConnecting: boolean}})['plugins-com.mattermost.calls'].clientConnecting = true;
            const registry = makeRegistry();
            const store = makeStore(state);
            initializePlugin(plugin, registry, store);

            reconnect(registry);

            expect(store.dispatch).not.toHaveBeenCalledWith(unInitialized());
            await waitFor(freshChannelsFetched);
        });

        test('re-syncs the popout call only on reconnect', async () => {
            const reSyncMuteAndHandState = jest.fn();
            window.opener = {callsClient: {channelID: CHANNEL_ID, reSyncMuteAndHandState, disconnect: jest.fn()}};
            const registry = makeRegistry();
            const store = makeStore(makeState(false));
            initializePlugin(plugin, registry, store);

            store.notify();
            await waitFor(() => expect(registry.registerUserSettings).toHaveBeenCalledTimes(2));
            await new Promise((resolve) => setTimeout(resolve, 0));
            expect(reSyncMuteAndHandState).not.toHaveBeenCalled();

            reconnect(registry);

            await waitFor(() => expect(reSyncMuteAndHandState).toHaveBeenCalledTimes(1));
        });
    });

    describe('Start call menu', () => {
        const ICON = 0;
        const LABELS = 1;
        const START_CALL_ACTION = 2;
        const MOBILE_ICON = 3;
        const MOBILE_LABEL = 4;
        const START_PHONE_CALL_ACTION = 5;
        const GET_CALL_LINK = 6;
        const CALL_SETTINGS_ACTION = 7;

        const registeredArgs = (state = makeState(false)) => {
            const registry = makeRegistry();
            const store = makeStore(state);
            initializePlugin(plugin, registry, store);
            expect(registry.registerCallButtonAction).toHaveBeenCalledTimes(1);
            return {args: registry.registerCallButtonAction.mock.calls[0], store};
        };

        test('registers positionally, with every core 12.4 argument', () => {
            const {args} = registeredArgs();
            expect(args).toHaveLength(8);
            expect(args[ICON]).toBe(ChannelHeaderButton);
            expect(args[LABELS]).toBe(ChannelHeaderDropdownButton);
            expect(typeof args[START_CALL_ACTION]).toBe('function');
            expect(typeof args[START_PHONE_CALL_ACTION]).toBe('function');
            expect(typeof args[CALL_SETTINGS_ACTION]).toBe('function');
            expect(typeof args[GET_CALL_LINK]).toBe('function');
        });

        test('passes the phone icon and the Start call text for mobile on servers before 12.4', () => {
            const {args} = registeredArgs();
            const Icon = args[MOBILE_ICON];
            const DropdownText = args[MOBILE_LABEL];

            const {container} = render(
                <IntlProvider locale='en'>
                    <Icon/>
                    <DropdownText/>
                </IntlProvider>,
                {legacyRoot: true},
            );

            expect(container.querySelector('.icon-phone')).not.toBeNull();
            expect(screen.getByText('Start call')).toBeDefined();
        });

        test('builds the call link from the current state', () => {
            const state = makeState(false) as unknown as {entities: {teams: unknown}};
            state.entities.teams = {currentTeamId: 'team-id', teams: {'team-id': {id: 'team-id', name: 'alpha'}}};
            const {args} = registeredArgs(state as unknown as GlobalState);
            const channel = {id: CHANNEL_ID, type: 'D', team_id: '', name: `${USER_ID}__other-id`};
            expect(args[GET_CALL_LINK](channel)).toMatch(new RegExp(`/alpha/channels/${CHANNEL_ID}\\?join_call=true$`));
        });

        const makeFullCallState = (serverVersion = '12.4.0', currentChannelId = 'town-square-id') => {
            const otherId = 'other-id';
            const state = makeState(false);

            // makeState builds fresh nested objects, so they can be filled in place.
            const writable = state as unknown as {
                entities: {users: {profiles: Record<string, unknown>}, channels: {currentChannelId: string}, general: {serverVersion: string}},
                'plugins-com.mattermost.calls': {callsConfig: {MaxCallParticipants: number}, calls: unknown, sessions: unknown},
            };
            writable.entities.users.profiles[otherId] = {id: otherId};
            writable.entities.channels.currentChannelId = currentChannelId;
            writable.entities.general = {...writable.entities.general, serverVersion};
            writable['plugins-com.mattermost.calls'].callsConfig.MaxCallParticipants = 1;
            writable['plugins-com.mattermost.calls'].calls = {[CHANNEL_ID]: {ID: 'call-id', channelID: CHANNEL_ID, startAt: 1, ownerID: otherId, threadID: ''}};
            writable['plugins-com.mattermost.calls'].sessions = {[CHANNEL_ID]: {s1: {session_id: 's1', user_id: otherId}}};
            return state;
        };

        const startCall = async (state: ReturnType<typeof makeState>, registry = makeRegistry()) => {
            const store = makeStore(state);
            initializePlugin(plugin, registry, store);

            await registry.registerCallButtonAction.mock.calls[0][START_CALL_ACTION]({id: CHANNEL_ID, team_id: ''});
            return store;
        };

        test('explains a join refused because the call is full, even when another channel is open', async () => {
            const store = await startCall(makeFullCallState());

            expect(store.dispatch).toHaveBeenCalledWith({type: 'mock/displayParticipantLimitReachedModal'});
            expect(CallClient).not.toHaveBeenCalled();
        });

        test('leaves a full call in the open channel to the header button tooltip before core 12.4', async () => {
            const store = await startCall(makeFullCallState('12.3.0', CHANNEL_ID));

            expect(store.dispatch).not.toHaveBeenCalledWith({type: 'mock/displayParticipantLimitReachedModal'});
            expect(CallClient).not.toHaveBeenCalled();
        });

        test('offers the free trial from the full header button on Cloud Starter before core 12.4', async () => {
            const state = makeFullCallState('12.3.0', CHANNEL_ID);
            const writable = state as unknown as {
                entities: {general: {license: Record<string, string>}},
                'plugins-com.mattermost.calls': {callsConfig: {sku_short_name: string}},
            };
            writable.entities.general.license = {Cloud: 'true'};
            writable['plugins-com.mattermost.calls'].callsConfig.sku_short_name = 'starter';

            const store = await startCall(state);

            expect(store.dispatch).toHaveBeenCalledWith({type: 'mock/displayFreeTrial'});
            expect(CallClient).not.toHaveBeenCalled();
        });

        test('explains a full call in the open channel before core 12.4 when joined by the shortcut', async () => {
            const store = makeStore(makeFullCallState('12.3.0', CHANNEL_ID));
            initializePlugin(plugin, makeRegistry(), store);

            document.dispatchEvent(new KeyboardEvent('keydown', {key: 's', code: 'KeyS', altKey: true, metaKey: isMac(), ctrlKey: !isMac()}));

            await waitFor(() => expect(store.dispatch).toHaveBeenCalledWith({type: 'mock/displayParticipantLimitReachedModal'}));
            expect(CallClient).not.toHaveBeenCalled();
        });

        test('explains a full call in another channel before core 12.4, as the profile popover joins one', async () => {
            const store = await startCall(makeFullCallState('12.3.0'));

            expect(store.dispatch).toHaveBeenCalledWith({type: 'mock/displayParticipantLimitReachedModal'});
            expect(CallClient).not.toHaveBeenCalled();
        });

        test('explains a full call in the open channel from core 12.4, which has no header button tooltip', async () => {
            const store = await startCall(makeFullCallState('12.4.0', CHANNEL_ID));

            expect(store.dispatch).toHaveBeenCalledWith({type: 'mock/displayParticipantLimitReachedModal'});
        });

        test('does nothing when already in the full call', async () => {
            window.callsClient = {channelID: CHANNEL_ID, reSyncMuteAndHandState: jest.fn(), disconnect: jest.fn()} as unknown as CallClient;

            const store = await startCall(makeFullCallState());

            expect(store.dispatch).not.toHaveBeenCalledWith({type: 'mock/displayParticipantLimitReachedModal'});
            expect(CallClient).not.toHaveBeenCalled();
        });

        describe('connecting', () => {
            const connectingTo = {type: 'mock/setClientConnecting', value: true, channelID: CHANNEL_ID};
            const stoppedConnecting = {type: 'mock/setClientConnecting', value: false, channelID: undefined};
            const showedCallError = (err: Error) => ({type: 'mock/displayCallErrorModal', err, channelID: CHANNEL_ID});

            // A call that has room, so starting it goes ahead.
            const makeJoinableState = () => {
                const state = makeFullCallState();
                (state as unknown as {'plugins-com.mattermost.calls': {callsConfig: {MaxCallParticipants: number}}})['plugins-com.mattermost.calls'].callsConfig.MaxCallParticipants = 0;
                return state;
            };

            afterEach(() => {
                delete window.desktopAPI;
                delete window.desktop;
            });

            test('stops when the call client fails to start', async () => {
                (CallClient as unknown as jest.Mock).mockImplementation(() => {
                    throw new Error('boom');
                });

                const store = await startCall(makeJoinableState());

                await waitFor(() => expect(store.dispatch).toHaveBeenCalledWith(stoppedConnecting));
                expect(store.dispatch).toHaveBeenCalledWith(connectingTo);
            });

            test('shows the call error when the call client fails to start', async () => {
                const err = new Error('boom');
                (CallClient as unknown as jest.Mock).mockImplementation(() => {
                    throw err;
                });

                const store = await startCall(makeJoinableState());

                await waitFor(() => expect(store.dispatch).toHaveBeenCalledWith(showedCallError(err)));
            });

            test('stops and shows the call error when the join fails before setting up the call', async () => {
                const err = new Error('boom');
                const getChannelURL = jest.spyOn(utils, 'getChannelURL').mockImplementation(() => {
                    throw err;
                });

                try {
                    const store = await startCall(makeJoinableState());

                    await waitFor(() => expect(store.dispatch).toHaveBeenCalledWith(showedCallError(err)));
                    expect(store.dispatch).toHaveBeenCalledWith(stoppedConnecting);
                } finally {
                    getChannelURL.mockRestore();
                }
            });

            test('keeps the current call when leaving it for another one fails', async () => {
                const err = new Error('boom');
                const currentClient = {channelID: 'current-channel-id', disconnect: jest.fn().mockRejectedValueOnce(err).mockResolvedValue(undefined), reSyncMuteAndHandState: jest.fn()};
                window.callsClient = currentClient as unknown as CallClient;
                (CallClient as unknown as jest.Mock).mockImplementation(makeCallClient);
                const store = makeStore(makeJoinableState());
                initializePlugin(plugin, makeRegistry(), store);

                // The Switch call modal joins the new call by message.
                window.dispatchEvent(new MessageEvent('message', {origin: window.origin, data: {type: 'connectCall', channelID: CHANNEL_ID}}));

                await waitFor(() => expect(store.dispatch).toHaveBeenCalledWith(showedCallError(err)));
                expect(window.callsClient).toBe(currentClient);
                expect(CallClient).not.toHaveBeenCalled();
            });

            describe('after a failed join', () => {
                let restoreSpies: Array<() => void> = [];

                afterEach(() => {
                    restoreSpies.forEach((restore) => restore());
                    restoreSpies = [];
                });

                test.each([
                    ['the call client fails to start', () => {
                        (CallClient as unknown as jest.Mock).mockImplementation(() => {
                            throw new Error('boom');
                        });
                        return () => (CallClient as unknown as jest.Mock).mock.calls.length;
                    }],
                    ['the join fails before setting up the call', () => {
                        const getChannelURL = jest.spyOn(utils, 'getChannelURL').mockImplementation(() => {
                            throw new Error('boom');
                        });
                        restoreSpies.push(() => getChannelURL.mockRestore());
                        return () => getChannelURL.mock.calls.length;
                    }],
                    ['the desktop app fails to join the call', () => {
                        const joinCall = jest.fn().mockRejectedValue(new Error('boom'));
                        window.desktopAPI = {joinCall} as unknown as typeof window.desktopAPI;
                        return () => joinCall.mock.calls.length;
                    }],
                    ['the desktop app declines to join the call', () => {
                        const joinCall = jest.fn().mockResolvedValue(undefined);
                        window.desktopAPI = {joinCall} as unknown as typeof window.desktopAPI;
                        return () => joinCall.mock.calls.length;
                    }],
                ])('starts the next call when %s', async (_, makeJoinFail) => {
                    const attempts = makeJoinFail();
                    const state = makeJoinableState();
                    const pluginState = (state as unknown as {'plugins-com.mattermost.calls': {clientConnecting: boolean}})['plugins-com.mattermost.calls'];
                    const registry = makeRegistry();
                    const store = makeStore(state);

                    // Connecting follows what the plugin dispatches, so a join left connecting refuses the next one.
                    (store.dispatch as jest.Mock).mockImplementation((action: {type: string; value?: boolean}) => {
                        if (action.type === 'mock/setClientConnecting') {
                            pluginState.clientConnecting = Boolean(action.value);
                        }
                        return {};
                    });
                    initializePlugin(plugin, registry, store);
                    const start = () => registry.registerCallButtonAction.mock.calls[0][START_CALL_ACTION]({id: CHANNEL_ID, team_id: ''});

                    await start();
                    await waitFor(() => expect(attempts()).toBe(1));
                    await waitFor(() => expect(pluginState.clientConnecting).toBe(false));
                    await start();

                    await waitFor(() => expect(attempts()).toBe(2));
                });
            });

            describe('for a phone call', () => {
                const phoneCall = {
                    session_id: 'session-id',
                    token: 'token',
                    url: 'wss://livekit.example.com',
                    call_state: {},
                    call_id: 'phone-call-id',
                    channel_id: CHANNEL_ID,
                };
                const endCallURL = `/plugins/com.mattermost.calls/calls/${CHANNEL_ID}/host/end`;

                const dial = async () => {
                    const state = makeJoinableState();
                    const callsConfig = (state as unknown as {'plugins-com.mattermost.calls': {callsConfig: Record<string, unknown>}})['plugins-com.mattermost.calls'].callsConfig;
                    callsConfig.EnableSIPOutbound = true;
                    callsConfig.SIPOutboundAllowed = true;
                    callsConfig.DefaultEnabled = true;
                    (RestClient.fetch as jest.Mock).mockImplementation(async (url: string) => (url.endsWith('/phone-call') ? phoneCall : []));
                    const store = makeStore(state);
                    initializePlugin(plugin, makeRegistry(), store);

                    await dialFromUI('+15555550123');
                    return store;
                };

                const endCallRequests = () => (RestClient.fetch as jest.Mock).mock.calls.filter(([url]) => url === endCallURL);

                const expectEndedOnce = async () => {
                    await waitFor(() => expect(endCallRequests()).toHaveLength(1));
                    await new Promise((resolve) => setTimeout(resolve, 0));
                    expect(endCallRequests()).toHaveLength(1);
                };

                test.each([
                    ['the call client fails to start', () => {
                        (CallClient as unknown as jest.Mock).mockImplementation(() => {
                            throw new Error('boom');
                        });
                    }],
                    ['the desktop app fails to join the call', () => {
                        window.desktopAPI = {joinCall: jest.fn().mockRejectedValue(new Error('boom'))} as unknown as typeof window.desktopAPI;
                    }],
                    ['the desktop app declines to join the call', () => {
                        window.desktopAPI = {joinCall: jest.fn().mockResolvedValue(undefined)} as unknown as typeof window.desktopAPI;
                    }],
                    ['connecting fails', () => {
                        const client = makeCallClient();
                        client.connect.mockImplementation(() => Promise.reject(new Error('boom')));
                        (CallClient as unknown as jest.Mock).mockImplementation(() => client);
                    }],
                ])('ends it once when %s', async (_, makeJoinFail) => {
                    makeJoinFail();

                    await dial();

                    await expectEndedOnce();
                });

                test('ends it once when a legacy desktop app does not answer', async () => {
                    window.desktop = {version: '5.4.0'} as unknown as typeof window.desktop;
                    const postMessage = jest.spyOn(window, 'postMessage').mockImplementation(() => {});
                    const setTimeoutSpy = jest.spyOn(window, 'setTimeout');

                    await dial();
                    await waitFor(() => expect(postMessage).toHaveBeenCalledWith(expect.objectContaining({type: 'calls-join-call'}), expect.anything()));
                    const index = setTimeoutSpy.mock.calls.findIndex(([, delay]) => delay === LEGACY_DESKTOP_JOIN_TIMEOUT_MS);
                    expect(endCallRequests()).toHaveLength(0);
                    (setTimeoutSpy.mock.calls[index][0] as () => void)();

                    await expectEndedOnce();
                    postMessage.mockRestore();
                    setTimeoutSpy.mockRestore();
                });

                test('ends it once when the desktop app reports an error', async () => {
                    let reportError: (err: string, channelID?: string, errMsg?: string) => void = () => {};
                    window.desktopAPI = {
                        joinCall: jest.fn(() => new Promise(() => {})),
                        onCallsError: jest.fn((listener: typeof reportError) => {
                            reportError = listener;
                            return () => {};
                        }),
                    } as unknown as typeof window.desktopAPI;

                    await dial();
                    reportError('client-error', CHANNEL_ID, 'boom');

                    await expectEndedOnce();
                });
            });

            describe('after setting up the call', () => {
                let callsRoot: HTMLElement;

                beforeEach(() => {
                    callsRoot = document.createElement('div');
                    callsRoot.id = 'calls';
                    document.body.appendChild(callsRoot);
                });

                afterEach(() => {
                    callsRoot.remove();
                });

                const failures: Array<[string, (client: ReturnType<typeof makeCallClient>) => void]> = [

                    // Wiring the client into the store is the last step before connecting.
                    ['wiring the client into the store fails', (client) => {
                        client.on.mockImplementation((event: string) => {
                            if (event === CALL_EVENT.MUTE) {
                                throw new Error('boom');
                            }
                        });
                    }],
                    ['connecting fails', (client) => {
                        client.connect.mockImplementation(() => Promise.reject(new Error('boom')));
                    }],
                ];

                const makeFailingCallClient = (makeJoinFail: (client: ReturnType<typeof makeCallClient>) => void) => {
                    const client = makeCallClient();
                    makeJoinFail(client);
                    (CallClient as unknown as jest.Mock).mockImplementation(() => client);
                };

                test.each(failures)('takes down what the join set up when %s', async (_, makeJoinFail) => {
                    makeFailingCallClient(makeJoinFail);

                    const store = await startCall(makeJoinableState());

                    await waitFor(() => expect(store.dispatch).toHaveBeenCalledWith(stoppedConnecting));
                    const widgetRoot = (createRoot as jest.Mock).mock.results[0].value;
                    expect(widgetRoot.render).toHaveBeenCalled();
                    expect(widgetRoot.unmount).toHaveBeenCalled();
                    expect(window.callsClient).toBeUndefined();
                    expect(window.currentCallData).toBeUndefined();
                });

                test.each(failures)('unregisters the expanded view it registered for desktop apps before 5.3 when %s', async (_, makeJoinFail) => {
                    makeFailingCallClient(makeJoinFail);
                    window.desktop = {version: '5.2.0'} as unknown as typeof window.desktop;
                    const registry = makeRegistry();

                    const store = await startCall(makeJoinableState(), registry);

                    await waitFor(() => expect(store.dispatch).toHaveBeenCalledWith(stoppedConnecting));
                    expect(registry.registerRootComponent).toHaveBeenCalled();
                    expect(registry.unregisterComponent).toHaveBeenCalledWith('registerRootComponent-id');
                });

                test('unregisters the expanded view it registered for desktop apps before 5.3 once the call ends', async () => {
                    const client = makeCallClient();
                    (CallClient as unknown as jest.Mock).mockImplementation(() => client);
                    window.desktop = {version: '5.2.0'} as unknown as typeof window.desktop;
                    const registry = makeRegistry();

                    await startCall(makeJoinableState(), registry);
                    await waitFor(() => expect(client.connect).toHaveBeenCalled());
                    expect(registry.unregisterComponent).not.toHaveBeenCalled();

                    const playSound = jest.spyOn(utils, 'playSound').mockImplementation(() => {});
                    try {
                        client.emit(CALL_EVENT.DISCONNECTED);
                    } finally {
                        playSound.mockRestore();
                    }

                    expect(registry.unregisterComponent).toHaveBeenCalledWith('registerRootComponent-id');
                });
            });

            test('stops once the desktop app has joined the call', async () => {
                const joinCall = jest.fn().mockResolvedValue({callID: CHANNEL_ID, sessionID: 'session-id'});
                window.desktopAPI = {joinCall} as unknown as typeof window.desktopAPI;

                const store = await startCall(makeJoinableState());

                await waitFor(() => expect(store.dispatch).toHaveBeenLastCalledWith(stoppedConnecting));
                expect(store.dispatch).toHaveBeenCalledWith(connectingTo);
                expect(store.dispatch).toHaveBeenCalledWith(expect.objectContaining({data: {channel_id: CHANNEL_ID, session_id: 'session-id'}}));
                expect(CallClient).not.toHaveBeenCalled();
            });

            test('stops when the desktop app fails to join the call', async () => {
                window.desktopAPI = {joinCall: jest.fn().mockRejectedValue(new Error('boom'))} as unknown as typeof window.desktopAPI;

                const store = await startCall(makeJoinableState());

                await waitFor(() => expect(store.dispatch).toHaveBeenCalledWith(stoppedConnecting));
                expect(store.dispatch).toHaveBeenCalledWith(connectingTo);
            });

            test('shows the call error when the desktop app fails to join the call', async () => {
                const err = new Error('boom');
                window.desktopAPI = {joinCall: jest.fn().mockRejectedValue(err)} as unknown as typeof window.desktopAPI;

                const store = await startCall(makeJoinableState());

                await waitFor(() => expect(store.dispatch).toHaveBeenCalledWith(showedCallError(err)));
            });

            test.each([
                ['5.6.0', {}],
                ['6.4.2', {pluginID: 'com.mattermost.calls'}],
            ])('asks desktop app %s to join the call', async (version, extra) => {
                const joinCall = jest.fn().mockResolvedValue({callID: CHANNEL_ID, sessionID: 'session-id'});
                window.desktopAPI = {joinCall} as unknown as typeof window.desktopAPI;
                window.desktop = {version} as unknown as typeof window.desktop;

                await startCall(makeJoinableState());

                await waitFor(() => expect(joinCall).toHaveBeenCalledTimes(1));
                const payload = joinCall.mock.calls[0][0];
                expect(payload).toMatchObject({callID: CHANNEL_ID, ...extra});
                expect('pluginID' in payload).toBe('pluginID' in extra);
            });

            describe('when the desktop app reports an error', () => {
                let reportError: (err: string, channelID?: string, errMsg?: string) => void;

                const initializeWithDesktopErrors = () => {
                    window.desktopAPI = {
                        onCallsError: jest.fn((listener: typeof reportError) => {
                            reportError = listener;
                            return () => {};
                        }),
                    } as unknown as typeof window.desktopAPI;
                    const store = makeStore(makeJoinableState());
                    initializePlugin(plugin, makeRegistry(), store);
                    return store;
                };

                // The widget sends the call's channel ID where Desktop's typings name a call ID.
                test('stops and shows the call error for the call\'s channel', () => {
                    const store = initializeWithDesktopErrors();

                    reportError('client-error', CHANNEL_ID, 'boom');

                    expect(store.dispatch).toHaveBeenCalledWith(stoppedConnecting);
                    expect(store.dispatch).toHaveBeenCalledWith(showedCallError(new Error('boom')));
                });

                test('stops without an error for an error other than a client error', () => {
                    const store = initializeWithDesktopErrors();

                    reportError('screen-permissions', CHANNEL_ID);

                    expect(store.dispatch).toHaveBeenCalledWith(stoppedConnecting);
                    expect(store.dispatch).not.toHaveBeenCalledWith(expect.objectContaining({type: 'mock/displayCallErrorModal'}));
                });
            });

            // Desktop resolves without a join when it declines one, e.g. for a call already running on another server,
            // which it reports itself.
            test('stops without an error when the desktop app declines to join the call', async () => {
                window.desktopAPI = {joinCall: jest.fn().mockResolvedValue(undefined)} as unknown as typeof window.desktopAPI;

                const store = await startCall(makeJoinableState());

                await waitFor(() => expect(store.dispatch).toHaveBeenCalledWith(stoppedConnecting));
                expect(store.dispatch).not.toHaveBeenCalledWith(expect.objectContaining({type: 'mock/displayCallErrorModal'}));
            });

            test('keeps connecting until a legacy desktop app reports the join', async () => {
                window.desktop = {version: '5.4.0'} as unknown as typeof window.desktop;
                const postMessage = jest.spyOn(window, 'postMessage').mockImplementation(() => {});

                const store = await startCall(makeJoinableState());

                await waitFor(() => expect(postMessage).toHaveBeenCalledWith(expect.objectContaining({type: 'calls-join-call'}), expect.anything()));
                expect(store.dispatch).toHaveBeenCalledWith(connectingTo);
                expect(store.dispatch).not.toHaveBeenCalledWith(stoppedConnecting);
                postMessage.mockRestore();
            });

            describe('when a legacy desktop app does not answer', () => {
                let postMessage: jest.SpyInstance;
                let setTimeoutSpy: jest.SpyInstance;

                beforeEach(() => {
                    window.desktop = {version: '5.4.0'} as unknown as typeof window.desktop;
                    postMessage = jest.spyOn(window, 'postMessage').mockImplementation(() => {});
                    setTimeoutSpy = jest.spyOn(window, 'setTimeout');
                });

                afterEach(() => {
                    postMessage.mockRestore();
                    setTimeoutSpy.mockRestore();
                });

                const startLegacyJoin = async () => {
                    const store = await startCall(makeJoinableState());
                    await waitFor(() => expect(postMessage).toHaveBeenCalledWith(expect.objectContaining({type: 'calls-join-call'}), expect.anything()));
                    const index = setTimeoutSpy.mock.calls.findIndex(([, delay]) => delay === LEGACY_DESKTOP_JOIN_TIMEOUT_MS);
                    expect(index).toBeGreaterThanOrEqual(0);
                    return {store, onTimeout: setTimeoutSpy.mock.calls[index][0] as () => void, timer: setTimeoutSpy.mock.results[index].value};
                };

                test('stops connecting and shows the error once the join times out', async () => {
                    const {store, onTimeout} = await startLegacyJoin();
                    expect(store.dispatch).not.toHaveBeenCalledWith(stoppedConnecting);

                    onTimeout();

                    expect(store.dispatch).toHaveBeenCalledWith(stoppedConnecting);
                    expect(store.dispatch).toHaveBeenCalledWith(expect.objectContaining({type: 'mock/displayCallErrorModal', channelID: CHANNEL_ID}));
                });

                test.each([
                    ['reports the join', {type: 'calls-joined-call', message: {callID: CHANNEL_ID, sessionID: 'session-id'}}],
                    ['reports an error', {type: 'calls-error', message: {err: 'client-error', errMsg: 'boom', callID: CHANNEL_ID}}],
                ])('cancels the timeout once it %s', async (_, data) => {
                    const clearTimeoutSpy = jest.spyOn(window, 'clearTimeout');
                    const {timer} = await startLegacyJoin();

                    window.dispatchEvent(new MessageEvent('message', {origin: window.origin, data}));

                    expect(clearTimeoutSpy).toHaveBeenCalledWith(timer);
                    clearTimeoutSpy.mockRestore();
                });

                // A join that timed out can still be answered once a join in another channel is pending.
                test.each([
                    ['reports the join', {type: 'calls-joined-call', message: {callID: 'other-channel-id', sessionID: 'session-id'}}],
                    ['reports an error', {type: 'calls-error', message: {err: 'client-error', errMsg: 'boom', callID: 'other-channel-id'}}],
                ])('keeps the pending join when it %s for another channel', async (_, data) => {
                    const clearTimeoutSpy = jest.spyOn(window, 'clearTimeout');
                    const {store, timer} = await startLegacyJoin();

                    window.dispatchEvent(new MessageEvent('message', {origin: window.origin, data}));

                    expect(clearTimeoutSpy).not.toHaveBeenCalledWith(timer);
                    expect(store.dispatch).not.toHaveBeenCalledWith(stoppedConnecting);
                    clearTimeoutSpy.mockRestore();
                });
            });
        });

        test('opens User Settings on the Calls tab', async () => {
            const openUserSettings = jest.fn(() => ({type: 'open-user-settings'}));
            window.WebappUtils = {openUserSettings} as unknown as typeof window.WebappUtils;
            const {args, store} = registeredArgs();

            args[CALL_SETTINGS_ACTION]();

            const thunk = (store.dispatch.mock.lastCall as unknown[] | undefined)?.[0] as (dispatch: jest.Mock) => Promise<unknown>;
            await thunk(jest.fn());
            expect(openUserSettings).toHaveBeenCalledWith({activeTab: 'com.mattermost.calls', isContentProductSettings: true});
        });
    });

    describe('user settings', () => {
        const registeredSections = async (enableDMVideo: boolean) => {
            const registry = makeRegistry();
            const store = makeStore(makeState(enableDMVideo));
            initializePlugin(plugin, registry, store);

            store.notify();

            // The first registration happens before the config loads.
            await waitFor(() => expect(registry.registerUserSettings).toHaveBeenCalledTimes(2));
            return registry.registerUserSettings.mock.lastCall[0].sections;
        };

        test('includes Video devices when DM video is enabled', async () => {
            expect(await registeredSections(true)).toEqual([
                {title: 'calls-audio-devices', component: AudioDevicesSettingsSection},
                {title: 'calls-video-devices', component: VideoDevicesSettingsSection},
                {title: 'calls-screen-sharing', component: ScreenSharingSettingsSection},
                {title: 'calls-raise-hand', component: RaiseHandSettingsSection},
            ]);
        });

        test('adds Video devices once a config change turns video on', async () => {
            const registry = makeRegistry();
            const store = makeStore(makeState(false));
            initializePlugin(plugin, registry, store);
            store.notify();
            await waitFor(() => expect(registry.registerUserSettings).toHaveBeenCalledTimes(2));

            jest.useFakeTimers();
            try {
                store.setState(makeState(true));
                const onConfigChanged = registry.registerWebSocketEventHandler.mock.calls
                    .find(([event]) => event === 'config_changed')[1];
                onConfigChanged();
                await jest.advanceTimersByTimeAsync(5000);
            } finally {
                jest.useRealTimers();
            }

            expect(registry.registerUserSettings).toHaveBeenCalledTimes(3);
            expect(registry.registerUserSettings.mock.lastCall[0].sections).toContainEqual(
                {title: 'calls-video-devices', component: VideoDevicesSettingsSection},
            );
        });

        test('leaves out Video devices when DM video is disabled', async () => {
            expect(await registeredSections(false)).toEqual([
                {title: 'calls-audio-devices', component: AudioDevicesSettingsSection},
                {title: 'calls-screen-sharing', component: ScreenSharingSettingsSection},
                {title: 'calls-raise-hand', component: RaiseHandSettingsSection},
            ]);
        });
    });

    describe('channel header menu action', () => {
        const clickMenuAction = async () => {
            const state = makeState(true);
            const store = makeStore({
                ...state,
                entities: {...state.entities, channels: {...state.entities.channels, currentChannelId: CHANNEL_ID}},
            } as GlobalState);
            const registry = makeRegistry();
            initializePlugin(plugin, registry, store);
            (RestClient.fetch as jest.Mock).mockClear();
            store.dispatch.mockClear();

            await registry.registerChannelHeaderMenuAction.mock.calls[0][1]();
            return store;
        };

        test.each([
            ['a JSON response', {channel_id: CHANNEL_ID, enabled: false}],
            ['a response the client could not parse', `{"channel_id":"${CHANNEL_ID}","enabled":false}\n`],
        ])('stores the requested state from %s', async (_, response) => {
            (RestClient.fetch as jest.Mock).mockResolvedValue(response);

            const store = await clickMenuAction();

            expect(RestClient.fetch).toHaveBeenCalledWith(expect.stringContaining(`/${CHANNEL_ID}`), {
                method: 'post',
                body: JSON.stringify({enabled: false}),
            });
            expect(store.dispatch).toHaveBeenCalledWith({
                type: RECEIVED_CHANNEL_STATE,
                data: {id: CHANNEL_ID, enabled: false},
            });
        });
    });
});
