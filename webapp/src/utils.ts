// Copyright (c) 2020-present Mattermost, Inc. All Rights Reserved.
// See LICENSE.txt for license information.

/* eslint-disable max-lines */

import {makeCallsBaseAndBadgeRGB, rgbToCSS} from '@mattermost/calls-common';
import {CallJobMetadata, CallRecordingPostProps, SessionState, UserSessionState} from '@mattermost/calls-common/lib/types';
import {Channel} from '@mattermost/types/channels';
import {Post} from '@mattermost/types/posts';
import {GlobalState} from '@mattermost/types/store';
import {Team} from '@mattermost/types/teams';
import {UserProfile} from '@mattermost/types/users';
import {IDMappedObjects} from '@mattermost/types/utilities';
import {DateTime, Duration, DurationLikeObject} from 'luxon';
import {General} from 'mattermost-redux/constants';
import {getRedirectChannelNameForTeam} from 'mattermost-redux/selectors/entities/channels';
import {getCurrentRelativeTeamUrl, getCurrentTeamId, getTeam} from 'mattermost-redux/selectors/entities/teams';
import {IntlShape} from 'react-intl';
import {compareSemVer, parseSemVer} from 'semver-parser';
import type CallClient from 'src/clients/call';
import {SCREEN_SHARE_AUDIO_CAPTURE_OPTIONS} from 'src/clients/call/constants';
import RestClient from 'src/clients/rest';
import {STORAGE_CALLS_LOWER_HAND_ON_UNMUTE, STORAGE_CALLS_MIRROR_VIDEO, STORAGE_CALLS_SHARE_AUDIO_WITH_SCREEN} from 'src/constants';
import {CallPostStatus, CallsPostProps} from 'src/types/types';
import {notificationSounds} from 'src/webapp_globals';

import {logDebug, logErr, logInfo, logWarn} from './log';
import {pluginId, version as pluginVersion} from './manifest';
import JoinSelfSound from './sounds/join_self.mp3';
import JoinUserSound from './sounds/join_user.mp3';
import LeaveSelfSound from './sounds/leave_self.mp3';

export function getPluginPath() {
    return `${window.basename || ''}/plugins/${pluginId}`;
}

export function getTeamRelativeURL(team?: Team) {
    if (!team) {
        return '';
    }

    return `/${team.name}`;
}

export function getPopOutURL(team: Team, channel: Channel) {
    return `${window.basename || ''}/${team.name}/${pluginId}/expanded/${channel.id}`;
}

export function getChannelURL(state: GlobalState, channel?: Channel, teamId?: string) {
    let channelURL;
    if (channel && (channel.type === 'D' || channel.type === 'G')) {
        channelURL = getCurrentRelativeTeamUrl(state) + '/channels/' + channel.name;
    } else if (channel && teamId) {
        const team = getTeam(state, teamId);
        channelURL = getTeamRelativeURL(team) + '/channels/' + channel.name;
    } else if (teamId) {
        const team = getTeam(state, teamId);
        const redirectChannel = getRedirectChannelNameForTeam(state, teamId);
        channelURL = getTeamRelativeURL(team) + `/channels/${redirectChannel}`;
    } else {
        const currentTeamId = getCurrentTeamId(state);
        const redirectChannel = getRedirectChannelNameForTeam(state, currentTeamId);
        channelURL = getCurrentRelativeTeamUrl(state) + `/channels/${redirectChannel}`;
    }
    if (channelURL.startsWith('//')) {
        channelURL = channelURL.slice(1);
    }
    return channelURL;
}

export function getCallsClient(): CallClient | undefined {
    let callsClient;
    try {
        // TODO: Remove this once CallsClient is removed.
        callsClient = getCallsWindow().callsClient as unknown as CallClient | undefined;
    } catch (err) {
        logErr(err);
    }
    return callsClient;
}

/**
 * Listens to the call client until the returned function runs or this window's page goes. In a
 * popped-out window the client lives in the opener, and closing the window runs no React
 * cleanups, so its listeners would otherwise stay on the client for the rest of the call.
 */
export function listenToCallClient(client: CallClient, event: string, listener: Parameters<CallClient['on']>[1]): () => void {
    const stop = () => {
        client.off(event, listener);
        window.removeEventListener('pagehide', stop);
    };
    client.on(event, listener);
    window.addEventListener('pagehide', stop);
    return stop;
}

