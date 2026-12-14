// Copyright (c) 2020-present Mattermost, Inc. All Rights Reserved.
// See LICENSE.txt for license information.

import {render, screen} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import React from 'react';
import {IntlProvider} from 'react-intl';
import {STORAGE_CALLS_LOWER_HAND_ON_UNMUTE} from 'src/constants';

import RaiseHandSettingsSection from './raise_hand_settings_section';

describe('RaiseHandSettingsSection', () => {
    const renderComponent = () => render(
        <IntlProvider locale='en'>
            <RaiseHandSettingsSection/>
        </IntlProvider>,
    );

    const openSection = async () => {
        await userEvent.click(screen.getByText('Edit'));
    };

    afterEach(() => {
        window.localStorage.removeItem(STORAGE_CALLS_LOWER_HAND_ON_UNMUTE);
    });

    test('renders collapsed by default', () => {
        renderComponent();

        expect(screen.getByRole('heading', {name: 'Raise hand'})).toBeInTheDocument();
        expect(screen.getByRole('button', {name: 'Raise hand Edit'})).toBeInTheDocument();
        expect(screen.getByText('Configure your raise hand settings.')).toBeInTheDocument();
        expect(screen.queryByLabelText('On')).not.toBeInTheDocument();
    });

    test('defaults to on when nothing is stored', async () => {
        renderComponent();
        await openSection();

        expect(screen.getByText('Lower hand when I unmute for more than 3 seconds')).toBeInTheDocument();
        expect(screen.getByLabelText('On')).toBeChecked();
        expect(screen.getByLabelText('Off')).not.toBeChecked();
    });

    test('shows the stored value as selected', async () => {
        window.localStorage.setItem(STORAGE_CALLS_LOWER_HAND_ON_UNMUTE, 'off');
        renderComponent();
        await openSection();

        expect(screen.getByLabelText('Off')).toBeChecked();
        expect(screen.getByLabelText('On')).not.toBeChecked();
    });

    test('persists the selection to localStorage only on save', async () => {
        renderComponent();
        await openSection();

        await userEvent.click(screen.getByLabelText('Off'));
        expect(screen.getByLabelText('Off')).toBeChecked();
        expect(window.localStorage.getItem(STORAGE_CALLS_LOWER_HAND_ON_UNMUTE)).toBeNull();

        await userEvent.click(screen.getByText('Save'));
        expect(window.localStorage.getItem(STORAGE_CALLS_LOWER_HAND_ON_UNMUTE)).toBe('off');
    });

    test('discards the selection on cancel', async () => {
        window.localStorage.setItem(STORAGE_CALLS_LOWER_HAND_ON_UNMUTE, 'on');
        renderComponent();
        await openSection();

        await userEvent.click(screen.getByLabelText('Off'));
        await userEvent.click(screen.getByText('Cancel'));
        expect(window.localStorage.getItem(STORAGE_CALLS_LOWER_HAND_ON_UNMUTE)).toBe('on');

        await openSection();
        expect(screen.getByLabelText('On')).toBeChecked();
        expect(screen.getByLabelText('Off')).not.toBeChecked();
    });

    test('collapses on save and on cancel', async () => {
        renderComponent();

        await openSection();
        await userEvent.click(screen.getByText('Save'));
        expect(screen.queryByLabelText('On')).not.toBeInTheDocument();

        await openSection();
        await userEvent.click(screen.getByText('Cancel'));
        expect(screen.queryByLabelText('On')).not.toBeInTheDocument();
    });
});
