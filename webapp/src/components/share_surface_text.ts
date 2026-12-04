// Copyright (c) 2020-present Mattermost, Inc. All Rights Reserved.
// See LICENSE.txt for license information.

import {defineMessage, IntlShape, MessageDescriptor} from 'react-intl';
import type {ScreenShareTrack} from 'src/clients/call/types';

type DisplaySurface = 'monitor' | 'window' | 'browser';

const PRESENTING_MESSAGES: Record<DisplaySurface, MessageDescriptor> = {
    monitor: defineMessage({defaultMessage: 'You are presenting your entire screen'}),
    window: defineMessage({defaultMessage: 'You are presenting a window'}),
    browser: defineMessage({defaultMessage: 'You are presenting a tab'}),
};

const SHARING_MESSAGES: Record<DisplaySurface, MessageDescriptor> = {
    monitor: defineMessage({defaultMessage: 'You are sharing your entire screen'}),
    window: defineMessage({defaultMessage: 'You are sharing a window'}),
    browser: defineMessage({defaultMessage: 'You are sharing a tab'}),
};

const isDisplaySurface = (surface: unknown): surface is DisplaySurface =>
    typeof surface === 'string' && Object.hasOwn(PRESENTING_MESSAGES, surface);

// Browsers only report the surface for getDisplayMedia captures, so Safari and the Desktop app fall back.
const surfaceOf = (track: ScreenShareTrack | null): DisplaySurface | null => {
    const surface = track?.mediaStreamTrack.getSettings().displaySurface;
    return isDisplaySurface(surface) ? surface : null;
};

export const getOwnPresentingText = (track: ScreenShareTrack | null, formatMessage: IntlShape['formatMessage']) => {
    const surface = surfaceOf(track);
    return surface ? formatMessage(PRESENTING_MESSAGES[surface]) : formatMessage({defaultMessage: 'You are presenting'});
};

export const getOwnSharingText = (track: ScreenShareTrack | null, formatMessage: IntlShape['formatMessage']) => {
    const surface = surfaceOf(track);
    return surface ? formatMessage(SHARING_MESSAGES[surface]) : formatMessage({defaultMessage: 'You are sharing your screen'});
};