export function getCallsClientChannelID(): string {
    return getCallsClient()?.channelID || '';
}

// True when this renderer owns the live LiveKit client for the channel (directly via
// window.callsClient, or the opener's in a popout). When so, participant state is driven by
// LiveKit events and the channel-wide join/leave broadcast must be ignored to avoid racing it.
export function hasLiveCallClient(channelID: string): boolean {
    return getCallsClient()?.channelID === channelID;
}

// The server's unmuted/raised_hand are stale (those fields live in LiveKit now), so call
// this after loading server call state to overlay the live values for the current call.
export function resyncLiveCallState(channelID: string) {
    if (hasLiveCallClient(channelID)) {
        getCallsClient()?.reSyncMuteAndHandState();
    }
}

export function getCallsClientSessionID(): string {
    return getCallsClient()?.getSessionID() || '';
}

export function getCallsClientInitTime(): number {
    return getCallsClient()?.initTime || 0;
}

export function isCallsPopOut(): boolean {
    try {
        return window.opener && window.opener.callsClient;
    } catch (err) {
        // This can happen if the MM window already has an opener on a different origin (e.g. user clicked a link on a calendar app to open MM).
        // In this case, we know we are not in the expanded view so we can directly return window.callsClient.
        if (err instanceof Error && err.name === 'SecurityError' && err.message.includes('Blocked a frame with origin')) {
            // Avoid spamming the console with this error.
            return false;
        }

        logErr(err);

        return false;
    }
    return false;
}

export function getCallsWindow(): Window {
    try {
        if (window.opener && window.opener.callsClient) {
            return window.opener;
        }
    } catch (err) {
        // This can happen if the MM window already has an opener on a different origin (e.g. user clicked a link on a calendar app to open MM).
        // In this case, we know we are not in the expanded view so we can directly return window.callsClient.
        if (err instanceof Error && err.name === 'SecurityError' && err.message.includes('Blocked a frame with origin')) {
            // Avoid spamming the console with this error.
            return window;
        }

        logErr(err);
    }

    return window;
}

export function shouldRenderCallsIncoming() {
    try {
        const win = getCallsWindow();
        const nonChannels = window.location.pathname.startsWith('/boards') || window.location.pathname.startsWith('/playbooks') || window.location.pathname.includes(`${pluginId}/expanded/`);
        if (win.desktop && nonChannels) {
            // don't render when we're in desktop, or in boards or playbooks, or in the expanded view.
            // (can be simplified, but this is clearer)
            return false;
        }
        return true;
    } catch (err) {
        logErr(err);
        return false;
    }
}

export function getUserDisplayName(user: UserProfile | undefined, shortForm?: boolean) {
    if (!user) {
        return '';
    }

    if (user.first_name && user.last_name) {
        return shortForm ? `${user.first_name} ${user.last_name[0]}.` : `${user.first_name} ${user.last_name}`;
    }

    return user.username;
}

export function getExpandedChannelID() {
    const pattern = `${pluginId}/expanded/`;
    const idx = window.location.pathname.indexOf(pattern);
    if (idx < 0) {
        return '';
    }
    return window.location.pathname.substr(idx + pattern.length);
}

export function alphaSortSessions(profiles: IDMappedObjects<UserProfile>) {
    return (elA: UserSessionState, elB: UserSessionState) => {
        const profileA = profiles[elA.user_id];
        const profileB = profiles[elB.user_id];
        const nameA = getUserDisplayName(profileA);
        const nameB = getUserDisplayName(profileB);
        return nameA.localeCompare(nameB);
    };
}

// In DM calls, always list current user first, then the other participant.
export function selfFirstSortSessions(currentUserID: string) {
    return (elA: UserSessionState, elB: UserSessionState) => {
        if (elA.user_id === elB.user_id) {
            return 0;
        }
        if (elA.user_id === currentUserID) {
            return -1;
        }
        if (elB.user_id === currentUserID) {
            return 1;
        }
        return 0;
    };
}

