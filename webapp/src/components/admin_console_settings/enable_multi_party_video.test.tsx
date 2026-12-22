// Copyright (c) 2020-present Mattermost, Inc. All Rights Reserved.
// See LICENSE.txt for license information.

import {render, screen} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import React from 'react';
import {IntlProvider} from 'react-intl';
import {Provider} from 'react-redux';
import {mockStore} from 'src/testUtils';

import EnableMultiPartyVideo from './enable_multi_party_video';

const LABEL = 'Enable video calls in group messages and channels (Experimental)';
const HELP_TEXT = 'When set to true, participants in group messages and channels can turn on their camera during a call. Requires an Enterprise Advanced license.';
const OVERRIDE_TEXT = 'This setting has been set through an environment variable. It cannot be changed through the System Console.';

describe('EnableMultiPartyVideo', () => {
    const baseProps = {
        id: 'EnableMultiPartyVideo',
        label: LABEL,
        helpText: null,
        value: 'false',
        disabled: false,
        setByEnv: false,
        onChange: jest.fn(),
        saveAction: jest.fn(),
        registerSaveAction: jest.fn(),
        unRegisterSaveAction: jest.fn(),
        setSaveNeeded: jest.fn(),
        config: {},
        license: {},
        cancelSubmit: () => {},
        showConfirm: false,
    };

    const renderComponent = (props = {}, pluginState = {}) => {
        const store = mockStore({
            'plugins-com.mattermost.calls': {
                callsConfig: {
                    EnableMultiPartyVideo: false,
                },
                callsConfigEnvOverrides: {},
                ...pluginState,
            },
        });

        return render(
            <Provider store={store}>
                <IntlProvider locale='en'>
                    <EnableMultiPartyVideo
                        {...baseProps}
                        {...props}
                    />
                </IntlProvider>
            </Provider>,
        );
    };

    test('renders the label, options and help text', () => {
        renderComponent();

        expect(screen.getByText(LABEL)).toBeInTheDocument();
        expect(screen.getByText('True')).toBeInTheDocument();
        expect(screen.getByText('False')).toBeInTheDocument();
        expect(screen.getByText(HELP_TEXT)).toBeInTheDocument();
    });

    test.each([
        ['undefined', undefined], // eslint-disable-line no-undefined
        ['string false', 'false'],
        ['boolean false', false],
    ])('is off when the value is %s', (_, value) => {
        renderComponent({value});

        expect(screen.getByTestId('EnableMultiPartyVideotrue')).not.toBeChecked();
        expect(screen.getByTestId('EnableMultiPartyVideofalse')).toBeChecked();
    });

    test.each([
        ['string true', 'true'],
        ['boolean true', true],
    ])('is on when the value is %s', (_, value) => {
        renderComponent({value});

        expect(screen.getByTestId('EnableMultiPartyVideotrue')).toBeChecked();
        expect(screen.getByTestId('EnableMultiPartyVideofalse')).not.toBeChecked();
    });

    test('calls onChange with a boolean', async () => {
        const onChange = jest.fn();
        renderComponent({onChange});

        await userEvent.click(screen.getByTestId('EnableMultiPartyVideotrue'));
        expect(onChange).toHaveBeenCalledWith('EnableMultiPartyVideo', true);
    });

    test('is disabled when the disabled prop is set', () => {
        renderComponent({disabled: true});

        expect(screen.getByTestId('EnableMultiPartyVideotrue')).toBeDisabled();
        expect(screen.getByTestId('EnableMultiPartyVideofalse')).toBeDisabled();
    });

    test('uses the config value and locks the setting when set by an environment variable', () => {
        renderComponent({value: 'false'}, {
            callsConfig: {EnableMultiPartyVideo: true},
            callsConfigEnvOverrides: {EnableMultiPartyVideo: 'true'},
        });

        expect(screen.getByTestId('EnableMultiPartyVideotrue')).toBeChecked();
        expect(screen.getByTestId('EnableMultiPartyVideotrue')).toBeDisabled();
        expect(screen.getByTestId('EnableMultiPartyVideofalse')).toBeDisabled();
        expect(screen.getByText(OVERRIDE_TEXT)).toBeInTheDocument();
        expect(screen.getByRole('radiogroup')).toHaveAccessibleDescription(`${HELP_TEXT} ${OVERRIDE_TEXT}`);
    });

    test('labels the radio group and ties the help text to it', () => {
        renderComponent();

        const group = screen.getByRole('radiogroup', {name: LABEL});
        expect(group).toHaveAccessibleDescription(HELP_TEXT);
        expect(screen.getByRole('radio', {name: 'True'})).toBe(screen.getByTestId('EnableMultiPartyVideotrue'));
        expect(screen.getByRole('radio', {name: 'False'})).toBe(screen.getByTestId('EnableMultiPartyVideofalse'));
    });

    test('shows the Enterprise Advanced pill outside the label', () => {
        renderComponent();

        expect(screen.getByText('Enterprise Advanced')).toBeInTheDocument();
        expect(screen.getByRole('radiogroup')).toHaveAccessibleName(LABEL);
    });
});
