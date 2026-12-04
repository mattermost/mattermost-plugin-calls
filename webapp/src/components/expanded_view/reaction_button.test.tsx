// Copyright (c) 2020-present Mattermost, Inc. All Rights Reserved.
// See LICENSE.txt for license information.

import {render, screen} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import React from 'react';
import {IntlProvider} from 'react-intl';
import {FakeCallClient, installFakeCallClient} from 'src/test_utils/fake_call_client';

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

    const renderButton = (props: Partial<React.ComponentProps<typeof ReactionButton>> = {}) => render(
        <IntlProvider locale='en'>
            <ReactionButton
                isHandRaised={false}
                {...props}
            />
        </IntlProvider>,
    );

    test('shows raise hand in the reaction bar by default', async () => {
        renderButton();

        await userEvent.click(document.getElementById('calls-popout-emoji-picker-button')!);

        expect(screen.getByTestId('raise-hand-button')).toBeInTheDocument();
    });

    test.each([
        [false, 'raise-hand-button', 'Raise hand', 'raiseHand'],
        [true, 'lower-hand-button', 'Lower hand', 'unraiseHand'],
    ] as const)('with the hand raised: %s, offers %s and toggles it from the reaction bar', async (isHandRaised, testID, label, method) => {
        renderButton({isHandRaised});

        await userEvent.click(document.getElementById('calls-popout-emoji-picker-button')!);
        const button = screen.getByTestId(testID);
        expect(button).toHaveTextContent(label);

        await userEvent.click(button);

        expect((window.callsClient as unknown as FakeCallClient)[method]).toHaveBeenCalledTimes(1);
    });

    test('hides raise hand in the reaction bar when hideRaiseHand is true', async () => {
        renderButton({hideRaiseHand: true});

        await userEvent.click(document.getElementById('calls-popout-emoji-picker-button')!);

        expect(document.getElementById('calls-popout-emoji-bar')).toBeInTheDocument();
        expect(screen.queryByTestId('raise-hand-button')).not.toBeInTheDocument();
        expect(screen.queryByTestId('lower-hand-button')).not.toBeInTheDocument();
    });
});
