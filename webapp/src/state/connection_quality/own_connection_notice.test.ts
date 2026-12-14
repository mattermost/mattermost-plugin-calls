// Copyright (c) 2020-present Mattermost, Inc. All Rights Reserved.
// See LICENSE.txt for license information.

import {createIntl} from 'react-intl';

import {ownConnectionNotice} from './own_connection_notice';
import type {ConnectionState} from './reducer';

const intl = createIntl({locale: 'en', messages: {}});

const noticeText = (...args: Parameters<typeof ownConnectionNotice>) => {
    const notice = ownConnectionNotice(...args);
    return notice ? intl.formatMessage(notice) : undefined;
};

describe('ownConnectionNotice', () => {
    test.each<[ConnectionState, boolean, string | undefined]>([
        ['good', true, undefined],
        ['good', false, undefined],
        ['poor', true, 'Your connection is poor. Video may pause.'],
        ['poor', false, 'Call quality may be degraded due to unstable network conditions.'],
        ['reconnecting', true, 'Reconnecting to the call…'],
        ['reconnecting', false, 'Reconnecting to the call…'],
    ])('%s connection, video mode %s', (state, videoMode, message) => {
        expect(noticeText(state, null, videoMode)).toBe(message);
    });

    test.each<[ConnectionState, ConnectionState, string | undefined]>([
        ['poor', 'poor', undefined],
        ['poor', 'reconnecting', undefined],
        ['reconnecting', 'reconnecting', undefined],
        ['reconnecting', 'poor', 'Reconnecting to the call…'],
    ])('%s connection with %s dismissed', (state, dismissedState, message) => {
        expect(noticeText(state, dismissedState, true)).toBe(message);
    });
});
