// Copyright (c) 2020-present Mattermost, Inc. All Rights Reserved.
// See LICENSE.txt for license information.

import type {ClientError} from '@mattermost/client';
import {DisconnectReason} from 'livekit-client';
import {getChannel as getChannelAction} from 'mattermost-redux/actions/channels';
import {isCurrentUserSystemAdmin} from 'mattermost-redux/selectors/entities/users';
import {defineMessage, MessageDescriptor} from 'react-intl';
import {
    displayCallsTestModeUser,
    displayGenericErrorModal,
    getCallsConfig,
    hostEndCallForEveryone,
    setClientConnecting,
} from 'src/actions';
import type CallClient from 'src/clients/call/call_client';
import {CALL_EVENT} from 'src/clients/call/constants';
import type {LiveKitSessionResponse} from 'src/clients/call/types';
import RestClient from 'src/clients/rest';
import {logErr, logWarn} from 'src/log';
import {toSIPCallStatus} from 'src/phone_utils';
import {
    channelIDForCurrentCall,
    clientConnecting,
    defaultEnabled,
    getCallIDForChannel,
    sipOutboundEnabled,
} from 'src/selectors';
import {phoneLegStatusChanged} from 'src/state/phone_legs/actions';
import type {Store} from 'src/types/mattermost-webapp';
import {CallPostStatus} from 'src/types/types';
import {
    getCallsClient,
    getPluginPath,
    isCallsPopOut,
    isMobile,
    sendDesktopEvent,
    shouldRenderDesktopWidget,
} from 'src/utils';

export type PhoneCallResponse = LiveKitSessionResponse & {
    call_id: string;
    channel_id: string;
};

export type TelParams = {
    trunk?: string;
    'phone-context'?: string;
    field?: string;
};

type ConnectPhoneCall = (channelID: string, session: PhoneCallResponse) => void;

// Who a number belongs to, when the call was started from a user's profile or
// a phone-number field. Shown on the widget and the call card.
export type PhoneCallTarget = {
    targetUserID?: string;
    label?: string;
};

export type DialPhoneNumberOptions = {

    // Replaces the error shown when outbound dialing turns out to be off, so a
    // tel: click can fall back to the OS dialer.
    onOutboundUnavailable?: () => void;
    target?: PhoneCallTarget;
};

type PhoneDialer = (number: string, target?: PhoneCallTarget) => Promise<void>;

let phoneDialer: PhoneDialer | undefined;

const ALLOWED_TEL_PARAMS: ReadonlyArray<keyof TelParams> = ['trunk', 'phone-context', 'field'];

const DIAL_ERROR_TITLE = defineMessage({defaultMessage: 'Unable to place phone call'});
const DIAL_FAILED_MESSAGE = defineMessage({defaultMessage: 'The call couldn\'t be placed. Please try again.'});
const NETWORK_ERROR_MESSAGE = defineMessage({defaultMessage: 'Couldn\'t reach the server. Check your connection and try again.'});
const OUTBOUND_UNAVAILABLE_MESSAGE = defineMessage({defaultMessage: 'Phone calls aren\'t available. Contact your system admin.'});

const INVALID_TARGET_MESSAGE = defineMessage({defaultMessage: 'The person you\'re trying to call couldn\'t be found.'});

const NO_ANSWER_TITLE = defineMessage({defaultMessage: 'No answer'});
const NO_ANSWER_MESSAGE = defineMessage({defaultMessage: 'Nobody answered the call.'});
const DECLINED_TITLE = defineMessage({defaultMessage: 'Call declined'});
const DECLINED_MESSAGE = defineMessage({defaultMessage: 'The number you called is busy or declined the call.'});

const SERVER_ERROR_MESSAGES = new Map<string, MessageDescriptor>([
    ['invalid_number', defineMessage({defaultMessage: 'That doesn\'t look like a valid phone number.'})],
    ['ambiguous_number', defineMessage({defaultMessage: 'Start international numbers with + and the country code.'})],
    ['sip_number_not_allowed', defineMessage({defaultMessage: 'Calling this number isn\'t permitted.'})],
    ['sip_team_not_allowed', defineMessage({defaultMessage: 'You don\'t have permission to place phone calls.'})],
    ['outbound_disabled', OUTBOUND_UNAVAILABLE_MESSAGE],
    ['sip_license_required', defineMessage({defaultMessage: 'Phone calls require an Enterprise Advanced license. Contact your system admin.'})],
    ['outbound_not_configured', OUTBOUND_UNAVAILABLE_MESSAGE],
    ['call_in_progress', defineMessage({defaultMessage: 'You\'re already on a phone call.'})],
    ['invalid_target', INVALID_TARGET_MESSAGE],
]);

