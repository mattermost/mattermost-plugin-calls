// Copyright (c) 2020-present Mattermost, Inc. All Rights Reserved.
// See LICENSE.txt for license information.

import {render, screen} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import React from 'react';
import {injectIntl, IntlProvider} from 'react-intl';
import {STORAGE_CALLS_SHARE_AUDIO_WITH_SCREEN} from 'src/constants';

import DesktopScreenSourceModal from './desktop_screen_source_modal';

const Modal = injectIntl(DesktopScreenSourceModal);

const sources = [{id: 'screen:1:0', name: 'Entire screen', thumbnailURL: 'data:,'}];

const AUDIO_LABEL = 'Include screen share audio';
const HINT = 'Everyone in the call will hear all sound from your computer, including notifications. Others will hear themselves echoed if they speak, so ask them to stay muted while you share audio.';

function setPlatform(platform: string) {
    Object.defineProperty(window.navigator, 'platform', {value: platform, configurable: true});
}

async function openModal() {
    const hideScreenSourceModal = jest.fn();
    const {rerender} = render(
        <IntlProvider locale='en'>
            <Modal
                show={false}
                hideScreenSourceModal={hideScreenSourceModal}
            />
        </IntlProvider>,
    );
    rerender(
        <IntlProvider locale='en'>
            <Modal
                show={true}
                hideScreenSourceModal={hideScreenSourceModal}
            />
        </IntlProvider>,
    );
    await screen.findByText('Entire screen');
    return hideScreenSourceModal;
}

describe('DesktopScreenSourceModal', () => {
    const originalPlatform = window.navigator.platform;
    let shareScreen: jest.Mock;

    beforeEach(() => {
        shareScreen = jest.fn();
        window.desktop = {version: '6.1.0'};
        window.desktopAPI = {
            getDesktopSources: jest.fn().mockResolvedValue(sources),
            shareScreen,
        } as unknown as typeof window.desktopAPI;
    });

    afterEach(() => {
        delete window.desktop;
        delete window.desktopAPI;
        window.localStorage.removeItem(STORAGE_CALLS_SHARE_AUDIO_WITH_SCREEN);
        setPlatform(originalPlatform);
    });

    test.each([
        ['Win32', '5.13.0'],
        ['Linux x86_64', '5.13.0'],
        ['MacIntel', '6.1.0'],
    ])('offers screen share audio on %s with Desktop %s', async (platform, version) => {
        setPlatform(platform);
        window.desktop = {version};

        await openModal();

        expect(screen.getByRole('checkbox', {name: AUDIO_LABEL})).not.toBeChecked();
        expect(screen.getByText(HINT)).toBeInTheDocument();
    });

    test('the checkbox is described by the privacy and echo hint', async () => {
        setPlatform('MacIntel');

        await openModal();

        expect(screen.getByRole('checkbox', {name: AUDIO_LABEL})).toHaveAccessibleDescription(HINT);
    });

    test('does not offer screen share audio on macOS before Desktop 6.1.0', async () => {
        setPlatform('MacIntel');
        window.desktop = {version: '6.0.4'};

        await openModal();

        expect(screen.queryByRole('checkbox', {name: AUDIO_LABEL})).not.toBeInTheDocument();
        expect(screen.queryByText(HINT)).not.toBeInTheDocument();
    });

    test('does not offer screen share audio when the screen share audio preference is off', async () => {
        setPlatform('MacIntel');
        window.localStorage.setItem(STORAGE_CALLS_SHARE_AUDIO_WITH_SCREEN, 'off');

        await openModal();

        expect(screen.queryByRole('checkbox', {name: AUDIO_LABEL})).not.toBeInTheDocument();
    });

    test('shares with audio only when the presenter ticks the box', async () => {
        setPlatform('MacIntel');

        await openModal();
        await userEvent.click(screen.getByRole('checkbox', {name: AUDIO_LABEL}));
        await userEvent.click(screen.getByRole('button', {name: 'Share'}));

        expect(shareScreen).toHaveBeenCalledWith('screen:1:0', true);
    });

    test('shares without audio when the box is left unticked', async () => {
        setPlatform('MacIntel');

        await openModal();
        await userEvent.click(screen.getByRole('button', {name: 'Share'}));

        expect(shareScreen).toHaveBeenCalledWith('screen:1:0', false);
    });

    test('the fallback share path closes the modal even without a call client', async () => {
        setPlatform('Win32');
        window.desktop = {version: '5.0.0'};
        window.desktopAPI = {
            getDesktopSources: jest.fn().mockResolvedValue(sources),
        } as unknown as typeof window.desktopAPI;

        const hideScreenSourceModal = await openModal();
        await userEvent.click(screen.getByRole('button', {name: 'Share'}));

        expect(hideScreenSourceModal).toHaveBeenCalled();
    });

    test('the fallback share path follows the share audio choice too', async () => {
        setPlatform('Win32');
        window.desktop = {version: '5.0.0'};
        const callsShareScreen = jest.fn().mockResolvedValue([true, null]);
        window.callsClient = {shareScreen: callsShareScreen} as unknown as typeof window.callsClient;
        window.desktopAPI = {
            getDesktopSources: jest.fn().mockResolvedValue(sources),
        } as unknown as typeof window.desktopAPI;

        await openModal();
        await userEvent.click(screen.getByRole('button', {name: 'Share'}));

        expect(callsShareScreen).toHaveBeenCalledWith('screen:1:0', false);
        delete window.callsClient;
    });
});
