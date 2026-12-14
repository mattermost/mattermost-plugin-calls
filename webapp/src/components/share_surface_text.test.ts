// Copyright (c) 2020-present Mattermost, Inc. All Rights Reserved.
// See LICENSE.txt for license information.

import {createIntl} from 'react-intl';
import type {ScreenShareTrack} from 'src/clients/call/types';

import {getOwnPresentingText, getOwnSharingText} from './share_surface_text';

const {formatMessage} = createIntl({locale: 'en'});

const trackWith = (displaySurface?: string) => ({
    mediaStreamTrack: {getSettings: () => ({displaySurface})},
}) as unknown as ScreenShareTrack;

describe('share_surface_text', () => {
    test.each([
        ['monitor', 'You are sharing your entire screen', 'You are presenting your entire screen'],
        ['window', 'You are sharing a window', 'You are presenting a window'],
        ['browser', 'You are sharing a tab', 'You are presenting a tab'],
        [undefined, 'You are sharing your screen', 'You are presenting'],
        ['application', 'You are sharing your screen', 'You are presenting'],
    ])('names the %s surface', (surface, sharing, presenting) => {
        expect(getOwnSharingText(trackWith(surface), formatMessage)).toBe(sharing);
        expect(getOwnPresentingText(trackWith(surface), formatMessage)).toBe(presenting);
    });

    test('falls back when there is no track yet', () => {
        expect(getOwnSharingText(null, formatMessage)).toBe('You are sharing your screen');
        expect(getOwnPresentingText(null, formatMessage)).toBe('You are presenting');
    });
});