// The phone call this window placed whose outcome it hasn't shown yet. Only the
// window that placed a call tells the caller how it ended, and only once.
let unreportedCallID = '';
let unreportedChannelID = '';

// Clients leaving a call the server has already ended, so watchPhoneCall
// doesn't ask the server to end it again.
const clientsLeavingEndedCall = new WeakSet<CallClient>();

function claimCallOutcome(callID: string) {
    if (!callID || callID !== unreportedCallID) {
        return false;
    }
    unreportedCallID = '';
    unreportedChannelID = '';
    return true;
}

type CallOutcomeMessage = {
    title: MessageDescriptor;
    message: MessageDescriptor;
};

function callOutcomeMessage(reason: CallPostStatus): CallOutcomeMessage | undefined {
    switch (reason) {
    case CallPostStatus.NoAnswer:
        return {title: NO_ANSWER_TITLE, message: NO_ANSWER_MESSAGE};
    case CallPostStatus.Declined:
        return {title: DECLINED_TITLE, message: DECLINED_MESSAGE};
    case CallPostStatus.Failed:
        return {title: DIAL_ERROR_TITLE, message: DIAL_FAILED_MESSAGE};
    case CallPostStatus.Calling:
    case CallPostStatus.Ended:
    case CallPostStatus.Canceled:
        return undefined;
    default: {
        const exhaustive: never = reason;
        logWarn(`unknown phone call end reason: ${exhaustive}`);
        return undefined;
    }
    }
}

// Tells the caller why the phone call they placed from this window ended,
// using the reason the server sent with call_end.
export function handlePhoneCallEnd(store: Store, callID: string, reason?: CallPostStatus) {
    if (!claimCallOutcome(callID) || !reason) {
        return;
    }

    const outcome = callOutcomeMessage(reason);
    if (outcome) {
        store.dispatch(displayGenericErrorModal(outcome.title, outcome.message));
    }
}

// The client normally leaves an ended call when LiveKit deletes the room. It misses
// that if the delete fails, or if it finishes joining after the delete and lands in
// an empty room LiveKit recreated, which leaves it stuck in a call that's gone.
// Must run before call_end is applied to the store, which drops the call's ID.
export function leaveCallEndedByServer(store: Store, channelID: string, callID: string) {
    if (!callID || isCallsPopOut()) {
        return;
    }

    const state = store.getState();
    const isPlacedCall = callID === unreportedCallID && channelID === unreportedChannelID;
    if (!isPlacedCall && getCallIDForChannel(state, channelID) !== callID) {
        return;
    }

    const client = getCallsClient();
    if (client) {
        if (client.channelID === channelID) {
            clientsLeavingEndedCall.add(client);
            client.disconnect();
        }
        return;
    }

    // The Desktop widget's channel is only known here once it has connected, so a
    // widget still connecting is matched by the phone call this window placed.
    const currentChannelID = channelIDForCurrentCall(state);
    if (currentChannelID ? currentChannelID !== channelID : !isPlacedCall) {
        return;
    }

    if (window.desktopAPI?.leaveCall) {
        window.desktopAPI.leaveCall();
    } else if (shouldRenderDesktopWidget()) {
        // DEPRECATED: legacy Desktop API logic (<= 5.6.0)
        sendDesktopEvent('calls-leave-call', {callID: channelID});
    }
}

export function placePhoneCall(number: string, target?: PhoneCallTarget) {
    const body: Record<string, string> = {number};
    if (target?.targetUserID) {
        body.target_user_id = target.targetUserID;
    }
    if (target?.label) {
        body.display_label = target.label;
    }

    return RestClient.fetch<PhoneCallResponse>(
        `${getPluginPath()}/phone-call`,
        {method: 'post', body: JSON.stringify(body)},
    );
}

export function phoneCallErrorMessage(err: unknown): MessageDescriptor {
    const clientErr = err as Partial<ClientError> | undefined;
    const id = clientErr?.server_error_id;
    if (id && SERVER_ERROR_MESSAGES.has(id)) {
        return SERVER_ERROR_MESSAGES.get(id)!;
    }

    // Without a status code the request never got an answer from the server.
    if (err && !clientErr?.status_code) {
        return NETWORK_ERROR_MESSAGE;
    }

    return DIAL_FAILED_MESSAGE;
}

