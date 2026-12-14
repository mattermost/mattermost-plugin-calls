// Copyright (c) 2020-present Mattermost, Inc. All Rights Reserved.
// See LICENSE.txt for license information.

import {render, screen} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import React from 'react';
import {defineMessage, IntlProvider} from 'react-intl';

import DeviceMenu, {DeviceMenuProps} from './device_menu';

const makeDevice = (deviceId: string, label: string) => ({deviceId, label, kind: 'audioinput', groupId: ''}) as MediaDeviceInfo;

const builtIn = makeDevice('mic-1', 'Built-in Mic');
const usb = makeDevice('mic-2', 'USB Mic');

describe('DeviceMenu', () => {
    const renderMenu = (props: Partial<DeviceMenuProps> = {}) => {
        const allProps: DeviceMenuProps = {
            id: 'device-menu',
            label: 'Microphone options',
            devices: [builtIn, usb],
            selectedDeviceId: usb.deviceId,
            onSelect: jest.fn(),
            onClose: jest.fn(),
            ...props,
        };
        render(
            <IntlProvider locale='en'>
                <DeviceMenu {...allProps}/>
            </IntlProvider>,
        );
        return allProps;
    };

    test('ticks and focuses the selected device', () => {
        renderMenu();

        const selected = screen.getByRole('menuitemradio', {name: usb.label});
        expect(selected).toHaveAttribute('aria-checked', 'true');
        expect(selected.querySelector('.DeviceMenu__tick')).toBeInTheDocument();
        expect(selected).toHaveFocus();
        expect(screen.getByRole('menuitemradio', {name: builtIn.label})).toHaveAttribute('aria-checked', 'false');
    });

    test.each([
        ['Escape', '{Escape}', true],
        ['Tab', '{Tab}', false],
    ])('%s closes it, returning focus=%s', async (_, key, returnFocus) => {
        const props = renderMenu();

        await userEvent.keyboard(key);

        expect(props.onClose).toHaveBeenCalledWith(returnFocus);
    });

    test('picking another device selects it and closes with focus returned', async () => {
        const props = renderMenu();

        await userEvent.click(screen.getByRole('menuitemradio', {name: builtIn.label}));

        expect(props.onSelect).toHaveBeenCalledWith(builtIn);
        expect(props.onClose).toHaveBeenCalledWith(true);
    });

    test.each([
        ['numbers unlabeled devices when given a name for them', makeDevice('mic-3', ''), defineMessage({defaultMessage: 'Microphone {number}'}), 'Microphone 1'],
        ['marks the system default', makeDevice('default', 'MacBook Mic'), undefined, 'Default - MacBook Mic'],
    ])('%s', (_, device, unlabeledDevice, name) => {
        renderMenu({devices: [device], unlabeledDevice});

        expect(screen.getByRole('menuitemradio', {name})).toBeInTheDocument();
    });

    describe('with an extra section', () => {
        const speaker = {...makeDevice('out-1', 'Speakers'), kind: 'audiooutput'} as MediaDeviceInfo;
        const headphones = {...makeDevice('out-2', 'Headphones'), kind: 'audiooutput'} as MediaDeviceInfo;
        const outputs = (onSelect = jest.fn()) => ({
            id: 'audiooutput',
            title: 'Audio output',
            devices: [speaker, headphones],
            selectedDeviceId: speaker.deviceId,
            onSelect,
        });

        test('groups each list under its title, with a divider between them', () => {
            renderMenu({title: 'Microphone', extraSections: [outputs()]});

            const mics = screen.getByRole('group', {name: 'Microphone'});
            const speakers = screen.getByRole('group', {name: 'Audio output'});
            expect(mics).toContainElement(screen.getByRole('menuitemradio', {name: usb.label}));
            expect(speakers).toContainElement(screen.getByRole('menuitemradio', {name: headphones.label}));
            expect(screen.getAllByRole('separator')).toHaveLength(1);
        });

        test('ticks the selection in each list and focuses the first one', () => {
            renderMenu({title: 'Microphone', extraSections: [outputs()]});

            expect(screen.getByRole('menuitemradio', {name: usb.label})).toHaveFocus();
            expect(screen.getByRole('menuitemradio', {name: speaker.label})).toHaveAttribute('aria-checked', 'true');
            expect(screen.getByRole('menuitemradio', {name: builtIn.label})).toHaveAttribute('aria-checked', 'false');
        });

        test('arrows move across both lists', async () => {
            renderMenu({title: 'Microphone', extraSections: [outputs()]});

            await userEvent.keyboard('{ArrowDown}');

            expect(screen.getByRole('menuitemradio', {name: speaker.label})).toHaveFocus();
        });

        test('picking a device in the extra list selects it there only', async () => {
            const onSelectOutput = jest.fn();
            const props = renderMenu({title: 'Microphone', extraSections: [outputs(onSelectOutput)]});

            await userEvent.click(screen.getByRole('menuitemradio', {name: headphones.label}));

            expect(onSelectOutput).toHaveBeenCalledWith(headphones);
            expect(props.onSelect).not.toHaveBeenCalled();
            expect(props.onClose).toHaveBeenCalledWith(true);
        });

        test('leaves out an empty extra list and its titles', () => {
            renderMenu({title: 'Microphone', extraSections: [{...outputs(), devices: []}]});

            expect(screen.queryByRole('group')).not.toBeInTheDocument();
            expect(screen.queryByRole('separator')).not.toBeInTheDocument();
            expect(screen.getAllByRole('menuitemradio')).toHaveLength(2);
        });
    });

    test('passes its list element to menuRef', () => {
        const menuRef = jest.fn();
        renderMenu({menuRef});

        expect(menuRef).toHaveBeenCalledWith(screen.getByRole('menu', {name: 'Microphone options'}));
    });
});
