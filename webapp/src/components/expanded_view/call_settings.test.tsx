// Copyright (c) 2020-present Mattermost, Inc. All Rights Reserved.
// See LICENSE.txt for license information.

import {render, screen} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import React from 'react';
import {IntlProvider} from 'react-intl';
import {Provider} from 'react-redux';
import {areLiveCaptionsAvailableInCurrentCall} from 'src/selectors';
import {FakeCallClient, installFakeCallClient} from 'src/test_utils/fake_call_client';
import {mockStore} from 'src/testUtils';

import {CallSettings, CallSettingsButton, RecordMenuItem} from './call_settings';

jest.mock('src/selectors', () => ({
    ...jest.requireActual('src/selectors'),
    areLiveCaptionsAvailableInCurrentCall: jest.fn(() => false),
}));

const makeDevice = (deviceId: string, label: string, kind: MediaDeviceKind) => ({deviceId, label, kind, groupId: ''}) as MediaDeviceInfo;

const builtInMic = makeDevice('mic-1', 'Built-in Mic', 'audioinput');
const usbMic = makeDevice('mic-2', 'USB Mic', 'audioinput');
const speaker = makeDevice('speaker-1', 'Speakers', 'audiooutput');
const headphones = makeDevice('speaker-2', 'Headphones', 'audiooutput');

describe('CallSettings', () => {
    let client: FakeCallClient;

    beforeEach(() => {
        client = installFakeCallClient();
        client.currentAudioInputDevice = builtInMic;
        client.currentAudioOutputDevice = speaker;
        client.audioDevices = {inputs: [builtInMic, usbMic], outputs: [speaker, headphones]};
        window.WebappUtils = {} as typeof window.WebappUtils;
    });

    afterEach(() => {
        window.callsClient = undefined;
    });

    const renderSettings = () => render(
        <Provider store={mockStore()}>
            <IntlProvider locale='en'>
                <CallSettings
                    onLiveCaptionsToggle={jest.fn()}
                    showLiveCaptions={false}
                />
            </IntlProvider>
        </Provider>,
    );

    test('does not list microphone or audio output controls', () => {
        renderSettings();

        expect(document.getElementById('calls-popout-audioinput-button')).not.toBeInTheDocument();
        expect(document.getElementById('calls-popout-audiooutput-button')).not.toBeInTheDocument();
        expect(screen.queryByRole('menuitem', {name: 'Microphone'})).not.toBeInTheDocument();
        expect(screen.queryByRole('menuitem', {name: 'Audio output'})).not.toBeInTheDocument();
    });
});

describe('CallSettings record item', () => {
    beforeEach(() => {
        installFakeCallClient();
        window.WebappUtils = {} as typeof window.WebappUtils;
    });

    afterEach(() => {
        window.callsClient = undefined;
    });

    const makeRecordItem = (item: Partial<RecordMenuItem> = {}): RecordMenuItem => ({
        isRecording: false,
        disabled: false,
        onToggle: jest.fn(),
        ...item,
    });

    const wrap = (children: React.ReactNode) => (
        <Provider store={mockStore()}>
            <IntlProvider locale='en'>
                {children}
            </IntlProvider>
        </Provider>
    );

    const renderSettings = (recordItem?: RecordMenuItem) => render(wrap(
        <CallSettings
            onLiveCaptionsToggle={jest.fn()}
            showLiveCaptions={false}
            recordItem={recordItem}
        />,
    ));

    const recordButton = () => document.getElementById('calls-popout-record-button');

    test('has no record item unless one is passed', () => {
        renderSettings();

        expect(recordButton()).not.toBeInTheDocument();
    });

    test.each([
        [false, 'Start recording'],
        [true, 'Stop recording'],
    ])('with isRecording %s, labels the item %s', (isRecording, label) => {
        renderSettings(makeRecordItem({isRecording}));

        expect(screen.getByRole('menuitem', {name: label})).toContainElement(recordButton());
        expect(recordButton()).toHaveTextContent(label);
    });

    test('calls onToggle when clicked', async () => {
        const item = makeRecordItem();
        renderSettings(item);

        await userEvent.click(recordButton()!);

        expect(item.onToggle).toHaveBeenCalledTimes(1);
    });

    test('is disabled while recording can\'t be toggled', async () => {
        const item = makeRecordItem({disabled: true});
        renderSettings(item);

        expect(recordButton()).toBeDisabled();
        await userEvent.click(recordButton()!);
        expect(item.onToggle).not.toHaveBeenCalled();
    });

    test('the More button closes its menu before toggling recording', async () => {
        const item = makeRecordItem();
        render(wrap(
            <CallSettingsButton
                onLiveCaptionsToggle={jest.fn()}
                showLiveCaptions={false}
                recordItem={item}
            />,
        ));

        await userEvent.click(document.getElementById('calls-popout-settings-button')!);
        expect(document.getElementById('calls-popout-settings-menu')).toBeInTheDocument();

        await userEvent.click(recordButton()!);

        expect(item.onToggle).toHaveBeenCalledTimes(1);
        expect(document.getElementById('calls-popout-settings-menu')).not.toBeInTheDocument();
    });

    describe('with the other menu items', () => {
        const divider = () => document.querySelector('#calls-popout-settings-menu .menu-divider');

        afterEach(() => {
            jest.mocked(areLiveCaptionsAvailableInCurrentCall).mockReturnValue(false);
        });

        test('stands alone, with no divider, when there is nothing else in the menu', () => {
            renderSettings(makeRecordItem());

            expect(recordButton()).toBeInTheDocument();
            expect(divider()).not.toBeInTheDocument();
        });

        test.each([
            [false, 'Show live captions'],
            [true, 'Hide live captions'],
        ])('separates recording from the live captions item (captions showing: %s)', async (showLiveCaptions, label) => {
            jest.mocked(areLiveCaptionsAvailableInCurrentCall).mockReturnValue(true);
            const onLiveCaptionsToggle = jest.fn();
            render(wrap(
                <CallSettings
                    onLiveCaptionsToggle={onLiveCaptionsToggle}
                    showLiveCaptions={showLiveCaptions}
                    recordItem={makeRecordItem()}
                />,
            ));

            expect(divider()).toBeInTheDocument();
            await userEvent.click(screen.getByRole('button', {name: label}));
            expect(onLiveCaptionsToggle).toHaveBeenCalledTimes(1);
        });

        test('separates recording from Additional settings when user settings can be opened', () => {
            window.WebappUtils = {openUserSettings: jest.fn()} as unknown as typeof window.WebappUtils;

            renderSettings(makeRecordItem());

            expect(divider()).toBeInTheDocument();
            expect(screen.getByRole('button', {name: 'Additional settings'})).toBeInTheDocument();
        });
    });
});