function safeDecodeURIComponent(value: string) {
    try {
        return decodeURIComponent(value);
    } catch {
        return value;
    }
}

// Only parameters the server re-authorizes are kept, since a tel: link can be
// authored by anyone.
export function parseTelHref(href: string): {number: string; params: TelParams} {
    const [rawNumber, ...rawParams] = href.replace(/^tel:/i, '').split(';');

    const params: TelParams = {};
    for (const rawParam of rawParams) {
        const [key, value = ''] = rawParam.split('=');
        if (ALLOWED_TEL_PARAMS.includes(key as keyof TelParams)) {
            params[key as keyof TelParams] = safeDecodeURIComponent(value);
        }
    }

    return {number: safeDecodeURIComponent(rawNumber).trim(), params};
}

// Listens on document in the capture phase so it runs before core's own tel:
// click handler, which would otherwise hand the number to the OS dialer.
export function installTelLinkInterceptor(onDial: (number: string, params: TelParams, href: string) => void) {
    const handleClick = (e: MouseEvent) => {
        const link = (e.target as Element | null)?.closest?.('a[href^="tel:"]');
        if (!link) {
            return;
        }

        const href = link.getAttribute('href') ?? '';
        const {number, params} = parseTelHref(href);
        if (!number) {
            return;
        }

        e.preventDefault();
        e.stopPropagation();
        onDial(number, params, href);
    };

    document.addEventListener('click', handleClick, true);
    return () => document.removeEventListener('click', handleClick, true);
}

// Opens the link the way core would have: in a new tab, which hands it to the OS dialer.
export function openInOSDialer(href: string) {
    window.open(href, '_blank', 'noreferrer');
}

// Whether this window can place a phone call. Mobile is left out of
// telLinkInterceptionSupported only so tel: links reach the phone's own dialer.
export function phoneDialingSupported() {
    return !isCallsPopOut();
}

export function telLinkInterceptionSupported() {
    return phoneDialingSupported() && !isMobile();
}

// Lets UI code that has no store or connect function in hand (the call card,
// core's call menus) dial through the plugin. Returns a cleanup function.
export function registerPhoneDialer(dialer: PhoneDialer) {
    phoneDialer = dialer;
    return () => {
        if (phoneDialer === dialer) {
            phoneDialer = undefined;
        }
    };
}

export function dialFromUI(number: string, target?: PhoneCallTarget) {
    if (!phoneDialer) {
        logErr('dialFromUI: no phone dialer registered');
        return Promise.resolve();
    }
    return phoneDialer(number, target);
}

export async function dialPhoneNumber(
    store: Store,
    number: string,
    connect: ConnectPhoneCall,
    {onOutboundUnavailable, target}: DialPhoneNumberOptions = {},
) {
    const state = store.getState();
    const showError = (message: MessageDescriptor) => store.dispatch(displayGenericErrorModal(DIAL_ERROR_TITLE, message));
    const handleOutboundUnavailable = () => {
        if (onOutboundUnavailable) {
            onOutboundUnavailable();
        } else {
            showError(OUTBOUND_UNAVAILABLE_MESSAGE);
        }
    };

    if (!sipOutboundEnabled(state)) {
        handleOutboundUnavailable();
        return;
    }

    if (!defaultEnabled(state) && !isCurrentUserSystemAdmin(state)) {
        store.dispatch(displayCallsTestModeUser());
        return;
    }

    if (channelIDForCurrentCall(state)) {
        showError(defineMessage({defaultMessage: 'You\'re already in a call. Leave it before placing a phone call.'}));
        return;
    }

    if (clientConnecting(state)) {
        return;
    }

    store.dispatch(setClientConnecting(true));

    let session: PhoneCallResponse;
    try {
        session = await placePhoneCall(number, target);
    } catch (err) {
        logErr('failed to place phone call', err);
        store.dispatch(setClientConnecting(false));

        // The config is only fetched on load, so an admin may have turned dialing off, or the
        // license may have lapsed, since. A missing trunk always shows the error, even for tel:
        // links, so admins notice it.
        const serverErrorID = (err as Partial<ClientError> | undefined)?.server_error_id;
        if (serverErrorID === 'outbound_disabled') {
            store.dispatch(getCallsConfig());
            handleOutboundUnavailable();
            return;
        }

        // Direct dialing keeps the license-specific message; tel: links fall back to the OS dialer.
        if (serverErrorID === 'sip_license_required') {
            store.dispatch(getCallsConfig());
            if (onOutboundUnavailable) {
                onOutboundUnavailable();
                return;
            }
        }

        showError(phoneCallErrorMessage(err));
        return;
    }

    unreportedCallID = session.call_id;
    unreportedChannelID = session.channel_id;

    await store.dispatch(getChannelAction(session.channel_id));
    connect(session.channel_id, session);
}