export function stateSortSessions(presenterID: string, considerReaction = false) {
    return (stateA: UserSessionState, stateB: UserSessionState) => {
        if (stateA.session_id === presenterID) {
            return -1;
        } else if (stateB.session_id === presenterID) {
            return 1;
        }

        if (stateA.raised_hand && !stateB.raised_hand) {
            return -1;
        } else if (stateB.raised_hand && !stateA.raised_hand) {
            return 1;
        } else if (stateA.raised_hand && stateB.raised_hand) {
            return stateA.raised_hand - stateB.raised_hand;
        }

        if (stateA.unmuted && !stateB.unmuted) {
            return -1;
        } else if (stateB.unmuted && !stateA.unmuted) {
            return 1;
        }

        if (considerReaction) {
            if (stateA.reaction && !stateB.reaction) {
                return -1;
            } else if (stateB.reaction && !stateA.reaction) {
                return 1;
            } else if (stateA.reaction && stateB.reaction) {
                return stateA.reaction.timestamp - stateB.reaction.timestamp;
            }
        }

        return 0;
    };
}

export async function getScreenStream(sourceID?: string, withAudio?: boolean): Promise<MediaStream | null> {
    logDebug(`getScreenStream called with sourceID: ${sourceID}, withAudio: ${withAudio}`);
    let screenStream: MediaStream | null = null;

    if (window.desktop) {
        logDebug('getScreenStream: using Electron getUserMedia');
        try {
            // electron
            const options = {
                chromeMediaSource: 'desktop',
            } as Record<string, unknown>;
            if (sourceID) {
                options.chromeMediaSourceId = sourceID;
            }
            screenStream = await navigator.mediaDevices.getUserMedia({
                video: {
                    mandatory: options,
                } as Record<string, unknown>,
                audio: withAudio ? {mandatory: options} as Record<string, unknown> : false,
            });
        } catch (err) {
            logErr('getScreenStream error:', err);
            throw err;
        }
    } else {
        // browser
        logDebug(`getScreenStream: using browser getDisplayMedia with audio: ${Boolean(withAudio)}`);
        try {
            screenStream = await navigator.mediaDevices.getDisplayMedia({
                video: true,
                audio: withAudio ? SCREEN_SHARE_AUDIO_CAPTURE_OPTIONS : false,
            });
            logDebug(`getScreenStream: received stream with ${screenStream?.getVideoTracks().length} video tracks and ${screenStream?.getAudioTracks().length} audio tracks`);
        } catch (err) {
            logErr('getScreenStream error:', err);
        }
    }

    return screenStream;
}

export function isDMChannel(channel?: Channel) {
    return channel?.type === General.DM_CHANNEL;
}

export function isGMChannel(channel?: Channel) {
    return channel?.type === General.GM_CHANNEL;
}

// Group message and channel calls, where cameras are sent at a lower resolution and received only when shown.
// An unknown channel counts as a DM, so DM video doesn't change while the channel loads.
export function isNonDMChannel(channel?: Channel) {
    return Boolean(channel) && !isDMChannel(channel);
}

export function isDmGmChannel(channel?: Channel) {
    return isDMChannel(channel) || isGMChannel(channel);
}

export function isPublicChannel(channel?: Channel) {
    return channel?.type === 'O';
}

export function isPrivateChannel(channel?: Channel) {
    return channel?.type === 'P';
}

export async function getProfilesByIds(state: GlobalState, ids: string[]): Promise<UserProfile[]> {
    const profiles = [];
    const missingIds = [];
    for (const id of ids) {
        const profile = state.entities.users.profiles[id];
        if (profile) {
            profiles.push(profile);
        } else {
            missingIds.push(id);
        }
    }
    if (missingIds.length > 0) {
        profiles.push(...(await RestClient.getProfilesByIds(missingIds)));
    }
    return profiles;
}

export function getUserIDsForSessions(sessions: SessionState[]) {
    const idsMap: {[id: string]: boolean} = {};
    for (const session of sessions) {
        idsMap[session.user_id] = true;
    }
    return Object.keys(idsMap);
}

export function getUserIdFromDM(dmName: string, currentUserId: string) {
    const ids = dmName.split('__');
    let otherUserId = '';
    if (ids[0] === currentUserId) {
        otherUserId = ids[1];
    } else {
        otherUserId = ids[0];
    }
    return otherUserId;
}

export function isFirefox() {
    return navigator.userAgent.toLowerCase().indexOf('firefox') > -1;
}

export function split<T>(list: T[], i: number, pad = false): [list: T[], overflowed?: T[]] {
    if (list.length <= i + (pad ? 1 : 0)) {
        return [list];
    }
    return [list.slice(0, i), list.slice(i)];
}

