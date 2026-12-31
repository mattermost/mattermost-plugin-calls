// Copyright (c) 2020-present Mattermost, Inc. All Rights Reserved.
// See LICENSE.txt for license information.

import {EventEmitter} from 'events';
import {DisconnectReason} from 'livekit-client';
import {getChannel as getChannelAction} from 'mattermost-redux/actions/channels';
import {isCurrentUserSystemAdmin} from 'mattermost-redux/selectors/entities/users';
import {defineMessage} from 'react-intl';
import {
    displayCallsTestModeUser,
    displayGenericErrorModal,
    getCallsConfig,
    hostEndCallForEveryone,
    setClientConnecting,
} from 'src/actions';
import type CallClient from 'src/clients/call/call_client';
import {CALL_EVENT} from 'src/clients/call/constants';
import RestClient from 'src/clients/rest';
import {logErr} from 'src/log';
import {channelIDForCurrentCall, clientConnecting, defaultEnabled, getCallIDForChannel, sipOutboundEnabled} from 'src/selectors';
import {PHONE_LEG_STATUS_CHANGED} from 'src/state/phone_legs/action_types';
import {CallPostStatus} from 'src/types/types';
import {getCallsClient, isCallsPopOut, isMobile, sendDesktopEvent, shouldRenderDesktopWidget} from 'src/utils';

import {
    dialFromUI,
    dialPhoneNumber,
    endPhoneCallAfterFailedJoin,
    handlePhoneCallEnd,
    installTelLinkInterceptor,
    leaveCallEndedByServer,
    openInOSDialer,
    parseTelHref,
    phoneCallErrorMessage,
    phoneDialingSupported,
    placePhoneCall,
    registerPhoneDialer,
    registerTelLinkDialing,
    telLinkInterceptionSupported,
    trackSIPCallStatus,
    watchPhoneCall,
} from './phone_call';

jest.mock('mattermost-redux/actions/channels', () => ({
    getChannel: jest.fn((channelID) => ({type: 'mock/getChannel', channelID})),
}));
jest.mock('mattermost-redux/selectors/entities/users', () => ({
    ...jest.requireActual('mattermost-redux/selectors/entities/users'),
    isCurrentUserSystemAdmin: jest.fn(),
}));
jest.mock('src/actions', () => ({
    displayCallsTestModeUser: jest.fn(() => ({type: 'mock/displayCallsTestModeUser'})),
    displayGenericErrorModal: jest.fn((title, message) => ({type: 'mock/displayGenericErrorModal', title, message})),
    getCallsConfig: jest.fn(() => ({type: 'mock/getCallsConfig'})),
    hostEndCallForEveryone: jest.fn(),
    setClientConnecting: jest.fn((value) => ({type: 'mock/setClientConnecting', value})),
}));
jest.mock('src/clients/rest', () => ({
    __esModule: true,
    default: {
        fetch: jest.fn(),
    },
}));
jest.mock('src/log', () => ({
    ...jest.requireActual('src/log'),
    logErr: jest.fn(),
}));
jest.mock('src/selectors', () => ({
    channelIDForCurrentCall: jest.fn(),
    clientConnecting: jest.fn(),
    defaultEnabled: jest.fn(),
    getCallIDForChannel: jest.fn(),
    sipOutboundEnabled: jest.fn(),
}));
jest.mock('src/utils', () => ({
    ...jest.requireActual('src/utils'),
    getCallsClient: jest.fn(),
    isCallsPopOut: jest.fn(),
    isMobile: jest.fn(),
    sendDesktopEvent: jest.fn(),
    shouldRenderDesktopWidget: jest.fn(),
}));

const mockedFetch = RestClient.fetch as jest.Mock;
const mockedGetChannelAction = getChannelAction as jest.Mock;
const mockedIsCurrentUserSystemAdmin = isCurrentUserSystemAdmin as unknown as jest.Mock;
const mockedDisplayCallsTestModeUser = displayCallsTestModeUser as unknown as jest.Mock;
const mockedDisplayGenericErrorModal = displayGenericErrorModal as unknown as jest.Mock;
const mockedSetClientConnecting = setClientConnecting as unknown as jest.Mock;
const mockedGetCallsConfig = getCallsConfig as unknown as jest.Mock;
const mockedHostEndCallForEveryone = hostEndCallForEveryone as jest.Mock;
const mockedChannelIDForCurrentCall = channelIDForCurrentCall as jest.Mock;
const mockedClientConnecting = clientConnecting as jest.Mock;
const mockedDefaultEnabled = defaultEnabled as jest.Mock;
const mockedSipOutboundEnabled = sipOutboundEnabled as jest.Mock;
const mockedIsCallsPopOut = isCallsPopOut as jest.Mock;
const mockedIsMobile = isMobile as jest.Mock;
const mockedShouldRenderDesktopWidget = shouldRenderDesktopWidget as jest.Mock;
const mockedGetCallIDForChannel = getCallIDForChannel as jest.Mock;
const mockedGetCallsClient = getCallsClient as jest.Mock;
const mockedSendDesktopEvent = sendDesktopEvent as jest.Mock;

const setDesktopAPI = (desktopAPI?: unknown) => {
    (window as {desktopAPI?: unknown}).desktopAPI = desktopAPI;
};

