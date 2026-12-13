// Copyright (c) 2020-present Mattermost, Inc. All Rights Reserved.
// See LICENSE.txt for license information.

import {act, fireEvent, render, screen, within} from '@testing-library/react';
import React from 'react';
import {createIntl, RawIntlProvider} from 'react-intl';
import {CONNECTION_NOTICE_REARM_WAIT} from 'src/state/connection_quality/own_connection_notice';
import type {ConnectionState} from 'src/state/connection_quality/reducer';

import OwnConnectionBanner from './own_connection_banner';

const intl = createIntl({locale: 'en', defaultLocale: 'en'});

const POOR_AUDIO = 'Call quality may be degraded due to unstable network conditions.';
const RECONNECTING = 'Reconnecting to the call…';

describe('OwnConnectionBanner', () => {
    const banner = (ownConnectionState: ConnectionState, videoMode = false) => (
        <RawIntlProvider value={intl}>
            <OwnConnectionBanner
                ownConnectionState={ownConnectionState}
                videoMode={videoMode}
            />
        </RawIntlProvider>
    );

    const shown = () => screen.queryByTestId('calls-widget-banner-connection');

    const dismiss = () => {
        fireEvent.click(within(shown()!).getByRole('button', {name: /dismiss/i}));
        fireEvent.animationEnd(shown()!);
    };

    beforeEach(() => {
        jest.useFakeTimers();
    });

    afterEach(() => {
        jest.useRealTimers();
    });

    test('is hidden while the connection is good', () => {
        render(banner('good'));

        expect(shown()).not.toBeInTheDocument();
    });

    test.each<[ConnectionState, boolean, string]>([
        ['poor', false, POOR_AUDIO],
        ['poor', true, 'Your connection is poor. Video may pause.'],
        ['reconnecting', false, RECONNECTING],
    ])('shows while the connection is %s, video mode %s', (ownConnectionState, videoMode, message) => {
        render(banner(ownConnectionState, videoMode));

        expect(shown()).toHaveTextContent(message);
    });

    test('switches between poor and reconnecting, and goes away once the connection is good', () => {
        const {rerender} = render(banner('poor'));

        rerender(banner('reconnecting'));
        expect(screen.getAllByTestId('calls-widget-banner-connection')).toHaveLength(1);
        expect(shown()).toHaveTextContent(RECONNECTING);

        rerender(banner('good'));
        expect(shown()).not.toBeInTheDocument();
    });

    test('once dismissed, stays away while the connection flaps between poor and good', () => {
        const {rerender} = render(banner('poor'));
        dismiss();
        expect(shown()).not.toBeInTheDocument();

        rerender(banner('good'));
        act(() => jest.advanceTimersByTime(CONNECTION_NOTICE_REARM_WAIT - 1));
        rerender(banner('poor'));
        act(() => jest.advanceTimersByTime(CONNECTION_NOTICE_REARM_WAIT));

        expect(shown()).not.toBeInTheDocument();
    });

    test('once dismissed, comes back after the connection has stayed good for a while', () => {
        const {rerender} = render(banner('poor'));
        dismiss();

        rerender(banner('good'));
        act(() => jest.advanceTimersByTime(CONNECTION_NOTICE_REARM_WAIT));
        rerender(banner('poor'));

        expect(shown()).toHaveTextContent(POOR_AUDIO);
    });

    test('a dismissed poor notice still shows reconnecting', () => {
        const {rerender} = render(banner('poor'));
        dismiss();

        rerender(banner('reconnecting'));

        expect(shown()).toHaveTextContent(RECONNECTING);
    });

    test('a dismissed reconnecting notice keeps the poor notice away while the connection flaps', () => {
        const {rerender} = render(banner('poor'));
        dismiss();
        rerender(banner('reconnecting'));
        dismiss();

        rerender(banner('good'));
        act(() => jest.advanceTimersByTime(CONNECTION_NOTICE_REARM_WAIT - 1));
        rerender(banner('poor'));

        expect(shown()).not.toBeInTheDocument();
    });

    test('clears its rearm timer once unmounted', () => {
        const {rerender, unmount} = render(banner('poor'));
        dismiss();
        rerender(banner('good'));
        expect(jest.getTimerCount()).toBe(1);

        unmount();

        expect(jest.getTimerCount()).toBe(0);
    });

    test('a close that finishes after the state changed leaves the new notice up', () => {
        const {rerender} = render(banner('poor'));
        const closing = shown()!;
        fireEvent.click(within(closing).getByRole('button', {name: /dismiss/i}));

        rerender(banner('reconnecting'));
        fireEvent.animationEnd(closing);

        expect(shown()).toHaveTextContent(RECONNECTING);
    });
});