export function playSound(name: string) {
    let src = '';
    switch (name) {
    case 'leave_self':
        src = LeaveSelfSound;
        break;
    case 'join_self':
        src = JoinSelfSound;
        break;
    case 'join_user':
        src = JoinUserSound;
        break;
    default:
        logErr(`sound ${name} not found`);
        return;
    }

    const audio = new Audio(src);

    // Blocked until the page has been interacted with; a missed sound isn't an error.
    audio.play().catch((err) => logDebug(`sound ${name} not played`, err));
    audio.onended = () => {
        audio.src = '';
        audio.remove();
    };
}

export function shouldRenderDesktopWidget() {
    return desktopGTE(5, 3);
}

export function desktopGTE(major: number, minor: number) {
    const win = getCallsWindow();
    if (!win.desktop) {
        return false;
    }

    const version = parseSemVer(win.desktop.version);

    if (version.major < major) {
        return false;
    }

    return version.major > major || version.minor >= minor;
}

// Desktop 6.4.2 added the optional pluginID to joinCall; earlier versions reject unknown keys.
export function desktopAcceptsPluginID() {
    const win = getCallsWindow();
    if (!win.desktop) {
        return false;
    }

    return compareSemVer(win.desktop.version, '6.4.2') >= 0;
}

// DEPRECATED: legacy Desktop API logic (<= 5.6.0)
export function sendDesktopEvent(event: string, data?: Record<string, unknown>) {
    const win = getCallsWindow();
    win.postMessage(
        {
            type: event,
            message: data,
        },
        win.location.origin,
    );
}

export function sendDesktopError(channelID?: string, errMsg?: string) {
    if (window.desktopAPI?.sendCallsError) {
        logDebug('desktopAPI.sendCallsError');
        window.desktopAPI.sendCallsError('client-error', channelID, errMsg);
    } else {
        // DEPRECATED: legacy Desktop API logic (<= 5.6.0)
        sendDesktopEvent('calls-error', {
            err: 'client-error',
            callID: channelID,
            errMsg,
        });
    }
}

export function capitalize(input: string) {
    return input.charAt(0).toUpperCase() + input.slice(1);
}

export function untranslatable(msg: string) {
    return msg;
}

export function getTranslations(locale: string) {
    try {
        logDebug(`loading translations file for locale '${locale}'`);

        // Remapping some language codes to their actual file.
        // This is needed as Mattermost product uses different codes for
        // certain languages such as simplified and traditional Chinese.
        switch (locale) {
        case 'zh-CN':
            locale = 'zh_Hans';
            break;
        case 'zh-TW':
            locale = 'zh_Hant';
            break;
        case 'pt-BR':
            locale = 'pt_BR';
            break;
        }

        // synchronously loading all translation files from bundle (MM-50811).
        // eslint-disable-next-line global-require
        return require(`../i18n/${locale}.json`);
    } catch (err) {
        logWarn(`failed to open translations file for locale '${locale}'`, err);
        return {};
    }
}

export function setCallsGlobalCSSVars(baseColor: string) {
    const {baseColorRGB, badgeBgRGB} = makeCallsBaseAndBadgeRGB(baseColor);

    // Setting CSS variables for calls background.
    const rootEl = document.querySelector(':root') as HTMLElement;
    rootEl?.style.setProperty('--calls-bg', rgbToCSS(baseColorRGB));
    rootEl?.style.setProperty('--calls-bg-rgb', `${baseColorRGB.r},${baseColorRGB.g},${baseColorRGB.b}`);
    rootEl?.style.setProperty('--calls-badge-bg', rgbToCSS(badgeBgRGB));
}

// momentjs's 'a few seconds' threshold
const aFewSecondsThreshold = 1000 * 44;
const aFewSecondsDur = Duration.fromObject({milliseconds: aFewSecondsThreshold});
const oneMinute = Duration.fromObject({minutes: 1});

// Adapted from https://github.com/moment/luxon/issues/1134
export function toHuman(intl: IntlShape, dur: Duration, smallestUnit = 'seconds', opts = {}): string {
    if (dur < aFewSecondsDur) {
        return intl.formatMessage({defaultMessage: 'a few seconds'});
    } else if (dur < oneMinute) {
        dur = oneMinute;
    }

    const units = ['years', 'months', 'days', 'hours', 'minutes', 'seconds', 'milliseconds'];
    const smallestIdx = units.indexOf(smallestUnit);
    const unitsIdxs = units as (keyof DurationLikeObject)[];
    const entries = Object.entries(
        dur.shiftTo(...unitsIdxs).normalize().toObject(),
    ).filter(([_unit, amount], idx) => amount > 0 && idx <= smallestIdx);
    const dur2 = Duration.fromObject(
        entries.length === 0 ? {[smallestUnit]: 0} : Object.fromEntries(entries),
    );
    return dur2.toHuman(opts);
}