// Keeps tel: links dialing through the plugin while outbound dialing is enabled.
// A click that finds dialing has since been turned off falls back to the OS
// dialer. Returns a cleanup function.
export function registerTelLinkDialing(store: Store, connect: ConnectPhoneCall) {
    const supported = telLinkInterceptionSupported();
    const dialTelLink = (number: string, _params: TelParams, href: string) => dialPhoneNumber(store, number, connect, {onOutboundUnavailable: () => openInOSDialer(href)});

    let uninstall: (() => void) | undefined;
    const unsubscribe = store.subscribe(() => {
        const enabled = supported && sipOutboundEnabled(store.getState());
        if (enabled && !uninstall) {
            uninstall = installTelLinkInterceptor(dialTelLink);
        } else if (!enabled && uninstall) {
            uninstall();
            uninstall = undefined;
        }
    });

    return () => {
        unsubscribe();
        uninstall?.();
    };
}

export function trackSIPCallStatus(store: Pick<Store, 'dispatch'>, client: CallClient) {
    const onStatus = (status: string) => {
        const sipStatus = toSIPCallStatus(status);
        if (sipStatus) {
            store.dispatch(phoneLegStatusChanged(client.channelID, sipStatus));
        }
    };
    client.on(CALL_EVENT.SIP_STATUS_CHANGED, onStatus);
    client.on(CALL_EVENT.SIP_LEFT, onStatus);
    return () => {
        client.off(CALL_EVENT.SIP_STATUS_CHANGED, onStatus);
        client.off(CALL_EVENT.SIP_LEFT, onStatus);
    };
}

// Ends the phone call this window placed when the caller's join fails before
// watchPhoneCall takes over: setting up the call failed, Desktop declined the join,
// or the Desktop widget reported a failure, which it reports only to the window that
// placed the call. Left alone, the server keeps the call until its no-answer timer,
// refusing a redial and then reporting it as failed on top of the join's own error.
export async function endPhoneCallAfterFailedJoin(channelID?: string) {
    if (!unreportedCallID || (channelID && channelID !== unreportedChannelID)) {
        return;
    }

    const callID = unreportedCallID;
    const callChannelID = unreportedChannelID;
    unreportedCallID = '';
    unreportedChannelID = '';
    try {
        await hostEndCallForEveryone(callChannelID, callID);
    } catch (err) {
        logErr('failed to end phone call after a failed join', err);
    }
}

// Ends the phone call once the caller's client leaves it or never joins it. The
// server dials only after the caller has joined and ends the call itself when the
// phone leg fails or leaves, so there is nothing to watch for on the phone side.
export function watchPhoneCall(client: CallClient, channelID: string, callID: string, connecting: Promise<void>) {
    let ended = false;

    const endPhoneCall = () => {
        if (ended) {
            return;
        }
        ended = true;
        if (clientsLeavingEndedCall.has(client)) {
            return;
        }
        hostEndCallForEveryone(channelID, callID).catch((err) => logErr('failed to end phone call', err));
    };

    // connect resolves without joining when the caller cancels mid-connect.
    connecting.then(() => {
        if (!client.isConnected) {
            endPhoneCall();
        }
    }, endPhoneCall);

    // Ending the call deletes the room, which hangs up the phone, so don't wait
    // for the LiveKit leave to finish first.
    client.on(CALL_EVENT.DISCONNECTING, endPhoneCall);

    client.on(CALL_EVENT.DISCONNECTED, (reason?: DisconnectReason) => {
        // A deleted room means the server has already ended the call.
        if (reason !== DisconnectReason.ROOM_DELETED && reason !== DisconnectReason.PARTICIPANT_REMOVED) {
            endPhoneCall();
        }
    });
}
