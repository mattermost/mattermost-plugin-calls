// Copyright (c) 2020-present Mattermost, Inc. All Rights Reserved.
// See LICENSE.txt for license information.

import {render, screen} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import React from 'react';
import {IntlProvider} from 'react-intl';
import {installFakeCallClient} from 'src/test_utils/fake_call_client';

import {ReactionButton} from './reaction_button';

jest.mock('emoji-picker-react', () => ({
    __esModule: true,
    default: () => <div data-testid='emoji-picker'/>,
    EmojiStyle: {APPLE: 'apple'},
    SkinTonePickerLocation: {PREVIEW: 'PREVIEW'},
    SuggestionMode: {RECENT: 'recent'},
}));

describe('ReactionButton', () => {
    beforeEach(() => {
        installFakeCallClient();
    });

    afterEach(() => {
        window.callsClient = undefined;
    });

    const renderButton = () => render(
        <IntlProvider locale='en'>
            <ReactionButton/>
        </IntlProvider>,
    );

    test('opens a reaction bar with only reactions, no raise hand', async () => {
        renderButton();

        await userEvent.click(document.getElementById('calls-popout-emoji-picker-button')!);

        expect(document.getElementById('calls-popout-emoji-bar')).toBeInTheDocument();
        expect(screen.getByTestId('reaction-quick-+1')).toBeInTheDocument();
        expect(screen.queryByTestId('raise-hand-button')).not.toBeInTheDocument();
        expect(screen.queryByTestId('lower-hand-button')).not.toBeInTheDocument();
        expect(screen.queryByText('Raise hand')).not.toBeInTheDocument();
    });
});