describe('phone_call', () => {
    beforeEach(() => {
        jest.clearAllMocks();
        mockedIsCallsPopOut.mockReturnValue(false);
        mockedIsMobile.mockReturnValue(false);
        mockedShouldRenderDesktopWidget.mockReturnValue(false);
        mockedSipOutboundEnabled.mockReturnValue(true);
        mockedDefaultEnabled.mockReturnValue(true);
        mockedIsCurrentUserSystemAdmin.mockReturnValue(false);
        mockedChannelIDForCurrentCall.mockReturnValue('');
        mockedClientConnecting.mockReturnValue(false);
        mockedGetCallIDForChannel.mockReturnValue('');
        mockedGetCallsClient.mockReturnValue(undefined);
    });

    afterEach(() => {
        setDesktopAPI(undefined);
    });

    // Only the window that placed a call says how it ended.
    const placeCall = async (store: {dispatch: jest.Mock; getState: jest.Mock}) => {
        mockedFetch.mockResolvedValueOnce({call_id: 'call-id', channel_id: 'bot-dm'});
        await dialPhoneNumber(store as never, '+15550100', jest.fn());
    };

    describe('parseTelHref', () => {
        it('returns the number when there are no parameters', () => {
            expect(parseTelHref('tel:+15551234567')).toEqual({number: '+15551234567', params: {}});
        });

        it('keeps only the parameters the server re-authorizes', () => {
            expect(parseTelHref('tel:101;phone-context=green-pbx;trunk=red-pbx;field=abc123;user_id=someone')).toEqual({
                number: '101',
                params: {'phone-context': 'green-pbx', trunk: 'red-pbx', field: 'abc123'},
            });
        });

        it('decodes a percent-encoded number so the escapes do not become digits', () => {
            expect(parseTelHref('tel:+1%20555%20123%204567').number).toBe('+1 555 123 4567');
        });

        it('keeps a malformed escape as-is instead of throwing', () => {
            expect(parseTelHref('tel:555%E0%A4%A').number).toBe('555%E0%A4%A');
        });

        it('returns an empty number for a bare tel: link', () => {
            expect(parseTelHref('tel:').number).toBe('');
        });
    });

    describe('phoneCallErrorMessage', () => {
        it.each([
            ['invalid_number', defineMessage({defaultMessage: 'That doesn\'t look like a valid phone number.'})],
            ['ambiguous_number', defineMessage({defaultMessage: 'Start international numbers with + and the country code.'})],
            ['sip_number_not_allowed', defineMessage({defaultMessage: 'Calling this number isn\'t permitted.'})],
            ['sip_team_not_allowed', defineMessage({defaultMessage: 'You don\'t have permission to place phone calls.'})],
            ['outbound_disabled', defineMessage({defaultMessage: 'Phone calls aren\'t available. Contact your system admin.'})],
            ['sip_license_required', defineMessage({defaultMessage: 'Phone calls require an Enterprise Advanced license. Contact your system admin.'})],
            ['outbound_not_configured', defineMessage({defaultMessage: 'Phone calls aren\'t available. Contact your system admin.'})],
            ['call_in_progress', defineMessage({defaultMessage: 'You\'re already on a phone call.'})],
            ['invalid_target', defineMessage({defaultMessage: 'The person you\'re trying to call couldn\'t be found.'})],
        ])('maps the %s server error to its message', (id, message) => {
            expect(phoneCallErrorMessage({server_error_id: id, status_code: 400})).toEqual(message);
        });

        it.each([
            ['the dial_failed server error', {server_error_id: 'dial_failed', status_code: 500}],
            ['an unknown server error', {server_error_id: 'something_else', status_code: 500}],
            ['an id that is an Object prototype key', {server_error_id: 'constructor', status_code: 500}],
            ['no error at all', undefined],
        ])('falls back to the generic message for %s', (_label, err) => {
            expect(phoneCallErrorMessage(err)).toEqual(defineMessage({defaultMessage: 'The call couldn\'t be placed. Please try again.'}));
        });

        it.each([
            ['a fetch failure', new TypeError('Failed to fetch')],
            ['a client error without a status code', {message: 'Received invalid response from the server.'}],
        ])('reports a connection problem for %s', (_label, err) => {
            expect(phoneCallErrorMessage(err)).toEqual(defineMessage({defaultMessage: 'Couldn\'t reach the server. Check your connection and try again.'}));
        });
    });

    describe('placePhoneCall', () => {
        it('posts the number to the phone-call endpoint', async () => {
            mockedFetch.mockResolvedValueOnce({channel_id: 'bot-dm'});

            await placePhoneCall('+15550100');

            expect(mockedFetch).toHaveBeenCalledWith(
                expect.stringMatching(/\/plugins\/com\.mattermost\.calls\/phone-call$/),
                {method: 'post', body: JSON.stringify({number: '+15550100'})},
            );
        });

        it('sends who the number belongs to when known', async () => {
            mockedFetch.mockResolvedValueOnce({channel_id: 'bot-dm'});

            await placePhoneCall('+15550100', {targetUserID: 'other-user', label: 'Mobile'});

            expect(mockedFetch).toHaveBeenCalledWith(
                expect.any(String),
                {method: 'post', body: JSON.stringify({number: '+15550100', target_user_id: 'other-user', display_label: 'Mobile'})},
            );
        });

        it('leaves out empty target fields', async () => {
            mockedFetch.mockResolvedValueOnce({channel_id: 'bot-dm'});

            await placePhoneCall('+15550100', {targetUserID: '', label: ''});

            expect(mockedFetch).toHaveBeenCalledWith(
                expect.any(String),
                {method: 'post', body: JSON.stringify({number: '+15550100'})},
            );
        });
    });

    describe('dialFromUI', () => {
        it('dials through the registered dialer', async () => {
            const dialer = jest.fn().mockResolvedValue(undefined);
            const unregister = registerPhoneDialer(dialer);

            await dialFromUI('+15550100', {targetUserID: 'other-user'});
            unregister();

            expect(dialer).toHaveBeenCalledWith('+15550100', {targetUserID: 'other-user'});
        });

        it('does nothing once the dialer is unregistered', async () => {
            const dialer = jest.fn();
            registerPhoneDialer(dialer)();

            await dialFromUI('+15550100');

            expect(dialer).not.toHaveBeenCalled();
        });

        it('keeps a newer dialer when an older registration is cleaned up', async () => {
            const oldDialer = jest.fn();
            const newDialer = jest.fn().mockResolvedValue(undefined);
            const unregisterOld = registerPhoneDialer(oldDialer);
            const unregisterNew = registerPhoneDialer(newDialer);

            unregisterOld();
            await dialFromUI('+15550100');
            unregisterNew();

            expect(oldDialer).not.toHaveBeenCalled();
            expect(newDialer).toHaveBeenCalledWith('+15550100', undefined);
        });
    });

    describe('phoneDialingSupported', () => {
        it.each([
            {label: 'a browser', setUp: () => {}},
            {label: 'a mobile browser', setUp: () => mockedIsMobile.mockReturnValue(true)},
            {label: 'the Desktop app', setUp: () => setDesktopAPI({joinCall: jest.fn()})},
            {label: 'a legacy Desktop app', setUp: () => mockedShouldRenderDesktopWidget.mockReturnValue(true)},
        ])('is supported in $label', ({setUp}) => {
            setUp();

            expect(phoneDialingSupported()).toBe(true);
        });

        it('is not supported in the expanded-view pop-out', () => {
            mockedIsCallsPopOut.mockReturnValue(true);

            expect(phoneDialingSupported()).toBe(false);
        });
    });

    describe('installTelLinkInterceptor', () => {
        let container: HTMLDivElement;
        let coreHandler: jest.Mock;

        const addLink = (href: string) => {
            const link = document.createElement('a');
            link.setAttribute('href', href);
            link.appendChild(document.createElement('span'));
            container.appendChild(link);
            return link;
        };

        const click = (target: Element) => {
            const event = new MouseEvent('click', {bubbles: true, cancelable: true});
            target.dispatchEvent(event);
            return event;
        };

        beforeEach(() => {
            container = document.createElement('div');
            document.body.appendChild(container);

            // Stands in for core's handler; preventing the default keeps jsdom from navigating.
            coreHandler = jest.fn((e: Event) => e.preventDefault());
            container.addEventListener('click', coreHandler);
        });

        afterEach(() => {
            container.remove();
        });

        it('dials a clicked tel: link and stops the click from reaching core', () => {
            const link = addLink('tel:+15550100;trunk=pstn');
            const onDial = jest.fn();
            const uninstall = installTelLinkInterceptor(onDial);

            const event = click(link.querySelector('span') as Element);
            uninstall();

            expect(onDial).toHaveBeenCalledWith('+15550100', {trunk: 'pstn'}, 'tel:+15550100;trunk=pstn');
            expect(event.defaultPrevented).toBe(true);
            expect(coreHandler).not.toHaveBeenCalled();
        });

        it('leaves other links to core', () => {
            const link = addLink('https://example.com');
            const onDial = jest.fn();
            const uninstall = installTelLinkInterceptor(onDial);

            click(link);
            uninstall();

            expect(onDial).not.toHaveBeenCalled();
            expect(coreHandler).toHaveBeenCalled();
        });

        it('leaves a tel: link with no number to core', () => {
            const link = addLink('tel:');
            const onDial = jest.fn();
            const uninstall = installTelLinkInterceptor(onDial);

            click(link);
            uninstall();

            expect(onDial).not.toHaveBeenCalled();
            expect(coreHandler).toHaveBeenCalled();
        });

        it('stops intercepting once uninstalled', () => {
            const link = addLink('tel:+15550100');
            const onDial = jest.fn();
            installTelLinkInterceptor(onDial)();

            click(link);

            expect(onDial).not.toHaveBeenCalled();
            expect(coreHandler).toHaveBeenCalled();
        });
    });

    describe('telLinkInterceptionSupported', () => {
        it.each([
            {label: 'a browser', setUp: () => {}},
            {label: 'the Desktop app', setUp: () => setDesktopAPI({joinCall: jest.fn()})},
            {label: 'a legacy Desktop app', setUp: () => mockedShouldRenderDesktopWidget.mockReturnValue(true)},
        ])('is supported in $label', ({setUp}) => {
            setUp();

            expect(telLinkInterceptionSupported()).toBe(true);
        });

        it.each([
            {label: 'the expanded-view pop-out', setUp: () => mockedIsCallsPopOut.mockReturnValue(true)},
            {label: 'a mobile browser', setUp: () => mockedIsMobile.mockReturnValue(true)},
        ])('is not supported in $label', ({setUp}) => {
            setUp();

            expect(telLinkInterceptionSupported()).toBe(false);
        });
    });

    describe('openInOSDialer', () => {
        it('opens the tel: link in a new tab, as core would', () => {
            const openSpy = jest.spyOn(window, 'open').mockReturnValue(null);

            openInOSDialer('tel:+15550100');

            expect(openSpy).toHaveBeenCalledWith('tel:+15550100', '_blank', 'noreferrer');
            openSpy.mockRestore();
        });
    });

    describe('dialPhoneNumber', () => {
        const phoneCallResponse = {
            session_id: 'phone-session',
            token: 'phone-token',
            url: 'wss://phone.url',
            call_id: 'call-id',
            channel_id: 'bot-dm',
            call_state: {id: 'call-id'},
        };
        const errorTitle = defineMessage({defaultMessage: 'Unable to place phone call'});

        const makeStore = () => ({
            dispatch: jest.fn(),
            getState: jest.fn(() => ({})),
        });

        it('places the call, loads the bot DM and joins with the returned session', async () => {
            mockedFetch.mockResolvedValueOnce(phoneCallResponse);
            const store = makeStore();
            const connect = jest.fn();

            await dialPhoneNumber(store as never, '+15550100', connect);

            expect(mockedSetClientConnecting).toHaveBeenCalledWith(true);
            expect(mockedFetch).toHaveBeenCalledWith(expect.stringMatching(/\/phone-call$/), expect.anything());
            expect(mockedGetChannelAction).toHaveBeenCalledWith('bot-dm');
            expect(store.dispatch).toHaveBeenCalledWith(mockedGetChannelAction.mock.results[0].value);
            expect(connect).toHaveBeenCalledWith('bot-dm', phoneCallResponse);
            expect(mockedDisplayGenericErrorModal).not.toHaveBeenCalled();
        });

        it('places the call and hands it to connect in the Desktop app', async () => {
            setDesktopAPI({joinCall: jest.fn()});
            mockedFetch.mockResolvedValueOnce(phoneCallResponse);
            const connect = jest.fn();

            await dialPhoneNumber(makeStore() as never, '+15550100', connect);

            expect(mockedFetch).toHaveBeenCalledWith(expect.stringMatching(/\/phone-call$/), expect.anything());
            expect(connect).toHaveBeenCalledWith('bot-dm', phoneCallResponse);
            expect(mockedDisplayGenericErrorModal).not.toHaveBeenCalled();
        });

        it('passes the target along to the server', async () => {
            mockedFetch.mockResolvedValueOnce(phoneCallResponse);

            await dialPhoneNumber(makeStore() as never, '+15550100', jest.fn(), {target: {targetUserID: 'other-user', label: 'Work'}});

            expect(mockedFetch).toHaveBeenCalledWith(
                expect.any(String),
                expect.objectContaining({body: JSON.stringify({number: '+15550100', target_user_id: 'other-user', display_label: 'Work'})}),
            );
        });

        it('shows the mapped error and clears connecting when the server rejects the call', async () => {
            mockedFetch.mockRejectedValueOnce({server_error_id: 'sip_number_not_allowed', status_code: 403});
            const connect = jest.fn();

            await dialPhoneNumber(makeStore() as never, '+15550100', connect);

            expect(mockedSetClientConnecting).toHaveBeenLastCalledWith(false);
            expect(mockedDisplayGenericErrorModal).toHaveBeenCalledWith(
                errorTitle,
                defineMessage({defaultMessage: 'Calling this number isn\'t permitted.'}),
            );
            expect(connect).not.toHaveBeenCalled();
        });

        it.each([
            {
                label: 'outbound dialing is disabled',
                setUp: () => mockedSipOutboundEnabled.mockReturnValue(false),
                message: defineMessage({defaultMessage: 'Phone calls aren\'t available. Contact your system admin.'}),
            },
            {
                label: 'the user is already in a call',
                setUp: () => mockedChannelIDForCurrentCall.mockReturnValue('other-channel'),
                message: defineMessage({defaultMessage: 'You\'re already in a call. Leave it before placing a phone call.'}),
            },
        ])('does not dial when $label', async ({setUp, message}) => {
            setUp();
            const connect = jest.fn();

            await dialPhoneNumber(makeStore() as never, '+15550100', connect);

            expect(mockedDisplayGenericErrorModal).toHaveBeenCalledWith(errorTitle, message);
            expect(mockedFetch).not.toHaveBeenCalled();
            expect(connect).not.toHaveBeenCalled();
        });

        it('shows the test-mode prompt to a non-admin when calls are off by default', async () => {
            mockedDefaultEnabled.mockReturnValue(false);

            await dialPhoneNumber(makeStore() as never, '+15550100', jest.fn());

            expect(mockedDisplayCallsTestModeUser).toHaveBeenCalled();
            expect(mockedFetch).not.toHaveBeenCalled();
        });

        it('lets a system admin dial when calls are off by default', async () => {
            mockedDefaultEnabled.mockReturnValue(false);
            mockedIsCurrentUserSystemAdmin.mockReturnValue(true);
            mockedFetch.mockResolvedValueOnce(phoneCallResponse);
            const connect = jest.fn();

            await dialPhoneNumber(makeStore() as never, '+15550100', connect);

            expect(connect).toHaveBeenCalledWith('bot-dm', phoneCallResponse);
        });

        it('does nothing while another join is in progress', async () => {
            mockedClientConnecting.mockReturnValue(true);
            const store = makeStore();

            await dialPhoneNumber(store as never, '+15550100', jest.fn());

            expect(store.dispatch).not.toHaveBeenCalled();
            expect(mockedFetch).not.toHaveBeenCalled();
        });

        describe('when the server says outbound dialing is unavailable', () => {
            const unavailableMessage = defineMessage({defaultMessage: 'Phone calls aren\'t available. Contact your system admin.'});
            const telHref = 'tel:+15550100';
            let openSpy: jest.SpyInstance;

            const dialFromTelLink = (store: ReturnType<typeof makeStore>) => dialPhoneNumber(store as never, '+15550100', jest.fn(), {onOutboundUnavailable: () => openInOSDialer(telHref)});

            beforeEach(() => {
                openSpy = jest.spyOn(window, 'open').mockReturnValue(null);
            });

            afterEach(() => {
                openSpy.mockRestore();
            });

            it('refetches the config and opens a tel: link in the OS dialer when dialing was turned off', async () => {
                mockedFetch.mockRejectedValueOnce({server_error_id: 'outbound_disabled', status_code: 400});
                const store = makeStore();

                await dialFromTelLink(store);

                expect(store.dispatch).toHaveBeenCalledWith(mockedGetCallsConfig.mock.results[0].value);
                expect(mockedSetClientConnecting).toHaveBeenLastCalledWith(false);
                expect(openSpy).toHaveBeenCalledWith(telHref, '_blank', 'noreferrer');
                expect(mockedDisplayGenericErrorModal).not.toHaveBeenCalled();
            });

            it('shows the error for a tel: link instead of opening the OS dialer when no trunk is configured', async () => {
                mockedFetch.mockRejectedValueOnce({server_error_id: 'outbound_not_configured', status_code: 400});

                await dialFromTelLink(makeStore());

                expect(mockedDisplayGenericErrorModal).toHaveBeenCalledWith(errorTitle, unavailableMessage);
                expect(mockedSetClientConnecting).toHaveBeenLastCalledWith(false);
                expect(openSpy).not.toHaveBeenCalled();
                expect(mockedGetCallsConfig).not.toHaveBeenCalled();
            });

            it('refetches the config and opens a tel: link in the OS dialer when the license lapsed', async () => {
                mockedFetch.mockRejectedValueOnce({server_error_id: 'sip_license_required', status_code: 403});
                const store = makeStore();

                await dialFromTelLink(store);

                expect(store.dispatch).toHaveBeenCalledWith(mockedGetCallsConfig.mock.results[0].value);
                expect(openSpy).toHaveBeenCalledWith(telHref, '_blank', 'noreferrer');
                expect(mockedDisplayGenericErrorModal).not.toHaveBeenCalled();
            });

            it('keeps the license message for /call dial when the license lapsed', async () => {
                mockedFetch.mockRejectedValueOnce({server_error_id: 'sip_license_required', status_code: 403});

                await dialPhoneNumber(makeStore() as never, '+15550100', jest.fn());

                expect(mockedGetCallsConfig).toHaveBeenCalled();
                expect(mockedDisplayGenericErrorModal).toHaveBeenCalledWith(errorTitle, defineMessage({defaultMessage: 'Phone calls require an Enterprise Advanced license. Contact your system admin.'}));
                expect(openSpy).not.toHaveBeenCalled();
            });

            it.each(['outbound_disabled', 'outbound_not_configured'])('shows the error for /call dial when the server says %s', async (id) => {
                mockedFetch.mockRejectedValueOnce({server_error_id: id, status_code: 400});

                await dialPhoneNumber(makeStore() as never, '+15550100', jest.fn());

                expect(mockedDisplayGenericErrorModal).toHaveBeenCalledWith(errorTitle, unavailableMessage);
                expect(openSpy).not.toHaveBeenCalled();
            });
        });

        it('does not refetch the config for other server errors', async () => {
            mockedFetch.mockRejectedValueOnce({server_error_id: 'dial_failed', status_code: 500});
            const onOutboundUnavailable = jest.fn();

            await dialPhoneNumber(makeStore() as never, '+15550100', jest.fn(), {onOutboundUnavailable});

            expect(mockedGetCallsConfig).not.toHaveBeenCalled();
            expect(onOutboundUnavailable).not.toHaveBeenCalled();
            expect(mockedDisplayGenericErrorModal).toHaveBeenCalled();
        });

        it('hands off without dialing when outbound dialing is already known to be off', async () => {
            mockedSipOutboundEnabled.mockReturnValue(false);
            const onOutboundUnavailable = jest.fn();

            await dialPhoneNumber(makeStore() as never, '+15550100', jest.fn(), {onOutboundUnavailable});

            expect(onOutboundUnavailable).toHaveBeenCalled();
            expect(mockedDisplayGenericErrorModal).not.toHaveBeenCalled();
            expect(mockedFetch).not.toHaveBeenCalled();
        });
    });

    describe('registerTelLinkDialing', () => {
        let onStoreChange: () => void;
        let store: {dispatch: jest.Mock; getState: jest.Mock; subscribe: jest.Mock};
        let unsubscribe: jest.Mock;
        let addListenerSpy: jest.SpyInstance;
        let removeListenerSpy: jest.SpyInstance;

        const telClickListeners = (spy: jest.SpyInstance) => spy.mock.calls.filter(([type, , capture]) => type === 'click' && capture === true);

        beforeEach(() => {
            unsubscribe = jest.fn();
            store = {
                dispatch: jest.fn(),
                getState: jest.fn(() => ({})),
                subscribe: jest.fn((listener) => {
                    onStoreChange = listener;
                    return unsubscribe;
                }),
            };
            addListenerSpy = jest.spyOn(document, 'addEventListener');
            removeListenerSpy = jest.spyOn(document, 'removeEventListener');
        });

        afterEach(() => {
            addListenerSpy.mockRestore();
            removeListenerSpy.mockRestore();
        });

        it('intercepts tel: links only while outbound dialing is enabled', () => {
            registerTelLinkDialing(store as never, jest.fn());

            onStoreChange();
            onStoreChange();
            expect(telClickListeners(addListenerSpy)).toHaveLength(1);

            mockedSipOutboundEnabled.mockReturnValue(false);
            onStoreChange();
            expect(telClickListeners(removeListenerSpy)).toEqual([['click', telClickListeners(addListenerSpy)[0][1], true]]);
        });

        it('stops watching and removes the interceptor on cleanup', () => {
            const cleanup = registerTelLinkDialing(store as never, jest.fn());
            onStoreChange();

            cleanup();

            expect(unsubscribe).toHaveBeenCalled();
            expect(telClickListeners(removeListenerSpy)).toHaveLength(1);
        });

        it('leaves tel: links alone where interception is not supported', () => {
            mockedIsCallsPopOut.mockReturnValue(true);

            registerTelLinkDialing(store as never, jest.fn());
            onStoreChange();

            expect(telClickListeners(addListenerSpy)).toHaveLength(0);
        });
    });

    describe('trackSIPCallStatus', () => {
        const sipStatusAction = (status: string) => expect.objectContaining({
            type: PHONE_LEG_STATUS_CHANGED,
            data: expect.objectContaining({channelID: 'bot-dm', status}),
        });

        let client: EventEmitter & {channelID: string};
        let store: {dispatch: jest.Mock};

        beforeEach(() => {
            client = Object.assign(new EventEmitter(), {channelID: 'bot-dm'});
            store = {dispatch: jest.fn()};
            trackSIPCallStatus(store as never, client as unknown as CallClient);
        });

        it('stores each status change of the phone leg', () => {
            client.emit(CALL_EVENT.SIP_STATUS_CHANGED, 'ringing');
            client.emit(CALL_EVENT.SIP_STATUS_CHANGED, 'active');

            expect(store.dispatch).toHaveBeenNthCalledWith(1, sipStatusAction('ringing'));
            expect(store.dispatch).toHaveBeenNthCalledWith(2, sipStatusAction('active'));
        });

        it('stores the last status when the phone leg leaves', () => {
            client.emit(CALL_EVENT.SIP_LEFT, 'hangup');

            expect(store.dispatch).toHaveBeenCalledWith(sipStatusAction('hangup'));
        });

        it('ignores statuses it does not know', () => {
            client.emit(CALL_EVENT.SIP_STATUS_CHANGED, 'unknown');
            client.emit(CALL_EVENT.SIP_LEFT, '');

            expect(store.dispatch).not.toHaveBeenCalled();
        });
    });

    describe('watchPhoneCall', () => {
        class FakeClient extends EventEmitter {
            isConnected = true;
            disconnect = jest.fn(() => {
                this.emit(CALL_EVENT.DISCONNECTING);
                this.emit(CALL_EVENT.DISCONNECTED, DisconnectReason.CLIENT_INITIATED);
                return Promise.resolve();
            });
        }

        let client: FakeClient;
        const watch = (connecting: Promise<void> = Promise.resolve()) => watchPhoneCall(client as unknown as CallClient, 'bot-dm', 'call-1', connecting);

        beforeEach(() => {
            jest.useFakeTimers();
            client = new FakeClient();
            mockedHostEndCallForEveryone.mockResolvedValue({});
        });

        afterEach(() => {
            jest.useRealTimers();
        });

        it('ends the call on the server as soon as the caller starts leaving', () => {
            watch();

            client.emit(CALL_EVENT.DISCONNECTING);
            expect(mockedHostEndCallForEveryone).toHaveBeenCalledWith('bot-dm', 'call-1');

            client.emit(CALL_EVENT.DISCONNECTED, DisconnectReason.CLIENT_INITIATED);
            expect(mockedHostEndCallForEveryone).toHaveBeenCalledTimes(1);
        });

        it('ends the call on the server when the caller is disconnected without leaving', () => {
            watch();

            client.emit(CALL_EVENT.DISCONNECTED, DisconnectReason.CLIENT_INITIATED);

            expect(mockedHostEndCallForEveryone).toHaveBeenCalledWith('bot-dm', 'call-1');
        });

        it('does not end the call again when the server already deleted the room', () => {
            watch();

            client.emit(CALL_EVENT.DISCONNECTED, DisconnectReason.ROOM_DELETED);

            expect(mockedHostEndCallForEveryone).not.toHaveBeenCalled();
        });

        it('does not end the call again when the server removed the caller', () => {
            watch();

            client.emit(CALL_EVENT.DISCONNECTED, DisconnectReason.PARTICIPANT_REMOVED);

            expect(mockedHostEndCallForEveryone).not.toHaveBeenCalled();
        });

        it('ends the call when the join fails', async () => {
            const connecting = Promise.reject(new Error('join failed'));
            watch(connecting);

            await connecting.catch(() => {});

            expect(mockedHostEndCallForEveryone).toHaveBeenCalledWith('bot-dm', 'call-1');
        });

        it('ends the call when the caller cancels before joining', async () => {
            client.isConnected = false;
            const connecting = Promise.resolve();
            watch(connecting);

            await connecting;

            expect(mockedHostEndCallForEveryone).toHaveBeenCalledWith('bot-dm', 'call-1');
        });

        it('keeps the call once the join succeeds', async () => {
            const connecting = Promise.resolve();
            watch(connecting);

            await connecting;

            expect(mockedHostEndCallForEveryone).not.toHaveBeenCalled();
        });

        it('ends the call only once', async () => {
            const connecting = Promise.reject(new Error('join failed'));
            watch(connecting);

            await connecting.catch(() => {});
            client.emit(CALL_EVENT.DISCONNECTED, DisconnectReason.CLIENT_INITIATED);

            expect(mockedHostEndCallForEveryone).toHaveBeenCalledTimes(1);
        });

        it('leaves the call alone when the phone leg leaves; the server ends it', () => {
            watch();

            client.emit(CALL_EVENT.SIP_LEFT, 'hangup');

            expect(client.disconnect).not.toHaveBeenCalled();
            expect(mockedHostEndCallForEveryone).not.toHaveBeenCalled();
        });
    });

    describe('endPhoneCallAfterFailedJoin', () => {
        const store = {dispatch: jest.fn(), getState: jest.fn(() => ({}))};

        beforeEach(() => {
            mockedHostEndCallForEveryone.mockResolvedValue({});
        });

        it.each([
            {label: 'its channel', channelID: 'bot-dm'},
            {label: 'no channel', channelID: undefined},
        ])('ends the phone call this window placed when the widget reports an error for $label', async ({channelID}) => {
            await placeCall(store);

            endPhoneCallAfterFailedJoin(channelID);

            // The call ID keeps a late request from ending a newer call in the same channel.
            expect(mockedHostEndCallForEveryone).toHaveBeenCalledWith('bot-dm', 'call-id');
        });

        it('does not report the call as failed once it has been ended', async () => {
            await placeCall(store);
            endPhoneCallAfterFailedJoin('bot-dm');

            handlePhoneCallEnd(store as never, 'call-id', CallPostStatus.Failed);

            expect(mockedDisplayGenericErrorModal).not.toHaveBeenCalled();
        });

        it('ends the call only once', async () => {
            await placeCall(store);

            endPhoneCallAfterFailedJoin('bot-dm');
            endPhoneCallAfterFailedJoin('bot-dm');

            expect(mockedHostEndCallForEveryone).toHaveBeenCalledTimes(1);
        });

        it('leaves the phone call alone for an error from another channel', async () => {
            await placeCall(store);

            endPhoneCallAfterFailedJoin('other-channel');

            expect(mockedHostEndCallForEveryone).not.toHaveBeenCalled();
        });

        it('does nothing once the phone call has ended', async () => {
            await placeCall(store);
            handlePhoneCallEnd(store as never, 'call-id', CallPostStatus.Ended);

            endPhoneCallAfterFailedJoin('bot-dm');

            expect(mockedHostEndCallForEveryone).not.toHaveBeenCalled();
        });

        test('logs a failure to end the phone call without rejecting', async () => {
            const err = new Error('boom');
            mockedHostEndCallForEveryone.mockRejectedValue(err);
            await placeCall(store);

            await expect(endPhoneCallAfterFailedJoin('bot-dm')).resolves.toBeUndefined();

            expect(logErr).toHaveBeenCalledWith('failed to end phone call after a failed join', err);
        });
    });

    describe('handlePhoneCallEnd', () => {
        const store = {dispatch: jest.fn(), getState: jest.fn(() => ({}))};

        it.each([
            [CallPostStatus.NoAnswer, defineMessage({defaultMessage: 'No answer'}), defineMessage({defaultMessage: 'Nobody answered the call.'})],
            [CallPostStatus.Declined, defineMessage({defaultMessage: 'Call declined'}), defineMessage({defaultMessage: 'The number you called is busy or declined the call.'})],
            [CallPostStatus.Failed, defineMessage({defaultMessage: 'Unable to place phone call'}), defineMessage({defaultMessage: 'The call couldn\'t be placed. Please try again.'})],
        ])('tells the caller a call that ended as %s why', async (reason, title, message) => {
            await placeCall(store);

            handlePhoneCallEnd(store as never, 'call-id', reason);

            expect(mockedDisplayGenericErrorModal).toHaveBeenCalledWith(title, message);
            expect(store.dispatch).toHaveBeenCalledWith(mockedDisplayGenericErrorModal.mock.results[0].value);
        });

        it.each([
            CallPostStatus.Ended,
            CallPostStatus.Canceled,
        ])('says nothing about a call that ended as %s', async (reason) => {
            await placeCall(store);

            handlePhoneCallEnd(store as never, 'call-id', reason);

            expect(mockedDisplayGenericErrorModal).not.toHaveBeenCalled();
        });

        it('tells the caller why a call placed from the Desktop app ended', async () => {
            setDesktopAPI({joinCall: jest.fn()});
            await placeCall(store);

            handlePhoneCallEnd(store as never, 'call-id', CallPostStatus.Failed);

            expect(mockedDisplayGenericErrorModal).toHaveBeenCalledWith(
                defineMessage({defaultMessage: 'Unable to place phone call'}),
                defineMessage({defaultMessage: 'The call couldn\'t be placed. Please try again.'}),
            );
        });

        it('says nothing about a call this window did not place', async () => {
            await placeCall(store);

            handlePhoneCallEnd(store as never, 'other-call-id', CallPostStatus.Declined);

            expect(mockedDisplayGenericErrorModal).not.toHaveBeenCalled();
        });

        it('says how a call ended only once', async () => {
            await placeCall(store);

            handlePhoneCallEnd(store as never, 'call-id', CallPostStatus.Declined);
            handlePhoneCallEnd(store as never, 'call-id', CallPostStatus.Declined);

            expect(mockedDisplayGenericErrorModal).toHaveBeenCalledTimes(1);
        });
    });

    describe('leaveCallEndedByServer', () => {
        class FakeClient extends EventEmitter {
            channelID = 'bot-dm';
            isConnected = false;
            disconnect = jest.fn(() => {
                this.emit(CALL_EVENT.DISCONNECTING);
                this.emit(CALL_EVENT.DISCONNECTED, DisconnectReason.CLIENT_INITIATED);
                return Promise.resolve();
            });
        }

        const store = {dispatch: jest.fn(), getState: jest.fn(() => ({}))};
        let client: FakeClient;

        beforeEach(() => {
            client = new FakeClient();
            mockedHostEndCallForEveryone.mockResolvedValue({});

            // Forget any phone call an earlier test placed.
            handlePhoneCallEnd(store as never, 'call-id');
        });

        describe('in the browser', () => {
            beforeEach(() => {
                mockedGetCallsClient.mockReturnValue(client);
            });

            it('disconnects the client from the call that ended', () => {
                mockedGetCallIDForChannel.mockReturnValue('call-id');

                leaveCallEndedByServer(store as never, 'bot-dm', 'call-id');

                expect(client.disconnect).toHaveBeenCalledTimes(1);
            });

            it('disconnects the client from the phone call this window placed', async () => {
                await placeCall(store);

                leaveCallEndedByServer(store as never, 'bot-dm', 'call-id');

                expect(client.disconnect).toHaveBeenCalledTimes(1);
            });

            it('does not ask the server to end a phone call it already ended', async () => {
                await placeCall(store);
                watchPhoneCall(client as unknown as CallClient, 'bot-dm', 'call-id', new Promise(() => {}));

                leaveCallEndedByServer(store as never, 'bot-dm', 'call-id');

                expect(client.disconnect).toHaveBeenCalledTimes(1);
                expect(mockedHostEndCallForEveryone).not.toHaveBeenCalled();
            });

            it('stays in a newer call in the same channel', async () => {
                await placeCall(store);
                mockedGetCallIDForChannel.mockReturnValue('call-id');

                leaveCallEndedByServer(store as never, 'bot-dm', 'old-call-id');

                expect(client.disconnect).not.toHaveBeenCalled();
            });

            it('stays in a call in another channel', () => {
                mockedGetCallIDForChannel.mockReturnValue('call-id');

                leaveCallEndedByServer(store as never, 'other-channel', 'call-id');

                expect(client.disconnect).not.toHaveBeenCalled();
            });

            it('ignores a call_end without a call ID', () => {
                mockedGetCallIDForChannel.mockReturnValue('');

                leaveCallEndedByServer(store as never, 'bot-dm', '');

                expect(client.disconnect).not.toHaveBeenCalled();
            });

            it('leaves it to the main window from the popout', () => {
                mockedIsCallsPopOut.mockReturnValue(true);
                mockedGetCallIDForChannel.mockReturnValue('call-id');

                leaveCallEndedByServer(store as never, 'bot-dm', 'call-id');

                expect(client.disconnect).not.toHaveBeenCalled();
            });
        });

        describe('in the Desktop app', () => {
            let leaveCall: jest.Mock;

            beforeEach(() => {
                leaveCall = jest.fn();
                setDesktopAPI({joinCall: jest.fn(), leaveCall});
            });

            it('closes a widget still connecting to the phone call this window placed', async () => {
                await placeCall(store);

                leaveCallEndedByServer(store as never, 'bot-dm', 'call-id');

                expect(leaveCall).toHaveBeenCalledTimes(1);
            });

            it('closes the widget connected to the call that ended', () => {
                mockedChannelIDForCurrentCall.mockReturnValue('bot-dm');
                mockedGetCallIDForChannel.mockReturnValue('call-id');

                leaveCallEndedByServer(store as never, 'bot-dm', 'call-id');

                expect(leaveCall).toHaveBeenCalledTimes(1);
            });

            it('keeps a widget that has moved to a call in another channel', async () => {
                await placeCall(store);
                mockedChannelIDForCurrentCall.mockReturnValue('other-channel');

                leaveCallEndedByServer(store as never, 'bot-dm', 'call-id');

                expect(leaveCall).not.toHaveBeenCalled();
            });

            it('keeps the widget for a call_end of an older call', () => {
                mockedChannelIDForCurrentCall.mockReturnValue('bot-dm');
                mockedGetCallIDForChannel.mockReturnValue('call-id');

                leaveCallEndedByServer(store as never, 'bot-dm', 'old-call-id');

                expect(leaveCall).not.toHaveBeenCalled();
            });

            it('does nothing when not in a call', () => {
                mockedGetCallIDForChannel.mockReturnValue('call-id');

                leaveCallEndedByServer(store as never, 'bot-dm', 'call-id');

                expect(leaveCall).not.toHaveBeenCalled();
            });

            it('asks a legacy Desktop app to close the widget', async () => {
                setDesktopAPI(undefined);
                mockedShouldRenderDesktopWidget.mockReturnValue(true);
                await placeCall(store);

                leaveCallEndedByServer(store as never, 'bot-dm', 'call-id');

                expect(mockedSendDesktopEvent).toHaveBeenCalledWith('calls-leave-call', {callID: 'bot-dm'});
            });
        });
    });
});