export function callStartedTimestampFn(intl: IntlShape, startAt?: number) {
    let startAtMillis = startAt || Date.now();
    if (Date.now() - startAtMillis < aFewSecondsThreshold) {
        return intl.formatMessage({defaultMessage: 'a few seconds ago'});
    } else if (Date.now() - startAtMillis < 60 * 1000) {
        startAtMillis = Date.now() - (60 * 1000);
    }

    return DateTime.fromMillis(startAtMillis).toRelative() || '';
}

export function userAgent(): string {
    return window.navigator.userAgent;
}

export function isDesktopApp(): boolean {
    return userAgent().indexOf('Mattermost') !== -1 && userAgent().indexOf('Electron') !== -1;
}

// Returns true if the user is using Mattermost from the web browser on a mobile device.
export function isMobile(): boolean {
    return userAgent().indexOf('iPhone') !== -1 || userAgent().indexOf('iPad') !== -1 || userAgent().indexOf('Android') !== -1;
}

export function sleep(ms: number) {
    return new Promise((resolve) => setTimeout(resolve, ms));
}

export const maxAttemptsReachedErr = new Error('maximum retry attempts reached');

export async function runWithRetry(fn: () => any, retryIntervalMs = 100, maxAttempts = 10) {
    for (let i = 1; i < maxAttempts + 1; i++) {
        try {
            // eslint-disable-next-line no-await-in-loop
            return await fn();
        } catch (err) {
            const waitMs = Math.floor((retryIntervalMs * i) + (Math.random() * retryIntervalMs));
            logErr(err);
            logDebug(`run failed (${i}), retrying in ${waitMs}ms`);
            // eslint-disable-next-line no-await-in-loop
            await sleep(waitMs);
        }
    }

    throw maxAttemptsReachedErr;
}

export function notificationsStopRinging() {
    notificationSounds?.stopRing();

    // window.e2eNotificationsSoundStoppedAt is added when running the e2e tests
    if (window.e2eNotificationsSoundStoppedAt) {
        window.e2eNotificationsSoundStoppedAt.push(Date.now());
    }
}

function isValidObject(v: unknown): v is {[key: string]: CallJobMetadata} {
    return typeof v === 'object' && !Array.isArray(v) && v !== null;
}

function getJobMetadataMap(obj: {[key: string]: CallJobMetadata}) {
    const out : {[key: string]: CallJobMetadata} = {};
    for (const [key, value] of Object.entries(obj)) {
        out[key] = {
            file_id: typeof value?.file_id === 'string' ? value.file_id : '',
            post_id: typeof value?.post_id === 'string' ? value.post_id : '',
            ...(typeof value?.rec_id === 'string') && {rec_id: value.rec_id},
            ...(typeof value?.tr_id === 'string') && {tr_id: value.tr_id},
        };
    }
    return out;
}

function getCallStatusFromPostProps(props: Post['props']) {
    if (!props || !('call_status' in props)) {
        return '';
    }

    if (typeof props.call_status !== 'string') {
        return '';
    }

    if (!Object.values<unknown>(CallPostStatus).includes(props.call_status)) {
        return '';
    }
    return props.call_status as CallPostStatus;
}

function getStringProp(props: Post['props'], key: string): string | undefined {
    const value = props?.[key];
    return typeof value === 'string' && value ? value : undefined;
}

export function getCallPropsFromPost(post: Post): CallsPostProps {
    return {
        title: typeof post.props?.title === 'string' ? post.props.title : '',
        start_at: typeof post.props?.start_at === 'number' ? post.props.start_at : 0,
        end_at: typeof post.props?.end_at === 'number' ? post.props.end_at : 0,
        recordings: isValidObject(post.props?.recordings) ? getJobMetadataMap(post.props?.recordings) : {},
        transcriptions: isValidObject(post.props?.transcriptions) ? getJobMetadataMap(post.props?.transcriptions) : {},
        participants: Array.isArray(post.props?.participants) ? post.props.participants : [],
        call_status: getCallStatusFromPostProps(post.props),
        call_type: getStringProp(post.props, 'call_type'),
        phone_number: getStringProp(post.props, 'phone_number'),
        display_number: getStringProp(post.props, 'display_number'),
        display_label: getStringProp(post.props, 'display_label'),
        target_user_id: getStringProp(post.props, 'target_user_id'),
        cross_post_id: getStringProp(post.props, 'cross_post_id'),
    };
}

export function getCallRecordingPropsFromPost(post: Post): CallRecordingPostProps {
    return {
        call_post_id: typeof post.props?.call_post_id === 'string' ? post.props.call_post_id : '',
        recording_id: typeof post.props?.recording_id === 'string' ? post.props.recording_id : '',
        captions: Array.isArray(post.props?.captions) ? post.props.captions : [],
    };
}

export function getWebappUtils() {
    let utils;
    try {
        utils = getCallsWindow().WebappUtils;
    } catch (err) {
        logErr(err);
    }
    return utils;
}

export function getPersistentStorage() {
    return window.desktop ? localStorage : sessionStorage;
}

export function shareAudioWithScreen() {
    // Defaults to on when unset, so the browser surfaces its share-audio option.
    return window.localStorage.getItem(STORAGE_CALLS_SHARE_AUDIO_WITH_SCREEN) !== 'off';
}

export function mirrorSelfView() {
    // Defaults to on when unset, like a mirror. Only this device's own view is flipped.
    return window.localStorage.getItem(STORAGE_CALLS_MIRROR_VIDEO) !== 'off';
}

export function lowerHandOnUnmute() {
    // Defaults to on when unset.
    return window.localStorage.getItem(STORAGE_CALLS_LOWER_HAND_ON_UNMUTE) !== 'off';
}

// Ported from mattermost-redux/src/utils/browser_info.ts
export function getPlatformInfo() {
    // Casting to undefined in case it is deprecated in any browser
    const platform = window.navigator.platform as string | undefined;
    const ua = window.navigator.userAgent.toLowerCase();

    let platformName = 'Unknown';

    // First try using platform
    if (platform) {
        if (platform.toLowerCase().includes('win')) {
            platformName = 'Windows';
        } else if (platform.toLowerCase().includes('mac')) {
            platformName = 'MacOS';
        } else if (platform.toLowerCase().includes('linux')) {
            platformName = 'Linux';
        }
    }

    // Fallback to userAgent if platform didn't work
    if (platformName === 'Unknown') {
        if (ua.includes('windows')) {
            platformName = 'Windows';
        } else if (ua.includes('mac os x')) {
            platformName = 'MacOS';
        } else if (ua.includes('linux')) {
            platformName = 'Linux';
        }
    }

    return platformName;
}

type HighEntropyHints = {
    platformVersion?: string;
    architecture?: string;
    bitness?: string;
};

type NavigatorWithUAData = Navigator & {
    userAgentData?: {
        getHighEntropyValues: (hints: string[]) => Promise<HighEntropyHints>;
    };
};

async function getMicPermissionState() {
    try {
        const status = await window.navigator.permissions.query({name: 'microphone' as PermissionName});
        return status.state;
    } catch {
        // Not all browsers (e.g. Firefox) support querying the microphone permission.
        return 'unknown';
    }
}

export async function logClientEnvironment() {
    const nav = window.navigator as NavigatorWithUAData;

    const fields = [
        `ua="${nav.userAgent}"`,
        `platform=${getPlatformInfo()}`,
        `desktopApp=${isDesktopApp()}`,
        `desktopVersion=${window.desktop?.version || 'n/a'}`,
        `pluginVersion=${pluginVersion}`,
        `language=${nav.languages?.[0] || nav.language}`,
        `cores=${nav.hardwareConcurrency}`,
        `micPermission=${await getMicPermissionState()}`,
    ];
    logInfo(`client environment: ${fields.join(' ')}`);

    // The UA string freezes the macOS version and CPU architecture (notably in Electron),
    // so high-entropy hints are the only way to get the real values on Chromium.
    nav.userAgentData?.getHighEntropyValues(['platformVersion', 'architecture', 'bitness']).then((hints) => {
        logInfo(`client platform hints: platformVersion=${hints.platformVersion} architecture=${hints.architecture} bitness=${hints.bitness}`);
    }).catch(() => {
        // Best-effort only.
    });
}
